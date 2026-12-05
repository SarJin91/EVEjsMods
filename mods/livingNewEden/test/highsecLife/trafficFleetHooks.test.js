"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig, SCHEMA } = require("../../config");
const { findCompose } = require("../config/composeKeys.test");
const { planDefense } = require("../../lib/highsecLife/traffic/fleetDefensePlan");
const { grudgeTargetsOf } = require("../../lib/highsecLife/traffic/fleetGrudge");
const { YIELD_HULL_GROUPS } = require("../../lib/highsecLife/data/fleetYield");
const { MINING_RATE_GROUPS, createMiningRates, fleetRatePermille } = require("../../lib/economy/mining/rates");
const CIV = require("../../lib/adapter/data/civilianLiveProfiles");
const { WRECK_ORE_BY_BAND } = require("../../lib/highsecLife/data/fleetWreckOre");
const { bargeShares, pickOreType, rollCarry, syncGrant } = require("../../lib/highsecLife/traffic/fleetWreckOre");
const { createFleetRunner, FLEET_SCENE_METHODS } = require("../../lib/highsecLife/traffic/fleetRunner");
const { BANDS } = require("../../lib/highsecLife/schema");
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

const ORE_ON = Object.freeze({ yieldEnabled: true, wreckOreEnabled: true, wreckOreMaxM3: 3000, wreckOrePermille: 1000,
  wreckOreMaxM3PerSystemHour: 10000, wreckOreMaxM3PerHour: 50000, wreckOreSyncStepM3: 500 });
const soloRate = (group) => Number(fleetRatePermille([{ hullGroup: group, count: 1 }], RATES).sum);

function oreScene(over) {
  const o = over || {};
  const log = { fills: [], clears: [] };
  const extra = {
    fillCargo: (systemId, entityId, spec) => {
      log.fills.push([systemId, entityId, { ...spec }]);
      return o.fill ? o.fill(entityId, spec) : { ok: true, addedUnits: 1 };
    },
    clearCargo: (systemId, entityId, typeId) => {
      log.clears.push([systemId, entityId, typeId]);
      return { ok: true, removedUnits: 1, rows: 1, scanned: true };
    },
  };
  if (o.noClear) delete extra.clearCargo;
  return { log, extra };
}

function oreRun(fleetOver, sceneOver, body) {
  const sc = oreScene(sceneOver);
  let draws = 0;
  return fleetRecords((fleets) => {
    const h = esc.harness({ fleet: esc.F(fleetOver === undefined ? ORE_ON : fleetOver), feeds: YIELD_FEEDS,
      sceneExtra: sc.extra, rng: () => {
        draws += 1;
        return 0;
      } });
    esc.toBelt(h);
    const out = { h, fleets, log: sc.log, fleet: fleets()[0] };
    if (body) body(out);
    out.draws = draws;
    return out;
  }).out;
}

function sentTotal(log) {
  const top = new Map();
  for (const [, id, spec] of log.fills) top.set(id, Math.max(top.get(id) || 0, spec.maxM3));
  return [...top.values()].reduce((n, m) => n + m, 0);
}

function oreFarm(over, afterHour) {
  return oreRun({ ...ORE_ON, checkIntervalMs: 10000, ...over }, undefined, (r) => {
    const kill = () => {
      for (const f of r.fleets()) for (const id of [...f.bargeIds, f.boostId]) r.h.alive.delete(id);
    };
    for (let k = 0; k < 4; k += 1) {
      for (let i = 0; i < 12; i += 1) r.h.step(10000);
      kill();
      for (let i = 0; i < 6; i += 1) r.h.step(10000);
    }
    r.within = sentTotal(r.log);
    r.counters = r.h.mf().counters;
    if (afterHour) {
      r.mark = r.log.fills.length;
      r.h.clock.t += 3600000;
      for (let i = 0; i < 18; i += 1) r.h.step(10000);
    }
  });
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

  test("wreck-ore-config-defaults-warnings-and-compose-lines", () => {
    const env0 = { EVEJS_DATA_ROOT: os.tmpdir() };
    const K = "EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_";
    const mf = resolveConfig({ modDir: MOD_DIR, env: env0 }).config.highsecLife.traffic.miningFleet;
    assert.deepStrictEqual([mf.wreckOreEnabled, mf.wreckOreMaxM3, mf.wreckOrePermille, mf.wreckOreMaxM3PerSystemHour,
      mf.wreckOreMaxM3PerHour, mf.wreckOreSyncStepM3], [false, 3000, 500, 10000, 50000, 500]);
    const w306 = (extra) => resolveConfig({ modDir: MOD_DIR, env: { ...env0, ...extra } }).warnings
      .filter((w) => /W306/.test(w));
    const on = { [`${K}WRECK_ORE_ENABLED`]: "1" };
    const alone = w306(on);
    assert.ok(alone.length === 1 && /wreckOreEnabled without .*miningFleet\.enabled - no effect/.test(alone[0]),
      alone.join(" | "));
    assert.deepStrictEqual(w306({ ...on, [`${K}ENABLED`]: "1" }), []);
    for (const cap of ["WRECK_ORE_MAX_M3_PER_SYSTEM_HOUR", "WRECK_ORE_MAX_M3_PER_HOUR"]) {
      const zero = w306({ ...on, [`${K}ENABLED`]: "1", [`${K}${cap}`]: "0" });
      assert.ok(zero.length === 1 && /no ore is written/.test(zero[0]), zero.join(" | "));
    }
    const rows = SCHEMA.filter((row) => row.key.startsWith("highsecLife.traffic.miningFleet.wreckOre"));
    assert.strictEqual(rows.length, 6);
    const composeFile = findCompose();
    if (!composeFile) return;
    const text = fs.readFileSync(composeFile, "utf8");
    const missing = rows.filter((row) => !text.includes(`${row.env}: \${${row.env}:-}`)).map((row) => row.env);
    assert.deepStrictEqual(missing, [], `no \${NAME:-} line: ${missing.join(", ")}`);
  });

  test("wreck-ore-table-and-pure-steps: every band has ore, shares split the barge part of the fleet rate, the "
    + "rolls are deterministic and the sync step waits for a full step or the hold cap", () => {
    for (const band of BANDS) {
      const list = WRECK_ORE_BY_BAND[band];
      assert.ok(Array.isArray(list) && list.length > 0, band);
      assert.ok(list.every((e) => Number.isSafeInteger(e.typeId) && e.typeId > 0 && e.weight > 0), band);
      assert.strictEqual(new Set(list.map((e) => e.typeId)).size, list.length, band);
    }
    const two = [{ entityId: 1, group: "mining_barge" }, { entityId: 2, group: "mining_barge" }];
    const bare = Number(fleetRatePermille([{ hullGroup: "mining_barge", count: 2 }], RATES).sum);
    const even = bargeShares({ bargeGroups: two, fleetRate: bare, boostSolo: 0, soloOf: soloRate });
    assert.deepStrictEqual([...even.values()], [bare / 2, bare / 2]);
    const boosted = Number(fleetRatePermille([{ hullGroup: "mining_barge", count: 2 }, { hullGroup: "orca", count: 1 }],
      RATES).sum);
    const withOrca = bargeShares({ bargeGroups: two, fleetRate: boosted, boostSolo: soloRate("orca"),
      soloOf: soloRate });
    assert.strictEqual([...withOrca.values()].reduce((n, v) => n + v, 0), boosted - soloRate("orca"));
    const solos = { mining_barge: 1000, orca: 500 };
    const mined = bargeShares({ bargeGroups: two, fleetRate: 2500, boostSolo: 500, soloOf: (g) => solos[g] });
    assert.deepStrictEqual([...mined.values()], [1000, 1000]);
    const unknown = bargeShares({ bargeGroups: [two[0], { entityId: 3, group: null }], fleetRate: 1000, boostSolo: 0,
      soloOf: soloRate });
    assert.deepStrictEqual([...unknown], [[1, 1000], [3, 0]]);

    const highsec = new Set(WRECK_ORE_BY_BAND.highsec.map((e) => e.typeId));
    for (let id = 1; id <= 20; id += 1) {
      const t = pickOreType(WRECK_ORE_BY_BAND, "highsec", id, 5000, 0);
      assert.ok(highsec.has(t) && t === pickOreType(WRECK_ORE_BY_BAND, "highsec", id, 5000, 0));
      assert.strictEqual(rollCarry(0, id, 5000, 0), false);
      assert.strictEqual(rollCarry(1000, id, 5000, 0), true);
      assert.strictEqual(rollCarry(500, id, 5000, 1), rollCarry(500, id, 5000, 1));
    }
    assert.strictEqual(pickOreType(WRECK_ORE_BY_BAND, "wormhole", 1, 5000, 0), null);
    assert.strictEqual(pickOreType(WRECK_ORE_BY_BAND, null, 1, 5000, 0), null);

    const W = { maxM3: 3000, syncStepM3: 500 };
    assert.deepStrictEqual(syncGrant({ milli: 400000, sentM3: 0 }, W, 1e9), { grant: 0, want: 400, cut: false });
    assert.deepStrictEqual(syncGrant({ milli: 3100000, sentM3: 2800 }, W, 1e9), { grant: 200, want: 3000, cut: false });
    assert.deepStrictEqual(syncGrant({ milli: 1000000, sentM3: 0 }, W, 300), { grant: 300, want: 1000, cut: true });
    assert.deepStrictEqual(syncGrant({ milli: 1000000, sentM3: 0 }, W, 0), { grant: 0, want: 1000, cut: true });
    assert.deepStrictEqual(syncGrant({ milli: 1000000, sentM3: 1000 }, W, 1e9), { grant: 0, want: 1000, cut: false });
  });

  test("wreck-ore-hold-is-the-barge-share-of-the-fleet-yield-and-the-hauler-unload-clears-it-once", () => {
    const run = oreRun(ORE_ON, undefined, (r) => {
      for (let i = 0; i < 3; i += 1) r.h.step(5000);
    });
    const { h, log, fleet } = run;
    const barges = [...fleet.ore.barges.entries()];
    assert.deepStrictEqual(barges.map(([id]) => id).sort(), [esc.B1, esc.B2]);
    const sum = barges.reduce((n, [, b]) => n + b.milli, 0);
    assert.ok(sum > 0 && sum <= fleet.yield.milli && fleet.yield.milli - sum <= barges.length,
      `${sum} ${fleet.yield.milli}`);
    const highsec = new Set(WRECK_ORE_BY_BAND.highsec.map((e) => e.typeId));
    assert.ok(log.fills.length >= 2, JSON.stringify(log.fills));
    for (const [systemId, id, spec] of log.fills) {
      assert.deepStrictEqual(Object.keys(spec).sort(), ["maxM3", "typeId"]);
      assert.ok(systemId === esc.SYS && highsec.has(spec.typeId) && spec.maxM3 <= ORE_ON.wreckOreMaxM3);
      assert.strictEqual(spec.typeId, fleet.ore.barges.get(id).typeId);
    }
    for (const [id, b] of barges) {
      assert.strictEqual(b.sentM3, Math.max(...log.fills.filter((f) => f[1] === id).map((f) => f[2].maxM3)));
    }
    const oldType = new Map(barges.map(([id, b]) => [id, b.typeId]));
    fleet.hauler = { cycles: 1 };
    h.step(5000);
    assert.deepStrictEqual(log.clears.map((c) => [c[0], c[1], c[2]]).sort((a, b) => a[1] - b[1]),
      [[esc.SYS, esc.B1, oldType.get(esc.B1)], [esc.SYS, esc.B2, oldType.get(esc.B2)]]);
    const mark = log.fills.length;
    h.step(5000);
    h.step(5000);
    assert.strictEqual(log.clears.length, 2, "one clear per unload");
    const fresh = log.fills.slice(mark);
    assert.ok(fresh.length >= 2, JSON.stringify(fresh));
    for (const [, id, spec] of fresh) {
      const b = fleet.ore.barges.get(id);
      assert.ok(b.cycle === 1 && spec.maxM3 <= Math.floor(b.milli / 1000), JSON.stringify([spec, b.milli]));
    }
    const c = h.mf().counters;
    assert.deepStrictEqual([c.wreckOreUnloads, c.wreckOreCleared, c.wreckOreClearFailed, c.wreckOreRefused],
      [1, 2, 0, 0]);
    assert.strictEqual(c.wreckOreM3, sentTotal({ fills: log.fills.slice(0, mark) }) + sentTotal({ fills: fresh }));
    assert.ok(h.mf().wreckOre && h.mf().wreckOre.global === c.wreckOreM3);
  });

  test("wreck-ore-failed-solo-rate-is-counted-not-cached-and-a-later-read-gives-the-barges-their-share", () => {
    let broken = true;
    let soloCalls = 0;
    const yieldRateOf = (comp) => {
      if (comp.length === 1 && comp[0].count === 1) {
        soloCalls += 1;
        if (broken) throw new Error("rates not ready");
      }
      return YIELD_FEEDS.yieldRateOf(comp);
    };
    const sc = oreScene();
    const run = fleetRecords((fleets) => {
      const h = esc.harness({ fleet: esc.F(ORE_ON), feeds: { ...YIELD_FEEDS, yieldRateOf }, sceneExtra: sc.extra });
      esc.toBelt(h);
      const fleet = fleets()[0];
      for (let i = 0; i < 3; i += 1) h.step(5000);
      const brokenMilli = [...fleet.ore.barges.values()].reduce((n, b) => n + b.milli, 0);
      const brokenCalls = soloCalls;
      const failed = h.mf().counters.failed;
      broken = false;
      for (let i = 0; i < 3; i += 1) h.step(5000);
      return { fleet, brokenMilli, brokenCalls, failed };
    }).out;
    assert.ok(run.brokenCalls > 0, "solo rate read while broken");
    assert.strictEqual(run.brokenMilli, 0);
    assert.ok(run.failed >= 1, `failed counter ${run.failed}`);
    assert.ok(soloCalls > run.brokenCalls, "solo rate read again after a failed call");
    const milli = [...run.fleet.ore.barges.values()].reduce((n, b) => n + b.milli, 0);
    assert.ok(milli > 0, `barge ore after the rates recover: ${milli}`);
  });

  test("wreck-ore-off-keeps-the-scene-calls-and-rng-draws-of-the-plain-fleet", () => {
    const body = (r) => {
      r.fleet.hauler = { cycles: 0 };
      for (let i = 0; i < 3; i += 1) r.h.step(5000);
      r.fleet.hauler.cycles = 1;
      r.h.step(5000);
      r.calls = JSON.stringify(r.h.calls);
    };
    const none = oreRun({ yieldEnabled: true }, undefined, body);
    const off = oreRun({ ...ORE_ON, wreckOreEnabled: false }, undefined, body);
    const zero = oreRun({ ...ORE_ON, wreckOrePermille: 0 }, undefined, body);
    for (const r of [none, off]) {
      assert.deepStrictEqual([r.log.fills.length, r.log.clears.length, "ore" in r.fleet, "wreckOre" in r.h.mf()],
        [0, 0, false, false]);
    }
    assert.strictEqual(off.calls, none.calls);
    assert.strictEqual(zero.calls, none.calls);
    assert.deepStrictEqual([off.draws, zero.draws], [none.draws, none.draws]);
    assert.deepStrictEqual([zero.log.fills.length, zero.log.clears.length], [0, 0]);
    assert.ok(zero.h.mf().counters.wreckOreSkipped >= 2);
  });

  test("wreck-ore-per-system-and-global-hour-caps-hold-over-killed-fleets", () => {
    const farm = oreFarm({ wreckOreMaxM3PerSystemHour: 4000 }, true);
    assert.ok(farm.fleets().length >= 4, `fleets ${farm.fleets().length}`);
    assert.ok(farm.within > 0 && farm.within <= 4000, `sent ${farm.within}`);
    assert.strictEqual(farm.counters.wreckOreM3, farm.within);
    assert.ok(farm.counters.wreckOreBudgetEmpty > 0);
    assert.ok(farm.log.fills.length > farm.mark, "the next hour writes again");
    const global = oreFarm({ wreckOreMaxM3PerSystemHour: 10000, wreckOreMaxM3PerHour: 2500 }, false);
    assert.ok(global.within > 0 && global.within <= 2500, `sent ${global.within}`);
    assert.ok(global.counters.wreckOreBudgetEmpty > 0);
  });

  test("wreck-ore-refusals-turn-one-barge-off-scene-not-loaded-retries-and-no-clear-seam-keeps-the-plain-fleet", () => {
    const steps = (r) => {
      for (let i = 0; i < 4; i += 1) r.h.step(5000);
    };
    const refusals = [() => ({ ok: false, reason: "WRITE_FAILED" }), () => {
      throw new Error("boom");
    }];
    for (const refuse of refusals) {
      const r = oreRun(ORE_ON, { fill: (id) => (id === esc.B1 ? refuse() : { ok: true }) }, steps);
      const b1 = r.fleet.ore.barges.get(esc.B1);
      assert.ok(b1.off && r.fleet.bargeIds.includes(esc.B1));
      assert.strictEqual(r.log.fills.filter((f) => f[1] === esc.B1).length, 1);
      assert.ok(r.log.fills.filter((f) => f[1] === esc.B2).length >= 1);
      assert.strictEqual(r.h.mf().counters.wreckOreRefused, 1);
    }
    let unloaded = 1;
    const later = oreRun(ORE_ON, { fill: () => {
      if (unloaded > 0) {
        unloaded -= 1;
        return { ok: false, reason: "SCENE_NOT_LOADED" };
      }
      return { ok: true };
    } }, steps);
    assert.ok([...later.fleet.ore.barges.values()].every((b) => !b.off && b.sentM3 > 0));
    assert.strictEqual(later.h.mf().counters.wreckOreRefused, 0);

    const lines = [];
    const fx = { left: () => 0, spend: () => {} };
    const hooks = new Proxy({}, { get: (_t, k) => {
      if (k === "fx") return fx;
      if (k === "log") return (line) => lines.push(line);
      return () => null;
    } });
    const scene = { ...Object.fromEntries(FLEET_SCENE_METHODS.map((n) => [n, () => null])), fillCargo: () => null };
    const made = createFleetRunner({ F: esc.F(ORE_ON), T: esc.T(), scene, ships: new Map(), rng: () => 0, hulls: [],
      hooks });
    assert.ok(made.ok);
    assert.deepStrictEqual(lines, ["mining fleet wreck ore off - MISSING_DEPS:scene.clearCargo"]);
    const blind = oreRun(ORE_ON, { noClear: true }, steps);
    const plain = oreRun({ yieldEnabled: true }, { noClear: true }, steps);
    assert.deepStrictEqual([blind.log.fills.length, "ore" in blind.fleet], [0, false]);
    assert.strictEqual(JSON.stringify(blind.h.calls), JSON.stringify(plain.h.calls));
    assert.strictEqual(blind.fleet.yield.milli, plain.fleet.yield.milli);
  });
};
