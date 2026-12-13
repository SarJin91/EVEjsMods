"use strict";

const assert = require("node:assert/strict");

const { createEquipmentView, createStats } = require("../lib/equipmentView");
const { entityMissileSource, guidanceChargeEntries, trackingModuleEntries, hostileState, fakeRuntime,
  isMissileWeaponFamily, fakeEquipment } = require("./fixtures");

const ON = Object.freeze({ entityMissiles: true, rangeGate: true });

function viewOf(equipment, { applyModifierGroups = (attributes) => attributes, depsCalls = [] } = {}) {
  const collectCalls = [];
  const deps = () => {
    depsCalls.push(1);
    return { ok: true, hostile: fakeRuntime("hostileModuleState", collectCalls),
      assistance: fakeRuntime("assistanceModuleState", collectCalls), applyModifierGroups, isMissileWeaponFamily };
  };
  const stats = createStats();
  const errors = [];
  const made = createEquipmentView(equipment, { config: ON, deps, stats, onError: (error) => errors.push(error) });
  assert.equal(made.ok, true);
  return { view: made.view, stats, errors, collectCalls };
}

module.exports = ({ test }) => {
  test("no disruption returns vendor results unchanged", () => {
    const { equipment, calls } = fakeEquipment({ base: 24000 });
    const depsCalls = [];
    const { view, stats } = viewOf(equipment, { depsCalls });
    const moduleItem = { itemID: 9001 };
    for (const entity of [{ kind: "ship", hasHullMissiles: true },
      { kind: "ship", hasHullMissiles: true, hostileModuleState: hostileState(),
        assistanceModuleState: hostileState() }]) {
      const source = view.getNpcEntityMissileWeaponSource(entity);
      assert.equal(source, calls.missile[calls.missile.length - 1]);
      assert.equal(view.estimateNpcWeaponEffectiveRange(entity, moduleItem), 24000);
    }
    assert.equal(depsCalls.length, 0);
    assert.equal(calls.snapshot.length, 0);
    assert.equal(stats.missileAdjusted + stats.rangeBuilds + stats.errors, 0);
    assert.equal(view.getNpcAssistanceModules, equipment.getNpcAssistanceModules);
    assert.equal(Object.getPrototypeOf(view), equipment);
  });

  test("guidance disruption scales entity missile source", () => {
    const { equipment, calls } = fakeEquipment();
    const seen = [];
    const applyModifierGroups = (attributes, entries) => {
      seen.push({ attributes: { ...attributes }, entries });
      return { 37: 2625.5, 281: 3500, 653: 56.7, 654: 182 };
    };
    const { view, stats } = viewOf(equipment, { applyModifierGroups });
    const charge = guidanceChargeEntries();
    const entity = { kind: "ship", hasHullMissiles: true, hostileModuleState: hostileState({ chargeEntries: charge }) };
    const source = view.getNpcEntityMissileWeaponSource(entity);
    const vendor = calls.missile[0];
    assert.deepEqual(vendor, entityMissileSource());
    assert.notEqual(source, vendor);
    assert.deepEqual(seen[0].attributes, { 37: 3750, 281: 5000, 653: 81, 654: 140 });
    assert.deepEqual(seen[0].entries, [...charge]);
    assert.ok(seen[0].entries.every((entry, index) => entry === charge[index] && entry.stackingPenalized === true));
    assert.deepEqual([source.maxVelocity, source.flightTimeMs, source.explosionVelocity, source.explosionRadius],
      [2625.5, 3500, 56.7, 182]);
    assert.equal(source.approxRange, Number((2625.5 * 3.5).toFixed(6)));
    assert.equal(source.chargeTypeID, vendor.chargeTypeID);
    assert.equal(source.rawShotDamage, vendor.rawShotDamage);
    assert.equal(source.durationMs, vendor.durationMs);
    assert.equal(stats.missileAdjusted, 1);
    const noHull = { kind: "ship", hostileModuleState: hostileState({ chargeEntries: charge }) };
    assert.equal(view.getNpcEntityMissileWeaponSource(noHull), null);
  });

  test("disrupted range uses direct entries and caches by state arrays", () => {
    let family = "projectileTurret";
    const { equipment, calls } = fakeEquipment({
      base: 30000,
      snapshot: (entity, moduleItem) => (moduleItem.itemID === 3 ? null
        : { family, optimalRange: 6000, falloff: 4000, approxRange: 12500 }),
    });
    const { view, stats } = viewOf(equipment);
    const moduleEntries = trackingModuleEntries();
    const entity = { kind: "ship", hostileModuleState: hostileState({ moduleEntries }) };
    const turret = { itemID: 1 };
    assert.equal(view.estimateNpcWeaponEffectiveRange(entity, turret), 10000);
    assert.deepEqual(calls.snapshot[0].options, { directModuleModifierEntries: [...moduleEntries],
      directChargeModifierEntries: [] });
    assert.equal(view.estimateNpcWeaponEffectiveRange(entity, turret), 10000);
    assert.equal(calls.snapshot.length, 1);
    assert.equal(stats.rangeCacheHits, 1);
    entity.hostileModuleState.weaponModuleModifierEntries = Object.freeze([...moduleEntries]);
    assert.equal(view.estimateNpcWeaponEffectiveRange(entity, turret), 10000);
    assert.equal(calls.snapshot.length, 2);
    family = "missileLauncher";
    const launcher = { itemID: 2 };
    entity.hostileModuleState.weaponChargeModifierEntries = guidanceChargeEntries();
    assert.equal(view.estimateNpcWeaponEffectiveRange(entity, launcher), 12500);
    assert.deepEqual(calls.snapshot[2].options.directChargeModifierEntries, [...guidanceChargeEntries()]);
    assert.equal(view.estimateNpcWeaponEffectiveRange(entity, { itemID: 3 }), 30000);
    assert.equal(stats.rangeBuilds, 3);
  });
};
