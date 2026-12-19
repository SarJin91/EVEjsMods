"use strict";

const { AsyncLocalStorage } = require("node:async_hooks");
const { wrapClassMethod, unwrappedSource } = require("./methodWrap");
const { createMarketPolicy, STATION_RESTRICTED } = require("../market/policy");
const { filterBook, filterSummary } = require("../market/filter");
const { checkListing } = require("../market/listing");
const { readBuyOrderArgs, readSellEntries, sellEntryCount, argumentDrift } = require("./marketArgs");
const { marketReaders } = require("./marketReaders");

const MODULES = Object.freeze({
  daemon: "services/market/marketDaemonClient",
  proxy: "services/market/marketProxyService",
  faction: "services/faction/factionState",
  world: "space/worldData",
  types: "services/inventory/itemTypeRegistry",
  items: "services/inventory/itemStore",
  errors: "common/machoErrors",
});
const DAEMON_CLASS = "MarketDaemonClient";
const DAEMON_METHOD = "call";
const SELL_HANDLER = "Handle_PlaceMultiSellOrder";
const BUY_HANDLER = "Handle_PlaceBuyOrder";
const SCOPED_HANDLERS = Object.freeze(["Handle_GetOrders", "Handle_GetStationAsks", "Handle_GetSystemAsks",
  "Handle_GetRegionBest", BUY_HANDLER, "Handle_BuyMultipleItems", SELL_HANDLER, "Handle_ModifyCharOrder"]);
const LISTING_HANDLERS = Object.freeze([BUY_HANDLER, SELL_HANDLER]);
const REFUSAL_ERROR = "CustomInfo";
const UNREADABLE_SELL_INFO = "The sell order could not be read, so the sale at an empire station was refused.";
const UNCHECKED_SELL_INFO = "The sell order could not be checked, so the sale of several items was refused.";
const ORDER_METHOD = "GetOrders";
const SUMMARY_METHODS = Object.freeze({
  GetStationAsks: Object.freeze({ scope: "station", param: "station_id" }),
  GetSystemAsks: Object.freeze({ scope: "system", param: "solar_system_id" }),
  GetRegionBest: Object.freeze({ scope: "region", param: "region_id" }),
});
const PLAYER_SCOPE = Object.freeze({ player: true });

const als = new AsyncLocalStorage();

function messageOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function rowsOf(value) {
  return Array.isArray(value) ? value : [];
}

function loadEmpireMarketSeams(requireGame) {
  try {
    const loaded = {};
    for (const [key, relPath] of Object.entries(MODULES)) {
      const result = typeof requireGame === "function" ? requireGame(relPath) : null;
      if (!result || result.ok !== true || !result.exports) {
        return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${relPath}: ${(result && result.reason) || "not_loaded"}` };
      }
      loaded[key] = result.exports;
    }
    const checks = [
      [typeof loaded.daemon[DAEMON_CLASS] === "function", `${MODULES.daemon}.${DAEMON_CLASS}`],
      [typeof loaded.proxy === "function", MODULES.proxy],
      [typeof loaded.faction.getFactionIDForCorporation === "function", `${MODULES.faction}.getFactionIDForCorporation`],
      [typeof loaded.world.getSolarSystems === "function", `${MODULES.world}.getSolarSystems`],
      [typeof loaded.world.getStationsForSystem === "function", `${MODULES.world}.getStationsForSystem`],
      [typeof loaded.types.resolveItemByTypeID === "function", `${MODULES.types}.resolveItemByTypeID`],
      [typeof loaded.items.findItemById === "function", `${MODULES.items}.findItemById`],
      [typeof loaded.errors.throwWrappedUserError === "function", `${MODULES.errors}.throwWrappedUserError`],
    ];
    const missing = checks.find(([present]) => !present);
    if (missing) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: missing[1] };
    return {
      ok: true,
      seams: Object.freeze({
        MarketDaemonClient: loaded.daemon[DAEMON_CLASS],
        MarketProxyService: loaded.proxy,
        factionState: loaded.faction,
        worldData: loaded.world,
        itemTypeRegistry: loaded.types,
        itemStore: loaded.items,
        machoErrors: loaded.errors,
        readers: marketReaders(loaded.proxy),
      }),
    };
  } catch (err) {
    return { ok: false, reason: "INTERNAL", detail: messageOf(err) };
  }
}

function listStations(worldData) {
  const stations = [];
  for (const system of rowsOf(worldData.getSolarSystems())) {
    const systemID = system && system.solarSystemID;
    for (const station of rowsOf(worldData.getStationsForSystem(systemID))) {
      if (!station || typeof station !== "object") continue;
      stations.push({
        stationID: Number(station.stationID),
        corporationID: Number(station.corporationID || station.ownerID),
        solarSystemID: Number(station.solarSystemID || systemID),
        regionID: Number(station.regionID || (system && system.regionID)),
      });
    }
  }
  return stations;
}

function rulesOf(settings) {
  return {
    freeFactionIds: settings.empireMarketFreeFactionIds,
    allowedCategoryIds: settings.empireMarketAllowedCategoryIds,
    allowedGroupIds: settings.empireMarketAllowedGroupIds,
    exemptTypeIds: settings.empireMarketExemptTypeIds,
    restrictStructures: settings.empireMarketRestrictStructures === true,
  };
}

function buildPolicy(seams, settings) {
  return createMarketPolicy(rulesOf(settings), {
    stations: listStations(seams.worldData),
    factionOfCorporation: (corporationID) => seams.factionState.getFactionIDForCorporation(corporationID),
    typeInfo: (typeID) => seams.itemTypeRegistry.resolveItemByTypeID(typeID),
  });
}

function positiveInt(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function handlerSources(MarketProxyService) {
  const sources = {};
  for (const name of LISTING_HANDLERS) sources[name] = unwrappedSource(MarketProxyService.prototype[name]);
  return sources;
}

function typeNameOf(itemTypeRegistry, typeID) {
  try {
    const info = itemTypeRegistry.resolveItemByTypeID(typeID);
    const name = info && info.name;
    if (typeof name === "string" && name !== "") return name;
    if (name && typeof name.en === "string" && name.en !== "") return name.en;
  } catch (_ignored) {
  }
  return `Type ${typeID}`;
}

function createListingGuard(seams, deps) {
  const { policy, settings, counters, safeLog } = deps;
  const { readers } = seams;
  const elsewhere = settings.empireMarketRestrictStructures === true
    ? "a pirate station" : "a pirate station or a player structure";
  let errorLogged = false;

  function refused(typeID, stationID) {
    const verdict = checkListing(policy, { typeID, stationID });
    counters.unknownType = policy.unknownTypeCount();
    return verdict.refuse;
  }

  function sellRefusal(args) {
    const read = readSellEntries(args, readers);
    if (!read.ok) {
      counters.unreadable += 1;
      return null;
    }
    for (const entry of read.entries) {
      const item = seams.itemStore.findItemById(entry.itemID);
      const itemType = positiveInt(item && item.typeID);
      const types = itemType && itemType !== entry.typeID ? [itemType, entry.typeID] : [entry.typeID];
      const typeID = types.find((candidate) => refused(candidate, entry.stationID));
      if (!typeID) continue;
      const name = typeNameOf(seams.itemTypeRegistry, typeID);
      return { counter: "refusedSell", info: `${name} cannot be sold at empire stations. Sell it at ${elsewhere}.` };
    }
    if (read.unreadable.length === 0) return null;
    const stations = [...read.entries, ...read.unreadable].map((entry) => entry.stationID);
    if (stations.some((stationID) => stationID > 0 && policy.stationKind(stationID) === STATION_RESTRICTED)) {
      return { counter: "refusedUnreadable", info: UNREADABLE_SELL_INFO };
    }
    counters.unreadable += 1;
    return null;
  }

  function buyRefusal(args) {
    const read = readBuyOrderArgs(args, readers);
    if (!read.ok) {
      counters.unreadable += 1;
      return null;
    }
    if (read.durationDays <= 0 || !refused(read.typeID, read.stationID)) return null;
    const name = typeNameOf(seams.itemTypeRegistry, read.typeID);
    return { counter: "refusedBuy", info: `${name} cannot be ordered at empire stations. Buy it at ${elsewhere}.` };
  }

  function check(name, args) {
    try {
      return name === SELL_HANDLER ? sellRefusal(args) : buyRefusal(args);
    } catch (err) {
      counters.errors += 1;
      const unchecked = name === SELL_HANDLER && sellEntryCount(args, readers) > 1;
      if (!errorLogged) {
        errorLogged = true;
        safeLog(`empire market: listing check failed - ${messageOf(err)}; `
          + `${unchecked ? "sale of several items refused" : "order passed to EveJS"}`);
      }
      return unchecked ? { counter: "refusedUnchecked", info: UNCHECKED_SELL_INFO } : null;
    }
  }

  function refuse(refusal) {
    counters[refusal.counter] += 1;
    seams.machoErrors.throwWrappedUserError(REFUSAL_ERROR, { info: refusal.info });
    throw new Error(refusal.info);
  }

  return { check, refuse };
}

function installEmpireMarket(seams, deps) {
  const { settings, logger } = deps;
  const counters = { calls: 0, filtered: 0, rowsRemoved: 0, summaryRowsRemoved: 0, unknownType: 0, errors: 0,
    refusedSell: 0, refusedBuy: 0, refusedUnreadable: 0, refusedUnchecked: 0, unreadable: 0 };
  let errorLogged = false;
  let policy;
  try {
    policy = buildPolicy(seams, settings);
  } catch (err) {
    return { ok: false, reason: "INTERNAL", detail: `policy: ${messageOf(err)}` };
  }

  function safeLog(message) {
    try {
      logger.log(message);
    } catch (_ignored) {
    }
  }

  function applyFilter(method, params, result) {
    if (method === ORDER_METHOD) {
      const allowed = policy.isTypeAllowed(params && params.type_id);
      counters.unknownType = policy.unknownTypeCount();
      if (allowed) return result;
      const filtered = filterBook(result, policy);
      if (filtered.removed > 0) {
        counters.filtered += 1;
        counters.rowsRemoved += filtered.removed;
      }
      return filtered.result;
    }
    const summary = SUMMARY_METHODS[method];
    const filtered = filterSummary(result, policy, summary.scope, params && params[summary.param]);
    counters.unknownType = policy.unknownTypeCount();
    if (filtered.removed > 0) {
      counters.filtered += 1;
      counters.summaryRowsRemoved += filtered.removed;
    }
    return filtered.result;
  }

  async function filterPending(pending, method, params) {
    const result = await pending;
    counters.calls += 1;
    try {
      return applyFilter(method, params, result);
    } catch (err) {
      counters.errors += 1;
      if (!errorLogged) {
        errorLogged = true;
        safeLog(`empire market: filter failed - ${messageOf(err)}; result passed unchanged`);
      }
      return result;
    }
  }

  const makeCall = (previous) => function outlandsEmpireMarketCall(method, params, _options) {
    if (!als.getStore() || (method !== ORDER_METHOD && !SUMMARY_METHODS[method])) {
      return previous.apply(this, arguments);
    }
    return filterPending(previous.apply(this, arguments), method, params);
  };
  const makeHandler = (original) => function outlandsEmpireMarketScope() {
    return als.run(PLAYER_SCOPE, () => original.apply(this, arguments));
  };

  let listingsRefused = settings.empireMarketRefuseListings === true;
  if (listingsRefused) {
    const drifted = argumentDrift(handlerSources(seams.MarketProxyService), LISTING_HANDLERS);
    if (drifted.length > 0) {
      listingsRefused = false;
      safeLog(`empire market: listing refusals off - EveJS arguments changed in ${drifted.join(", ")}`);
    } else if (!seams.readers) {
      listingsRefused = false;
      safeLog("empire market: listing refusals off - EveJS market readers not exposed");
    }
  }
  const guard = listingsRefused ? createListingGuard(seams, { policy, settings, counters, safeLog }) : null;
  const makeGuarded = (name) => (original) => async function outlandsEmpireMarketTrade(args) {
    const refusal = guard.check(name, args);
    if (refusal) guard.refuse(refusal);
    return als.run(PLAYER_SCOPE, () => original.apply(this, arguments));
  };
  const wrapperFor = (name) => (guard && (name === SELL_HANDLER || name === BUY_HANDLER) ? makeGuarded(name)
    : makeHandler);

  const restores = [];
  const restore = () => {
    let all = true;
    while (restores.length > 0) all = restores.pop()() && all;
    return all;
  };
  const targets = [...SCOPED_HANDLERS.map((name) => [seams.MarketProxyService, name, wrapperFor(name)]),
    [seams.MarketDaemonClient, DAEMON_METHOD, makeCall]];
  for (const [Class, name, makeWrapper] of targets) {
    const wrapped = wrapClassMethod(Class, name, makeWrapper);
    if (!wrapped.ok) {
      restore();
      return { ok: false, reason: wrapped.reason === "already_wrapped" ? "already_wrapped" : "SEAM_UNAVAILABLE",
        detail: `${name}: ${wrapped.reason}` };
    }
    restores.push(wrapped.restore);
  }
  return {
    ok: true,
    counts: { ...policy.counts },
    listingsRefused,
    scope: Object.freeze({ run: (fn) => als.run(PLAYER_SCOPE, fn) }),
    isVisibleAt: (stationID, typeID) => !policy.isRowBlocked({ station_id: stationID, type_id: typeID }),
    counters,
    restore,
  };
}

module.exports = { MODULES, SCOPED_HANDLERS, SUMMARY_METHODS, loadEmpireMarketSeams, installEmpireMarket, typeNameOf,
  listStations };
