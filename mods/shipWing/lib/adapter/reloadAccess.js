"use strict";

const { twinModule } = require("./twinDogma");
const { RELOAD_RECEIPT_PREFIX, RETURN_RECEIPT_PREFIX } = require("../core/combatTask");

const REQUIRED_MODULES = Object.freeze({
  itemStore: "services/inventory/itemStore",
  liveFittingState: "services/fitting/liveFittingState",
});
const RELOAD_MODULES = Object.freeze({ moduleAttributes: "space/runtime/moduleAttributes" });
const RELOAD_COUNTER_NAMES = Object.freeze(["combat.reload.scan", "combat.reload.scan.error",
  "combat.reload.time.fallback", "combat.reload.capacity.fallback", "combat.ammo.return.cargo"]);
const LOCATION_KINDS = Object.freeze(["copy", "host"]);

function toInt(value, fallback = 0) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) ? n : fallback;
}

function isObj(value) {
  return value !== null && typeof value === "object";
}

function stackQuantity(item) {
  const q = toInt(item.quantity, NaN);
  return Number.isFinite(q) ? q : toInt(item.stacksize, 0);
}

function writeResult(out) {
  if (out && out.success === true) {
    const changes = out.data && Array.isArray(out.data.changes) ? out.data.changes : [];
    return { ok: true, duplicate: out.duplicate === true, changes };
  }
  return { ok: false, reason: String((out && out.errorMsg) || "WRITE_FAILED"), ambiguous: Boolean(out)
    && out.ambiguous === true };
}

function createReloadAccess(input) {
  const deps = input.deps;
  const config = input.config || {};
  const counters = Object.fromEntries(RELOAD_COUNTER_NAMES.map((name) => [name, 0]));

  function count(name) {
    if (Object.prototype.hasOwnProperty.call(counters, name)) counters[name] += 1;
  }

  function cargoHold() {
    return toInt(deps.CARGO_HOLD, 0);
  }

  function reloadTimeMs(twin, weapon) {
    let ms = NaN;
    try {
      const module = twinModule(twin, weapon && weapon.moduleId, weapon && weapon.flagId);
      const resolve = deps.resolveEffectiveModuleReloadTimeMs;
      if (module && typeof resolve === "function") ms = Number(resolve(module, twin));
    } catch (_err) {
      ms = NaN;
    }
    if (!Number.isFinite(ms) || ms <= 0) {
      count("combat.reload.time.fallback");
      ms = Number(config.combatReloadFallbackMs);
    }
    return Math.max(1, Math.round(Number.isFinite(ms) ? ms : 0));
  }

  function magazineSize(twin, weapon) {
    let size = NaN;
    try {
      const module = twinModule(twin, weapon && weapon.moduleId, weapon && weapon.flagId);
      if (module) size = Number(deps.getModuleChargeCapacity(toInt(module.typeID, 0), toInt(weapon.chargeTypeId, 0)));
    } catch (_err) {
      size = NaN;
    }
    if (!Number.isSafeInteger(size) || size <= 0) {
      count("combat.reload.capacity.fallback");
      return 0;
    }
    return size;
  }

  function validLocations(locations) {
    return Array.isArray(locations) && locations.length > 0 && locations.every((l) => isObj(l)
      && LOCATION_KINDS.includes(l.kind) && toInt(l.locationId, 0) > 0);
  }

  function findCharges(q) {
    count("combat.reload.scan");
    const owner = toInt(q && q.ownerCharacterId, 0);
    const typeId = toInt(q && q.typeId, 0);
    if (owner <= 0 || typeId <= 0 || !validLocations(q.locations) || cargoHold() <= 0) {
      return { ok: false, reason: "INVALID" };
    }
    try {
      const stacks = [];
      for (const location of q.locations) {
        const items = deps.listContainerItems(owner, toInt(location.locationId, 0), cargoHold(), [typeId]);
        const found = (Array.isArray(items) ? items : [])
          .filter((item) => isObj(item) && toInt(item.ownerID, 0) === owner && toInt(item.typeID, 0) === typeId
            && toInt(item.singleton, 0) !== 1 && toInt(item.itemID, 0) > 0 && stackQuantity(item) > 0)
          .map((item) => ({ itemId: toInt(item.itemID, 0), kind: location.kind, quantity: stackQuantity(item) }))
          .sort((a, b) => a.itemId - b.itemId);
        stacks.push(...found);
      }
      return { ok: true, stacks };
    } catch (_err) {
      count("combat.reload.scan.error");
      return { ok: false, reason: "ERROR" };
    }
  }

  function takeCharges(stackItemId, quantity, options) {
    const receiptKey = options && options.receiptKey;
    if (typeof receiptKey !== "string" || !receiptKey.startsWith(RELOAD_RECEIPT_PREFIX)) {
      return { ok: false, reason: "INVALID", ambiguous: false };
    }
    try {
      return writeResult(deps.consumeInventoryItemQuantityIdempotent(toInt(stackItemId, 0), toInt(quantity, 0), {
        receiptKey, fingerprint: options.fingerprint,
      }));
    } catch (_err) {
      return { ok: false, reason: "ERROR", ambiguous: true };
    }
  }

  function returnTarget(realChargeItemId, options) {
    const owner = toInt(options && options.ownerCharacterId, 0);
    const shipItemId = toInt(options && options.shipItemId, 0);
    if (owner <= 0 || shipItemId <= 0) return { ok: false, reason: "INVALID" };
    if (options.cargoOnly !== true) {
      let real;
      try {
        real = deps.findItemById(toInt(realChargeItemId, 0));
      } catch (_err) {
        return { ok: false, reason: "ERROR" };
      }
      if (isObj(real) && toInt(real.ownerID, 0) === owner && toInt(real.locationID, 0) === shipItemId
        && toInt(real.typeID, 0) > 0) {
        return { ok: true, locationId: shipItemId, flagId: toInt(real.flagID, 0), typeId: toInt(real.typeID, 0) };
      }
    }
    const fallbackTypeId = toInt(options.fallbackTypeId, 0);
    if (fallbackTypeId <= 0 || cargoHold() <= 0) return { ok: false, reason: "INVALID" };
    count("combat.ammo.return.cargo");
    return { ok: true, locationId: shipItemId, flagId: cargoHold(), typeId: fallbackTypeId };
  }

  function returnCharges(target, quantity, options) {
    const receiptKey = options && options.receiptKey;
    const owner = toInt(options && options.ownerCharacterId, 0);
    if (typeof receiptKey !== "string" || !receiptKey.startsWith(RETURN_RECEIPT_PREFIX) || owner <= 0
      || !isObj(target) || toInt(target.locationId, 0) <= 0 || toInt(target.typeId, 0) <= 0) {
      return { ok: false, reason: "INVALID", ambiguous: false };
    }
    try {
      return writeResult(deps.grantItemsToOwnerLocationIdempotent(owner, toInt(target.locationId, 0),
        toInt(target.flagId, 0), [{ itemType: toInt(target.typeId, 0), quantity: toInt(quantity, 0) }],
        { receiptKey }));
    } catch (_err) {
      return { ok: false, reason: "ERROR", ambiguous: true };
    }
  }

  function stats() {
    return { counters: { ...counters } };
  }

  return Object.freeze({ reloadTimeMs, magazineSize, findCharges, takeCharges, returnTarget, returnCharges, stats });
}

function depsFromGame(g) {
  const late = (mod, name) => (...args) => g[mod][name](...args);
  return {
    get resolveEffectiveModuleReloadTimeMs() {
      return isObj(g.moduleAttributes) && typeof g.moduleAttributes.resolveEffectiveModuleReloadTimeMs === "function"
        ? late("moduleAttributes", "resolveEffectiveModuleReloadTimeMs") : undefined;
    },
    get CARGO_HOLD() {
      return g.itemStore.ITEM_FLAGS.CARGO_HOLD;
    },
    getModuleChargeCapacity: late("liveFittingState", "getModuleChargeCapacity"),
    listContainerItems: late("itemStore", "listContainerItems"),
    findItemById: late("itemStore", "findItemById"),
    consumeInventoryItemQuantityIdempotent: late("itemStore", "consumeInventoryItemQuantityIdempotent"),
    grantItemsToOwnerLocationIdempotent: late("itemStore", "grantItemsToOwnerLocationIdempotent"),
  };
}

function createReloadAccessFromGame(gameAdapter, input) {
  if (!gameAdapter || typeof gameAdapter.isConsumerAvailable !== "function"
    || gameAdapter.isConsumerAvailable("combatReload") !== true) {
    return { ok: false, reason: "probe_combatReload_unavailable" };
  }
  const game = {};
  for (const [key, rel] of Object.entries(REQUIRED_MODULES)) {
    const loaded = gameAdapter.requireGame(rel);
    if (!loaded || !loaded.ok || !isObj(loaded.exports)) {
      return { ok: false, reason: `require_failed:${rel}:${loaded && loaded.reason}` };
    }
    game[key] = loaded.exports;
  }
  const flags = game.itemStore.ITEM_FLAGS;
  if (!isObj(flags) || !Number.isInteger(flags.CARGO_HOLD)) return { ok: false, reason: "no_flag_constants" };
  for (const [key, rel] of Object.entries(RELOAD_MODULES)) {
    const loaded = gameAdapter.requireGame(rel);
    if (loaded && loaded.ok && isObj(loaded.exports)) game[key] = loaded.exports;
  }
  return { ok: true, access: createReloadAccess({ deps: depsFromGame(game), config: input && input.config }) };
}

module.exports = {
  RELOAD_MODULES, RELOAD_COUNTER_NAMES, RELOAD_RECEIPT_PREFIX, RETURN_RECEIPT_PREFIX, createReloadAccess,
  createReloadAccessFromGame,
};
