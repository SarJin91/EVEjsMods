"use strict";

const assert = require("node:assert");

const { pickPrey } = require("../../lib/freeCorps/hunting");
const { planDeclaration } = require("../../lib/freeCorps/wars");
const { scaledThreshold } = require("../../lib/rhythm/curve");
const { createRng } = require("../../lib/util/rng");

const CORP = 101;
const SEEDS = 400;
const S = Object.freeze({
  hunting: Object.freeze({ engageChancePermille: 600, huntMaxJumps: 4 }),
  ventures: Object.freeze({ maxJumps: 6 }),
  wars: Object.freeze({ declareMinIsk: 100, declareCostIsk: 10, maxOpenWars: 5, declareChancePermille: 600,
    allyFeeIsk: 0 }),
});

const hunter = { corp_id: CORP, archetype: "hunter", isk: 1000, home_system_id: 30 };
const venture = { venture_id: "v1", home_system_id: 30, system_id: 30 };
const prey = { venture_id: "p1", corp_id: 202, system_id: 31, kind: "MINE", sec_band: "lowsec" };

function huntEnv(rhythmPermille) {
  return { reachOf: () => [{ systemId: 30, jumps: 0, secClass: "lowsec" }, { systemId: 31, jumps: 1,
    secClass: "lowsec" }],
  pvp: { hunting: true, wars: false, warOf: () => null, prey: () => [prey], isExcluded: () => false },
  ...(rhythmPermille === undefined ? {} : { rhythmPermille }) };
}

const hunt = (seed, rhythmPermille) => pickPrey(hunter, venture, huntEnv(rhythmPermille), S, createRng(seed));

function declare(seed, rhythmPermille) {
  return planDeclaration({ corp: hunter, regionOf: () => 5, belligerents: new Set(), openWars: 0, hunting: false,
    candidates: [{ corp_id: 303, state: "ACTIVE", archetype: "miner", home_system_id: 32 }], seed, S,
    ...(rhythmPermille === undefined ? {} : { rhythmPermille }) });
}

module.exports = ({ test }) => {
  test("FCR1 freeCorps rhythm: eff at p 400 and w 1000 is 240 of 600; the same roll engages and declares at the base "
    + "threshold and fails at eff", () => {
    assert.strictEqual(scaledThreshold(600, 400, 1000), 240);
    assert.strictEqual(scaledThreshold(600, 400, 500), 420);
    const asked = [];
    const p400 = (corpId) => {
      asked.push(corpId);
      return 400;
    };
    let huntSeed = null;
    for (let seed = 1; seed <= SEEDS && huntSeed === null; seed += 1) {
      if (hunt(seed).engage === true && hunt(seed, () => 400).engage === false) huntSeed = seed;
    }
    assert.ok(huntSeed !== null, "a seed with a roll between eff and the base threshold");
    const scaled = hunt(huntSeed, p400);
    assert.deepStrictEqual([scaled.prey, scaled.engage], [prey, false]);
    let warSeed = null;
    for (let seed = 1; seed <= SEEDS && warSeed === null; seed += 1) {
      if (declare(seed).ok === true && declare(seed, () => 400).reason === "ROLL") warSeed = seed;
    }
    assert.ok(warSeed !== null, "a seed with a roll between eff and the base threshold");
    assert.strictEqual(declare(warSeed, p400).reason, "ROLL");
    assert.deepStrictEqual(asked, [CORP, CORP]);
  });

  test("FCR2 freeCorps rhythm off (no function, null permille, full permille): hunt and declaration bit for bit as "
    + "the base path", () => {
    for (let seed = 1; seed <= SEEDS; seed += 7) {
      const base = [JSON.stringify(hunt(seed)), JSON.stringify(declare(seed))];
      for (const fn of [null, () => null, () => 1000]) {
        const rp = fn === null ? undefined : fn;
        assert.deepStrictEqual([JSON.stringify(hunt(seed, rp)), JSON.stringify(declare(seed, rp))], base,
          `seed ${seed}`);
      }
    }
  });
};
