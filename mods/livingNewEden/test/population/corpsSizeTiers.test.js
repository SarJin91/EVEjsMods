"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../_support/configCache");
const { createCorpsService } = require("../../lib/population/corps/service");
const rules = require("../../lib/population/corps/rules");
const { createRng, deriveSeed } = require("../../lib/util/rng");
const { regionsWithin, buildRegionAdjacency } = require("../../lib/graph/regionAdjacency");
const { findCompose } = require("../config/composeKeys.test");
const F = require("./fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SEED = 77;
const T0 = 1700000000000;
const MIN = 60000;
const REGION_HOME = Object.freeze({ 10: F.sid(1), 20: F.sid(8), 30: F.sid(11) });
const KEYS = ["ENABLED", "TIER_PERMILLE", "TIER_MAX", "GROWTH_PERMILLE", "RECRUIT_REGION_HOPS"]
  .map((k) => `EVEJS_LNE_POPULATION_CORPS_SIZE_TIERS_${k}`);

const corpsBase = (over) => ({ enabled: true, targetCorps: 4, foundPerPass: 4, foundingIntervalMs: 1000,
  maxCorpsPerPass: 16, reviewMs: MIN, scanPerReview: 64, recruitsPerReview: 5, leavePermille: 0, membersMin: 1,
  membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
  dissolveAfterMs: 3 * MIN, retentionMs: 3600000, flushRowsPerSlice: 100, maxNameAttempts: 8, ...over });

function homesOf(perRegion) {
  const homes = [];
  for (const [region, n] of perRegion) for (let i = 0; i < n; i += 1) homes.push(REGION_HOME[region]);
  return homes;
}

function fakePilots(homes) {
  const corp = new Int32Array(homes.length + 1);
  return { capacity: homes.length, size: () => homes.length, has: (id) => id >= 1 && id <= homes.length,
    homeOf: (id) => homes[id - 1], corpOf: (id) => corp[id], setCorp: (id, c) => { corp[id] = c; },
    archetypeOf: (id) => (id % 5) + 1 };
}

function harness(S, homes) {
  const graph = F.fakeGraph();
  const table = F.table(S, graph);
  const pilots = fakePilots(homes);
  const counters = {};
  const svc = createCorpsService({ S, worldSeed: SEED, pilots, getTable: () => table, getGraph: () => graph,
    standings: { profileOfPilot: (id) => id % 3, distance: (a, b) => Math.abs(a - b) },
    generateName: ({ corpId }) => ({ name: `Corp ${corpId}`, ticker: `C${corpId % 1000}` }),
    bump: (name, n = 1) => { counters[name] = (counters[name] || 0) + n; } });
  assert.strictEqual(svc.load([], T0).ok, true);
  return { svc, pilots, counters, table };
}

const settingsWith = (corps) => F.settings({ enabled: true, standings: { enabled: true }, corps });

function run(h, from, to) {
  for (let i = from; i <= to; i += 1) h.svc.step(T0 + i * MIN);
}

function openIds(h) {
  return Array.from({ length: h.svc.getStatus().maxIdSeen }, (_, i) => i + 1)
    .filter((id) => h.svc.corp(id) && h.svc.corp(id).state === 1);
}

module.exports = ({ test }) => {
  test("ST1 population corps size tiers: 1000 corp ids give tier shares within 3 percent, targets inside the tier "
    + "bounds and the same target after a restart", () => {
    const C = settingsWith({ enabled: true, sizeTiers: { enabled: true } }).corps;
    assert.deepStrictEqual([C.sizeTiers.enabled, [...C.sizeTiers.tierPermille], [...C.sizeTiers.tierMax]],
      [true, [700, 230, 60, 10], [30, 150, 600, 1500]]);
    const roll = (corpId) => rules.pickSizeTarget(createRng(deriveSeed(SEED, "pcorp-size", corpId)), C);
    const shares = [0, 0, 0, 0];
    const first = [];
    for (let id = 1; id <= 1000; id += 1) {
      const p = roll(id);
      const { lo, hi } = rules.tierBounds(p.tier, C);
      assert.ok(p.target >= lo && p.target <= hi, JSON.stringify({ id, p, lo, hi }));
      assert.strictEqual(rules.tierOfTarget(p.target, C), p.tier);
      shares[p.tier] += 1;
      first.push(p.target);
    }
    [700, 230, 60, 10].forEach((want, k) => assert.ok(Math.abs(shares[k] - want) <= 30, JSON.stringify(shares)));
    assert.deepStrictEqual(Array.from({ length: 1000 }, (_, i) => roll(i + 1).target), first);

    const off = settingsWith({}).corps;
    assert.strictEqual(off.sizeTiers.enabled, false);
    assert.strictEqual(rules.recruitQuota(600, 10, off), off.recruitsPerReview);
    assert.strictEqual(rules.membersCapOf(off), off.membersMax);
    assert.strictEqual(rules.recruitQuota(30, 30, C), 0);
    assert.strictEqual(rules.recruitQuota(30, 40, C), 0);
    assert.ok(rules.recruitQuota(600, 10, C) > rules.recruitQuota(30, 10, C));
    assert.ok(rules.recruitQuota(12, 10, C) <= 2);
    assert.strictEqual(rules.membersCapOf(C), 1500);
  });

  test("ST2 population corps size tiers: a large target grows faster than a small one and no corporation passes "
    + "its target", () => {
    const S = settingsWith(corpsBase({ sizeTiers: { enabled: true, tierPermille: "250,250,250,250",
      tierMax: "10,40,120,400", growthPermille: 1000, recruitRegionHops: 0 } }));
    const h = harness(S, homesOf([[10, 1500]]));
    run(h, 0, 2);
    const ids = openIds(h);
    assert.strictEqual(ids.length, 4);
    const byTarget = ids.map((id) => h.svc.corp(id)).sort((a, b) => a.sizeTarget - b.sizeTarget);
    const small = byTarget[0];
    const large = byTarget[byTarget.length - 1];
    assert.ok(large.sizeTarget > small.sizeTarget, JSON.stringify(byTarget.map((c) => c.sizeTarget)));
    assert.ok(large.members > small.members, JSON.stringify(byTarget.map((c) => [c.sizeTarget, c.members])));
    run(h, 3, 14);
    for (const id of ids) {
      const c = h.svc.corp(id);
      assert.ok(c.members <= c.sizeTarget, JSON.stringify(c));
    }
    assert.ok(h.counters["corps.atTarget"] > 0, JSON.stringify(h.counters));
    const st = h.svc.getStatus().sizeTiers;
    assert.strictEqual(st.targetSum, byTarget.reduce((s, c) => s + c.sizeTarget, 0));
    assert.strictEqual(st.tiers.reduce((s, t) => s + t.open, 0), 4);
  });

  test("ST3 population corps size tiers: recruits come from neighbour regions only when the hops allow it", () => {
    const homes = homesOf([[10, 100], [20, 100], [30, 100]]);
    const over = (hops) => corpsBase({ targetCorps: 1, foundPerPass: 1, scanPerReview: 400, recruitsPerReview: 100,
      sizeTiers: { enabled: true, tierPermille: "0,0,0,1000", tierMax: "1,2,299,300", recruitRegionHops: hops } });
    const adj = buildRegionAdjacency(F.fakeGraph());
    const regionOfPilot = (h, id) => h.table.regionId[h.table.indexOf.get(h.pilots.homeOf(id))];

    const h0 = harness(settingsWith(over(0)), homes);
    run(h0, 0, 3);
    assert.strictEqual(h0.svc.corp(1).sizeTarget, 300);
    const m0 = h0.svc.membersOf(1);
    assert.strictEqual(m0.length, 100);
    assert.ok(m0.every((id) => regionOfPilot(h0, id) === 10));
    assert.strictEqual(h0.counters["corps.joinedReach"] || 0, 0);

    const h1 = harness(settingsWith(over(1)), homes);
    run(h1, 0, 3);
    const reach = new Set(regionsWithin(adj.neighbors, 10, 1));
    const m1 = h1.svc.membersOf(1);
    assert.ok(m1.length > 100 && m1.length <= 200, String(m1.length));
    assert.ok(m1.every((id) => reach.has(regionOfPilot(h1, id))));
    assert.ok(m1.some((id) => regionOfPilot(h1, id) === 20));
    assert.ok(h1.counters["corps.joinedReach"] > 0, JSON.stringify(h1.counters));
    assert.ok(h1.svc.getStatus().lastStep.maxReviewScans <= 400);
    const st = h1.svc.getStatus().sizeTiers;
    assert.strictEqual(st.hops, 1);
    assert.strictEqual(st.reachReason, undefined);
    assert.deepStrictEqual([st.pool.highsec.homeMax, st.pool.highsec.reachMax], [100, 200]);
    assert.deepStrictEqual([st.pool.nullsec.homeMax, st.pool.nullsec.reachMax], [100, 200]);
  });

  test("ST4 population corps size tiers: flag off keeps the founding and reviews bit for bit", () => {
    const homes = homesOf([[10, 120], [20, 60], [30, 60]]);
    const base = settingsWith(corpsBase({ leavePermille: 20, membersMin: 2, recruitsPerReview: 5 }));
    const { sizeTiers: _unused, ...rawCorps } = base.corps;
    const bare = { ...base, corps: Object.freeze(rawCorps) };
    const tuned = settingsWith(corpsBase({ leavePermille: 20, membersMin: 2, recruitsPerReview: 5,
      sizeTiers: { enabled: false, recruitRegionHops: 4, growthPermille: 1000, tierMax: "1,2,3,4" } }));
    assert.strictEqual(tuned.corps.sizeTiers.enabled, false);
    const a = harness(bare, homes);
    const b = harness(tuned, homes);
    run(a, 0, 12);
    run(b, 0, 12);
    const maxId = a.svc.getStatus().maxIdSeen;
    assert.ok(maxId >= 4);
    assert.strictEqual(b.svc.getStatus().maxIdSeen, maxId);
    for (let id = 1; id <= maxId; id += 1) {
      assert.deepStrictEqual(b.svc.membersOf(id), a.svc.membersOf(id));
      assert.deepStrictEqual(b.svc.corp(id), a.svc.corp(id));
      assert.strictEqual(Object.prototype.hasOwnProperty.call(b.svc.corp(id), "sizeTarget"), false);
    }
    assert.deepStrictEqual(b.counters, a.counters);
    assert.ok(a.counters["corps.joined"] > 0);
    assert.strictEqual(b.svc.getStatus().sizeTiers, undefined);
    assert.strictEqual(b.svc.approxBytes(), a.svc.approxBytes());
  });

  test("ST5 population corps size tiers config: defaults, ranges, validators, W335, W336 and compose keys", () => {
    const env0 = { EVEJS_DATA_ROOT: os.tmpdir() };
    const P = "EVEJS_LNE_POPULATION_";
    const def = resolveConfig({ modDir: MOD_DIR, env: env0 });
    assert.deepStrictEqual(def.config.population.corps.sizeTiers, { enabled: false, tierPermille: "700,230,60,10",
      tierMax: "30,150,600,1500", growthPermille: 100, recruitRegionHops: 1 });
    assert.ok(!def.warnings.some((w) => /W335/.test(w)));
    const big = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [`${P}SIZE`]: "50000",
      [`${P}CORPS_MEMBERS_MAX`]: "5000" } });
    assert.deepStrictEqual([big.config.population.size, big.config.population.corps.membersMax], [50000, 5000]);
    const clamp = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [`${P}SIZE`]: "60000" } });
    assert.strictEqual(clamp.config.population.size, 50000);
    const bad = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [KEYS[2]]: "30,30,600,1500",
      [KEYS[1]]: "1,2,3" } });
    for (const k of [KEYS[1], KEYS[2]]) {
      assert.ok(bad.warnings.some((w) => w.startsWith(`${k}=`) && w.endsWith("- ignored")), bad.warnings.join(" | "));
    }
    assert.deepStrictEqual([bad.config.population.corps.sizeTiers.tierMax,
      bad.config.population.corps.sizeTiers.tierPermille], ["30,150,600,1500", "700,230,60,10"]);
    const w335 = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [KEYS[0]]: "1" } }).warnings;
    assert.ok(w335.some((w) => w.endsWith("(W335)")), w335.join(" | "));
    const w336 = resolveConfig({ modDir: MOD_DIR, env: { ...env0, EVEJS_LNE_AFFILIATION_ENABLED: "1",
      EVEJS_LNE_AFFILIATION_IMPORT_ENABLED: "1", [`${P}ENABLED`]: "1", [`${P}SIZE`]: "18000" } }).warnings
      .filter((w) => w.includes("near or above affiliation.maxPilots"));
    assert.strictEqual(w336.length, 1);
    assert.ok(w336[0].endsWith("(W336)"), w336[0]);

    const modEnv = fs.readFileSync(path.join(MOD_DIR, ".env.example"), "utf8");
    assert.deepStrictEqual(KEYS.filter((k) => !modEnv.includes(`# ${k}=`)), []);
    const composeFile = findCompose();
    if (composeFile) {
      const compose = fs.readFileSync(composeFile, "utf8");
      assert.ok(compose.includes(`${KEYS[0]}: \${${KEYS[0]}:-0}`));
      assert.deepStrictEqual(KEYS.slice(1).filter((k) => !compose.includes(`${k}: \${${k}:-}`)), []);
      const rootEnv = fs.readFileSync(path.join(path.dirname(composeFile), ".env.example"), "utf8");
      assert.deepStrictEqual(KEYS.filter((k) => !rootEnv.includes(`# ${k}=`)), []);
    }
  });
};
