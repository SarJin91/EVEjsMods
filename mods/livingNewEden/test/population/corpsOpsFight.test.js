"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { resolveConfig } = config;
const { findCompose } = require("../config/composeKeys.test");
const { loadDriver } = require("../notices/storeHelper");
const { createRng, deriveSeed } = require("../../lib/util/rng");
const corpRules = require("../../lib/population/corps/rules");
const { STATE, ARCHETYPE } = require("../../lib/population/schema");
const { createCorpsService } = require("../../lib/population/corps/service");
const { createPopulationService } = require("../../lib/population/service");
const { CORP_STATE, FOCUS, OPS_STATE, OPS_CLASS, OPS_ACTOR_BASE, FIGHT_DEFAULTS } =
  require("../../lib/population/corps/schema");
const { killKey } = require("../../lib/world/liberation/schema");
const { generateName } = require("../../lib/freeCorps/names");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const { harness: L } = require("../world/liberation.test");
const { harness: H } = require("../battle/settlement.test");
const F = require("./fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SEED = 5151;
const T0 = 1700000000000;
const MIN = 60000;
const PIRATE = 500019;
const TARGET = F.sid(11);

const corpsBase = (over) => ({ enabled: true, targetCorps: 0, foundPerPass: 0, foundingIntervalMs: 1000,
  maxCorpsPerPass: 16, reviewMs: MIN, scanPerReview: 64, recruitsPerReview: 0, leavePermille: 0, membersMin: 1,
  membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
  dissolveAfterMs: 3 * MIN, retentionMs: 3600000, flushRowsPerSlice: 100, maxNameAttempts: 8, ...over });

const settingsWith = (corps) => F.settings({ enabled: true, context: { enabled: true },
  standings: { enabled: true }, corps });

const fightOps = (fight, over = {}) => ({ enabled: true, minMembers: 2, minBorderJumps: 1, presenceJumps: 0,
  minPresence: 2, claimReviews: 2, holdGraceReviews: 2, stagingMaxReviews: 10, cooldownMs: 2 * MIN,
  fight: { enabled: true, killsPerMemberPermille: 1000, killsMaxPerReview: 3, lossPermilleContested: 0,
    lossPermillePirate: 0, lossesMaxPerReview: 10, reportsPerPass: 2, outboxMax: 256, ...fight }, ...over });

const corpRow = (corpId) => ({ corpId, name: `Fight ${corpId}`, ticker: `F${corpId}`, focus: FOCUS.PVE,
  state: CORP_STATE.ACTIVE, homeId: F.sid(8), regionId: 20, profile: 0, ceoPilotId: 1, members: 6, seq: 0,
  foundedAt: T0 - MIN, nextAt: T0, lowSince: 0, endedAt: 0, version: 1 });

function countingRng(seed) {
  const base = createRng(seed);
  const rng = { draws: 0, nextFloat() {
    rng.draws += 1;
    return base.nextFloat();
  }, nextInt(a, b) {
    rng.draws += 1;
    return base.nextInt(a, b);
  } };
  return rng;
}

function harness(S, o = {}) {
  const graph = F.fakeGraph();
  const table = o.table ? o.table(F.table(S, graph)) : F.table(S, graph);
  const pos = new Map();
  const states = new Map();
  const classes = new Map();
  const counters = {};
  const podCalls = [];
  const reports = [];
  const corp = new Int32Array(9);
  for (let id = 1; id <= 6; id += 1) corp[id] = 1;
  const pilots = { capacity: 8, size: () => 8, has: (id) => id >= 1 && id <= 8, homeOf: () => F.sid(8),
    corpOf: (id) => corp[id], setCorp: (id, c) => { corp[id] = c; }, archetypeOf: () => ARCHETYPE.RATTER,
    systemOf: (id) => pos.get(id) || F.sid(8), stateOf: (id) => states.get(id) || STATE.ACTIVE };
  const cx = { opsClassOf: (id) => (classes.has(id) ? classes.get(id) : OPS_CLASS.FREE),
    pirateFactionOf: (id) => (classes.get(id) === OPS_CLASS.PIRATE ? PIRATE : 0),
    pirateThreatOf: (id) => (classes.get(id) === OPS_CLASS.PIRATE ? (o.threat || 2) : 0) };
  const make = (rowsIn, now) => {
    const svc = createCorpsService({ S, worldSeed: SEED, pilots, getTable: () => table, getGraph: () => graph,
      standings: { profileOfPilot: () => 0, distance: () => 0 },
      generateName: ({ corpId }) => ({ name: `Corp ${corpId}`, ticker: `C${corpId % 1000}` }),
      bump: (name, k = 1) => { counters[name] = (counters[name] || 0) + k; }, getContext: () => cx,
      podMember: (id, at) => {
        podCalls.push([id, at]);
        return o.podRefuse ? !o.podRefuse.has(id) : true;
      },
      reportKill: (kill) => {
        reports.push(kill);
        return o.report ? o.report(kill) : { ok: true, outcome: "APPLIED" };
      } });
    assert.strictEqual(svc.load(rowsIn, now).ok, true);
    return svc;
  };
  return { svc: make(o.rows || [corpRow(1)], T0), make, pos, states, classes, counters, podCalls, reports };
}

const step = (h, i) => h.svc.step(T0 + i * MIN);

function deployAtPirate(h) {
  step(h, 0);
  step(h, 1);
  assert.deepStrictEqual([h.svc.corp(1).opsSystemId, h.svc.corp(1).opsState], [TARGET, OPS_STATE.STAGING]);
  const before = h.svc.corp(1);
  h.classes.set(TARGET, OPS_CLASS.PIRATE);
  for (let id = 1; id <= 5; id += 1) h.pos.set(id, TARGET);
  step(h, 2);
  assert.strictEqual(h.svc.corp(1).opsState, OPS_STATE.DEPLOYED);
  return before;
}

module.exports = ({ test, skip }) => {
  test("FT1 population corps ops fight: the skirmish is deterministic, respects the limits and draws nothing without "
    + "a pirate", () => {
    const C = settingsWith(corpsBase({ ops: fightOps({ killsPerMemberPermille: 200, killsMaxPerReview: 10,
      lossPermilleContested: 20, lossPermillePirate: 500, lossesMaxPerReview: 3 }) })).corps;
    for (const threat of [0, 3]) {
      const rng = countingRng(1);
      assert.deepStrictEqual(corpRules.resolveOpsSkirmish(10, threat, rng, C), { kills: 0, losses: 0 });
      assert.strictEqual(rng.draws, 0);
    }
    const zero = countingRng(1);
    assert.deepStrictEqual(corpRules.resolveOpsSkirmish(0, 2, zero, C), { kills: 0, losses: 0 });
    assert.strictEqual(zero.draws, 0);
    const a = corpRules.resolveOpsSkirmish(7, 2, createRng(deriveSeed(SEED, "pcorp-ops", 1, 4)), C);
    const b = corpRules.resolveOpsSkirmish(7, 2, createRng(deriveSeed(SEED, "pcorp-ops", 1, 4)), C);
    assert.deepStrictEqual(a, b);
    let kills = 0;
    let contested = 0;
    for (let i = 0; i < 1000; i += 1) {
      const rng = countingRng(deriveSeed(SEED, "ft1", i));
      const r = corpRules.resolveOpsSkirmish(7, 2, rng, C);
      assert.strictEqual(rng.draws, 2);
      assert.ok(r.kills >= 1 && r.kills <= 2 && r.losses === 3, JSON.stringify(r));
      kills += r.kills;
      contested += corpRules.resolveOpsSkirmish(7, 1, createRng(deriveSeed(SEED, "ft1c", i)), C).losses;
      const big = corpRules.resolveOpsSkirmish(200, 2, createRng(deriveSeed(SEED, "ft1b", i)), C);
      assert.deepStrictEqual(big, { kills: 10, losses: 3 });
      assert.ok(corpRules.resolveOpsSkirmish(2, 2, createRng(deriveSeed(SEED, "ft1s", i)), C).losses <= 2);
    }
    assert.ok(kills >= 1300 && kills <= 1500, `kills ${kills}`);
    assert.ok(contested >= 90 && contested <= 190, `contested losses ${contested}`);

    const ids = [9, 3, 7, 1, 5];
    const p1 = corpRules.pickCasualties(ids, 3, createRng(7));
    assert.deepStrictEqual(p1, corpRules.pickCasualties([...ids].reverse(), 3, createRng(7)));
    assert.strictEqual(new Set(p1).size, 3);
    assert.ok(p1.every((id) => ids.includes(id)));
    assert.deepStrictEqual(corpRules.pickCasualties(ids, 9, createRng(7)).sort((x, y) => x - y), [1, 3, 5, 7, 9]);
    assert.deepStrictEqual(corpRules.pickCasualties(ids, 0, createRng(7)), []);

    const kill = corpRules.opsKillOf(4, TARGET, PIRATE, T0, 6, 2, C);
    assert.deepStrictEqual(kill, { characterId: OPS_ACTOR_BASE + 4, victimFactionId: PIRATE, systemId: TARGET,
      atMs: T0, victimId: 63, virtual: true });

    const staging = { state: OPS_STATE.STAGING, progress: 9, since: 5 };
    const timeout = corpRules.nextOpsState(staging, { cls: OPS_CLASS.UNKNOWN, presence: 9, now: 50 }, C);
    assert.deepStrictEqual([timeout.state, timeout.reason], [OPS_STATE.COOLDOWN, "STAGING_TIMEOUT"]);
    const wait = corpRules.nextOpsState({ ...staging, progress: 1 }, { cls: OPS_CLASS.UNKNOWN, presence: 9, now: 50 },
      C);
    assert.deepStrictEqual([wait.state, wait.progress], [OPS_STATE.STAGING, 2], "no deploy on an unknown class");
  });

  test("FT2 population corps ops fight: kills go to the outbox with stable keys, the drain sends at most "
    + "reportsPerPass, and a replayed review after a restart reports duplicates", () => {
    const seen = new Set();
    const report = (k) => {
      const key = killKey(k.systemId, k.characterId, k.victimFactionId, k.atMs, k.victimId);
      if (seen.has(key)) return { ok: true, outcome: "DUPLICATE" };
      seen.add(key);
      return { ok: true, outcome: "APPLIED" };
    };
    const S = settingsWith(corpsBase({ ops: fightOps({}) }));
    const h = harness(S, { report });
    const before = deployAtPirate(h);
    assert.deepStrictEqual([h.counters["corps.ops.fight.skirmishes"], h.counters["corps.ops.fight.kills"]], [1, 3]);
    assert.deepStrictEqual(h.svc.getStatus().ops.fight, { outbox: 3, lastRefusal: null });
    assert.strictEqual(h.svc.opsPending(), true);
    assert.strictEqual(h.svc.drainOps(T0 + 2 * MIN), 2);
    assert.strictEqual(h.svc.drainOps(T0 + 2 * MIN), 1);
    assert.deepStrictEqual([h.svc.opsPending(), h.svc.drainOps(T0), h.counters["corps.ops.fight.killsApplied"]],
      [false, 0, 3]);
    const seq = h.svc.corp(1).seq;
    assert.deepStrictEqual(h.reports.map((k) => [k.characterId, k.atMs, k.victimId, k.virtual, k.rewardable]),
      [1, 2, 3].map((v) => [OPS_ACTOR_BASE + 1, T0 + 2 * MIN, seq * 3 + v, true, undefined]));

    h.svc = h.make([before], T0 + 2 * MIN);
    step(h, 2);
    assert.strictEqual(h.svc.corp(1).seq, seq);
    while (h.svc.opsPending()) h.svc.drainOps(T0 + 2 * MIN);
    assert.deepStrictEqual([h.counters["corps.ops.fight.killsDuplicate"], h.counters["corps.ops.fight.killsApplied"]],
      [3, 3]);

    let calls = 0;
    const outcomes = [{ ok: false, reason: "LIBERATION_UNAVAILABLE" }, null, { ok: true, outcome: "RATE_LIMITED" },
      { ok: true, outcome: "NOT_CONTROLLER" }];
    const small = harness(S, { report: () => {
      calls += 1;
      if (calls === 2) throw new Error("boom");
      return outcomes[calls - 1];
    } });
    const tiny = harness(settingsWith(corpsBase({ ops: fightOps({ outboxMax: 2 }) })));
    deployAtPirate(tiny);
    assert.deepStrictEqual([tiny.counters["corps.ops.fight.kills"], tiny.counters["corps.ops.fight.outboxFull"],
      tiny.svc.getStatus().ops.fight.outbox], [2, 1, 2]);
    deployAtPirate(small);
    step(small, 3);
    assert.strictEqual(small.svc.getStatus().ops.fight.outbox, 6);
    small.svc.drainOps(T0);
    small.svc.drainOps(T0);
    assert.deepStrictEqual(["killsUnreported", "killsRateLimited", "killsIgnored"]
      .map((k) => small.counters[`corps.ops.fight.${k}`]), [2, 1, 1]);
    assert.deepStrictEqual(small.svc.getStatus().ops.fight, { outbox: 2, lastRefusal: "NOT_CONTROLLER" });

    const cut = harness(S, { table: (t) => ({ ...t, systemIds: t.systemIds.subarray(0, 2) }) });
    step(cut, 0);
    assert.deepStrictEqual([cut.svc.corp(1).opsState, cut.counters["corps.ops.noTarget"],
      cut.svc.getStatus().ops.lastReason, cut.svc.getStatus().ops.nearBorder],
    [OPS_STATE.NONE, 1, "BORDER_TRUNCATED", 0]);
  });

  test("FT3 population corps ops fight: losses pod only present active members that are not live owned, and the "
    + "pilot respawns at home", async () => {
    const S = settingsWith(corpsBase({ ops: fightOps({ killsPerMemberPermille: 0, lossPermillePirate: 1000 }) }));
    const h = harness(S, { podRefuse: new Set([2]) });
    h.states.set(5, STATE.DOCKED);
    deployAtPirate(h);
    assert.deepStrictEqual([h.counters["corps.ops.fight.losses"], h.counters["corps.ops.fight.podded"],
      h.counters["corps.ops.fight.podSkipped"], h.counters["corps.ops.fight.kills"]], [5, 3, 1, undefined]);
    assert.deepStrictEqual(h.podCalls.map(([id]) => id).sort((a, b) => a - b), [1, 2, 3, 4]);
    assert.ok(h.podCalls.every(([, at]) => at === T0 + 2 * MIN));
    const contested = harness(S, { threat: 1 });
    deployAtPirate(contested);
    assert.deepStrictEqual([contested.counters["corps.ops.fight.losses"], contested.podCalls.length],
      [undefined, 0], "lossPermilleContested 0");

    const driver = loadDriver();
    if (!driver.ok) {
      skip("FT3 population killVirtual on the real service", `no sqlite driver: ${driver.detail || driver.reason}`);
      return;
    }
    await F.withStore(driver, async (store) => {
      const graph = F.fakeGraph();
      const clock = { t: T0, now() { return this.t; } };
      const svc = createPopulationService({ store, worldSeed: SEED, clock,
        settings: F.settings({ enabled: true, size: 300, seedRowsPerSlice: 100, flushRowsPerSlice: 400,
          maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 100, near: { enabled: true, attractPermille: 0 },
          live: { trafficEnabled: true } }),
        getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph }) }), listStations: F.listStations,
        buildHubDistance, getPresence: () => ({ getVersion: () => 1, observedSystems: () => [],
          observedWithin: () => ({ ok: true, systems: [] }) }),
        yieldTurn: () => Promise.resolve(), nowMs: () => 0, liveMaxOwned: 12 });
      assert.deepStrictEqual(svc.killVirtual(1, F.sid(6), 0, T0), { ok: false, reason: "NOT_RUNNING" });
      assert.strictEqual(await svc.boot(), "running");
      let now = T0;
      let active = [];
      for (let k = 0; k < 200 && active.length < 2; k += 1) {
        now = T0 + k * 10000;
        svc.runPass(now);
        active = svc.listIn(F.sid(6), 300).filter((v) => v.state === "ACTIVE");
      }
      assert.ok(active.length >= 2, "two active pilots");
      const [victim, owned] = active;
      const claim = svc.claimLive(owned.pilotId, F.sid(6), now);
      assert.strictEqual(claim.ok, true, JSON.stringify(claim));
      assert.deepStrictEqual(svc.killVirtual(owned.pilotId, F.sid(6), owned.seq, now).reason, "LIVE_OWNED");
      assert.deepStrictEqual(svc.killVirtual(victim.pilotId, F.sid(1), victim.seq, now).reason, "NOT_IN_SYSTEM");
      assert.deepStrictEqual(svc.killVirtual(victim.pilotId, F.sid(6), victim.seq + 1, now).reason, "STALE");
      assert.deepStrictEqual(svc.killVirtual(999999, F.sid(6), 0, now).reason, "NO_PILOT");
      assert.deepStrictEqual(svc.killVirtual(victim.pilotId, F.sid(6), victim.seq, now),
        { ok: true, applied: true, state: "POD" });
      const pod = svc.pilot(victim.pilotId);
      assert.deepStrictEqual([pod.state, pod.seq], ["POD", victim.seq + 1]);
      assert.deepStrictEqual(svc.killVirtual(victim.pilotId, pod.systemId, pod.seq, now).reason, "POD");
      let after = pod;
      for (let k = 1; k < 400 && after.state === "POD"; k += 1) {
        svc.runPass(now + k * 10000);
        after = svc.pilot(victim.pilotId);
      }
      assert.notStrictEqual(after.state, "POD");
      assert.strictEqual(after.systemId, victim.homeId, "respawn at home");
      svc.stop();
    });
  });

  test("FT4 population corps ops fight config: defaults, W348, W349, compose keys and flag off without skirmish, "
    + "rng draw or pod", () => {
    const def = settingsWith(corpsBase({})).corps.ops.fight;
    assert.deepStrictEqual(def, { enabled: false, ...FIGHT_DEFAULTS });
    assert.strictEqual(settingsWith(corpsBase({ ops: { enabled: false, fight: { enabled: true } } })).corps.ops.fight
      .enabled, false);
    assert.strictEqual(settingsWith(corpsBase({ ops: fightOps({}) })).corps.ops.fight.enabled, true);

    const env0 = { EVEJS_DATA_ROOT: os.tmpdir() };
    const cfg = resolveConfig({ modDir: MOD_DIR, env: env0 });
    assert.deepStrictEqual(cfg.config.population.corps.ops.fight, { enabled: false, ...FIGHT_DEFAULTS });
    assert.ok(!cfg.warnings.some((w) => /W34[89]/.test(w)), cfg.warnings.join(" | "));
    const rows = config.SCHEMA.filter((r) => r.key.startsWith("population.corps.ops.fight."));
    assert.strictEqual(rows.length, 8);
    const KEYS = rows.map((r) => r.env);
    assert.strictEqual(KEYS[0], "EVEJS_LNE_POPULATION_CORPS_OPS_FIGHT_ENABLED");
    const on = { ...env0, EVEJS_LNE_POPULATION_CORPS_OPS_FIGHT_ENABLED: "1" };
    const w349 = resolveConfig({ modDir: MOD_DIR, env: on }).warnings;
    assert.ok(w349.some((w) => w.endsWith("ops.enabled - no skirmish (W349)")), w349.join(" | "));
    const opsOnEnv = { ...on, EVEJS_LNE_POPULATION_CORPS_OPS_ENABLED: "1" };
    const noW349 = resolveConfig({ modDir: MOD_DIR, env: opsOnEnv }).warnings;
    assert.ok(!noW349.some((w) => /W349/.test(w)), noW349.join(" | "));
    const libOff = resolveConfig({ modDir: MOD_DIR, env: { ...opsOnEnv, EVEJS_LNE_LIBERATION_ENABLED: "0" } })
      .warnings;
    assert.ok(libOff.some((w) => w.endsWith("kills are not reported, members are still lost (W349)")),
      libOff.join(" | "));
    const w348 = resolveConfig({ modDir: MOD_DIR, env: { ...opsOnEnv,
      EVEJS_LNE_LIBERATION_MAX_KILLS_PER_PLAYER_SYSTEM_HOUR: "5" } }).warnings;
    assert.ok(w348.some((w) => /killsMaxPerReview=10 above liberation\.maxKillsPerPlayerSystemHour=5 .*\(W348\)$/
      .test(w)), w348.join(" | "));
    const clamp = resolveConfig({ modDir: MOD_DIR, env: { ...env0,
      EVEJS_LNE_POPULATION_CORPS_OPS_FIGHT_OUTBOX_MAX: "0" } }).config.population.corps.ops.fight.outboxMax;
    assert.strictEqual(clamp, 1);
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

    const fail = () => {
      throw new Error("must not be called");
    };
    const offOps = fightOps({ enabled: false });
    const { fight: _drop, ...bareOps } = offOps;
    const run = (ops) => {
      const h = harness(settingsWith(corpsBase({ ops })), { report: fail });
      deployAtPirate(h);
      for (let i = 3; i < 8; i += 1) step(h, i);
      return h;
    };
    const a = run(bareOps);
    const b = run(offOps);
    assert.deepStrictEqual(b.counters, a.counters);
    assert.ok(Object.keys(b.counters).every((k) => !k.startsWith("corps.ops.fight.")));
    assert.deepStrictEqual([b.podCalls, b.reports], [[], []]);
    assert.deepStrictEqual(b.svc.getStatus(), a.svc.getStatus());
    assert.strictEqual(Object.prototype.hasOwnProperty.call(b.svc.getStatus().ops, "fight"), false);
    assert.deepStrictEqual([b.svc.opsPending(), b.svc.approxBytes(), b.svc.corp(1)],
      [false, a.svc.approxBytes(), a.svc.corp(1)]);
  });

  test("FT6 population corps ops fight wiring: the real population service deploys, drains at most reportsPerPass "
    + "kills per pass into getLiberation and pods members through killVirtual", async () => {
    const sqlite = loadDriver();
    if (!sqlite.ok) {
      skip("FT6 population corps ops fight wiring", `no sqlite driver: ${sqlite.detail || sqlite.reason}`);
      return;
    }
    const control = new Map([[TARGET, { controllerFactionId: PIRATE }]]);
    const sources = { pirateFactionIds: [PIRATE], hourCurvePermille: null, richVeinSystems: () => new Set(),
      readControl: (ids) => ({ ok: true, systems: ids.filter((id) => control.has(id)).map((id) => ({ systemId: id,
        controllerFactionId: null, occupationState: "STABLE", occupierFactionId: null, ...control.get(id) })) }),
      readOpenBattleSystems: () => ({ ok: true, systemIds: [] }), readOpenEvents: () => ({ ok: true, events: [] }),
      readWreckSystems: () => ({ ok: true, systemIds: [] }),
      readBelts: (ids) => ({ ok: true, counts: new Map(ids.map((id) => [id, 1])) }) };
    const ops = fightOps({ killsPerMemberPermille: 1000, lossPermillePirate: 1000, lossesMaxPerReview: 1,
      reportsPerPass: 1 }, { minMembers: 2, minBorderJumps: 0, presenceJumps: 1, minPresence: 1, deployPermille: 1000,
      deployArchetypes: "TRADER,MINER,RATTER,EXPLORER,COMMUTER", stagingMaxReviews: 50, freeWeight: 0,
      pirateWeight: 10000, jumpPenalty: 0, crowdPenalty: 0 });
    const corps = corpsBase({ targetCorps: 2, foundPerPass: 2, recruitsPerReview: 40, membersMin: 2, ops });
    await F.withStore(sqlite, async (store) => {
      const kills = [];
      let lib = { onNpcKill: (kill) => {
        kills.push(kill);
        return { ok: true, outcome: "APPLIED" };
      } };
      const svc = createPopulationService({ store, worldSeed: SEED, clock: { now: () => T0 }, generateName,
        settings: F.settings({ enabled: true, size: 300, seedRowsPerSlice: 400, flushRowsPerSlice: 400,
          maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 5000, context: { enabled: true },
          standings: { enabled: true }, corps }),
        getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph: F.fakeGraph() }) }),
        listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0,
        contextSources: sources, getLiberation: () => lib,
        standingFactions: [{ factionId: 500001, kind: "empire", homeRegionIds: [10] }, { factionId: PIRATE,
          kind: "pirate" }] });
      assert.strictEqual(await svc.boot(), "running", JSON.stringify(svc.getStatus()));
      const counters = () => svc.getStatus().counters;
      let maxPerPass = 0;
      const done = (c) => c["corps.ops.fight.killsApplied"] >= 2 && c["corps.ops.fight.podded"] >= 1;
      for (let k = 0; k < 2000 && !done(counters()); k += 1) {
        const before = kills.length;
        svc.runPass(T0 + k * 10000);
        maxPerPass = Math.max(maxPerPass, kills.length - before);
      }
      const c = counters();
      assert.ok(c["corps.ops.deployed"] >= 1 && c["corps.ops.fight.killsApplied"] >= 2, JSON.stringify(c));
      assert.strictEqual(maxPerPass, 1, "reportsPerPass");
      assert.ok(kills.every((x) => x.characterId > OPS_ACTOR_BASE && x.systemId === TARGET && x.virtual === true
        && x.victimFactionId === PIRATE), JSON.stringify(kills[0]));
      assert.ok(c["corps.ops.fight.podded"] >= 1, JSON.stringify(c));
      lib = null;
      for (let k = 2000; k < 4000 && !(counters()["corps.ops.fight.killsUnreported"] > 0); k += 1) {
        svc.runPass(T0 + k * 10000);
      }
      assert.ok(counters()["corps.ops.fight.killsUnreported"] > 0, JSON.stringify(counters()));
      assert.strictEqual(svc.corps().getStatus().ops.fight.lastRefusal, "LIBERATION_UNAVAILABLE");
      svc.stop();
    });
  });

  test("FT7 population corps ops restart: a member travelling to the pirate operation system rebuilds the lost route "
    + "through another hostile system instead of stopping", async () => {
    const sqlite = loadDriver();
    if (!sqlite.ok) {
      skip("FT7 population corps ops restart", `no sqlite driver: ${sqlite.detail || sqlite.reason}`);
      return;
    }
    const control = new Map([[F.sid(10), { controllerFactionId: PIRATE }], [TARGET, { controllerFactionId: PIRATE }]]);
    const sources = { pirateFactionIds: [PIRATE], hourCurvePermille: null, richVeinSystems: () => new Set(),
      readControl: (ids) => ({ ok: true, systems: ids.filter((id) => control.has(id)).map((id) => ({ systemId: id,
        controllerFactionId: null, occupationState: "STABLE", occupierFactionId: null, ...control.get(id) })) }),
      readOpenBattleSystems: () => ({ ok: true, systemIds: [] }), readOpenEvents: () => ({ ok: true, events: [] }),
      readWreckSystems: () => ({ ok: true, systemIds: [] }),
      readBelts: (ids) => ({ ok: true, counts: new Map(ids.map((id) => [id, 1])) }) };
    const ops = { enabled: true, minMembers: 2, minBorderJumps: 0, presenceJumps: 0, minPresence: 50,
      claimReviews: 2, holdGraceReviews: 2, stagingMaxReviews: 100, cooldownMs: 2 * MIN, deployPermille: 0,
      freeWeight: 0, pirateWeight: 10000, jumpPenalty: 0, crowdPenalty: 0 };
    const corps = corpsBase({ targetCorps: 2, foundPerPass: 2, recruitsPerReview: 40, membersMin: 2, ops });
    await F.withStore(sqlite, async (store) => {
      const make = () => createPopulationService({ store, worldSeed: SEED, clock: { now: () => T0 }, generateName,
        settings: F.settings({ enabled: true, size: 300, seedRowsPerSlice: 400, flushRowsPerSlice: 400,
          maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 5000, context: { enabled: true },
          standings: { enabled: true }, corps }),
        getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph: F.fakeGraph() }) }),
        listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0,
        contextSources: sources,
        standingFactions: [{ factionId: 500001, kind: "empire", homeRegionIds: [10] }, { factionId: PIRATE,
          kind: "pirate" }] });
      const first = make();
      assert.strictEqual(await first.boot(), "running", JSON.stringify(first.getStatus()));
      const openOf = (svc) => {
        const cs = svc.corps();
        for (let id = 1; id <= cs.getStatus().maxIdSeen; id += 1) {
          const c = cs.corp(id);
          if (c && c.opsState === OPS_STATE.STAGING && control.has(c.opsSystemId) && cs.membersOf(id).length > 0) {
            return c;
          }
        }
        return null;
      };
      let k = 0;
      for (; k < 400 && !openOf(first); k += 1) first.runPass(T0 + k * 10000);
      const op = openOf(first);
      assert.ok(op && (op.opsSystemId === TARGET || op.opsSystemId === F.sid(10)), JSON.stringify(op));
      const memberId = first.corps().membersOf(op.corpId)[0];
      const start = op.opsSystemId === TARGET ? F.sid(9) : F.sid(12);
      first.stop();
      const at = T0 + k * 10000;
      const due = at + 10 * MIN;
      const w = store.transaction("test.travel", (tx) => tx.prepare("UPDATE world_npc_pilots SET system_id = ?, "
        + "prev_id = 0, dest_id = ?, home_id = ?, state = ?, due_at = ? WHERE pilot_id = ?")
        .run(start, op.opsSystemId, F.sid(8), STATE.TRAVEL, due, memberId).changes);
      assert.ok(w.ok && Number(w.value) === 1, JSON.stringify(w));

      const second = make();
      assert.strictEqual(await second.boot(), "running", JSON.stringify(second.getStatus()));
      assert.strictEqual(openOf(second).opsSystemId, op.opsSystemId);
      const find = () => {
        for (let n = 1; n <= 12; n += 1) {
          const v = second.listIn(F.sid(n), 1000).find((x) => x.pilotId === memberId);
          if (v) return v;
        }
        return null;
      };
      const before = find();
      assert.deepStrictEqual([before.systemId, before.destId, before.state], [start, op.opsSystemId, "TRAVEL"]);
      const counters = () => second.getStatus().counters;
      for (let j = 0; j < 500 && !(counters().contextRefreshes > 0); j += 1) second.runPass(at + j * 1000);
      assert.ok(counters().contextRefreshes > 0 && find().seq === before.seq, JSON.stringify(find()));
      const noRoute = counters()["standing.routeRefused"];
      for (let j = 0; j < 20 && find().seq === before.seq; j += 1) second.runPass(due + j * 1000);
      const after = find();
      assert.ok(after.seq > before.seq, JSON.stringify(after));
      assert.strictEqual(counters()["standing.routeRefused"], noRoute);
      assert.deepStrictEqual([after.systemId, after.destId, after.state], [F.sid(10) === op.opsSystemId ? F.sid(11)
        : F.sid(10), op.opsSystemId, "TRAVEL"], "the member hops on along the rebuilt route");
      second.stop();
    });
  });

  const driver = H.loadDriver();
  const name = "FT5 population corps ops fight: the real liberation service applies a corp kill as a virtual kill "
    + "without a reward contribution and the second report is a duplicate";
  if (!driver.ok) {
    skip(name, `no sqlite driver: ${driver.detail || driver.reason}`);
    return;
  }
  test(name, () => H.withStore(driver, async (reopen) => {
    const { S, FACTION_B } = H;
    const shared = H.sharedOf();
    const env = L.bootLib(reopen(), shared, L.fakeStations([]),
      { EVEJS_LNE_LIBERATION_KILL_INFLUENCE_POINTS: "2.5", EVEJS_LNE_LIBERATION_VIRTUAL_KILL_PACING_ENABLED: "1" });
    assert.strictEqual(env.config.liberation.rewardsEnabled, true);
    L.seedSystem(env, S.N5, FACTION_B, { [FACTION_B]: 60 });
    const C = settingsWith(corpsBase({ ops: fightOps({}) })).corps;
    const kill = corpRules.opsKillOf(7, S.N5, FACTION_B, shared.clock.now(), 4, 0, C);
    const r = env.liberation.onNpcKill(kill);
    const again = env.liberation.onNpcKill(kill);
    assert.deepStrictEqual([r.ok, r.outcome, r.nextScore, again.outcome], [true, "APPLIED", 59.25, "DUPLICATE"],
      JSON.stringify(r));
    const st = env.liberation.getStatus().counters;
    assert.deepStrictEqual([st.applied, st.duplicates, st.virtualKillsScaled, st.contributions], [1, 1, 1, 0]);
    const rows = env.tx((db) => db.prepare("SELECT count(*) AS n FROM world_liberation_contributions").get().n);
    assert.strictEqual(Number(rows), 0);
  }));
};
