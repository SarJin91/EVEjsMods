"use strict";

const { twinModule, twinCharge, crystalBurnedOut } = require("./twinDogma");
const { twinWeaponSnapshot } = require("./weapons/snapshot");
const { planLaunch } = require("../core/droneTask");
const { zeroDps, shotDps, sumDps } = require("../core/dpsMath");

const DPS_MODULES = Object.freeze({
  weaponSnapshot: "space/runtime/weaponSnapshot",
  entityDogmaView: "space/runtime/entityDogmaView",
  wormholeEnvironmentRuntime: "services/exploration/wormholes/wormholeEnvironmentRuntime",
  crystalDurability: "services/dogma/crystalDurability",
  droneRuntime: "services/drone/droneRuntime",
  liveFittingState: "services/fitting/liveFittingState",
  skillState: "services/skills/skillState",
  expertSystemState: "services/skills/expertSystems/expertSystemState",
  characterState: "services/character/characterState",
  itemStore: "services/inventory/itemStore",
});
const COUNTED_KINDS = Object.freeze(["turret", "missile", "vorton", "precursor"]);
const DPS_ACCESS_COUNTER_NAMES = Object.freeze(["dps.cache.error"]);
// No stored item sits in this location, so hidden modifiers resolve as they do for a runtime twin.
const UNSTORED_SHIP_ID = Number.MAX_SAFE_INTEGER;

function toInt(value, fallback = 0) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) ? n : fallback;
}

function toNum(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function isObj(value) {
  return value !== null && typeof value === "object";
}

function stackOf(item) {
  if (toInt(item && item.singleton, 0) === 1) return 1;
  return Math.max(1, toInt(item && (item.stacksize ?? item.quantity), 1));
}

function byFlag(a, b) {
  return toInt(a && a.flagID, 0) - toInt(b && b.flagID, 0) || toInt(a && a.itemID, 0) - toInt(b && b.itemID, 0);
}

function createDpsAccess(input) {
  const deps = input.deps;
  const combat = input.combat;
  const drones = input.drones;
  const config = input.config || {};
  const counters = Object.fromEntries(DPS_ACCESS_COUNTER_NAMES.map((name) => [name, 0]));

  function count(name) {
    if (Object.prototype.hasOwnProperty.call(counters, name)) counters[name] += 1;
  }

  function stubOf(ownerCharId, shipItemId, systemId) {
    const owner = toInt(ownerCharId, 0);
    const ship = toInt(shipItemId, 0);
    const shipItem = ship > 0 ? deps.findItemById(ship) : null;
    if (!isObj(shipItem)) return { ok: false, reason: "SHIP_NOT_FOUND" };
    const fit = deps.readFit(ship);
    if (!Array.isArray(fit)) return { ok: false, reason: "NO_FIT" };
    const ordered = fit.filter((item) => isObj(item) && toInt(item.itemID, 0) > 0).sort(byFlag);
    const fittedItems = ordered.filter((item) => deps.isCharge(item) !== true);
    const moduleBySlot = new Map();
    for (const item of fittedItems) {
      const flag = toInt(item.flagID, 0);
      if (!moduleBySlot.has(flag)) moduleBySlot.set(flag, toInt(item.itemID, 0));
    }
    const nativeCargoItems = ordered.filter((item) => deps.isCharge(item) === true
      && moduleBySlot.has(toInt(item.flagID, 0)))
      .map((item) => ({ ...item, moduleID: moduleBySlot.get(toInt(item.flagID, 0)) }));
    const skillMap = deps.getCachedCharacterSkillMap(owner);
    const stub = {
      kind: "ship",
      itemID: ship,
      typeID: toInt(shipItem.typeID, 0),
      groupID: shipItem.groupID,
      categoryID: shipItem.categoryID,
      itemName: String(shipItem.itemName || shipItem.name || ""),
      ownerID: owner,
      pilotCharacterID: owner,
      characterID: 0,
      systemID: toInt(systemId, 0),
      fittedItems,
      nativeCargoItems,
      skillMap: new Map(skillMap instanceof Map ? skillMap : []),
      conditionState: isObj(shipItem.conditionState) ? { ...shipItem.conditionState } : {},
    };
    return { ok: true, stub };
  }

  function snapshotExtra(stub) {
    const shipItem = deps.buildRuntimeShipItemFromEntity(stub);
    const hiddenModifierItems = isObj(shipItem)
      ? deps.listHiddenModifierItems(stub.ownerID, UNSTORED_SHIP_ID, { ...shipItem, itemID: UNSTORED_SHIP_ID })
      : [];
    return { hiddenModifierItems: Array.isArray(hiddenModifierItems) ? hiddenModifierItems : [],
      directModuleModifierEntries: [], directChargeModifierEntries: [] };
  }

  function weaponDps(ownerCharId, shipItemId, systemId) {
    try {
      const built = stubOf(ownerCharId, shipItemId, systemId);
      if (!built.ok) return built;
      const stub = built.stub;
      const extra = snapshotExtra(stub);
      const weapons = [];
      let skipped = 0;
      for (const weapon of combat.listWeapons(stub)) {
        if (!COUNTED_KINDS.includes(weapon.kind)) {
          skipped += 1;
          continue;
        }
        const module = twinModule(stub, weapon.moduleId, weapon.flagId);
        const charge = twinCharge(stub, module);
        const snapshot = module && (charge || weapon.needsAmmo !== true)
          ? twinWeaponSnapshot(deps, stub, module, charge, extra) : null;
        const noAmmo = !snapshot || crystalBurnedOut(charge, snapshot, deps);
        weapons.push({ moduleId: weapon.moduleId, typeId: toInt(module && module.typeID, 0), family: weapon.family,
          dps: noAmmo ? zeroDps() : shotDps(snapshot), noAmmo });
      }
      return { ok: true, weapons, skipped };
    } catch (_err) {
      return { ok: false, reason: "ERROR" };
    }
  }

  function outEntries(outDroneIds, proxy) {
    const entries = [];
    for (const id of Array.isArray(outDroneIds) ? outDroneIds : []) {
      const item = deps.findItemById(toInt(id, 0));
      if (!isObj(item) || toInt(item.typeID, 0) <= 0) continue;
      if (drones.combatSnapshot(item, proxy).ok !== true) continue;
      entries.push({ itemId: toInt(item.itemID, toInt(id, 0)), typeId: toInt(item.typeID, 0), quantity: 1, left: 1,
        bandwidth: Math.max(0, toNum(deps.getDroneBandwidthLoad(item), 0)), kind: "combat" });
    }
    return entries;
  }

  function droneDps(ownerCharId, shipItemId, outDroneIds, systemId) {
    try {
      const owner = toInt(ownerCharId, 0);
      const ship = toInt(shipItemId, 0);
      const limit = drones.limits(owner, ship);
      if (!limit || limit.ok !== true) return { ok: false, reason: (limit && limit.reason) || "ERROR" };
      const bay = drones.bayDrones(owner, ship);
      if (!bay || bay.ok !== true) return { ok: false, reason: (bay && bay.reason) || "ERROR" };
      const proxy = drones.makeProxy({ shipItemId: ship, ownerCharId: owner, systemId: toInt(systemId, 0) });
      const entries = [...bay.drones.filter((d) => d.kind === "combat").map((d) => ({ ...d, left: d.quantity })),
        ...outEntries(outDroneIds, proxy)];
      const max = Math.max(0, Math.min(toInt(config.droneMaxPerCopy, 0), toInt(limit.maxActive, 0)));
      const set = planLaunch(entries, max, limit.bandwidth);
      const byType = new Map();
      const list = set.map((unit) => {
        if (!byType.has(unit.typeId)) {
          const read = drones.combatSnapshot({ itemID: unit.itemId, typeID: unit.typeId }, proxy);
          byType.set(unit.typeId, read && read.ok === true ? shotDps(read.snapshot) : zeroDps());
        }
        return byType.get(unit.typeId);
      });
      return { ok: true, dps: sumDps(list), n: set.length, max };
    } catch (_err) {
      return { ok: false, reason: "ERROR" };
    }
  }

  function cacheKey(ownerCharId, shipItemId, systemId, outDroneIds) {
    try {
      const owner = toInt(ownerCharId, 0);
      const ship = toInt(shipItemId, 0);
      const shipItem = deps.findItemById(ship);
      const fit = deps.readFit(ship);
      if (!isObj(shipItem) || !Array.isArray(fit)) return null;
      const rec = deps.peekCharacterRecord(owner);
      const parts = [deps.getSkillMutationVersion(), deps.getExpertSystemMutationVersion(),
        JSON.stringify([rec && rec.implants, rec && rec.boosters]), toInt(shipItem.typeID, 0), toInt(systemId, 0)];
      for (const item of fit.filter(isObj).sort(byFlag)) {
        parts.push(deps.isCharge(item) === true ? `c${toInt(item.flagID, 0)}:${toInt(item.typeID, 0)}`
          : `${toInt(item.typeID, 0)}:${toInt(item.flagID, 0)}:${deps.isModuleOnline(item) ? 1 : 0}`);
      }
      const bayFlag = toInt(deps.itemStore.ITEM_FLAGS.DRONE_BAY, 0);
      const bay = (deps.itemStore.listContainerItems(owner, ship, bayFlag) || []).filter(isObj)
        .map((item) => `d${toInt(item.typeID, 0)}:${stackOf(item)}`).sort();
      const out = (Array.isArray(outDroneIds) ? outDroneIds : []).map((id) => deps.findItemById(toInt(id, 0)))
        .filter(isObj).map((item) => `o${toInt(item.typeID, 0)}`).sort();
      parts.push(...bay, ...out, `m${toInt(config.droneMaxPerCopy, 0)}`);
      return parts.join("|");
    } catch (_err) {
      count("dps.cache.error");
      return null;
    }
  }

  return Object.freeze({
    stubOf, weaponDps, droneDps, cacheKey,
    stats: () => ({ counters: { ...counters } }),
  });
}

function depsFromGame(g) {
  const late = (mod, name) => (...args) => g[mod][name](...args);
  return {
    buildWeaponSnapshotForEntity: late("weaponSnapshot", "buildWeaponSnapshotForEntity"),
    buildRuntimeShipItemFromEntity: late("entityDogmaView", "buildRuntimeShipItemFromEntity"),
    getLocationModifierSourcesForSystem: late("wormholeEnvironmentRuntime", "getLocationModifierSourcesForSystem"),
    isCrystalBurnedOut: late("crystalDurability", "isCrystalBurnedOut"),
    buildCrystalDurabilitySnapshot: late("crystalDurability", "buildCrystalDurabilitySnapshot"),
    getDroneBandwidthLoad: late("droneRuntime", "getDroneBandwidthLoad"),
    readFit: late("liveFittingState", "listFittedItemsForLocation"),
    isCharge: (item) => g.liveFittingState.isFittedChargeItem(item) === true,
    isModuleOnline: late("liveFittingState", "isModuleOnline"),
    listHiddenModifierItems: late("liveFittingState", "listHiddenModifierItems"),
    getCachedCharacterSkillMap: late("skillState", "getCachedCharacterSkillMap"),
    getSkillMutationVersion: late("skillState", "getSkillMutationVersion"),
    getExpertSystemMutationVersion: late("expertSystemState", "getExpertSystemMutationVersion"),
    peekCharacterRecord: late("characterState", "peekCharacterRecord"),
    findItemById: late("itemStore", "findItemById"),
    itemStore: g.itemStore,
  };
}

function createDpsAccessFromGame(gameAdapter, input = {}) {
  if (!gameAdapter || typeof gameAdapter.isConsumerAvailable !== "function"
    || gameAdapter.isConsumerAvailable("dps") !== true) {
    return { ok: false, reason: "probe_dps_unavailable" };
  }
  if (!isObj(input.combat) || typeof input.combat.listWeapons !== "function") {
    return { ok: false, reason: "combat_unavailable" };
  }
  if (!isObj(input.drones) || typeof input.drones.bayDrones !== "function") {
    return { ok: false, reason: "drones_unavailable" };
  }
  const game = {};
  for (const [key, rel] of Object.entries(DPS_MODULES)) {
    const loaded = gameAdapter.requireGame(rel);
    if (!loaded || !loaded.ok || !isObj(loaded.exports)) {
      return { ok: false, reason: `require_failed:${rel}:${loaded && loaded.reason}` };
    }
    game[key] = loaded.exports;
  }
  return { ok: true, access: createDpsAccess({ deps: depsFromGame(game), combat: input.combat, drones: input.drones,
    config: input.config, log: input.log }) };
}

module.exports = { DPS_MODULES, COUNTED_KINDS, DPS_ACCESS_COUNTER_NAMES, UNSTORED_SHIP_ID, createDpsAccess,
  createDpsAccessFromGame };
