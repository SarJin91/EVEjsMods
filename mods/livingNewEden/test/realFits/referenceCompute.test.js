"use strict";

const assert = require("node:assert");
const { computeFitReference } = require("../../tools/realFits/reference");
const { FITS, T, loadFixture } = require("./fixtures/referenceFixture");

const EPSILON = 1e-6;

function near(actual, expected, label) {
  assert.ok(Math.abs(actual - expected) <= EPSILON * Math.max(1, Math.abs(expected)),
    `${label}: ${actual} vs ${expected}`);
}

async function compute(fit) {
  const fx = await loadFixture();
  return computeFitReference({ fit, engine: fx.engine, staticData: fx.staticData, allSkillTypeIds: fx.allSkillTypeIds,
    attr: fx.attr, weaponGroups: fx.weaponGroups });
}

module.exports = ({ test }) => {
  test("RR2 turret fit: all-V dps and alpha match the hand formula, no skills is lower", async () => {
    const result = await compute(FITS.turret());
    assert.strictEqual(result.ok, true, JSON.stringify(result));
    const ref = result.ref;
    // damageMultiplier = 2.0 base * stacked(1.1, 1.1) PreMul * (1 + 5% * 5) skill PostPercent;
    // the second stabilizer counts (1.1 - 1) / exp((1 / 2.67)^2); the retired skill (+250%) is unpublished.
    const stacked = 1.1 * (1 + 0.1 / Math.exp((1 / 2.67) ** 2));
    const damageMultiplier = 2 * stacked * 1.25;
    // cycle = 4000 ms * (1 - 5% * 5) hull bonus * (1 - 2% * 5) rapid firing.
    const cycleSeconds = (4000 * 0.75 * 0.9) / 1000;
    // two blasters, antimatter: kinetic 8, thermal 6 per shot.
    near(ref.dps[0], 0, "em");
    near(ref.dps[1], (2 * 6 * damageMultiplier) / cycleSeconds, "thermal");
    near(ref.dps[2], (2 * 8 * damageMultiplier) / cycleSeconds, "kinetic");
    near(ref.dps[3], 0, "explosive");
    near(ref.alpha, 2 * 14 * damageMultiplier, "alpha");
    // no skills: raw hull bonus -5%, no skill bonuses.
    near(ref.dpsNoSkills, (2 * 14 * 2 * stacked) / ((4000 * 0.95) / 1000), "dpsNoSkills");
    assert.ok(ref.dpsNoSkills < ref.dps[1] + ref.dps[2]);
    assert.deepStrictEqual(ref.hp, [400, 300, 350]);
    assert.deepStrictEqual(ref.res, [725, 700, 670]);
    assert.strictEqual(ref.flags, 0);
  });

  test("RR3 launcher fit: character missileDamageMultiplier from skill and ballistic control", async () => {
    const result = await compute(FITS.missile());
    assert.strictEqual(result.ok, true, JSON.stringify(result));
    // multiplier = 1.0 * 1.1 module PostMul * (1 + 2% * 5) skill PostPercent;
    // em per shot = 15 * (1 + 5% * 5) light missile skill; cycle = 12000 ms * (1 - 2% * 5).
    const shot = 15 * 1.25 * 1.1 * 1.1;
    near(result.ref.dps[0], shot / 10.8, "em");
    near(result.ref.alpha, shot, "alpha");
    near(result.ref.dpsNoSkills, (15 * 1.1) / 12, "dpsNoSkills");
    assert.deepStrictEqual(result.ref.skills, [T.SKILL_WARHEAD, T.SKILL_LAUNCHER, T.SKILL_LIGHT_MISSILE]);
  });

  test("RR4 skill closure keeps only skills that reach the targets, refuses an ambiguous charge", async () => {
    const fx = await loadFixture();
    assert.ok(fx.allSkillTypeIds.includes(T.SKILL_MINING));
    assert.ok(!fx.allSkillTypeIds.includes(T.SKILL_RETIRED));
    const turret = await compute(FITS.turret());
    assert.strictEqual(turret.ok, true, JSON.stringify(turret));
    assert.deepStrictEqual(turret.ref.skills, [T.SKILL_HULL, T.SKILL_SMALL_HYBRID, T.SKILL_RAPID_FIRING]);

    const ambiguous = await compute(FITS.ambiguous());
    assert.strictEqual(ambiguous.reason, "REF_AMBIGUOUS_CHARGE", JSON.stringify(ambiguous));
    const noWeapon = await compute(FITS.noWeapon());
    assert.strictEqual(noWeapon.reason, "REF_NO_WEAPON", JSON.stringify(noWeapon));
  });
};
