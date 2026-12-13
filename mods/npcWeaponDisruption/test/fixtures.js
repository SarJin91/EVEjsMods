"use strict";

const DOGMA_OP_POST_PERCENT = 6;

function entityMissileSource() {
  return {
    family: "missileLauncher",
    sourceKind: "npcEntityMissile",
    moduleID: 0,
    moduleTypeID: 0,
    chargeTypeID: 209,
    chargeGroupID: 385,
    chargeCategoryID: 8,
    chargeName: "Scourge Heavy Missile",
    durationMs: 10000,
    damageMultiplier: 1.5,
    rawShotDamage: { em: 0, thermal: 0, kinetic: 225, explosive: 0 },
    maxVelocity: 3750,
    flightTimeMs: 5000,
    explosionRadius: 140,
    explosionVelocity: 81,
    damageReductionFactor: 0.682,
    damageReductionSensitivity: 5.5,
    approxRange: 18750,
    launchModules: [0],
  };
}

const entry = (modifiedAttributeID, value) =>
  Object.freeze({ modifiedAttributeID, operation: DOGMA_OP_POST_PERCENT, value, stackingPenalized: true });

function guidanceChargeEntries(scale = 1) {
  return Object.freeze([entry(37, -30 * scale), entry(281, -30 * scale), entry(653, -30 * scale),
    entry(654, 30 * scale)]);
}

function trackingModuleEntries() {
  return Object.freeze([entry(54, -30), entry(158, -30)]);
}

function hostileState({ moduleEntries = Object.freeze([]), chargeEntries = Object.freeze([]) } = {}) {
  return {
    incomingEffects: new Map(),
    modifierEntries: Object.freeze([]),
    weaponModuleModifierEntries: moduleEntries,
    weaponChargeModifierEntries: chargeEntries,
    aggregateSignature: "",
    warpScrambleStatus: 0,
    microwarpdriveBlocked: false,
    microJumpDriveBlocked: false,
    targetLockSuppressed: false,
  };
}

function fakeRuntime(stateKey, calls) {
  return {
    collectWeaponModifierEntriesForTarget(entity, weaponModuleItem = null) {
      calls.push({ stateKey, entity, weaponModuleItem });
      const state = entity && entity[stateKey];
      if (!state) return { moduleEntries: [], chargeEntries: [] };
      return {
        moduleEntries: Array.isArray(state.weaponModuleModifierEntries) ? state.weaponModuleModifierEntries : [],
        chargeEntries: Array.isArray(state.weaponChargeModifierEntries) ? state.weaponChargeModifierEntries : [],
      };
    },
  };
}

const isMissileWeaponFamily = (family) =>
  family === "missileLauncher" || family === "festivalLauncher" || family === "breacherPodLauncher";

function fakeEquipment({ base = 20000, snapshot = null } = {}) {
  const calls = { missile: [], range: [], snapshot: [] };
  const equipment = {
    getNpcEntityMissileWeaponSource(entity) {
      const result = entity && entity.hasHullMissiles ? entityMissileSource() : null;
      calls.missile.push(result);
      return result;
    },
    estimateNpcWeaponEffectiveRange(entity, moduleItem) {
      calls.range.push({ entity, moduleItem });
      return typeof base === "function" ? base(entity, moduleItem) : base;
    },
    buildNpcWeaponModuleSnapshot(entity, moduleItem, options = {}) {
      calls.snapshot.push({ entity, moduleItem, options });
      return typeof snapshot === "function" ? snapshot(entity, moduleItem, options) : snapshot;
    },
    getNpcAssistanceModules() {
      return [];
    },
  };
  return { equipment, calls };
}

module.exports = { DOGMA_OP_POST_PERCENT, entityMissileSource, guidanceChargeEntries, trackingModuleEntries,
  hostileState, fakeRuntime, isMissileWeaponFamily, fakeEquipment };
