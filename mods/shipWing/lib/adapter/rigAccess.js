"use strict";

const RIG_FLAGS = Object.freeze([92, 93, 94, 95, 96, 97, 98, 99]);
const RIG_CONSUMER = "wingRigs";
const ITEM_STORE_MODULE = "services/inventory/itemStore";

function toInt(value, fallback) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) ? n : fallback;
}

function isObj(value) {
  return value !== null && typeof value === "object";
}

function typeIdsOf(input) {
  const raw = isObj(input) && Array.isArray(input.typeIds) ? input.typeIds : [];
  const ids = [...new Set(raw.map((id) => toInt(id, 0)).filter((id) => id > 0))];
  return ids.length > 0 ? Object.freeze(ids) : null;
}

/** input.typeIds = the only rig types the caller needs; the item store then returns just those rows. */
function createRigAccess(input) {
  const deps = isObj(input) && isObj(input.deps) ? input.deps : {};
  const typeIds = typeIdsOf(input);
  const rigFlags = new Set(RIG_FLAGS);

  const failed = (reason) => ({ ok: false, reason, typeIds: [] });

  function readFittedRigs(hostShipId) {
    const hostId = toInt(hostShipId, 0);
    if (!(hostId > 0)) return { ok: true, reason: null, typeIds: [] };
    if (typeof deps.listContainerItems !== "function") return failed("no_listContainerItems");
    let list;
    try {
      list = typeIds === null ? deps.listContainerItems(null, hostId)
        : deps.listContainerItems(null, hostId, null, typeIds);
    } catch (err) {
      return failed(`list_failed:${(err && err.message) || err}`);
    }
    if (!Array.isArray(list)) return failed("not_array");
    const fitted = list
      .filter((item) => isObj(item) && rigFlags.has(toInt(item.flagID, -1)) && toInt(item.typeID, 0) > 0)
      .sort((a, b) => toInt(a.flagID, 0) - toInt(b.flagID, 0))
      .map((item) => toInt(item.typeID, 0));
    return { ok: true, reason: null, typeIds: fitted };
  }

  function fittedRigTypeIds(hostShipId) {
    return readFittedRigs(hostShipId).typeIds;
  }

  return Object.freeze({ fittedRigTypeIds, readFittedRigs });
}

const EMPTY_ACCESS = createRigAccess({ deps: {} });

function createRigAccessFromGame(gameAdapter, input) {
  const off = (reason) => ({ ok: false, reason, access: EMPTY_ACCESS });
  if (!isObj(gameAdapter) || typeof gameAdapter.requireGame !== "function") return off("no_adapter");
  if (typeof gameAdapter.isConsumerAvailable !== "function"
    || gameAdapter.isConsumerAvailable(RIG_CONSUMER) !== true) {
    return off(`probe_${RIG_CONSUMER}_unavailable`);
  }
  let loaded;
  try {
    loaded = gameAdapter.requireGame(ITEM_STORE_MODULE);
  } catch (err) {
    return off(`require_failed:${ITEM_STORE_MODULE}:${(err && err.message) || err}`);
  }
  if (!loaded || loaded.ok !== true || !isObj(loaded.exports)) {
    return off(`require_failed:${ITEM_STORE_MODULE}:${loaded && loaded.reason}`);
  }
  const itemStore = loaded.exports;
  if (typeof itemStore.listContainerItems !== "function") return off("no_listContainerItems");
  const deps = { listContainerItems: (...args) => itemStore.listContainerItems(...args) };
  const typeIds = isObj(input) && Array.isArray(input.typeIds) ? input.typeIds : null;
  return { ok: true, reason: null, access: createRigAccess({ deps, typeIds }) };
}

module.exports = { RIG_FLAGS, RIG_CONSUMER, ITEM_STORE_MODULE, createRigAccess, createRigAccessFromGame };
