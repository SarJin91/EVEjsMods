"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { trafficSettingsOf, miningFleetSettingsOf, miningFleetVoiceSettingsOf } = require("../../lib/highsecLife/schema");
const { createTraffic } = require("../../lib/highsecLife/traffic/service");
const { planStages } = require("../../lib/highsecLife/traffic/fleetPlan");
const CIV = require("../../lib/adapter/data/civilianLiveProfiles");
const { createRng } = require("../../lib/util/rng");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const T0 = Date.UTC(2026, 10, 28, 22, 0, 0);
const SYS = 30000144;
const BELT_1 = 40001;
const BELT_2 = 40002;
const BELT_X = 3e8;
const BELT_2_X = 7e8;
const STATION = 60001;
const STATION_X = 5e8;
const ORCA = 9001;
const B1 = 9002;
const B2 = 9003;
const E1 = 9004;
const E2 = 9005;
const P1 = 7001;
const SPEAKERS = Object.freeze([501, 502, 503, 504, 505, 506, 507, 508]);
const DOCK = Object.freeze({ x: STATION_X, y: 0, z: 9000 });

const BASE = resolveConfig({ modDir: MOD_DIR, env: {} }).config.highsecLife.traffic;
const ALL_CIV = CIV.civilianDataOf({ fleetHulls: true, escortHulls: true });
const HULLS = ALL_CIV.CIVILIAN_HULLS.map((h) => ({ key: h.key, profileId: CIV.civilianProfileId(h.key),
  shipTypeId: h.shipTypeId, roles: h.roles, weight: h.weight }));
const ADDON_KEYS = ["beltHopEnabled", "beltStayMinMs", "beltStayMaxMs", "maxBeltsPerSortie", "hopGraceMs",
  "regroupEnabled", "regroupQuietMs", "regroupMaxMs", "haulerEnabled", "haulerHulls", "haulerCycleMs", "haulerDockMs"];

function T(over) {
  const r = trafficSettingsOf({ highsecLife: { traffic: { ...BASE, ...(over || {}) }, civilianHullsEnabled: true } });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

function F(over, dropAddonKeys) {
  const raw = { ...BASE.miningFleet, enabled: true, bargesMin: 2, bargesMax: 2, ...(over || {}) };
  if (dropAddonKeys) for (const k of ADDON_KEYS) delete raw[k];
  const r = miningFleetSettingsOf({ highsecLife: { traffic: { miningFleet: raw } } }, ALL_CIV.CIVILIAN_HULLS);
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

const HOP = (over) => F({ beltHopEnabled: true, maxBeltsPerSortie: 2, stayMinMs: 600000, stayMaxMs: 600000,
  beltStayMinMs: 300000, beltStayMaxMs: 300000, ...(over || {}) });
const HAUL = (over) => F({ haulerEnabled: true, haulerDockMs: 10000, haulerCycleMs: 60000, ...(over || {}) });

const node = (itemId, x) => ({ itemId, position: { x, y: 0, z: 0 }, radius: 5000 });
const NODES = Object.freeze({ gates: [node(50001, 0), node(50002, 1e9)], stations: [node(STATION, STATION_X)],
  belts: [node(BELT_1, BELT_X), node(BELT_2, BELT_2_X), node(40003, 8e8)] });
const beltX = (id) => NODES.belts.find((b) => b.itemId === id).position.x;

function harness(o) {
  const opts = o || {};
  const clock = { t: T0, now() { return clock.t; } };
  const presence = { observedSystems: () => [SYS], getSystemPresence: () => ({ space: 1 }) };
  const alive = new Map();
  const calls = [];
  const specs = [];
  const sends = [];
  const engaged = new Map();
  const h = { threat: null };
  let next = 9000;
  const note = (name, args) => calls.push([name, JSON.stringify(args)]);
  const escortsOf = (ids) => ids.map((id) => ({ entityId: id, alive: alive.has(id), ours: engaged.has(id),
    orderTargetId: engaged.get(id) || 0, lastAggressorId: 0, aggressedAt: 0 }));
  const scene = {
    readNodes: (...a) => {
      note("readNodes", a);
      return { ok: true, ...NODES };
    },
    readPlayers: (...a) => {
      note("readPlayers", a);
      return { ok: true, ships: [{ characterId: 1, entityId: 1e9, position: { x: BELT_X, y: 0, z: 0 }, inWarp: false }] };
    },
    spawnCivilian: (systemId, spec) => {
      note("spawnCivilian", [systemId, spec]);
      specs.push(spec);
      const forced = opts.spawnPlan ? opts.spawnPlan(spec) : null;
      if (forced) return forced;
      next += 1;
      alive.set(next, { x: 0, y: 0, z: 0 });
      return { ok: true, entityId: next };
    },
    warpTo: (systemId, entityId, point, wo) => {
      note("warpTo", [systemId, entityId, point]);
      const how = opts.warpPlan ? opts.warpPlan(entityId, point, wo || {}) : "move";
      if (how === "refuse") return { ok: false, reason: "REFUSED" };
      if (how === "stall") return { ok: true, warped: true, aligned: true };
      alive.set(entityId, point);
      return { ok: true, warped: true };
    },
    readShips: (_id, ids) => ({ ok: true, sceneLoaded: true,
      live: ids.filter((e) => alive.has(e)).map((e) => ({ entityId: e, position: alive.get(e), inWarp: false })),
      gone: ids.filter((e) => !alive.has(e)) }),
    despawn: (systemId, ids) => {
      note("despawn", [systemId, ids]);
      for (const e of ids) alive.delete(e);
      return { ok: true, removed: ids.length, missing: 0 };
    },
    listTrafficIds: () => ({ ok: true, ids: [] }),
    dockPointOf: () => (opts.dock ? { ok: true, point: { ...DOCK }, direction: { x: 0, y: 0, z: 1 } }
      : { ok: false, reason: "NO_STATION" }),
    presentMiningBeams: (systemId, req) => {
      note("presentMiningBeams", [systemId, req]);
      const started = req.start.map((s) => ({ entityId: s.entityId, rockId: s.rockId || 700 }));
      return { ok: true, started, stopped: req.stop.length, noRock: [], skipped: [], busy: [], approaching: [],
        released: (req.release || []).slice(), fxSent: req.stop.length + started.length, ordersSent: 0, budgetCut: 0,
        refused: 0, ...(req.start.some((s) => s.rockId) ? { preferredMissed: [] } : {}) };
    },
    readBeltRocks: (systemId, beltId, ro) => {
      note("readBeltRocks", [systemId, beltId, ro]);
      const x = beltX(beltId);
      return { ok: true, rocks: [{ itemId: beltId * 10 + 1, position: { x: x + 1000, y: 0, z: 0 }, radius: 500 },
        { itemId: beltId * 10 + 2, position: { x: x - 1000, y: 0, z: 0 }, radius: 500 },
        { itemId: beltId * 10 + 3, position: { x, y: 0, z: 1000 }, radius: 500 }] };
    },
    presentPatrolOrbit: (...a) => {
      note("presentPatrolOrbit", a);
      return { ok: true, orbiting: true };
    },
    releasePatrolMotion: (...a) => {
      note("releasePatrolMotion", a);
      return { ok: true, released: true };
    },
    readFleetThreats: (systemId, o2) => {
      note("readFleetThreats", [systemId, o2]);
      const base = { ok: true, hits: [], locks: [], rats: [], escorts: escortsOf(o2.escortIds),
        skipped: { concord: 0, own: 0 } };
      return h.threat ? { ...base, ...h.threat(o2, base) } : base;
    },
    orderEscortAttack: (systemId, orders, o2) => {
      note("orderEscortAttack", [systemId, orders, o2]);
      for (const ord of orders) engaged.set(ord.escortId, ord.targetId);
      return { ok: true, issued: orders.map((ord) => ({ ...ord, cls: "player", borrow: null })), refused: [] };
    },
    releaseEscort: (systemId, releases) => {
      note("releaseEscort", [systemId, releases]);
      for (const r of releases) engaged.delete(r.escortId);
      return { ok: true, released: releases.map((r) => r.escortId), untouched: [], failed: [] };
    },
  };
  const settings = opts.settings || T({ maxShipsPerSystem: 8 });
  const send = (spec) => {
    sends.push(spec);
    note("send", [spec]);
    return { ok: true };
  };
  const voice = opts.voice ? { fleetVoice: { settings: miningFleetVoiceSettingsOf({ highsecLife: { traffic: {
    miningFleet: { ...BASE.miningFleet, localGreetEnabled: true } } } }).settings, send, aiOverlay: () => null,
  systemNameOf: () => "Jita" } } : {};
  const made = createTraffic({ settings, scene, clock, rng: opts.rng || (() => 0), getPresence: () => presence,
    describeSystem: () => ({ secClass: "highsec" }), wantedOf: () => (opts.wanted === undefined ? 0 : opts.wanted),
    profiles: [{ profileId: "vendor", weight: 1 }], getGovernor: () => ({ admits: () => true }), nowMs: () => 0,
    speakersOf: () => ({ ok: true, civilians: SPEAKERS.slice(), residents: [] }),
    readCharacterNames: (ids) => ({ ok: true, names: new Map(ids.map((id) => [id, `Pilot ${id}`])) }),
    ...(opts.fleet === null ? {} : { miningFleet: { settings: opts.fleet || HOP(), hulls: HULLS } }), ...voice });
  assert.ok(made.ok, JSON.stringify(made));
  const step = (ms) => {
    clock.t += ms;
    made.traffic.tick();
  };
  const since = (mark, name) => calls.slice(mark).filter(([n]) => n === name).map(([, a]) => JSON.parse(a));
  const haulerSpecs = () => specs.filter((s) => s.stationId === STATION);
  Object.assign(h, { traffic: made.traffic, clock, step, calls, specs, sends, alive, settings, engaged, since,
    haulerSpecs, mf: () => made.traffic.status().miningFleets });
  return h;
}

function toBelt(h) {
  h.step(0);
  h.step(0);
  h.step(h.settings.departDelayMs);
  h.step(1);
}

const near = (p, x, meters) => Math.hypot(p.x - x, p.y, p.z) <= meters;

module.exports = ({ test }) => {
  test("HP1 belt hop: after the stage the HOP line goes out from the old belt, the beams stop before the first "
    + "warp, every member warps to a slot of another belt, rocks are read again there, the last stage leaves; "
    + "a refused warp and a reverted align warp detach the member; planStages sums to the stay", () => {
    const h = harness({ voice: true, settings: T({ maxShipsPerSystem: 8, namesEnabled: true }) });
    toBelt(h);
    assert.strictEqual(h.sends.length, 1, "the greeting");
    const pre = h.calls.length;
    h.step(300000 - 1);
    assert.strictEqual(h.since(pre, "warpTo").length, 0, "no hop before the stage ends");
    const mark = h.calls.length;
    h.step(1);
    const out = h.calls.slice(mark);
    const sendAt = out.findIndex(([n]) => n === "send");
    const stopAt = out.findIndex(([n, a]) => n === "presentMiningBeams" && JSON.parse(a)[1].stop.length > 0);
    const warpAt = out.findIndex(([n]) => n === "warpTo");
    assert.ok(sendAt >= 0 && sendAt < stopAt && stopAt < warpAt, JSON.stringify(out.map(([n]) => n)));
    assert.strictEqual(h.sends.length, 2, "the HOP line reached the player at the old belt");
    const warps = h.since(mark, "warpTo");
    assert.deepStrictEqual(warps.map((a) => a[1]), [ORCA, B1, B2]);
    assert.ok(warps.every((a) => near(a[2], BELT_2_X, 20000)), JSON.stringify(warps));
    assert.strictEqual(new Set(warps.map((a) => `${a[2].x},${a[2].z}`)).size, 3, "a slot each");
    let mf = h.mf();
    assert.deepStrictEqual([mf.hop.counters.hops, mf.hop.counters.hopWarps, mf.fleets, mf.ships], [1, 3, 1, 3]);
    const arrive = h.calls.length;
    h.step(1);
    assert.deepStrictEqual(h.since(arrive, "readBeltRocks").map((a) => a[1]), [BELT_2], "new rocks of the new belt");
    const stay = h.calls.length;
    h.step(300000 - 1);
    assert.strictEqual(h.since(stay, "warpTo").length, 0, "leaveAt only from the last stage arrival");
    h.step(1);
    const leaving = h.since(stay, "warpTo");
    assert.deepStrictEqual(leaving.map((a) => a[1]), [ORCA, B1, B2]);
    assert.ok(leaving.every((a) => near(a[2], STATION_X, 20000)), "the exit is the station");
    assert.strictEqual(h.sends.length, 2, "nobody listens at the second belt");
    assert.strictEqual(h.mf().voice.counters.noAudience, 1, "the LEAVE line counts the new belt audience");
    for (let i = 0; i < 3; i += 1) h.step(1);
    mf = h.mf();
    assert.deepStrictEqual([mf.fleets, mf.hop.counters.hops, mf.hop.counters.hopNoBelt], [0, 1, 0], "no second hop");

    const refused = harness({ warpPlan: (id, p) => (id === B2 && p.x > 6e8 ? "refuse" : "move") });
    toBelt(refused);
    refused.step(300000);
    assert.deepStrictEqual([refused.mf().hop.counters.hopWarpFailed, refused.mf().ships], [1, 2]);

    const reverted = harness({ warpPlan: (id, p, wo) => (id === B2 && p.x > 6e8
      ? (wo.clearAlignOrder === true ? "refuse" : "stall") : "move") });
    toBelt(reverted);
    reverted.step(300000);
    assert.deepStrictEqual([reverted.mf().hop.counters.hopWarpFailed, reverted.mf().ships], [0, 3]);
    reverted.step(reverted.settings.alignTimeoutMs);
    assert.deepStrictEqual([reverted.mf().hop.counters.hopWarpFailed, reverted.mf().ships], [1, 2]);
    const back = reverted.calls.length;
    reverted.step(1);
    assert.ok(reverted.since(back, "warpTo").some((a) => a[1] === B2 && near(a[2], STATION_X, 20000)),
      "the reverted barge leaves at once");

    const H = { beltStayMinMs: 600000, beltStayMaxMs: 1200000, maxBeltsPerSortie: 3 };
    for (let seed = 1; seed <= 20; seed += 1) {
      const rng = createRng(seed).nextFloat;
      const totalMs = 900000 + seed * 90000;
      const stages = planStages({ totalMs, H, rng });
      assert.strictEqual(stages.reduce((a, b) => a + b, 0), totalMs);
      assert.ok(stages.length >= 1 && stages.length <= 3, JSON.stringify(stages));
      assert.ok(stages.slice(0, -1).every((d) => d >= H.beltStayMinMs && d <= H.beltStayMaxMs));
    }
    assert.deepStrictEqual(planStages({ totalMs: 300000, H, rng: () => 0 }), [300000]);
  });

  test("HP2 hauler: undock after haulerDockMs, belt, the dock point after haulerCycleMs, despawn = DOCKED, the "
    + "second undock keeps the name; leaveAt releases it with no undock after; a lost hauler never undocks again",
  () => {
    const h = harness({ fleet: HAUL({ stayMinMs: 600000, stayMaxMs: 600000 }), dock: true,
      settings: T({ maxShipsPerSystem: 8, namesEnabled: true, dockToPointEnabled: true }) });
    h.step(0);
    h.step(0);
    assert.strictEqual(h.haulerSpecs().length, 0, "the hauler starts docked");
    h.step(h.settings.departDelayMs);
    const first = h.haulerSpecs();
    assert.strictEqual(first.length, 1);
    assert.deepStrictEqual([first[0].profileId, first[0].undock, typeof first[0].slimName],
      ["lne_civ_bestower", true, "string"]);
    const HID = 9004;
    h.step(1);
    h.step(h.settings.departDelayMs);
    h.step(1);
    const onBelt = h.calls.length;
    h.step(60000);
    const toDock = h.since(onBelt, "warpTo").filter((a) => a[1] === HID);
    assert.deepStrictEqual(toDock.map((a) => a[2]), [DOCK], "the hauler flies to the dock point");
    h.step(1);
    h.step(h.settings.dockDelayMs);
    assert.ok(!h.alive.has(HID));
    let c = h.mf().hauler.counters;
    assert.deepStrictEqual([c.planned, c.undocks, c.docked, c.released], [1, 1, 1, 0]);
    assert.strictEqual(h.traffic.status().counters.docked, 1);
    h.step(10000);
    const second = h.haulerSpecs();
    assert.strictEqual(second.length, 2);
    assert.strictEqual(second[1].slimName, second[0].slimName, "the same pilot undocks again");
    let lastUndockAt = 0;
    let undocks = 2;
    for (let i = 0; i < 160 && h.mf().counters.ended === 0; i += 1) {
      h.step(5000);
      if (h.haulerSpecs().length > undocks) {
        undocks = h.haulerSpecs().length;
        lastUndockAt = h.clock.t;
      }
    }
    c = h.mf().hauler.counters;
    assert.strictEqual(c.released + c.late, 1, JSON.stringify(c));
    assert.ok(lastUndockAt < T0 + 15000 + 600000, "no undock after the fleet left");
    assert.deepStrictEqual([h.mf().fleets, h.mf().counters.ended], [0, 1]);

    const lost = harness({ fleet: HAUL() });
    lost.step(0);
    lost.step(0);
    lost.step(lost.settings.departDelayMs);
    lost.step(1);
    lost.step(lost.settings.departDelayMs);
    lost.step(1);
    lost.alive.delete(9004);
    lost.step(1);
    for (let i = 0; i < 10; i += 1) lost.step(30000);
    assert.deepStrictEqual([lost.mf().hauler.counters.lost, lost.haulerSpecs().length], [1, 1]);

    const late = harness({ fleet: HOP({ haulerEnabled: true, haulerDockMs: 10000, haulerCycleMs: 600000,
      stayMinMs: 1000000, stayMaxMs: 1000000, beltStayMinMs: 500000, beltStayMaxMs: 500000 }) });
    toBelt(late);
    for (let i = 0; i < 240 && late.mf().hauler.counters.docked + late.mf().hauler.counters.lost === 0; i += 1) {
      late.step(5000);
    }
    const lc = late.mf();
    assert.strictEqual(lc.hop.counters.hops, 1, JSON.stringify(lc.hop.counters));
    assert.deepStrictEqual([lc.hauler.counters.docked, lc.hauler.counters.lost], [1, 0],
      "a hop late in the hauler cycle keeps the cycle end");
  });

  test("HP3 flags off = sub1 bit for bit: the same scene calls and status with the add-on keys off or absent; "
    + "config warnings for regroup, invalid hop settings and add-ons without the fleet", () => {
    const run = (fleet) => {
      const h = harness({ settings: T({ minerEnabled: true, minerPermille: 500, miningBeamsEnabled: true,
        maxShipsPerSystem: 8 }), fleet, wanted: 3, rng: createRng(7).nextFloat });
      for (let i = 0; i < 12; i += 1) h.step(i === 0 ? 0 : 9000);
      return h;
    };
    const off = run(F({ beltHopEnabled: false, haulerEnabled: false, regroupEnabled: false }));
    const bare = run(F({}, true));
    assert.deepStrictEqual(off.calls, bare.calls);
    assert.deepStrictEqual(off.traffic.status(), bare.traffic.status());
    assert.ok(off.mf().counters.spawned >= 1 && !("hop" in off.mf()) && !("hauler" in off.mf()));
    assert.deepStrictEqual([F({}).hop, F({}).hauler], [null, null]);
    assert.strictEqual(F({ beltHopEnabled: true, beltStayMinMs: 9, beltStayMaxMs: 1 }).hopInvalid,
      "beltStayMinMs>beltStayMaxMs");
    assert.strictEqual(F({ haulerEnabled: true, haulerHulls: "retriever" }).haulerInvalid, "haulerHulls:retriever");

    const env = (o) => resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_HIGHSEC_LIFE_ENABLED: "1",
      EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_ENABLED: "1", EVEJS_LNE_HIGHSEC_LIFE_CIVILIAN_HULLS_ENABLED: "1", ...o } });
    const fleetOn = { EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_ENABLED: "1" };
    const r = env({ ...fleetOn, EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_REGROUP_ENABLED: "1" });
    assert.deepStrictEqual(r.errors, []);
    assert.ok(r.warnings.some((w) => w.includes("regroupEnabled without beltHopEnabled and escortEnabled")),
      r.warnings.join("; "));
    assert.ok(env({ ...fleetOn, EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_BELT_HOP_ENABLED: "1",
      EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_BELT_STAY_MIN_MS: "900000",
      EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_BELT_STAY_MAX_MS: "600000" }).warnings
      .some((w) => w.includes("invalid belt hop settings (beltStayMinMs>beltStayMaxMs)")));
    assert.ok(env({ EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_HAULER_ENABLED: "1" }).warnings
      .some((w) => w.includes("miningFleet.haulerEnabled without miningFleet.enabled - no effect")));
    const d = resolveConfig({ modDir: MOD_DIR, env: {} }).config.highsecLife.traffic.miningFleet;
    assert.deepStrictEqual(ADDON_KEYS.map((k) => d[k]), [false, 600000, 1200000, 3, 180000, false, 120000, 600000,
      false, "bestower,badger,mammoth", 600000, 120000]);
  });

  test("HP4 the hauler counts to the traffic caps: no room skips the undock until haulerCycleMs, a scene NPC "
    + "budget refusal is counted", () => {
    const h = harness({ fleet: HAUL(), settings: T({ maxShipsPerSystem: 3 }) });
    h.step(0);
    h.step(0);
    h.step(h.settings.departDelayMs);
    assert.deepStrictEqual([h.mf().hauler.counters.skippedNoRoom, h.haulerSpecs().length], [1, 0]);
    h.step(30000);
    assert.strictEqual(h.mf().hauler.counters.skippedNoRoom, 1, "the next try waits for haulerCycleMs");
    h.step(30000);
    assert.deepStrictEqual([h.mf().hauler.counters.skippedNoRoom, h.haulerSpecs().length], [2, 0]);

    const b = harness({ fleet: HAUL(), spawnPlan: (spec) => (spec.stationId === STATION
      ? { ok: false, reason: "SCENE_NPC_BUDGET" } : null) });
    b.step(0);
    b.step(0);
    b.step(b.settings.departDelayMs);
    assert.deepStrictEqual([b.mf().hauler.counters.skippedBudget, b.mf().hauler.counters.undocks], [1, 0]);
  });

  test("HP5 retreat: a player hit sends the barges and the Orca to a safe spot while the escorts fight, after the "
    + "quiet time the whole fleet hops to a new belt and can retreat again; no free stage = the plain flee; "
    + "vendor facts", () => {
    const ESC = (over) => F({ escortEnabled: true, escortMin: 2, escortMax: 2, beltHopEnabled: true,
      regroupEnabled: true, maxBeltsPerSortie: 3, stayMinMs: 900000, stayMaxMs: 900000, beltStayMinMs: 300000,
      beltStayMaxMs: 300000, ...(over || {}) });
    const S = T({ maxShipsPerSystem: 8 });
    const h = harness({ fleet: ESC(), settings: S });
    toBelt(h);
    const hit = (at) => () => ({ hits: [{ victimId: B1, aggressorId: P1, aggressedAt: at, cls: "player", ratKind: null,
      characterId: 501 }] });
    h.threat = hit(111);
    const mark = h.calls.length;
    h.step(1);
    h.threat = null;
    const out = h.since(mark, "warpTo");
    assert.deepStrictEqual(out.map((a) => a[1]), [ORCA, B1, B2]);
    const spotY = S.explorerSafeSpotOffsetMeters;
    assert.ok(out.every((a) => Math.abs(a[2].y - spotY) < 1), JSON.stringify(out));
    let mf = h.mf();
    assert.deepStrictEqual([mf.hop.counters.retreats, mf.escort.counters.fleeOrders, mf.escort.counters.ordered],
      [1, 0, 2]);
    const fight = h.calls.length;
    for (let i = 0; i < 40 && h.mf().hop.counters.regrouped === 0; i += 1) h.step(10000);
    mf = h.mf();
    assert.strictEqual(mf.hop.counters.regrouped, 1, JSON.stringify(mf.hop.counters));
    const hopWarps = h.since(fight, "warpTo").filter((a) => near(a[2], BELT_2_X, 20000));
    assert.deepStrictEqual(hopWarps.map((a) => a[1]), [ORCA, B1, B2, E1, E2], "the escorts hop with the fleet");
    assert.strictEqual(h.since(fight, "warpTo").length, 5, "no warp at the safe spot before the hop");
    h.step(1);
    h.threat = hit(222);
    h.step(1);
    assert.strictEqual(h.mf().hop.counters.retreats, 2, "the regroup reset the flee state");

    const last = harness({ fleet: ESC({ stayMinMs: 300000, stayMaxMs: 300000 }), settings: S });
    toBelt(last);
    last.threat = hit(333);
    last.step(1);
    assert.deepStrictEqual([last.mf().hop.counters.retreats, last.mf().escort.counters.fleeOrders], [0, 3]);

    const read = (rel) => fs.readFileSync(path.join(SERVER_SRC, rel), "utf8");
    const npc = read("space/npc/npcRuntime.js");
    assert.ok(npc.includes("function warpToPoint(entityID, point, options = {})") && npc.includes("startManagedNpcWarp("),
      "vendor fact: an NPC warps to any point in the scene");
    assert.ok(read("space/runtime/stationDockingGeometry.js")
      .includes("function getStationUndockSpawnState(station, options = {})"), "vendor fact: the station undock state");
  });
};
