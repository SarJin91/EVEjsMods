"use strict";

const { wrapClassMethod, unwrappedSource } = require("./methodWrap");
const { readSellEntries, readSingleSellEntry, sellEntryCount, argumentDrift } = require("./marketArgs");
const { marketReaders } = require("./marketReaders");
const { typeNameOf } = require("./empireMarketWrap");

const MODULES = Object.freeze({
  proxy: "services/market/marketProxyService",
  types: "services/inventory/itemTypeRegistry",
  items: "services/inventory/itemStore",
  errors: "common/machoErrors",
});
const MULTI_SELL = "Handle_PlaceMultiSellOrder";
const PLEX_SELL = "Handle_PlacePlexSellOrder";
const SELL_HANDLERS = Object.freeze([MULTI_SELL, PLEX_SELL]);
const MARKER = Symbol.for("outlands.sellTypeGuard");
const REFUSAL_ERROR = "CustomInfo";
const UNCHECKED_INFO = "The sell order could not be checked, so the sale of several items was refused.";

function messageOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function loadSellTypeSeams(requireGame) {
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
      [typeof loaded.proxy === "function", MODULES.proxy],
      [marketReaders(loaded.proxy) !== null, `${MODULES.proxy}: market readers not exposed`],
      [typeof loaded.types.resolveItemByTypeID === "function", `${MODULES.types}.resolveItemByTypeID`],
      [typeof loaded.items.findItemById === "function", `${MODULES.items}.findItemById`],
      [typeof loaded.errors.throwWrappedUserError === "function", `${MODULES.errors}.throwWrappedUserError`],
    ];
    const missing = checks.find(([present]) => !present);
    if (missing) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: missing[1] };
    return {
      ok: true,
      seams: Object.freeze({
        MarketProxyService: loaded.proxy,
        readers: marketReaders(loaded.proxy),
        itemTypeRegistry: loaded.types,
        itemStore: loaded.items,
        machoErrors: loaded.errors,
      }),
    };
  } catch (err) {
    return { ok: false, reason: "INTERNAL", detail: messageOf(err) };
  }
}

function positiveInt(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function installSellTypeGuard(seams, deps) {
  const { logger } = deps;
  const counters = { checked: 0, refused: 0, refusedUnchecked: 0, errors: 0 };
  const { readers } = seams;
  let refusalLogged = false;
  let errorLogged = false;

  function safeLog(message) {
    try {
      logger.log(message);
    } catch (_ignored) {
    }
  }

  const sources = {};
  for (const name of SELL_HANDLERS) sources[name] = unwrappedSource(seams.MarketProxyService.prototype[name]);
  const drifted = argumentDrift(sources, SELL_HANDLERS);
  if (drifted.length > 0) return { ok: false, reason: "SEAM_DRIFT", detail: drifted.join(", ") };

  function mismatch(name, args) {
    const read = name === MULTI_SELL ? readSellEntries(args, readers) : readSingleSellEntry(args, readers);
    if (!read.ok) return null;
    for (const entry of [...read.entries, ...read.unreadable]) {
      if (!entry.itemID || !entry.typeID) continue;
      const item = seams.itemStore.findItemById(entry.itemID);
      const itemType = positiveInt(item && item.typeID);
      if (itemType && itemType !== entry.typeID) return { itemID: entry.itemID, itemType, entryType: entry.typeID };
    }
    return null;
  }

  function check(name, args) {
    counters.checked += 1;
    try {
      return mismatch(name, args);
    } catch (err) {
      counters.errors += 1;
      const unchecked = name === MULTI_SELL && sellEntryCount(args, readers) > 1;
      if (!errorLogged) {
        errorLogged = true;
        safeLog(`sell type guard: check failed - ${messageOf(err)}; `
          + `${unchecked ? "sale of several items refused" : "sale passed to EveJS"}`);
      }
      return unchecked ? { unchecked: true } : null;
    }
  }

  function refuseUnchecked() {
    counters.refusedUnchecked += 1;
    seams.machoErrors.throwWrappedUserError(REFUSAL_ERROR, { info: UNCHECKED_INFO });
    throw new Error(UNCHECKED_INFO);
  }

  function refuse(found) {
    if (found.unchecked) refuseUnchecked();
    counters.refused += 1;
    const itemName = typeNameOf(seams.itemTypeRegistry, found.itemType);
    const entryName = typeNameOf(seams.itemTypeRegistry, found.entryType);
    if (!refusalLogged) {
      refusalLogged = true;
      safeLog(`sell type guard: refused item ${found.itemID} of type ${found.itemType} sold as type `
        + `${found.entryType}; further refusals are only counted`);
    }
    const info = `The sell order names ${entryName}, but the item is ${itemName}. The sale was refused.`;
    seams.machoErrors.throwWrappedUserError(REFUSAL_ERROR, { info });
    throw new Error(info);
  }

  const makeGuard = (name) => (original) => async function outlandsSellTypeGuard(args) {
    const found = check(name, args);
    if (found) refuse(found);
    return original.apply(this, arguments);
  };

  const restores = [];
  const restore = () => {
    let all = true;
    while (restores.length > 0) all = restores.pop()() && all;
    return all;
  };
  for (const name of SELL_HANDLERS) {
    const wrapped = wrapClassMethod(seams.MarketProxyService, name, makeGuard(name), MARKER);
    if (!wrapped.ok) {
      restore();
      return { ok: false, reason: wrapped.reason === "already_wrapped" ? "already_wrapped" : "SEAM_UNAVAILABLE",
        detail: `${name}: ${wrapped.reason}` };
    }
    restores.push(wrapped.restore);
  }
  return { ok: true, counters, restore };
}

module.exports = { MODULES, SELL_HANDLERS, loadSellTypeSeams, installSellTypeGuard };
