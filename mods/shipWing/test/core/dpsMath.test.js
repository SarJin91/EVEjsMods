"use strict";

const assert = require("node:assert");
const { shotDps, sumDps, toWire10 } = require("../../lib/core/dpsMath");

module.exports = ({ test }) => {
  test("DM1 turret: rawShotDamage kinetic 15 and explosive 5 over 4000 ms -> 3.75 and 1.25 per second", () => {
    assert.deepStrictEqual(shotDps({ rawShotDamage: { kinetic: 15, explosive: 5 }, durationMs: 4000 }),
      { em: 0, th: 0, ki: 3.75, ex: 1.25 });
  });

  test("DM2 missile: the same formula over the activation duration of the launcher", () => {
    const missile = { family: "missileLauncher", durationMs: 10000,
      rawShotDamage: { em: 0, thermal: 100, kinetic: 0, explosive: 0 } };
    assert.deepStrictEqual(shotDps(missile), { em: 0, th: 10, ki: 0, ex: 0 });
    assert.deepStrictEqual(sumDps([shotDps(missile), shotDps(missile), null]), { em: 0, th: 20, ki: 0, ex: 0 });
  });

  test("DM3 a zero duration, a missing duration or missing damage gives zeros", () => {
    const zero = { em: 0, th: 0, ki: 0, ex: 0 };
    assert.deepStrictEqual(shotDps({ rawShotDamage: { kinetic: 15 }, durationMs: 0 }), zero);
    assert.deepStrictEqual(shotDps({ rawShotDamage: { kinetic: 15 } }), zero);
    assert.deepStrictEqual(shotDps({ durationMs: 4000 }), zero);
    assert.deepStrictEqual(shotDps(null), zero);
  });

  test("DM4 toWire10 rounds ten times the value and never goes below zero", () => {
    assert.deepStrictEqual([toWire10(12.34), toWire10(-3), toWire10(NaN)], [123, 0, 0]);
  });
};
