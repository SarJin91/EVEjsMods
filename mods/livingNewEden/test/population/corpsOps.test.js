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
const rules = require("../../lib/population/rules");
const corpRules = require("../../lib/population/corps/rules");
const { STATE, INTENT, ARCHETYPE } = require("../../lib/population/schema");
const { createCorpsService } = require("../../lib/population/corps/service");
const { CORP_STATE, FOCUS, OPS_STATE, OPS_CLASS, OPS_DEFAULTS, parseDeployArchetypes } =
  require("../../lib/population/corps/schema");
const { loadAllCorps, upsertCorpsInTx } = require("../../lib/population/corps/repository");
const { economyFieldsOf } = require("../../lib/population/corps/economy");
const { buildStandingTables } = require("../../lib/population/standings");
const { REL } = require("../../lib/population/data/standingRules");
const { createWorldContext } = require("../../lib/population/worldContext");
const F = require("./fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SEED = 4242;
const T0 = 1700000000000;
const MIN = 60000;
const AMARR = 500001;
const PIRATE = 500019;
const PIRATE_B = 500010;
const FACTIONS = Object.freeze([{ factionId: AMARR, kind: "empire", homeRegionIds: [10] },
  { factionId: 500004, kind: "empire", homeRegionIds: [] }, { factionId: PIRATE, kind: "pirate" },
  { factionId: PIRATE_B, kind: "pirate" }, { factionId: 500006, kind: "police", homeRegionIds: [20] }]);

const corpsBase = (over) => ({ enabled: true, targetCorps: 0, foundPerPass: 0, foundingIntervalMs: 1000,
  maxCorpsPerPass: 16, reviewMs: MIN, scanPerReview: 64, recruitsPerReview: 0, leavePermille: 0, membersMin: 1,
  membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
  dissolveAfterMs: 3 * MIN, retentionMs: 3600000, flushRowsPerSlice: 100, maxNameAttempts: 8, ...over });

const settingsWith = (corps, extra = {}) => F.settings({ enabled: true, context: { enabled: true },
  standings: { enabled: true }, corps, ...extra });

const opsOn = (over = {}) => ({ enabled: true, minMembers: 2, minBorderJumps: 1, presenceJumps: 0, minPresence: 2,
  claimReviews: 2, holdGraceReviews: 2, stagingMaxReviews: 10, cooldownMs: 2 * MIN, ...over });

function sources(control) {
  return {
    readControl: (ids) => ({ ok: true, systems: ids.filter((id) => control.has(id)).map((id) => ({ systemId: id,
      controllerFactionId: null, occupationState: "STABLE", occupierFactionId: null, ...control.get(id) })) }),
    readOpenBattleSystems: () => ({ ok: true, systemIds: [] }),
    readOpenEvents: () => ({ ok: true, events: [] }),
    richVeinSystems: () => new Set(),
    readWreckSystems: () => ({ ok: true, systemIds: [] }),
    readBelts: (ids) => ({ ok: true, counts: new Map(ids.map((id) => [id, 1])) }),
    pirateFactionIds: [PIRATE, PIRATE_B],
    hourCurvePermille: null,
  };
}

function ctxView(S, T, tables, control, steps = 50) {
  const wc = createWorldContext({ S, getTable: () => T, sources: sources(control),
    standing: { getTables: () => tables } });
  for (let i = 0; i < steps && !wc.step(T0).done; i += 1) {}
  return wc.view();
}

function profileWith(tables, factionId, rel) {
  const f = tables.factionIndex.get(factionId) - 1;
  for (let k = 0; k < tables.P; k += 1) if (tables.rel[k * tables.F + f] === rel) return k;
  throw new Error(`no profile with relation ${rel} to ${factionId}`);
}

function fakePilots(n, corpOfPilot, pos) {
  const corp = new Int32Array(n + 1);
  for (const [id, c] of Object.entries(corpOfPilot)) corp[Number(id)] = c;
  return { capacity: n, size: () => n, has: (id) => id >= 1 && id <= n, homeOf: () => F.sid(8),
    corpOf: (id) => corp[id], setCorp: (id, c) => { corp[id] = c; }, archetypeOf: () => ARCHETYPE.RATTER,
    systemOf: (id) => pos.get(id) || F.sid(8), stateOf: () => STATE.ACTIVE };
}

const corpRow = (corpId) => ({ corpId, name: `Ops ${corpId}`, ticker: `O${corpId}`, focus: FOCUS.PVE,
  state: CORP_STATE.ACTIVE, homeId: F.sid(8), regionId: 20, profile: 0, ceoPilotId: corpId * 2 - 1, members: 2, seq: 0,
  foundedAt: T0 - MIN, nextAt: T0, lowSince: 0, endedAt: 0, version: 1 });

function harness(S, corpOfPilot, rows) {
  const graph = F.fakeGraph();
  const table = F.table(S, graph);
  const pos = new Map();
  const classes = new Map();
  const counters = {};
  const pilots = fakePilots(8, corpOfPilot, pos);
  const cx = { opsClassOf: (id) => (classes.has(id) ? classes.get(id) : OPS_CLASS.FREE) };
  const make = (rowsIn, now) => {
    const svc = createCorpsService({ S, worldSeed: SEED, pilots, getTable: () => table, getGraph: () => graph,
      standings: { profileOfPilot: () => 0, distance: () => 0 },
      generateName: ({ corpId }) => ({ name: `Corp ${corpId}`, ticker: `C${corpId % 1000}` }),
      bump: (name, k = 1) => { counters[name] = (counters[name] || 0) + k; }, getContext: () => cx });
    assert.strictEqual(svc.load(rowsIn, now).ok, true);
    return svc;
  };
  return { svc: make(rows, T0), make, pilots, pos, classes, counters };
}

const step = (h, i) => h.svc.step(T0 + i * MIN);
const opsOf = (c) => [c.opsSystemId, c.opsState, c.opsProgress];

module.exports = ({ test, skip }) => {
  const S_CTX = F.settings({ context: { enabled: true }, standings: { enabled: true } });
  const T = F.table(S_CTX);
  const tables = buildStandingTables({ worldSeed: SEED, factions: FACTIONS, table: T, S: S_CTX });
  const enemy = profileWith(tables, PIRATE, REL.HOSTILE);
  const friend = profileWith(tables, PIRATE, REL.FRIENDLY);

  test("OP1 population corps ops: the world context classifies free, hostile pirate, friendly pirate, empire and "
    + "unknown systems", () => {
    const control = new Map([[F.sid(11), { controllerFactionId: PIRATE }], [F.sid(2), { controllerFactionId: AMARR }],
      [F.sid(12), { occupierFactionId: PIRATE }], [F.sid(9), { controllerFactionId: PIRATE, occupierFactionId: AMARR }]]);
    const view = ctxView(S_CTX, T, tables, control);
    const cls = (id, prof) => view.opsClassOf(id, prof);
    assert.deepStrictEqual([cls(F.sid(10), enemy), cls(F.sid(11), enemy), cls(F.sid(12), enemy)],
      [OPS_CLASS.FREE, OPS_CLASS.PIRATE, OPS_CLASS.PIRATE]);
    assert.deepStrictEqual([cls(F.sid(11), friend), cls(F.sid(2), enemy), cls(F.sid(9), enemy)],
      [OPS_CLASS.EXCLUDED, OPS_CLASS.EXCLUDED, OPS_CLASS.EXCLUDED]);
    assert.deepStrictEqual([cls(F.sid(10), friend), cls(F.sid(11), -1)], [OPS_CLASS.FREE, OPS_CLASS.EXCLUDED]);
    assert.strictEqual(cls(99999999, enemy), OPS_CLASS.UNKNOWN);
    assert.strictEqual(ctxView(S_CTX, T, tables, control, 0).opsClassOf(F.sid(10), enemy), OPS_CLASS.UNKNOWN);
    assert.deepStrictEqual([view.pirateFactionOf(F.sid(11)), view.pirateFactionOf(F.sid(12)),
      view.pirateFactionOf(F.sid(2)), view.pirateFactionOf(F.sid(10))], [PIRATE, PIRATE, 0, 0]);
    const route = [F.sid(6), F.sid(7), F.sid(8), F.sid(9), F.sid(10), F.sid(11)];
    assert.deepStrictEqual([view.hostileOnRoute(route, enemy, F.sid(6), {}),
      view.hostileOnRoute(route, enemy, F.sid(6), {}, F.sid(11))], [3, 3]);
    const tail = [F.sid(10), F.sid(11)];
    assert.deepStrictEqual([view.hostileOnRoute(tail, enemy, F.sid(6), {}),
      view.hostileOnRoute(tail, enemy, F.sid(6), {}, F.sid(11))], [1, -1]);
  });

  test("OP2 population corps ops: the target pick skips the border zone, prefers free over pirate by score, takes the "
    + "crowd penalty and breaks ties by lower id", () => {
    const S = settingsWith(corpsBase({ ops: opsOn({ pirateWeight: 600 }) }));
    const h = harness(S, { 1: 1, 2: 1 }, [corpRow(1)]);
    step(h, 0);
    assert.deepStrictEqual(opsOf(h.svc.corp(1)), [F.sid(11), OPS_STATE.STAGING, 0]);
    assert.strictEqual(h.counters["corps.ops.picked"], 1);
    assert.strictEqual(h.svc.getStatus().ops.nearBorder, 1);
    assert.strictEqual(h.svc.getStatus().lastStep.picks, 1);

    const zero = harness(settingsWith(corpsBase({ ops: opsOn({ minBorderJumps: 0 }) })), { 1: 1, 2: 1 }, [corpRow(1)]);
    step(zero, 0);
    assert.strictEqual(zero.svc.corp(1).opsSystemId, F.sid(10));

    const pirate = harness(S, { 1: 1, 2: 1 }, [corpRow(1)]);
    pirate.classes.set(F.sid(11), OPS_CLASS.PIRATE);
    step(pirate, 0);
    assert.strictEqual(pirate.svc.corp(1).opsSystemId, F.sid(12));

    const none = harness(S, { 1: 1, 2: 1 }, [corpRow(1)]);
    for (const n of [10, 11, 12]) none.classes.set(F.sid(n), OPS_CLASS.EXCLUDED);
    step(none, 0);
    assert.deepStrictEqual([opsOf(none.svc.corp(1)), none.counters["corps.ops.noTarget"]], [[0, OPS_STATE.NONE, 0], 1]);

    const deferred = harness(settingsWith(corpsBase({ ops: opsOn({ picksPerPass: 0 }) })), { 1: 1, 2: 1 },
      [corpRow(1)]);
    step(deferred, 0);
    assert.deepStrictEqual([deferred.svc.corp(1).opsState, deferred.counters["corps.ops.deferred"]],
      [OPS_STATE.NONE, 1]);
    const small = harness(S, { 1: 1 }, [corpRow(1)]);
    step(small, 0);
    assert.deepStrictEqual([small.svc.corp(1).opsState, small.counters["corps.ops.picked"]], [OPS_STATE.NONE, undefined]);

    const C = S.corps;
    const free = () => OPS_CLASS.FREE;
    const pairs = Int32Array.from([F.sid(11), 3, F.sid(12), 4]);
    assert.strictEqual(corpRules.pickOpsTarget(pairs, free, () => 0, C).systemId, F.sid(11));
    const crowded = corpRules.pickOpsTarget(pairs, free, (id) => (id === F.sid(11) ? 1 : 0), C);
    assert.deepStrictEqual([crowded.systemId, crowded.score], [F.sid(12), 1000 - 4 * 50]);
    const tie = Int32Array.from([F.sid(12), 3, F.sid(11), 3]);
    assert.strictEqual(corpRules.pickOpsTarget(tie, free, () => 0, C).systemId, F.sid(11));
    assert.strictEqual(corpRules.scoreOpsTarget({ systemId: 1, jumps: 2 }, OPS_CLASS.PIRATE, 0, C), 600 - 100);
    assert.strictEqual(corpRules.scoreOpsTarget({ systemId: 1, jumps: 2 }, OPS_CLASS.UNKNOWN, 0, C), -Infinity);
  });

  test("OP3 population corps ops: the operation goes staging, deployed, holding, loses the claim to a pirate, cools "
    + "down and resets, and a restart keeps the state and the crowd", () => {
    const S = settingsWith(corpsBase({ ops: opsOn() }));
    const h = harness(S, { 1: 1, 2: 1, 3: 2 }, [corpRow(1), corpRow(2)]);
    step(h, 0);
    step(h, 1);
    assert.deepStrictEqual(opsOf(h.svc.corp(1)), [F.sid(11), OPS_STATE.STAGING, 1]);
    assert.strictEqual(h.svc.corp(2).opsState, OPS_STATE.NONE);
    h.pos.set(1, F.sid(11));
    h.pos.set(2, F.sid(11));
    step(h, 2);
    assert.deepStrictEqual(opsOf(h.svc.corp(1)), [F.sid(11), OPS_STATE.DEPLOYED, 0]);
    assert.strictEqual(h.svc.corp(1).opsSince, T0 + 2 * MIN);
    step(h, 3);
    assert.deepStrictEqual(opsOf(h.svc.corp(1)), [F.sid(11), OPS_STATE.DEPLOYED, 1]);
    step(h, 4);
    assert.deepStrictEqual(opsOf(h.svc.corp(1)), [F.sid(11), OPS_STATE.HOLDING, 0]);
    assert.deepStrictEqual([h.svc.opsTargetOf(1), h.svc.opsTargetOf(3), h.svc.opsTargetOf(5)], [F.sid(11), 0, 0]);
    assert.deepStrictEqual(h.svc.getStatus().ops.states, { NONE: 1, STAGING: 0, DEPLOYED: 0, HOLDING: 1, COOLDOWN: 0 });
    assert.strictEqual(h.svc.getStatus().ops.presenceSum, 2);
    const dirty = h.svc.takeDirty(10).find((r) => r.corpId === 1);
    assert.deepStrictEqual(opsOf(dirty), [F.sid(11), OPS_STATE.HOLDING, 0]);
    assert.deepStrictEqual([h.counters["corps.ops.picked"], h.counters["corps.ops.deployed"],
      h.counters["corps.ops.claimed"]], [1, 1, 1]);

    const rows = [1, 2].map((id) => h.svc.corp(id));
    h.pilots.setCorp(4, 2);
    h.svc = h.make(rows, T0 + 4 * MIN + 1);
    assert.deepStrictEqual(opsOf(h.svc.corp(1)), [F.sid(11), OPS_STATE.HOLDING, 0]);
    assert.strictEqual(h.svc.opsTargetOf(2), F.sid(11));
    step(h, 5);
    assert.deepStrictEqual(opsOf(h.svc.corp(1)), [F.sid(11), OPS_STATE.HOLDING, 0]);
    assert.deepStrictEqual(opsOf(h.svc.corp(2)), [F.sid(12), OPS_STATE.STAGING, 0], "the crowd penalty survives restart");

    h.classes.set(F.sid(11), OPS_CLASS.PIRATE);
    step(h, 6);
    assert.deepStrictEqual(opsOf(h.svc.corp(1)), [F.sid(11), OPS_STATE.DEPLOYED, 0]);
    assert.deepStrictEqual([h.counters["corps.ops.claimLost"], h.svc.getStatus().ops.lastReason], [1, "PIRATE"]);
    h.classes.set(F.sid(11), OPS_CLASS.EXCLUDED);
    step(h, 7);
    assert.deepStrictEqual(opsOf(h.svc.corp(1)), [F.sid(11), OPS_STATE.COOLDOWN, 0]);
    assert.deepStrictEqual([h.svc.opsTargetOf(1), h.counters["corps.ops.withdrawn"]], [0, 1]);
    step(h, 8);
    assert.strictEqual(h.svc.corp(1).opsState, OPS_STATE.COOLDOWN);
    step(h, 9);
    assert.deepStrictEqual(opsOf(h.svc.corp(1)), [0, OPS_STATE.NONE, 0]);
    assert.deepStrictEqual(h.svc.getStatus().ops.states, { NONE: 1, STAGING: 1, DEPLOYED: 0, HOLDING: 0, COOLDOWN: 0 });

    const C = S.corps;
    const grace = corpRules.nextOpsState({ state: OPS_STATE.HOLDING, progress: 0, since: 5 },
      { cls: OPS_CLASS.FREE, presence: 0, now: 9 }, C);
    assert.deepStrictEqual([grace.state, grace.progress, grace.since, grace.event], [OPS_STATE.HOLDING, -1, 5, null]);
    const lost = corpRules.nextOpsState({ state: OPS_STATE.HOLDING, progress: -1, since: 5 },
      { cls: OPS_CLASS.FREE, presence: 1, now: 9 }, C);
    assert.deepStrictEqual([lost.state, lost.event, lost.reason, lost.since], [OPS_STATE.COOLDOWN, "CLAIM_LOST",
      "NO_PRESENCE", 9]);
    const timeout = corpRules.nextOpsState({ state: OPS_STATE.STAGING, progress: 9, since: 5 },
      { cls: OPS_CLASS.PIRATE, presence: 0, now: 9 }, C);
    assert.deepStrictEqual([timeout.state, timeout.reason], [OPS_STATE.COOLDOWN, "STAGING_TIMEOUT"]);
    const unknown = corpRules.nextOpsState({ state: OPS_STATE.DEPLOYED, progress: 1, since: 5 },
      { cls: OPS_CLASS.UNKNOWN, presence: 0, now: 9 }, C);
    assert.deepStrictEqual([unknown.state, unknown.progress, unknown.event], [OPS_STATE.DEPLOYED, 1, null]);
    const limit = C.ops.maxDurationMs;
    const held = (state, cls, now, Cx = C) => corpRules.nextOpsState({ state, progress: 0, since: 5 },
      { cls, presence: 50, now }, Cx);
    assert.deepStrictEqual([held(OPS_STATE.DEPLOYED, OPS_CLASS.PIRATE, 4 + limit).state,
      held(OPS_STATE.HOLDING, OPS_CLASS.FREE, 4 + limit).state], [OPS_STATE.DEPLOYED, OPS_STATE.HOLDING]);
    const ended = [held(OPS_STATE.DEPLOYED, OPS_CLASS.PIRATE, 5 + limit), held(OPS_STATE.HOLDING, OPS_CLASS.FREE,
      5 + limit)].map((r) => [r.state, r.event, r.reason, r.since]);
    assert.deepStrictEqual(ended, [[OPS_STATE.COOLDOWN, "WITHDRAWN", "DURATION", 5 + limit],
      [OPS_STATE.COOLDOWN, "CLAIM_LOST", "DURATION", 5 + limit]]);
    const noLimit = settingsWith(corpsBase({ ops: opsOn({ maxDurationMs: 0 }) })).corps;
    assert.strictEqual(held(OPS_STATE.DEPLOYED, OPS_CLASS.PIRATE, 5 + 100 * limit, noLimit).state, OPS_STATE.DEPLOYED);
  });

  test("OP4 population corps ops: a deployable member flies to the hostile operation system on any roll and holds it "
    + "without standing refusal or retreat, other pilots are refused as before", () => {
    const S = F.settings({ context: { enabled: true }, standings: { enabled: true }, maxTripJumps: 12 });
    const view = ctxView(S, T, tables, new Map([[F.sid(11), { controllerFactionId: PIRATE }]]));
    const graph = F.fakeGraph();
    const route = (from, to) => graph.findRoute(from, to, { maxJumps: 12 });
    const st = Object.freeze({ profileOf: () => enemy, dangerForProfile: view.dangerForProfile,
      weightForProfile: view.weightForProfile, hostileOnRoute: view.hostileOnRoute });
    const target = F.sid(11);
    const roll = (systemId, state, member, seq, notes, v = view, s = st) => {
      const p = { pilotId: 7, systemId, prevId: 0, destId: 0, homeId: F.sid(6), shipTypeId: 16240,
        archetype: ARCHETYPE.RATTER, intent: INTENT.RAT, state, seq, sinceAt: T0, dueAt: T0, flags: 0 };
      return rules.rollIntent(p, T, S, createRng(deriveSeed(SEED, "pop", 7, seq)), route, T0, { context: v,
        standing: s, note: (n) => notes.push(n), opsDestOf: () => (member ? target : 0),
        opsTargetOf: () => (member ? target : 0), ...(member ? {} : { attract: () => target }) });
    };
    const trips = (member) => {
      const out = { toTarget: 0, refused: 0, notes: [] };
      for (let seq = 0; seq < 200; seq += 1) {
        const r = roll(F.sid(6), STATE.DOCKED, member, seq, out.notes);
        if (r.ok && r.next.destId === target) out.toTarget += 1;
        else if (!r.ok) out.refused += 1;
      }
      return out;
    };
    const m = trips(true);
    assert.ok(m.toTarget > 10 && m.refused === 0, JSON.stringify({ ...m, notes: m.notes.length }));
    assert.ok(!m.notes.includes("standing.routeRefused"));
    const o = trips(false);
    assert.ok(o.toTarget === 0 && o.refused > 10, JSON.stringify({ ...o, notes: o.notes.length }));
    assert.strictEqual(o.notes.filter((n) => n === "standing.routeRefused").length, o.refused);
    const retreats = (member) => {
      const notes = [];
      for (let seq = 0; seq < 200; seq += 1) roll(target, STATE.ACTIVE, member, seq, notes);
      return notes.filter((n) => n === "context.retreats").length;
    };
    const [mine, other] = [retreats(true), retreats(false)];
    assert.ok(mine === 0 && other > 20, `${mine} / ${other}`);
    const rolls = (systemId, member) => Array.from({ length: 200 },
      (_, seq) => roll(systemId, seq % 2 ? STATE.ACTIVE : STATE.DOCKED, member, seq, []));
    assert.ok(rolls(F.sid(6), true).every((r) => r.ok && r.next.state === STATE.TRAVEL && r.next.destId === target),
      "a pulled member travels to the operation system on every roll");
    assert.ok(rolls(target, true).every((r) => r.ok && r.next.state !== STATE.TRAVEL && r.next.destId === 0),
      "a pulled member holds the operation system");
    assert.ok(rolls(target, false).some((r) => r.ok && r.next.state === STATE.TRAVEL), "other pilots still leave");
    const pocket = ctxView(S, T, tables, new Map([[F.sid(10), { controllerFactionId: PIRATE }],
      [target, { controllerFactionId: PIRATE }]]));
    const stPocket = Object.freeze({ ...st, dangerForProfile: pocket.dangerForProfile,
      weightForProfile: pocket.weightForProfile, hostileOnRoute: pocket.hostileOnRoute });
    assert.ok(stPocket.hostileOnRoute([F.sid(6), F.sid(7), F.sid(8), F.sid(9), F.sid(10), target], enemy, F.sid(6),
      null, target) > 0, "the pocket route has a hostile system before the target");
    const through = Array.from({ length: 50 },
      (_, seq) => roll(F.sid(6), STATE.DOCKED, true, seq, [], pocket, stPocket));
    assert.ok(through.every((r) => r.ok && r.next.destId === target), "a hostile system on the way does not stop it");
    const S3 = F.settings({ context: { enabled: true }, standings: { enabled: true }, maxTripJumps: 3 });
    const far = { pilotId: 7, systemId: F.sid(4), prevId: 0, destId: 0, homeId: F.sid(6), shipTypeId: 16240,
      archetype: ARCHETYPE.RATTER, intent: INTENT.RAT, state: STATE.DOCKED, seq: 1, sinceAt: T0, dueAt: T0, flags: 0 };
    const viaHome = rules.rollIntent(far, T, S3, createRng(1), route, T0, { context: view, standing: st,
      opsDestOf: () => target, opsTargetOf: () => target });
    assert.deepStrictEqual([viaHome.ok, viaHome.next.state, viaHome.next.destId, viaHome.route.length - 1],
      [true, STATE.TRAVEL, F.sid(6), 2], "a member out of reach of the operation flies home first");
    const missed = Array.from({ length: 200 }, (_, seq) => {
      const notes = [];
      let pulls = 0;
      const p = { pilotId: 7, systemId: F.sid(6), prevId: 0, destId: 0, homeId: F.sid(6), shipTypeId: 16240,
        archetype: ARCHETYPE.RATTER, intent: INTENT.RAT, state: seq % 2 ? STATE.ACTIVE : STATE.DOCKED, seq,
        sinceAt: T0, dueAt: T0, flags: 0 };
      const r = rules.rollIntent(p, T, S, createRng(deriveSeed(SEED, "pop", 7, seq)), route, T0, { context: view,
        standing: st, note: (n) => notes.push(n), attract: () => target,
        opsDestOf: () => { pulls += 1; return 0; }, opsTargetOf: () => target });
      return { r, pulls, notes };
    });
    assert.ok(missed.every((m) => m.pulls === 1), "one pull draw per roll");
    assert.ok(missed.every((m) => !(m.r.ok && m.r.next.destId === target)),
      "a member that was not pulled does not skip the standing check for the operation system");
    assert.ok(missed.some((m) => !m.r.ok && m.notes.includes("standing.routeRefused")));

    const corpsS = settingsWith(corpsBase({ ops: opsOn({ deployPermille: 1000 }) }));
    const h = harness(corpsS, { 1: 1, 2: 1 }, [corpRow(1)]);
    step(h, 0);
    const draws = { n: 0 };
    const rng = { nextFloat: () => { draws.n += 1; return 0.5; } };
    const pilot = (pilotId, archetype, systemId = F.sid(8)) => ({ pilotId, archetype, systemId });
    assert.strictEqual(h.svc.opsDestOf(pilot(1, ARCHETYPE.RATTER), rng), F.sid(11));
    assert.deepStrictEqual([h.svc.opsDestOf(pilot(1, ARCHETYPE.MINER), rng), h.svc.opsDestOf(pilot(5, ARCHETYPE.RATTER),
      rng)], [0, 0]);
    assert.strictEqual(draws.n, 1, "one draw only for a deployable member of an open operation");
    h.svc.opsDestOf(pilot(1, ARCHETYPE.RATTER, F.sid(11)), rng);
    assert.strictEqual(h.counters["corps.ops.attracted"], 1);
  });

  test("OP5 population corps ops config and persistence: defaults, validator, migration columns round trip and flag "
    + "off bit for bit", async () => {
    const def = settingsWith(corpsBase({})).corps.ops;
    const { fight: _fight, ...defOps } = def;
    assert.deepStrictEqual(defOps, { enabled: false, deployArchetypes: ["RATTER"], ...OPS_DEFAULTS });
    assert.deepStrictEqual([OPS_DEFAULTS.minPresence, OPS_DEFAULTS.stagingMaxReviews, OPS_DEFAULTS.pirateWeight],
      [3, 12, 1500]);
    assert.strictEqual(settingsWith(corpsBase({ enabled: false, ops: { enabled: true } })).corps.ops.enabled, false);
    assert.deepStrictEqual(parseDeployArchetypes("EXPLORER, RATTER"), ["RATTER", "EXPLORER"]);
    assert.deepStrictEqual(["RATTER,RATTER", "PILOT", "", 7].map(parseDeployArchetypes), [null, null, null, null]);

    const env0 = { EVEJS_DATA_ROOT: os.tmpdir() };
    const cfg = resolveConfig({ modDir: MOD_DIR, env: env0 });
    const { fight: _cfgFight, ...cfgOps } = cfg.config.population.corps.ops;
    assert.deepStrictEqual(cfgOps, { enabled: false, ...OPS_DEFAULTS, deployArchetypes: "RATTER" });
    assert.strictEqual(config.SCHEMA.filter((r) => r.key.startsWith("population.corps.ops.")).length, 29);
    assert.ok(!cfg.warnings.some((w) => /W34[67]/.test(w)), cfg.warnings.join(" | "));
    const KEYS = config.SCHEMA.filter((r) => r.key.startsWith("population.corps.ops.")
      && !r.key.startsWith("population.corps.ops.fight.")).map((r) => r.env);
    const badEnv = resolveConfig({ modDir: MOD_DIR, env: { ...env0,
      EVEJS_LNE_POPULATION_CORPS_OPS_DEPLOY_ARCHETYPES: "RATTER,RATTER",
      EVEJS_LNE_POPULATION_CORPS_OPS_MAX_JUMPS: "99" } });
    assert.ok(badEnv.warnings.some((w) => w.startsWith("EVEJS_LNE_POPULATION_CORPS_OPS_DEPLOY_ARCHETYPES=")
      && w.endsWith("- ignored")), badEnv.warnings.join(" | "));
    assert.deepStrictEqual([badEnv.config.population.corps.ops.deployArchetypes,
      badEnv.config.population.corps.ops.maxJumps], ["RATTER", 20]);
    const goodEnv = resolveConfig({ modDir: MOD_DIR, env: { ...env0,
      EVEJS_LNE_POPULATION_CORPS_OPS_DEPLOY_ARCHETYPES: "EXPLORER, RATTER" } });
    assert.strictEqual(goodEnv.config.population.corps.ops.deployArchetypes, "EXPLORER, RATTER");
    const w346 = resolveConfig({ modDir: MOD_DIR, env: { ...env0, EVEJS_LNE_POPULATION_CORPS_OPS_ENABLED: "1" } })
      .warnings;
    assert.ok(w346.some((w) => w.endsWith("(W346)")), w346.join(" | "));
    const w347 = resolveConfig({ modDir: MOD_DIR, env: { ...env0, EVEJS_LNE_POPULATION_CORPS_OPS_ENABLED: "1",
      EVEJS_LNE_POPULATION_MAX_TRIP_JUMPS: "8" } }).warnings;
    assert.ok(w347.some((w) => /maxJumps=10 above population\.maxTripJumps=8 .*\(W347\)$/.test(w)), w347.join(" | "));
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

    const bareRoll = (opts, member) => {
      const trace = [];
      const view = ctxView(S_CTX, T, tables, new Map([[F.sid(11), { controllerFactionId: PIRATE }]]));
      const graph = F.fakeGraph();
      const st = Object.freeze({ profileOf: () => enemy, dangerForProfile: view.dangerForProfile,
        weightForProfile: view.weightForProfile, hostileOnRoute: view.hostileOnRoute });
      for (let seq = 0; seq < 150; seq += 1) {
        let draws = 0;
        const base = createRng(deriveSeed(SEED, "pop", 3, seq));
        const rng = { nextFloat: () => { draws += 1; return base.nextFloat(); }, nextInt: base.nextInt };
        const p = { pilotId: 3, systemId: [F.sid(6), F.sid(10), F.sid(11)][seq % 3], prevId: 0, destId: 0,
          homeId: F.sid(6), shipTypeId: 16240, archetype: ARCHETYPE.RATTER, intent: INTENT.RAT,
          state: seq % 2 ? STATE.ACTIVE : STATE.DOCKED, seq, sinceAt: T0, dueAt: T0, flags: 0 };
        const notes = [];
        const r = rules.rollIntent(p, T, S_CTX, rng, (a, b) => graph.findRoute(a, b, { maxJumps: 12 }), T0,
          { context: view, standing: st, note: (n) => notes.push(n), ...opts });
        trace.push([seq, draws, notes.join(","), JSON.stringify(r)]);
      }
      return trace;
    };
    const plain = bareRoll({});
    assert.deepStrictEqual(bareRoll({ opsDestOf: () => 0, opsTargetOf: () => 0 }), plain);
    assert.ok(plain.some((row) => row[2].includes("context.retreats")));

    const base = settingsWith(corpsBase({ targetCorps: 3, foundPerPass: 2, recruitsPerReview: 3, membersMin: 2,
      leavePermille: 100 }));
    const { ops: _drop, ...rawCorps } = base.corps;
    const bare = { ...base, corps: Object.freeze(rawCorps) };
    const tuned = settingsWith(corpsBase({ targetCorps: 3, foundPerPass: 2, recruitsPerReview: 3, membersMin: 2,
      leavePermille: 100, ops: { enabled: false, minMembers: 1, maxJumps: 1, picksPerPass: 9 } }));
    const a = harness(bare, {}, []);
    const b = harness(tuned, {}, []);
    for (let i = 0; i < 12; i += 1) {
      step(a, i);
      step(b, i);
    }
    const maxId = a.svc.getStatus().maxIdSeen;
    assert.ok(maxId >= 2 && b.svc.getStatus().maxIdSeen === maxId);
    for (let id = 1; id <= maxId; id += 1) {
      assert.deepStrictEqual(b.svc.membersOf(id), a.svc.membersOf(id));
      assert.deepStrictEqual(b.svc.corp(id), a.svc.corp(id));
    }
    assert.deepStrictEqual(b.counters, a.counters);
    assert.ok(Object.keys(a.counters).every((k) => !k.startsWith("corps.ops.")));
    assert.deepStrictEqual(b.svc.getStatus(), a.svc.getStatus());
    assert.strictEqual(Object.prototype.hasOwnProperty.call(b.svc.getStatus(), "ops"), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(b.svc.getStatus().lastStep, "picks"), false);
    assert.deepStrictEqual([b.svc.approxBytes(), b.svc.opsTargetOf(1), b.svc.opsDestOf({ pilotId: 1 }, null)],
      [a.svc.approxBytes(), 0, 0]);

    const driver = loadDriver();
    if (!driver.ok) {
      skip("OP5 population corps ops migration round trip", `no sqlite driver: ${driver.detail || driver.reason}`);
      return;
    }
    await F.withStore(driver, async (store) => {
      const r = store.transaction("test.ops", (tx) => {
        const cols = tx.prepare("PRAGMA table_info(world_npc_corps)").all().filter((c) => c.name.startsWith("ops_"))
          .map((c) => [c.name, Number(c.dflt_value), Number(c.notnull)]);
        const row = { ...corpRow(5), opsSystemId: F.sid(11), opsState: OPS_STATE.HOLDING, opsSince: T0 + 7,
          opsProgress: -2 };
        upsertCorpsInTx(tx, [row]);
        const first = loadAllCorps(tx);
        upsertCorpsInTx(tx, [{ ...row, opsState: OPS_STATE.COOLDOWN, opsProgress: 0 }]);
        const second = loadAllCorps(tx);
        let refused = false;
        try {
          upsertCorpsInTx(tx, [{ ...row, opsState: 5 }]);
        } catch (_err) {
          refused = true;
        }
        return { cols, first, second, refused };
      });
      assert.ok(r.ok, JSON.stringify(r));
      assert.deepStrictEqual(r.value.cols, [["ops_system_id", 0, 1], ["ops_state", 0, 1], ["ops_since", 0, 1],
        ["ops_progress", 0, 1]]);
      assert.deepStrictEqual(r.value.first, [{ ...corpRow(5), opsSystemId: F.sid(11), opsState: OPS_STATE.HOLDING,
        opsSince: T0 + 7, opsProgress: -2, ...economyFieldsOf(null), allianceId: 0, iskToAlliance: 0, goal: 1,
        goalSince: 0, insUntil: 0, insPremiums: 0, insPayouts: 0, brokeReviews: 0, endReason: 0 }]);
      assert.deepStrictEqual(opsOf(r.value.second[0]), [F.sid(11), OPS_STATE.COOLDOWN, 0]);
      assert.strictEqual(r.value.refused, true);
    });
  });
};
