"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { planDefense } = require("../../lib/highsecLife/traffic/fleetDefensePlan");
const { grudgeTargetsOf } = require("../../lib/highsecLife/traffic/fleetGrudge");
const { YIELD_HULL_GROUPS } = require("../../lib/highsecLife/data/fleetYield");
const { MINING_RATE_GROUPS, createMiningRates, fleetRatePermille } = require("../../lib/economy/mining/rates");
const CIV = require("../../lib/adapter/data/civilianLiveProfiles");
const esc = require("./trafficFleetEscort.test").harness;
const own = require("./trafficFleetOwners.test").harness;

const MOD_DIR = path.resolve(__dirname, "..", "..");
const CORP = 777;
const PLAYER_SHIP = 1e9;
const DEFAULTS = resolveConfig({ modDir: MOD_DIR, env: {} }).config;
const RATES = createMiningRates(DEFAULTS.mining);
const GROUP_BY_PROFILE = new Map(Object.entries(YIELD_HULL_GROUPS).map(([k, g]) => [CIV.civilianProfileId(k), g]));
const YIELD_FEEDS = Object.freeze({ yieldRateOf: (comp) => Number(fleetRatePermille(comp, RATES).sum),
  yieldGroupOf: (profileId) => GROUP_BY_PROFILE.get(profileId) || null });

const E = Object.freeze({ escortLockCounts: false, escortMaxEngageMs: 60000, escortHoldMs: 10000,
  escortCoverTargets: 2 });

function planInput(extra) {
  return { now: 1000, E, fleeing: false, hits: [], newHits: [], locks: [], rats: [], escorts: [],
    escortHits: new Set(), engage: new Map(), readyIds: [11, 12], ...(extra || {}) };
}

function fleetRecords(fn) {
  const seen = new Set();
  const orig = Map.prototype.set;
  Map.prototype.set = function set(k, v) {
    if (v && typeof v === "object" && Array.isArray(v.bargeIds)) seen.add(v);
    return orig.call(this, k, v);
  };
  try {
    return { out: fn(() => [...seen]) };
  } finally {
    Map.prototype.set = orig;
  }
}

function grudgeRun(grudgeEnabled, grudgesOf) {
  return fleetRecords((fleets) => {
    const h = esc.harness({ fleet: esc.ESC({ grudgeEnabled }), feeds: grudgeEnabled ? { grudgesOf } : {} });
    esc.toBelt(h);
    for (const f of fleets()) f.org = { orgId: 5, corporationId: CORP, origin: "free" };
    const mark = h.calls.length;
    h.step(1);
    h.step(1000);
    return { h, mark };
  }).out;
}

function yieldRun(feeds, between) {
  return fleetRecords((fleets) => {
    const h = esc.harness({ fleet: esc.F({ yieldEnabled: true }), feeds: { ...YIELD_FEEDS, ...feeds } });
    esc.toBelt(h);
    const [fleet] = fleets();
    const startMs = fleet.yield ? fleet.yield.minedMs : 0;
    for (let i = 0; i < 3; i += 1) h.step(5000);
    if (between) between(h, fleet);
    h.alive.clear();
    for (let i = 0; i < 3; i += 1) h.step(1000);
    return { h, fleet, startMs };
  }).out;
}

module.exports = ({ test }) => {
  test("G1 planDefense with a grudge orders a player target on the grudge ship and flees; an empty grudge list "
    + "equals no field; grudgeTargetsOf skips capsule, cloak, warp, range and foreign owners and sorts by heat", () => {
    const one = planDefense(planInput({ grudges: [{ aggressorId: 501, characterId: 91 }] }));
    assert.deepStrictEqual([one.flee, one.orders.map((o) => [o.escortId, o.targetId, o.cls])],
      [true, [[11, 501, "player"], [12, 501, "player"]]]);
    assert.deepStrictEqual(planDefense(planInput({ grudges: [] })), planDefense(planInput()));
    const held = planDefense(planInput({ now: 50000, escorts: [{ entityId: 11, alive: true }],
      engage: new Map([[11, { targetId: 501, cls: "player", since: 45000, lastThreatAt: 1 }]]),
      grudges: [{ aggressorId: 501, characterId: 91 }] }));
    assert.deepStrictEqual([held.releases, held.refresh], [[], [11]], "a held grudge refreshes the engagement");

    const at = (x) => ({ x, y: 0, z: 0 });
    const p = (characterId, entityId, x, more) => ({ characterId, entityId, position: at(x), inWarp: false,
      cloaked: false, capsule: false, ...(more || {}) });
    const heat = new Map([[1, [{ ownerId: CORP, heat: 40 }]], [2, [{ ownerId: CORP, heat: 90 }]],
      [3, [{ ownerId: CORP, heat: 99 }]], [4, [{ ownerId: CORP, heat: 99 }]], [5, [{ ownerId: CORP, heat: 99 }]],
      [6, [{ ownerId: CORP, heat: 99 }]], [7, [{ ownerId: 888, heat: 99 }]], [8, [{ ownerId: CORP, heat: 40 }]]]);
    const got = grudgeTargetsOf({ players: [p(1, 101, 100), p(2, 102, 200), p(3, 103, 0, { capsule: true }),
      p(4, 104, 0, { cloaked: true }), p(5, 105, 0, { inWarp: true }), p(6, 106, 60000), p(7, 107, 0),
      p(8, 108, 50), p(9, null, 0)], ownerIds: new Set([CORP]), grudgesOf: (id) => heat.get(id) || [],
    center: at(0), meters: 50000, maxTargets: 4 });
    assert.deepStrictEqual(got, [{ aggressorId: 102, characterId: 2, ownerId: CORP, heat: 90 },
      { aggressorId: 108, characterId: 8, ownerId: CORP, heat: 40 },
      { aggressorId: 101, characterId: 1, ownerId: CORP, heat: 40 }]);
    assert.deepStrictEqual(grudgeTargetsOf({ players: [p(1, 101, 0)], ownerIds: new Set([CORP]),
      grudgesOf: () => { throw new Error("boom"); }, center: at(0), meters: 50000, maxTargets: 4 }), []);
    assert.deepStrictEqual(grudgeTargetsOf({ players: null, ownerIds: new Set([CORP]), grudgesOf: () => [],
      center: at(0), meters: 1, maxTargets: 1 }), []);
  });

  test("G2 a fleet of a corporation with a grudge against a player near the belt sends the escorts on his ship and "
    + "the barges away; without a grudge the scene calls equal the flag off", () => {
    const asked = [];
    const on = grudgeRun(true, (id) => {
      asked.push(id);
      return [{ ownerId: CORP, heat: 80, tier: "HOSTILE" }];
    });
    const orders = on.h.since(on.mark, "orderEscortAttack");
    assert.deepStrictEqual(orders[0][1], [{ escortId: esc.E1, targetId: PLAYER_SHIP },
      { escortId: esc.E2, targetId: PLAYER_SHIP }]);
    const warped = on.h.since(on.mark, "warpTo").map((a) => a[1]).sort();
    assert.deepStrictEqual(warped, [esc.ORCA, esc.B1, esc.B2]);
    const ec = on.h.mf().escort.counters;
    assert.ok(ec.grudgeSeen >= 1 && ec.ordered === 2, JSON.stringify(ec));
    assert.ok(on.h.mf().counters.grudgeChecks >= 1);
    assert.ok(asked.every((id) => id === 1) && asked.length <= 2, "one lookup per player per system pass");

    const quiet = grudgeRun(true, () => []);
    const off = grudgeRun(false, null);
    assert.strictEqual(JSON.stringify(quiet.h.calls), JSON.stringify(off.h.calls));
    assert.strictEqual(off.h.mf().escort.counters.grudgeSeen, 0);
  });

  test("Y1 the mining time of a fleet gives one yield record per stage with the idempotency key and m3 from the "
    + "mining rates; a second sweep sends nothing; no sink only counts", () => {
    assert.ok(Object.values(YIELD_HULL_GROUPS).every((g) => Object.prototype.hasOwnProperty.call(MINING_RATE_GROUPS,
      g)));
    const recs = [];
    const sink = { recordFleetYield: (rec) => {
      recs.push(rec);
      return { ok: true };
    } };
    const run = yieldRun(sink);
    const sum = Number(fleetRatePermille([{ hullGroup: "mining_barge", count: 2 }, { hullGroup: "orca", count: 1 }],
      RATES).sum);
    assert.strictEqual(recs.length, 1, JSON.stringify(recs));
    const [rec] = recs;
    const f = run.fleet;
    assert.strictEqual(rec.key, `mfy:${esc.SYS}:${f.createdAt}:${f.fleetId}:0`);
    assert.strictEqual(rec.minedMs - run.startMs, 15000);
    assert.strictEqual(rec.m3, Math.floor(sum * rec.minedMs / 60000 / 1000));
    assert.ok(rec.m3 > 0);
    run.h.step(5000);
    run.h.step(5000);
    assert.strictEqual(recs.length, 1, "the ended fleet is not sent again");
    const c = run.h.mf().counters;
    assert.deepStrictEqual([c.yieldRecords, c.yieldNoSink, c.yieldM3, c.yieldUnknownHull], [1, 0, rec.m3, 0]);

    const staged = [];
    yieldRun({ recordFleetYield: (r) => {
      staged.push(r);
      return { ok: true };
    } }, (h, fleet) => {
      fleet.stage = 1;
      h.step(5000);
      h.step(5000);
    });
    assert.deepStrictEqual(staged.map((r) => [r.stage, r.key.endsWith(`:${r.stage}`)]), [[0, true], [1, true]]);
    assert.ok(staged[1].m3 > 0 && staged[1].minedMs === 5000, JSON.stringify(staged[1]));

    const bare = yieldRun({});
    const bc = bare.h.mf().counters;
    assert.deepStrictEqual([bc.yieldNoSink, bc.yieldRecords, bc.failed], [1, 0, 0]);
    assert.ok(bc.yieldM3 > 0);
  });

  test("L1 owners on: a group member whose pilot crews a fleet barge in the system gets no second ship and is "
    + "counted; owners off keeps the old member spawn", () => {
    const leader = { ...own.rig.cand(11, "MINER", "NONE", 0, 0), shipTypeId: own.VENTURE };
    const members = [own.gm(2, own.RETRIEVER), own.gm(13, own.VENTURE)];
    const run = (ownersEnabled) => {
      const pop = own.population([], { localIds: [1, 2, 3, 4], groups: new Map([[11, members]]) });
      const h = own.harness({ fleet: own.F({ ownersEnabled }), pop, registry: own.fakeRegistry(own.CHAR_ORG,
        own.POP_ORG), speakers: own.LOCAL_CHARS, groupSpawn: { spacingMeters: 500 } });
      h.step(0);
      h.step(0);
      const before = h.spawned.length;
      pop.cands = [leader];
      h.step(own.rig.LIVE_ON.spawnGapMs);
      const fresh = h.spawned.slice(before).map((s) => h.traffic.presentedOf(s.entityId));
      return { h, fresh, crewed: h.counters().pilotCrewed, pop };
    };
    const on = run(true);
    const oc = on.h.counters();
    assert.deepStrictEqual([on.crewed, oc.groupFleetFallback, oc.groupMemberSpawned, on.fresh.length], [2, 1, 1, 2],
      "skipped once in the group fleet plan and once in the loose member spawn of the fallback");
    const off = run(false);
    assert.deepStrictEqual([off.crewed, off.h.counters().groupMemberSpawned, off.fresh.length], [0, 2, 3]);
  });

  test("C1 config: grudge and yield defaults, a bad grudgeMinTier is ignored with a warning, W306 variants", () => {
    const env0 = { EVEJS_DATA_ROOT: os.tmpdir() };
    const K = "EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_";
    const def = resolveConfig({ modDir: MOD_DIR, env: env0 });
    const mf = def.config.highsecLife.traffic.miningFleet;
    assert.deepStrictEqual([mf.grudgeEnabled, mf.grudgeMinTier, mf.grudgeMeters, mf.yieldEnabled, mf.yieldMaxStepMs],
      [false, "HOSTILE", 50000, false, 60000]);
    assert.ok(!def.warnings.some((w) => /W306/.test(w)));
    const bad = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [`${K}GRUDGE_MIN_TIER`]: "BAD" } });
    assert.ok(bad.warnings.some((w) => /GRUDGE_MIN_TIER.* - ignored/.test(w)), JSON.stringify(bad.warnings));
    assert.strictEqual(bad.config.highsecLife.traffic.miningFleet.grudgeMinTier, "HOSTILE");
    const w306 = (extra) => resolveConfig({ modDir: MOD_DIR, env: { ...env0, ...extra } }).warnings
      .filter((w) => /W306/.test(w));
    const grudge = { [`${K}GRUDGE_ENABLED`]: "1" };
    const wired = { ...grudge, [`${K}ENABLED`]: "1", [`${K}ESCORT_ENABLED`]: "1",
      EVEJS_LNE_CORP_MEMORY_ENABLED: "1", EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_REGISTRY_FLEET_CORP: "1" };
    assert.deepStrictEqual(w306(wired), []);
    const drop = (k) => {
      const out = { ...wired };
      delete out[k];
      return out;
    };
    assert.ok(w306(drop(`${K}ESCORT_ENABLED`)).every((w) => /grudgeEnabled.*escortEnabled - no effect/.test(w)));
    assert.strictEqual(w306(drop(`${K}ESCORT_ENABLED`)).length, 1);
    const noCm = w306(drop("EVEJS_LNE_CORP_MEMORY_ENABLED"));
    assert.ok(noCm.length === 1 && /no grudges are read/.test(noCm[0]), noCm.join(" | "));
    const noCorp = w306(drop("EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_REGISTRY_FLEET_CORP"));
    assert.ok(noCorp.length === 1 && /fleets have no corporation/.test(noCorp[0]), noCorp.join(" | "));
    const y = w306({ [`${K}YIELD_ENABLED`]: "1" });
    assert.ok(y.length === 1 && /yieldEnabled.*no effect/.test(y[0]), y.join(" | "));
    assert.deepStrictEqual(w306({ [`${K}YIELD_ENABLED`]: "1", [`${K}ENABLED`]: "1" }), []);
  });
};
