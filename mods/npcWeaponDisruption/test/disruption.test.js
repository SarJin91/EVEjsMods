"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");

const { MISSILE_ATTRIBUTES, hasWeaponEntries, disruptedMissileSource, rangeOfSnapshot } =
  require("../lib/disruption");
const { entityMissileSource, isMissileWeaponFamily } = require("./fixtures");

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "server", "src");

module.exports = ({ test }) => {
  test("two guidance disruptors stack with the vendor penalty", () => {
    const { applyModifierGroups } = require(path.join(SERVER_SRC, "services", "dogma", "evaluator", "arithmetic.js"));
    const velocity = (value) => ({ modifiedAttributeID: MISSILE_ATTRIBUTES.maxVelocity, operation: 6, value,
      stackingPenalized: true });
    const result = disruptedMissileSource(entityMissileSource(), [velocity(-15), velocity(-15)], applyModifierGroups);
    assert.equal(result.ok, true);
    const firstFactor = 0.85;
    const secondFactor = 1 - 0.15 / Math.exp((1 / 2.67) ** 2);
    assert.equal(result.source.maxVelocity, Number((3750 * firstFactor * secondFactor).toFixed(6)));
    assert.ok(result.source.maxVelocity > 3750 * 0.85 * 0.85);
    assert.equal(result.source.flightTimeMs, 5000);
    assert.equal(result.source.approxRange, Number((result.source.maxVelocity * 5).toFixed(6)));
  });

  test("missile fields keep vendor floors and refuse non-numeric results", () => {
    const floored = disruptedMissileSource(entityMissileSource(), [{}],
      () => ({ 37: -5, 281: 0, 653: 0, 654: 0.2 }));
    assert.equal(floored.ok, true);
    assert.deepEqual([floored.source.maxVelocity, floored.source.flightTimeMs, floored.source.explosionVelocity,
      floored.source.explosionRadius, floored.source.approxRange], [0, 1, 0.001, 1, 0]);
    assert.deepEqual(disruptedMissileSource(entityMissileSource(), [], () => ({})),
      { ok: false, reason: "NO_ENTRIES" });
    assert.deepEqual(disruptedMissileSource(entityMissileSource(), [{}], () => ({ 37: "x", 281: 1, 653: 1, 654: 1 })),
      { ok: false, reason: "BAD_RESULT" });
    assert.deepEqual(rangeOfSnapshot(null, isMissileWeaponFamily), { ok: false, reason: "NO_SNAPSHOT" });
    assert.equal(hasWeaponEntries({ weaponModuleModifierEntries: [{}] }, "charge"), false);
    assert.equal(hasWeaponEntries({ weaponModuleModifierEntries: [{}] }, "any"), true);
  });
};
