"use strict";

const { hasWeaponEntries, disruptedMissileSource, rangeOfSnapshot } = require("./disruption");

const MISSILE_METHOD = "getNpcEntityMissileWeaponSource";
const RANGE_METHOD = "estimateNpcWeaponEffectiveRange";
const SNAPSHOT_METHOD = "buildNpcWeaponModuleSnapshot";

function createStats() {
  return { missileAdjusted: 0, rangeBuilds: 0, rangeCacheHits: 0, depsMissing: 0, errors: 0 };
}

function stateArrays(entity) {
  const hostile = entity.hostileModuleState || null;
  const assistance = entity.assistanceModuleState || null;
  return {
    hm: hostile ? hostile.weaponModuleModifierEntries : undefined,
    hc: hostile ? hostile.weaponChargeModifierEntries : undefined,
    am: assistance ? assistance.weaponModuleModifierEntries : undefined,
    ac: assistance ? assistance.weaponChargeModifierEntries : undefined,
  };
}

function entriesOf(collected, key) {
  return collected && Array.isArray(collected[key]) ? collected[key] : [];
}

function missingSymbols(equipment, config) {
  const required = [];
  if (config.entityMissiles) required.push(MISSILE_METHOD);
  if (config.rangeGate) required.push(RANGE_METHOD, SNAPSHOT_METHOD);
  return required.filter((name) => typeof equipment[name] !== "function").map((name) => `npcEquipment.${name}`);
}

/**
 * @param {object} equipment exports (or another mod's view) received from Module._load; never mutated
 * @param {{config:{entityMissiles:boolean, rangeGate:boolean}, deps:() => object, stats:object,
 *   onError:(error:Error) => void}} options
 * @returns {{ok:true, view:object}|{ok:false, reason:"DRIFT", missing:string[]}}
 */
function createEquipmentView(equipment, options) {
  const { config, deps, stats, onError } = options;
  if (!equipment || (typeof equipment !== "object" && typeof equipment !== "function")) {
    return { ok: false, reason: "DRIFT", missing: ["npcEquipment"] };
  }
  const missing = missingSymbols(equipment, config);
  if (missing.length > 0) return { ok: false, reason: "DRIFT", missing };
  const fail = (error) => {
    stats.errors += 1;
    try {
      onError(error);
    } catch (_error) {
      return;
    }
  };
  const resolveDeps = () => {
    const resolved = deps();
    if (resolved && resolved.ok === true) return resolved;
    stats.depsMissing += 1;
    return null;
  };
  const own = {};

  if (config.entityMissiles) {
    const received = equipment[MISSILE_METHOD];
    own[MISSILE_METHOD] = function npcWeaponDisruptionMissileSource(entity) {
      const result = received.apply(this, arguments);
      if (!result || typeof result !== "object" || !entity) return result;
      if (!hasWeaponEntries(entity.hostileModuleState, "charge") &&
        !hasWeaponEntries(entity.assistanceModuleState, "charge")) {
        return result;
      }
      try {
        const resolved = resolveDeps();
        if (!resolved) return result;
        const chargeEntries = [
          ...entriesOf(resolved.hostile.collectWeaponModifierEntriesForTarget(entity, null), "chargeEntries"),
          ...entriesOf(resolved.assistance.collectWeaponModifierEntriesForTarget(entity, null), "chargeEntries"),
        ];
        if (chargeEntries.length === 0) return result;
        const adjusted = disruptedMissileSource(result, chargeEntries, resolved.applyModifierGroups);
        if (!adjusted.ok) return result;
        stats.missileAdjusted += 1;
        return adjusted.source;
      } catch (error) {
        fail(error);
        return result;
      }
    };
  }

  if (config.rangeGate) {
    const received = equipment[RANGE_METHOD];
    const cache = new WeakMap();
    own[RANGE_METHOD] = function npcWeaponDisruptionEffectiveRange(entity, moduleItem) {
      const base = received.apply(this, arguments);
      if (!entity || typeof entity !== "object") return base;
      if (!hasWeaponEntries(entity.hostileModuleState, "any") &&
        !hasWeaponEntries(entity.assistanceModuleState, "any")) {
        return base;
      }
      try {
        const moduleID = Number(moduleItem && moduleItem.itemID) || 0;
        const arrays = stateArrays(entity);
        let byModule = cache.get(entity);
        const cached = byModule && moduleID > 0 ? byModule.get(moduleID) : null;
        if (cached && cached.hm === arrays.hm && cached.hc === arrays.hc && cached.am === arrays.am &&
          cached.ac === arrays.ac && cached.base === base) {
          stats.rangeCacheHits += 1;
          return cached.range;
        }
        const resolved = resolveDeps();
        if (!resolved) return base;
        const hostile = resolved.hostile.collectWeaponModifierEntriesForTarget(entity, moduleItem);
        const assistance = resolved.assistance.collectWeaponModifierEntriesForTarget(entity, moduleItem);
        const directModuleModifierEntries = [...entriesOf(hostile, "moduleEntries"),
          ...entriesOf(assistance, "moduleEntries")];
        const directChargeModifierEntries = [...entriesOf(hostile, "chargeEntries"),
          ...entriesOf(assistance, "chargeEntries")];
        if (directModuleModifierEntries.length === 0 && directChargeModifierEntries.length === 0) return base;
        const snapshot = equipment[SNAPSHOT_METHOD](entity, moduleItem,
          { directModuleModifierEntries, directChargeModifierEntries });
        const measured = rangeOfSnapshot(snapshot, resolved.isMissileWeaponFamily);
        if (!measured.ok) return base;
        stats.rangeBuilds += 1;
        if (moduleID > 0) {
          if (!byModule) {
            byModule = new Map();
            cache.set(entity, byModule);
          }
          byModule.set(moduleID, { ...arrays, base, range: measured.range });
        }
        return measured.range;
      } catch (error) {
        fail(error);
        return base;
      }
    };
  }

  const descriptors = {};
  for (const [name, value] of Object.entries(own)) {
    descriptors[name] = { value, enumerable: true, writable: true, configurable: true };
  }
  return { ok: true, view: Object.create(equipment, descriptors) };
}

module.exports = { MISSILE_METHOD, RANGE_METHOD, SNAPSHOT_METHOD, createStats, createEquipmentView };
