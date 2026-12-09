"use strict";

const CONSUMER = "guardCargo";
const SHIP_CATEGORY_ID = 6;
const MULTI_ADD = "Handle_MultiAdd";
const DIGITS = /^[0-9]{1,20}$/;

const GUARD_CARGO_MODULES = Object.freeze({
  itemStore: "services/inventory/itemStore",
  miningInventory: "services/mining/miningInventory",
});

function isObj(value) {
  return value !== null && typeof value === "object";
}

function toId(value) {
  if (typeof value === "number") return Number.isFinite(value) ? Math.trunc(value) : null;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && DIGITS.test(value)) return Number(value);
  return null;
}

function refuse(reason) {
  return { ok: false, reason };
}

function positiveUnique(values) {
  const out = [];
  for (const value of Array.isArray(values) ? values : []) {
    const id = toId(value);
    if (id !== null && id > 0 && !out.includes(id)) out.push(id);
  }
  return out;
}

function decideCargoMove(call, deps) {
  const context = call.context;
  if (!isObj(context) || context.kind !== "shipInventory") return refuse("CONTEXT");
  const target = toId(context.inventoryID);
  if (target === null || target <= 0) return refuse("NO_TARGET");
  const args = Array.isArray(call.args) ? call.args : [];
  const source = toId(args[1]) || 0;
  const blockedIds = Array.isArray(call.blockedIds) ? call.blockedIds : [];
  for (const id of blockedIds) {
    if (id !== target && !(source > 0 && id === source)) return refuse("BLOCKED_OTHER");
  }
  for (const id of blockedIds) if (deps.hasLossRecord(id) === true) return refuse("LOST");
  let dest = deps.readFlag(call.kwargs);
  if (dest === undefined) dest = context.flagID;
  if (!deps.holdFlags.has(toId(dest))) return refuse("TARGET_FLAG");
  const ids = call.name === MULTI_ADD ? positiveUnique(deps.itemIds(args[0])) : positiveUnique([args[0]]);
  if (ids.length === 0) return refuse("NO_ITEMS");
  for (const id of ids) {
    const item = deps.findItemById(id);
    if (!isObj(item)) return refuse("NO_ITEM");
    if (toId(item.categoryID) === SHIP_CATEGORY_ID) return refuse("ITEM_IS_SHIP");
    if (source <= 0 || toId(item.locationID) !== source) return refuse("SOURCE_MISMATCH");
    if (!deps.holdFlags.has(toId(item.flagID))) return refuse("SOURCE_FLAG");
  }
  return { ok: true };
}

function createCargoExemption(input) {
  const deps = input.deps;
  const counters = isObj(input.counters) ? input.counters : {};
  function bump(name) {
    counters[name] = (counters[name] || 0) + 1;
  }
  return function cargoExempt(call) {
    try {
      const service = call.service;
      if (!service || typeof service._extractKwarg !== "function"
        || typeof service._normalizeItemIdList !== "function" || typeof service._getBoundContext !== "function") {
        bump("guard.cargo.refused.CONTEXT");
        return false;
      }
      const decision = decideCargoMove({
        name: call.name, args: call.args, kwargs: call.kwargs, blockedIds: call.blockedIds,
        context: service._getBoundContext(call.session),
      }, {
        findItemById: deps.findItemById,
        hasLossRecord: deps.hasLossRecord,
        holdFlags: deps.holdFlags,
        readFlag: (kwargs) => service._extractKwarg(kwargs, "flag"),
        itemIds: (raw) => service._normalizeItemIdList(raw),
      });
      if (decision.ok === true) {
        bump("guard.cargo.allowed");
        return true;
      }
      bump(`guard.cargo.refused.${decision.reason}`);
      return false;
    } catch (_err) {
      bump("guard.cargo.error");
      return false;
    }
  };
}

function cargoExemptionFromGame(adapter, wing, config, options = {}) {
  const cfg = config || {};
  if (cfg.guardCargoMovesEnabled !== true) return { ok: false, reason: "off" };
  if (!adapter || typeof adapter.isConsumerAvailable !== "function" || adapter.isConsumerAvailable(CONSUMER) !== true) {
    return { ok: false, reason: `probe_${CONSUMER}_unavailable` };
  }
  if (!wing || typeof wing.hasLossRecord !== "function") return { ok: false, reason: "no_loss_record" };
  const game = {};
  for (const [key, rel] of Object.entries(GUARD_CARGO_MODULES)) {
    const loaded = adapter.requireGame(rel);
    if (!loaded || !loaded.ok || !isObj(loaded.exports)) {
      return { ok: false, reason: `require_failed:${rel}:${loaded && loaded.reason}` };
    }
    game[key] = loaded.exports;
  }
  const flags = game.itemStore.ITEM_FLAGS;
  const bays = game.miningInventory.MINING_SHIP_BAY_FLAGS;
  if (!isObj(flags) || !Number.isInteger(flags.CARGO_HOLD) || !Array.isArray(bays)) {
    return { ok: false, reason: "no_flag_constants" };
  }
  if (typeof game.itemStore.findItemById !== "function") return { ok: false, reason: "no_findItemById" };
  const holdFlags = new Set([flags.CARGO_HOLD, ...bays]);
  const exempt = createCargoExemption({
    deps: {
      findItemById: (id) => game.itemStore.findItemById(id),
      hasLossRecord: (id) => wing.hasLossRecord(id) === true,
      holdFlags,
    },
    counters: options.counters,
  });
  return { ok: true, exempt };
}

module.exports = { GUARD_CARGO_MODULES, decideCargoMove, createCargoExemption, cargoExemptionFromGame };
