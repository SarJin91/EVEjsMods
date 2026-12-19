"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../_support/configCache");
const { createCorpsService } = require("../../lib/population/corps/service");
const { CORP_STATE, FOCUS } = require("../../lib/population/corps/schema");
const { findCompose } = require("../config/composeKeys.test");
const F = require("./fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SEED = 91;
const T0 = 1700000000000;
const MIN = 60000;
const REGION_HOME = Object.freeze({ 10: F.sid(1), 20: F.sid(8), 30: F.sid(11) });
const KEYS = ["ENABLED", "SEC_CLASSES", "RELOCATE_MAX_JUMPS", "RELOCATIONS_PER_PASS"]
  .map((k) => `EVEJS_LNE_POPULATION_CORPS_HOME_${k}`);

const corpsBase = (over) => ({ enabled: true, targetCorps: 4, foundPerPass: 4, foundingIntervalMs: 1000,
  maxCorpsPerPass: 16, reviewMs: MIN, scanPerReview: 64, recruitsPerReview: 5, leavePermille: 0, membersMin: 1,
  membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
  dissolveAfterMs: 3 * MIN, retentionMs: 3600000, flushRowsPerSlice: 100, maxNameAttempts: 8, ...over });

const settingsWith = (corps) => F.settings({ enabled: true, standings: { enabled: true }, corps });

function homesOf(perRegion) {
  const homes = [];
  for (const [region, n] of perRegion) for (let i = 0; i < n; i += 1) homes.push(REGION_HOME[region]);
  return homes;
}

function fakePilots(homes, corpOfPilot = {}) {
  const corp = new Int32Array(homes.length + 1);
  for (const [id, c] of Object.entries(corpOfPilot)) corp[Number(id)] = c;
  return { capacity: homes.length, size: () => homes.length, has: (id) => id >= 1 && id <= homes.length,
    homeOf: (id) => homes[id - 1], corpOf: (id) => corp[id], setCorp: (id, c) => { corp[id] = c; },
    archetypeOf: (id) => (id % 5) + 1 };
}

function harness(S, homes, rows = [], corpOfPilot = {}) {
  const graph = F.fakeGraph();
  const table = F.table(S, graph);
  const pilots = fakePilots(homes, corpOfPilot);
  const counters = {};
  const svc = createCorpsService({ S, worldSeed: SEED, pilots, getTable: () => table, getGraph: () => graph,
    standings: { profileOfPilot: (id) => id % 3, distance: (a, b) => Math.abs(a - b) },
    generateName: ({ corpId }) => ({ name: `Corp ${corpId}`, ticker: `C${corpId % 1000}` }),
    bump: (name, n = 1) => { counters[name] = (counters[name] || 0) + n; } });
  assert.strictEqual(svc.load(rows, T0).ok, true);
  return { svc, pilots, counters, table };
}

const nullsecCorp = (corpId) => ({ corpId, name: `Null ${corpId}`, ticker: `N${corpId}`, focus: FOCUS.PVE,
  state: CORP_STATE.ACTIVE, homeId: F.sid(11), regionId: 30, profile: 0, ceoPilotId: corpId, members: 1, seq: 0,
  foundedAt: T0 - MIN, nextAt: T0, lowSince: 0, endedAt: 0, version: 1 });

function run(h, from, to) {
  for (let i = from; i <= to; i += 1) h.svc.step(T0 + i * MIN);
}

module.exports = ({ test }) => {
  test("CH1 population corps home: founders with a nullsec home are skipped and every new corporation has a "
    + "highsec or lowsec home", () => {
    const homes = homesOf([[30, 6], [10, 4], [20, 4]]);
    const h = harness(settingsWith(corpsBase({ home: { enabled: true } })), homes);
    run(h, 0, 0);
    const maxId = h.svc.getStatus().maxIdSeen;
    assert.strictEqual(maxId, 4);
    for (let id = 1; id <= maxId; id += 1) {
      const c = h.svc.corp(id);
      assert.ok(["highsec", "lowsec"].includes(h.table.bandOf(c.homeId)), JSON.stringify(c));
      assert.ok(c.ceoPilotId > 6, JSON.stringify(c));
    }
    assert.strictEqual(h.counters["corps.home.founderSkipped"], 6);

    const off = harness(settingsWith(corpsBase({})), homes);
    run(off, 0, 0);
    assert.strictEqual(off.svc.corp(1).homeId, F.sid(11));
    assert.strictEqual(off.counters["corps.home.founderSkipped"], undefined);
  });

  test("CH2 population corps home: a corporation with a nullsec home moves to the nearest allowed station system "
    + "once, with a per-pass limit", () => {
    const S = settingsWith(corpsBase({ targetCorps: 0, foundPerPass: 0,
      home: { enabled: true, relocationsPerPass: 1 } }));
    const h = harness(S, homesOf([[30, 4]]), [nullsecCorp(1), nullsecCorp(2)], { 1: 1, 2: 2 });
    run(h, 0, 0);
    assert.deepStrictEqual([h.svc.corp(1).homeId, h.svc.corp(1).regionId], [F.sid(8), 20]);
    assert.deepStrictEqual([h.svc.corp(2).homeId, h.svc.corp(2).regionId], [F.sid(11), 30]);
    assert.strictEqual(h.counters["corps.home.relocated"], 1);
    assert.strictEqual(h.svc.getStatus().lastStep.relocations, 1);
    assert.deepStrictEqual(h.svc.getStatus().home, { secClasses: ["highsec", "lowsec"], relocateMaxJumps: 10,
      nonHomeBandCorps: 1 });
    const dirty = h.svc.takeDirty(10).map((r) => [r.corpId, r.homeId, r.regionId]);
    assert.deepStrictEqual(dirty, [[1, F.sid(8), 20], [2, F.sid(11), 30]]);

    run(h, 1, 3);
    assert.deepStrictEqual([h.svc.corp(1).homeId, h.svc.corp(2).homeId], [F.sid(8), F.sid(8)]);
    assert.strictEqual(h.counters["corps.home.relocated"], 2);
    assert.strictEqual(h.counters["corps.home.relocateNone"], undefined);
    assert.strictEqual(h.svc.getStatus().home.nonHomeBandCorps, 0);
  });

  test("CH3 population corps home: no allowed station system in range keeps the home and counts relocateNone", () => {
    const S = settingsWith(corpsBase({ targetCorps: 0, foundPerPass: 0,
      home: { enabled: true, relocateMaxJumps: 1 } }));
    const h = harness(S, homesOf([[30, 2]]), [nullsecCorp(1)], { 1: 1 });
    run(h, 0, 0);
    assert.deepStrictEqual([h.svc.corp(1).homeId, h.svc.corp(1).regionId], [F.sid(11), 30]);
    assert.strictEqual(h.counters["corps.home.relocateNone"], 1);
    assert.strictEqual(h.counters["corps.home.relocated"], undefined);
    assert.strictEqual(h.svc.corp(1).state, CORP_STATE.ACTIVE);
  });

  test("CH4 population corps home config: defaults, validator, W345 and compose keys", () => {
    const env0 = { EVEJS_DATA_ROOT: os.tmpdir() };
    const def = resolveConfig({ modDir: MOD_DIR, env: env0 });
    assert.deepStrictEqual(def.config.population.corps.home, { enabled: false, secClasses: "highsec,lowsec",
      relocateMaxJumps: 10, relocationsPerPass: 2 });
    assert.ok(!def.warnings.some((w) => /W345/.test(w)));
    const bad = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [KEYS[1]]: "highsec,highsec" } });
    assert.ok(bad.warnings.some((w) => w.startsWith(`${KEYS[1]}=`) && w.endsWith("- ignored")),
      bad.warnings.join(" | "));
    assert.strictEqual(bad.config.population.corps.home.secClasses, "highsec,lowsec");
    const good = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [KEYS[1]]: "lowsec, highsec", [KEYS[2]]: "99" } });
    assert.deepStrictEqual([good.config.population.corps.home.secClasses,
      good.config.population.corps.home.relocateMaxJumps], ["lowsec, highsec", 20]);
    assert.deepStrictEqual(settingsWith({ home: { enabled: true, secClasses: "lowsec, highsec" } }).corps.home
      .secClasses, ["highsec", "lowsec"]);
    const w345 = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [KEYS[0]]: "1" } }).warnings;
    assert.ok(w345.some((w) => w.endsWith("(W345)")), w345.join(" | "));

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

    const homes = homesOf([[30, 60], [10, 60], [20, 30]]);
    const over = { leavePermille: 20, membersMin: 2 };
    const base = settingsWith(corpsBase(over));
    const { home: _unused, ...rawCorps } = base.corps;
    const bare = { ...base, corps: Object.freeze(rawCorps) };
    const tuned = settingsWith(corpsBase({ ...over, home: { enabled: false, secClasses: "highsec",
      relocateMaxJumps: 1, relocationsPerPass: 16 } }));
    assert.strictEqual(tuned.corps.home.enabled, false);
    const a = harness(bare, homes, [nullsecCorp(9)], { 1: 9 });
    const b = harness(tuned, homes, [nullsecCorp(9)], { 1: 9 });
    run(a, 0, 12);
    run(b, 0, 12);
    const maxId = a.svc.getStatus().maxIdSeen;
    assert.ok(maxId >= 9);
    assert.strictEqual(b.svc.getStatus().maxIdSeen, maxId);
    for (let id = 1; id <= maxId; id += 1) {
      assert.deepStrictEqual(b.svc.membersOf(id), a.svc.membersOf(id));
      assert.deepStrictEqual(b.svc.corp(id), a.svc.corp(id));
    }
    assert.strictEqual(a.svc.corp(9).homeId, F.sid(11));
    assert.deepStrictEqual(b.counters, a.counters);
    assert.ok(a.counters["corps.founded"] > 0);
    const sa = a.svc.getStatus();
    const sb = b.svc.getStatus();
    assert.deepStrictEqual([sb.home, sb.lastStep], [undefined, sa.lastStep]);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(sb.lastStep, "relocations"), false);
    assert.strictEqual(b.svc.approxBytes(), a.svc.approxBytes());
  });
};
