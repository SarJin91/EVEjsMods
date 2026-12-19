"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { MODULES, loadEmpireMarketSeams, installEmpireMarket } = require("../../lib/adapter/empireMarketWrap");
const { READERS_KEY, exposeReaders, marketReaders } = require("../../lib/adapter/marketReaders");
const { SERVER_SRC, cfg } = require("../helpers");

const JITA = 60003760;
const PIRATE = 60009999;
const NO_FACTION = 60005555;
const STRUCTURE = 1035000000001;
const JITA_SYSTEM = 30000142;
const PIRATE_SYSTEM = 30001000;
const FORGE = 10000002;
const VENAL = 10000015;
const EMPTY_REGION = 10000099;

const VELDSPAR = 1230;
const HEAVY_WATER = 16272;
const SKILLBOOK = 3300;
const CANNON = 2929;
const BPO = 691;
const UNKNOWN = 999999;

const TYPES = new Map([
  [VELDSPAR, { categoryID: 25, groupID: 462, name: "Veldspar" }],
  [HEAVY_WATER, { categoryID: 4, groupID: 423, name: "Heavy Water" }],
  [SKILLBOOK, { categoryID: 16, groupID: 255, name: { en: "Gunnery" } }],
  [CANNON, { categoryID: 7, groupID: 55, name: "125mm Gatling AutoCannon I" }],
  [BPO, { categoryID: 9, groupID: 105 }],
]);
const FACTIONS = new Map([[1000035, 500001], [1000127, 500010]]);
const SYSTEMS = [{ solarSystemID: JITA_SYSTEM, regionID: FORGE }, { solarSystemID: PIRATE_SYSTEM, regionID: VENAL }];
const STATIONS = new Map([
  [JITA_SYSTEM, [{ stationID: JITA, corporationID: 1000035, solarSystemID: JITA_SYSTEM, regionID: FORGE },
    { stationID: NO_FACTION, corporationID: 1000999, solarSystemID: JITA_SYSTEM, regionID: FORGE }]],
  [PIRATE_SYSTEM, [{ stationID: PIRATE, corporationID: 1000127, solarSystemID: PIRATE_SYSTEM, regionID: VENAL }]],
]);

function rules(overrides = {}) {
  const settings = cfg();
  return {
    freeFactionIds: settings.empireMarketFreeFactionIds,
    allowedCategoryIds: settings.empireMarketAllowedCategoryIds,
    allowedGroupIds: settings.empireMarketAllowedGroupIds,
    exemptTypeIds: settings.empireMarketExemptTypeIds,
    restrictStructures: false,
    ...overrides,
  };
}

function world() {
  return {
    stations: [...STATIONS.values()].flat(),
    factionOfCorporation: (corpID) => FACTIONS.get(corpID) || null,
    typeInfo: (typeID) => TYPES.get(typeID) || null,
  };
}

function row(orderID, typeID, stationID, bid, source) {
  return { order_id: String(orderID), price: 10, vol_remaining: 5, type_id: typeID, bid, station_id: stationID,
    region_id: stationID === PIRATE ? VENAL : FORGE, source };
}

function bookOf(typeID) {
  return {
    sells: [row(1, typeID, JITA, false, "seed"), row(2, typeID, JITA, false, "player"),
      row(3, typeID, PIRATE, false, "seed"), row(4, typeID, STRUCTURE, false, "player")],
    buys: [row(5, typeID, JITA, true, "player"), row(6, typeID, PIRATE, true, "player")],
  };
}

function summaryRows() {
  return [{ type_id: VELDSPAR, best_ask_price: 10, best_ask_station_id: JITA },
    { type_id: CANNON, best_ask_price: 99, best_ask_station_id: JITA }];
}

const PROXY_SOURCE = path.join(SERVER_SRC, "services", "market", "marketProxyService.js");
const VENDOR_FUNCTIONS = Object.freeze(["normalizeNumericValue", "normalizeInteger", "normalizePositiveInteger",
  "unwrapMarshalValue", "isMarshalKeyValObjectName", "marshalListToPlainArray", "marshalObjectToPlainObject"]);

let vendorCodec = null;

function vendorFunction(source, name) {
  const start = source.indexOf(`\nfunction ${name}(`);
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf("\n}\n", start) + 2);
}

function vendorReaders() {
  if (vendorCodec) return vendorCodec;
  const { normalizeBigInt } = require(path.join(SERVER_SRC, "services", "_shared", "serviceHelpers.js"));
  const source = fs.readFileSync(PROXY_SOURCE, "utf8").replace(/\r\n/g, "\n");
  const exposed = exposeReaders(source);
  assert.ok(exposed, "market readers exposed on the real source");
  const body = VENDOR_FUNCTIONS.map((name) => vendorFunction(source, name)).join("\n");
  const compiled = { exports: function MarketProxyService() {} };
  new Function("module", "normalizeBigInt", `"use strict";${body}${exposed.slice(source.length)}`)(compiled,
    normalizeBigInt);
  vendorCodec = marketReaders(compiled.exports);
  assert.ok(vendorCodec, "market readers compiled");
  return vendorCodec;
}

function soldFields(readers, entry) {
  return { itemID: readers.normalizePositiveInteger(entry && entry.itemID, 0),
    typeID: readers.normalizePositiveInteger(entry && entry.typeID, 0),
    stationID: readers.normalizePositiveInteger(entry && entry.stationID, 0) };
}

function wireDict(fields) {
  return { type: "dict", entries: Object.entries(fields) };
}

function wireList(items) {
  return { type: "list", items };
}

function keyValEntry(fields) {
  return { type: "object", name: { type: "token", value: "util.KeyVal" },
    args: { type: "dict", entries: Object.entries(fields).map(([key, value]) => [Buffer.from(key), value]) } };
}

function dbRowEntry(fields) {
  return { type: "objectex1", header: [{ type: "token", value: "blue.DBRowDescriptor" }, wireList([]), wireDict(fields)] };
}

function decoyEntry(shown, hidden, listItem = false) {
  const pairs = [...Object.entries(shown), ["value", wireDict(hidden)]];
  if (!listItem) return { type: "objectex1", header: ["market.SellItem", [], { type: "dict", entries: pairs }] };
  const fields = wireDict({ type: "dict", entries: wireList(pairs.map((pair) => wireList(pair))) });
  return wireDict({ type: "objectex1", header: wireList(["market.SellItem", wireList([]), fields]) });
}

function fakeVendor(book = bookOf, items = new Map(), options = {}) {
  const readers = vendorReaders();
  const { marshalListToPlainArray, marshalObjectToPlainObject, normalizeInteger, normalizePositiveInteger } = readers;
  const daemonCalls = [];
  const trades = [];
  class MarketDaemonClient {
    async call(method, params) {
      daemonCalls.push(method);
      if (method === "GetOrders") return book(params.type_id);
      return summaryRows();
    }
  }
  const daemon = new MarketDaemonClient();
  class MarketProxyService {
    async Handle_GetOrders(args) {
      return daemon.call("GetOrders", { region_id: FORGE, type_id: args[0] });
    }

    async Handle_GetStationAsks(args, session) {
      return daemon.call("GetStationAsks", { station_id: session.stationid });
    }

    async Handle_GetSystemAsks(args, session) {
      return daemon.call("GetSystemAsks", { solar_system_id: session.solarsystemid2 });
    }

    async Handle_GetRegionBest(args, session) {
      return daemon.call("GetRegionBest", { region_id: session.regionid });
    }

    async Handle_PlaceBuyOrder(args, session) {
      const stationID = normalizePositiveInteger(args && args[0], 0);
      const typeID = normalizePositiveInteger(args && args[1], 0);
      const durationDays = normalizeInteger(args && args[6], 0);
      await Promise.resolve();
      trades.push({ name: "PlaceBuyOrder", args, stationID, durationDays,
        book: await daemon.call("GetOrders", { region_id: FORGE, type_id: typeID }) });
      return null;
    }

    async Handle_BuyMultipleItems(args, session) {
      const books = [];
      for (const entry of marshalListToPlainArray(args && args[1])) {
        books.push(await daemon.call("GetOrders", { region_id: FORGE,
          type_id: marshalObjectToPlainObject(entry).typeID }));
      }
      trades.push({ name: "BuyMultipleItems", args, books });
      return [];
    }

    async Handle_PlaceMultiSellOrder(args, session) {
      const itemList = marshalListToPlainArray(args && args[0]);
      const books = [];
      const sold = [];
      for (const rawEntry of itemList) {
        const entry = marshalObjectToPlainObject(rawEntry);
        sold.push(soldFields(readers, entry));
        books.push(await daemon.call("GetOrders", { region_id: FORGE, type_id: entry.typeID }));
      }
      trades.push({ name: "PlaceMultiSellOrder", args, books, sold });
      return books.length > 0;
    }

    async Handle_PlacePlexSellOrder(args, session) {
      const entry = marshalObjectToPlainObject(args && args[0]);
      trades.push({ name: "PlacePlexSellOrder", args, entry, sold: [soldFields(readers, entry)] });
      return true;
    }

    async Handle_ModifyCharOrder(args, session) {
      await Promise.resolve();
      trades.push({ name: "ModifyCharOrder", args,
        book: await daemon.call("GetOrders", { region_id: FORGE, type_id: CANNON }) });
      return null;
    }
  }
  class UserError extends Error {
    constructor(name, values) {
      super(`${name}: ${values && values.info}`);
      this.userError = name;
      this.values = values;
    }
  }
  if (options.readers !== false) Object.defineProperty(MarketProxyService, READERS_KEY, { value: readers });
  const exportsOf = {
    [MODULES.daemon]: { MarketDaemonClient, marketDaemonClient: daemon },
    [MODULES.proxy]: MarketProxyService,
    [MODULES.faction]: { getFactionIDForCorporation: (corpID) => FACTIONS.get(corpID) || null },
    [MODULES.world]: { getSolarSystems: () => SYSTEMS, getStationsForSystem: (id) => STATIONS.get(id) || [] },
    [MODULES.types]: { resolveItemByTypeID: (typeID) => TYPES.get(typeID) || null },
    [MODULES.items]: { findItemById: (itemID) => items.get(Number(itemID)) || null },
    [MODULES.errors]: { throwWrappedUserError: (name, values) => { throw new UserError(name, values); } },
  };
  const requireGame = (rel) => (exportsOf[rel] ? { ok: true, exports: exportsOf[rel] } : { ok: false, reason: "file_not_found" });
  const originals = { call: MarketDaemonClient.prototype.call, orders: MarketProxyService.prototype.Handle_GetOrders };
  return { MarketDaemonClient, MarketProxyService, daemon, proxy: new MarketProxyService(), requireGame, originals,
    daemonCalls, trades };
}

function capture() {
  const lines = [];
  return { lines, logger: { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} } };
}

function install(vendor, settings = {}, logger = capture().logger) {
  const loaded = loadEmpireMarketSeams(vendor.requireGame);
  assert.equal(loaded.ok, true);
  const installed = installEmpireMarket(loaded.seams, { settings: cfg(settings), logger });
  assert.equal(installed.ok, true, installed.detail);
  return installed;
}

const ids = (rows) => rows.map((entry) => Number(entry.order_id));

module.exports = {
  JITA, PIRATE, NO_FACTION, STRUCTURE, JITA_SYSTEM, PIRATE_SYSTEM, FORGE, VENAL, EMPTY_REGION,
  VELDSPAR, HEAVY_WATER, SKILLBOOK, CANNON, BPO, UNKNOWN, TYPES,
  rules, world, row, bookOf, summaryRows, vendorReaders, wireDict, wireList, keyValEntry, dbRowEntry, decoyEntry,
  fakeVendor, capture, install, ids,
};
