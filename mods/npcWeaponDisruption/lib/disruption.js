"use strict";

/** Attribute ids the charge entries of a weapon disruptor target. */
const MISSILE_ATTRIBUTES = Object.freeze({ maxVelocity: 37, flightTimeMs: 281, explosionVelocity: 653,
  explosionRadius: 654 });

const MISSILE_FLOORS = Object.freeze({ maxVelocity: 0, flightTimeMs: 1, explosionVelocity: 0.001,
  explosionRadius: 1 });

const STATE_ARRAYS = Object.freeze({ charge: Object.freeze(["weaponChargeModifierEntries"]),
  any: Object.freeze(["weaponModuleModifierEntries", "weaponChargeModifierEntries"]) });

function finiteOr(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function round6(value) {
  return Number(finiteOr(value, 0).toFixed(6));
}

/**
 * @param {object|null|undefined} state entity.hostileModuleState or entity.assistanceModuleState
 * @param {"charge"|"any"} kind
 * @returns {boolean}
 */
function hasWeaponEntries(state, kind) {
  if (!state || typeof state !== "object") return false;
  for (const key of STATE_ARRAYS[kind] || STATE_ARRAYS.any) {
    const entries = state[key];
    if (Array.isArray(entries) && entries.length > 0) return true;
  }
  return false;
}

/**
 * @param {object} source result of getNpcEntityMissileWeaponSource (not mutated)
 * @param {object[]} chargeEntries hostile + assistance chargeEntries, in vendor order
 * @param {(attributes:object, entries:object[]) => object} applyModifierGroups
 * @returns {{ok:true, source:object}|{ok:false, reason:"NO_ENTRIES"|"BAD_RESULT"}}
 */
function disruptedMissileSource(source, chargeEntries, applyModifierGroups) {
  if (!Array.isArray(chargeEntries) || chargeEntries.length === 0) return { ok: false, reason: "NO_ENTRIES" };
  const attributes = {};
  for (const [field, attributeID] of Object.entries(MISSILE_ATTRIBUTES)) {
    attributes[attributeID] = finiteOr(source[field], MISSILE_FLOORS[field]);
  }
  const computed = applyModifierGroups(attributes, chargeEntries);
  if (!computed || typeof computed !== "object") return { ok: false, reason: "BAD_RESULT" };
  const next = { ...source };
  for (const [field, attributeID] of Object.entries(MISSILE_ATTRIBUTES)) {
    const value = Number(computed[attributeID]);
    if (!Number.isFinite(value)) return { ok: false, reason: "BAD_RESULT" };
    next[field] = Math.max(MISSILE_FLOORS[field], round6(value));
  }
  next.approxRange = round6(next.maxVelocity * (next.flightTimeMs / 1000));
  return { ok: true, source: next };
}

/**
 * @param {object|null} snapshot
 * @param {(family:string) => boolean} isMissileWeaponFamily
 * @returns {{ok:true, range:number}|{ok:false, reason:"NO_SNAPSHOT"}}
 */
function rangeOfSnapshot(snapshot, isMissileWeaponFamily) {
  if (!snapshot || typeof snapshot !== "object") return { ok: false, reason: "NO_SNAPSHOT" };
  if (isMissileWeaponFamily(snapshot.family)) {
    return { ok: true, range: Math.max(0, round6(finiteOr(snapshot.approxRange, 0))) };
  }
  return {
    ok: true,
    range: Math.max(0, round6(finiteOr(snapshot.optimalRange, 0) + finiteOr(snapshot.falloff, 0))),
  };
}

module.exports = { MISSILE_ATTRIBUTES, MISSILE_FLOORS, hasWeaponEntries, disruptedMissileSource, rangeOfSnapshot };
