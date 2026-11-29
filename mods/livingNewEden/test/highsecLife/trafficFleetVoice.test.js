"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { trafficSettingsOf, miningFleetSettingsOf, miningFleetVoiceSettingsOf } = require("../../lib/highsecLife/schema");
const { createTraffic } = require("../../lib/highsecLife/traffic/service");
const { pickFleetLine, fleetVoiceBucketEntries, createFleetVoice } = require("../../lib/highsecLife/traffic/fleetVoice");
const { buildBucketSpecs } = require("../../lib/chatterAi/buckets");
const CIV = require("../../lib/adapter/data/civilianLiveProfiles");
const { startHighsecLife } = require("../../lib/highsecLife");
const { TRAFFIC_HAULER_PROFILES } = require("../../lib/adapter/data/trafficProfiles");
const VC_DATA = require("../../lib/strategy/data/virtualCorps");
const HS = require("./highsecLife.test").harness;

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = Date.UTC(2026, 10, 28, 20, 0, 0);
const SYS = 30000144;
const BELT = 40001;
const BELT_X = 3e8;
const GATE = 50001;
const SPEAKERS = Object.freeze([501, 502, 503, 504, 505, 506]);
const PLAYER = 1;

const BASE = resolveConfig({ modDir: MOD_DIR, env: {} }).config.highsecLife.traffic;
const FLEET_CIV = CIV.civilianDataOf({ fleetHulls: true });
const HULLS = FLEET_CIV.CIVILIAN_HULLS.map((h) => ({ key: h.key, profileId: CIV.civilianProfileId(h.key),
  shipTypeId: h.shipTypeId, roles: h.roles, weight: h.weight }));

function T(over) {
  const r = trafficSettingsOf({ highsecLife: { traffic: { ...BASE, namesEnabled: true, ...(over || {}) },
    civilianHullsEnabled: true } });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

function F(over) {
  const r = miningFleetSettingsOf({ highsecLife: { traffic: { miningFleet: { ...BASE.miningFleet, enabled: true,
    ...(over || {}) } } } }, FLEET_CIV.CIVILIAN_HULLS);
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

function V(over) {
  const r = miningFleetVoiceSettingsOf({ highsecLife: { traffic: { miningFleet: { ...BASE.miningFleet,
    localGreetEnabled: true, ...(over || {}) } } } });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

const nameOf = (id) => (id === PLAYER ? "Ace Miner" : `Pilot ${id}`);
const readCharacterNames = (ids) => ({ ok: true, names: new Map(ids.map((id) => [id, nameOf(id)])) });
const node = (itemId, x) => ({ itemId, position: { x, y: 0, z: 0 }, radius: 5000 });
const NODES = Object.freeze({ gates: [node(GATE, 0), node(50002, 1e9)], stations: [node(60001, 5e8)],
  belts: [node(BELT, BELT_X)] });
const ROCKS = Object.freeze(Array.from({ length: 10 }, (_v, i) => Object.freeze({ itemId: 701 + i,
  position: Object.freeze({ x: BELT_X + 5000 + (i - 5) * 1500, y: 0, z: 1000 }), radius: 500 })));

function harness(o) {
  const opts = o || {};
  const clock = { t: T0, now() { return clock.t; } };
  const presence = { observedSystems: () => [SYS], getSystemPresence: () => ({ space: 1 }) };
  const alive = new Map();
  const calls = [];
  const specs = [];
  const sends = [];
  const player = { characterId: PLAYER, entityId: 1e9, position: { x: BELT_X, y: 0, z: 0 }, inWarp: false,
    ...(opts.player || {}) };
  let next = 9000;
  const note = (name, args) => calls.push([name, JSON.stringify(args)]);
  const scene = {
    readNodes: (...a) => {
      note("readNodes", a);
      return { ok: true, ...NODES };
    },
    readPlayers: (...a) => {
      note("readPlayers", a);
      return { ok: true, ships: [{ ...player }] };
    },
    spawnCivilian: (systemId, spec) => {
      note("spawnCivilian", [systemId, spec]);
      specs.push(spec);
      next += 1;
      alive.set(next, { x: 0, y: 0, z: 0 });
      return { ok: true, entityId: next };
    },
    warpTo: (systemId, entityId, point) => {
      note("warpTo", [systemId, entityId, point]);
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
    dockPointOf: () => ({ ok: false, reason: "NO_STATION" }),
    presentMiningBeams: (systemId, req) => {
      note("presentMiningBeams", [systemId, req]);
      const started = req.start.slice(0, req.maxFx).map((s) => ({ entityId: s.entityId, rockId: s.rockId || 700 }));
      return { ok: true, started, stopped: req.stop.length, noRock: [], skipped: [], busy: [], approaching: [],
        released: (req.release || []).slice(), fxSent: req.stop.length + started.length, ordersSent: 0, budgetCut: 0,
        refused: 0, ...(req.start.some((s) => s.rockId) ? { preferredMissed: [] } : {}) };
    },
    readBeltRocks: (...a) => {
      note("readBeltRocks", a);
      return { ok: true, rocks: ROCKS.map((r) => ({ ...r, position: { ...r.position } })) };
    },
    presentPatrolOrbit: (...a) => {
      note("presentPatrolOrbit", a);
      return { ok: true, orbiting: true };
    },
    releasePatrolMotion: (...a) => {
      note("releasePatrolMotion", a);
      return { ok: true, released: true };
    },
  };
  const send = (spec) => {
    sends.push(spec);
    return opts.send ? opts.send(spec) : { ok: true };
  };
  const voice = opts.voice === null ? {} : { fleetVoice: { settings: opts.voice || V(), send,
    aiOverlay: () => null, systemNameOf: () => "Jita" } };
  const made = createTraffic({ settings: opts.settings || T(), scene, clock, rng: () => 0,
    getPresence: () => presence, describeSystem: () => ({ secClass: "highsec" }), wantedOf: () => 0,
    profiles: [{ profileId: "vendor", weight: 1 }], getGovernor: () => ({ admits: () => true }), nowMs: () => 0,
    speakersOf: () => ({ ok: true, civilians: SPEAKERS.slice(), residents: [] }), readCharacterNames,
    miningFleet: { settings: opts.fleet || F({ bargesMin: 2, bargesMax: 2 }), hulls: HULLS }, ...voice });
  assert.ok(made.ok, JSON.stringify(made));
  const settings = opts.settings || T();
  const step = (ms) => {
    clock.t += ms;
    made.traffic.tick();
  };
  const toBelt = () => {
    step(0);
    step(0);
    step(settings.departDelayMs);
    step(1);
  };
  return { traffic: made.traffic, clock, step, toBelt, calls, specs, sends, settings,
    mf: () => made.traffic.status().miningFleets };
}

const at = (characterId, x, extra) => ({ characterId, position: { x: x || 0, y: 0, z: 0 }, inWarp: false,
  cloaked: false, ...(extra || {}) });

function voiceOf(over, sendFn) {
  const sends = [];
  const made = createFleetVoice({ V: V(over), rng: () => 0, isAlive: () => true, readNames: readCharacterNames,
    systemNameOf: () => "Jita", aiOverlay: () => null,
    send: (spec) => {
      sends.push(spec);
      return sendFn ? sendFn(spec) : { ok: true };
    } });
  assert.ok(made.ok, JSON.stringify(made));
  return { voice: made.voice, sends, c: () => made.voice.status().counters };
}

module.exports = ({ test }) => {
  test("FV1 greeting: a player within greetMeters of a fleet on the belt gets one line from the Orca pilot, later "
    + "passes stay silent, ship names match the run without the voice; far, warping or cloaked players get none", () => {
    const h = harness();
    h.toBelt();
    assert.strictEqual(h.sends.length, 1, JSON.stringify(h.mf()));
    assert.deepStrictEqual(h.sends[0], { systemId: SYS, characterId: SPEAKERS[0],
      text: "o7 Ace Miner, welcome to the belt. Plenty of rock for everyone." });
    for (let i = 0; i < 5; i += 1) h.step(9000);
    assert.strictEqual(h.sends.length, 1);
    const v = h.mf().voice;
    assert.deepStrictEqual([v.fleets, v.counters.lines, v.counters.greetSeen], [1, 1, 1]);

    const off = harness({ voice: null });
    off.toBelt();
    assert.deepStrictEqual(h.specs.map((s) => s.slimName), off.specs.map((s) => s.slimName));
    assert.deepStrictEqual(h.specs.map((s) => s.slimName).slice(0, 3), ["Pilot 501", "Pilot 502", "Pilot 503"]);

    for (const player of [{ position: { x: BELT_X + 1e6, y: 0, z: 0 } }, { inWarp: true }, { cloaked: true }]) {
      const away = harness({ player });
      away.toBelt();
      away.step(9000);
      assert.strictEqual(away.sends.length, 0, JSON.stringify(player));
    }
  });

  test("FV2 limits: system cooldown, player cooldown over fleets and the per-minute flood cap", () => {
    const S = V();
    const a = voiceOf();
    const f1 = { fleetId: 1, beltPoint: { x: 0, y: 0, z: 0 } };
    a.voice.enlist(1, [{ entityId: 11, characterId: 501 }]);
    a.voice.observe(f1, SYS, [at(1)], T0);
    a.voice.observe(f1, SYS, [at(1), at(2)], T0 + 1000);
    assert.deepStrictEqual([a.sends.length, a.c().greetSystemCooldown], [1, 1]);
    a.voice.observe(f1, SYS, [at(1), at(2), at(3)], T0 + S.greetCooldownPerSystemMs);
    assert.strictEqual(a.sends.length, 2);
    assert.ok(a.sends[1].text.includes("Pilot 3"), a.sends[1].text);

    const f2 = { fleetId: 2, beltPoint: { x: 0, y: 0, z: 0 } };
    a.voice.enlist(2, [{ entityId: 21, characterId: 601 }]);
    a.voice.observe(f2, SYS + 1, [at(1)], T0 + S.greetCooldownPerSystemMs + 1000);
    assert.deepStrictEqual([a.sends.length, a.c().greetPlayerCooldown], [2, 1]);

    const b = voiceOf({ maxLinesPerMinute: 2 });
    for (let i = 1; i <= 4; i += 1) {
      const f = { fleetId: i, beltPoint: { x: 0, y: 0, z: 0 } };
      b.voice.enlist(i, [{ entityId: 10 + i, characterId: 500 + i }]);
      b.voice.observe(f, SYS + i, [at(10 + i)], T0 + i);
    }
    assert.deepStrictEqual([b.sends.length, b.c().rateLimited, b.c().lines], [2, 2, 2]);
  });

  test("FV3 AI bucket or template: ai-* lines win when rolled, refusals fall back to templates, placeholders are "
    + "filled and stripped, the catalogue entries build", () => {
    const aiLine = [{ id: "ai-1", text: "Ahoy {player}, nice rocks in {system}." }];
    const base = { event: "GREET", values: { player: "Ace", system: "Jita" }, rng: () => 0, recentIds: [],
      maxChars: 160 };
    const ai = pickFleetLine({ ...base, ai: { permille: 1000, linesOf: () => aiLine } });
    assert.deepStrictEqual([ai.ok, ai.source, ai.lineId, ai.text], [true, "ai", "ai-1", "Ahoy Ace, nice rocks in Jita."]);
    const refusals = [null, { permille: 1000, linesOf: () => { throw new Error("x"); } },
      { permille: 1000, linesOf: () => [] }, { permille: 1000, linesOf: () => [{ id: "mf.x", text: "plain" }] }];
    for (const r of refusals) {
      const p = pickFleetLine({ ...base, ai: r });
      assert.deepStrictEqual([p.ok, p.source, p.lineId], [true, "static", "mf.greet.1"]);
    }
    const stripped = pickFleetLine({ ...base, values: { player: "<b>Ace&", system: "Jita" }, ai: null });
    assert.strictEqual(stripped.text, "o7 bAce, welcome to the belt. Plenty of rock for everyone.");
    const sys = pickFleetLine({ ...base, rng: () => 4 / 6, ai: null });
    assert.deepStrictEqual([sys.lineId, sys.text], ["mf.greet.5", "o7 capsuleer. Good yield in Jita today, just watch "
      + "for rats."]);
    const noName = pickFleetLine({ ...base, values: { player: null, system: null }, ai: null });
    assert.deepStrictEqual([noName.lineId, noName.text], ["mf.greet.4",
      "Fleet's on the belt. Keep your guns cold and we're friends."]);
    assert.deepStrictEqual(pickFleetLine({ ...base, event: "DANCE", ai: null }), { ok: false, reason: "BAD_EVENT" });

    const built = buildBucketSpecs({ voice: fleetVoiceBucketEntries() }, { promptExamples: 3 });
    assert.ok(built.ok, JSON.stringify(built));
    assert.deepStrictEqual(built.buckets.map((b) => b.key), ["civ.miningFleet.greet", "civ.miningFleet.hop",
      "civ.miningFleet.threat", "civ.miningFleet.leave"]);
    assert.ok(built.buckets.every((b) => b.onDemand === true && b.lane === "voice"));
  });

  test("FV4 NOT_OCCUPANT drops the speaker without a retry, the next event uses the second pilot; LEAVE once "
    + "at leaveAt and the fleet entry is forgotten when the fleet ends", () => {
    const S = V();
    const a = voiceOf({}, (spec) => (spec.characterId === 501 ? { ok: false, reason: "NOT_OCCUPANT" } : { ok: true }));
    const f = { fleetId: 1, beltPoint: { x: 0, y: 0, z: 0 } };
    a.voice.enlist(1, [{ entityId: 11, characterId: 501 }, { entityId: 12, characterId: 502 }]);
    a.voice.observe(f, SYS, [at(1)], T0);
    assert.deepStrictEqual([a.sends.length, a.c().sendNotOccupant, a.c().lines], [1, 1, 0]);
    a.voice.event(f, SYS, "THREAT", [at(1)], T0 + 1000, { characterId: 1 });
    a.voice.event(f, SYS, "THREAT", [at(1)], T0 + 2000, { characterId: 1 });
    assert.deepStrictEqual([a.sends.length, a.sends[1].characterId, a.c().eventCooldown], [2, 502, 1]);
    a.voice.event(f, SYS, "THREAT", [at(1)], T0 + 1000 + S.eventCooldownMs, { characterId: 1 });
    assert.deepStrictEqual([a.sends.length, a.sends[2].characterId], [3, 502]);
    a.voice.event(f, SYS, "HOP", [at(1, 1e6)], T0 + 1000 + S.eventCooldownMs);
    assert.deepStrictEqual([a.sends.length, a.c().noAudience], [3, 1]);

    const fleet = F({ bargesMin: 2, bargesMax: 2, stayMinMs: 60000, stayMaxMs: 60000 });
    const h = harness({ fleet });
    h.toBelt();
    assert.strictEqual(h.sends.length, 1);
    h.step(fleet.stayMaxMs);
    assert.strictEqual(h.sends.length, 2, JSON.stringify(h.mf()));
    assert.deepStrictEqual(h.sends[1], { systemId: SYS, characterId: SPEAKERS[0],
      text: "Holds are full, heading home. Fly safe, o7." });
    for (let i = 0; i < 4; i += 1) h.step(1);
    assert.strictEqual(h.sends.length, 2);
    const mf = h.mf();
    assert.deepStrictEqual([mf.fleets, mf.voice.fleets], [0, 0]);
  });

  test("FV5 voice off: no Local call, the same scene calls and status without voice; the config warns about a "
    + "greeting without ship names; startHighsecLife gives the voice only with the flag, a sender and valid settings",
  async () => {
    const none = harness({ voice: null });
    const off = harness({ voice: { ...V(), localGreetEnabled: false } });
    for (const h of [none, off]) {
      h.toBelt();
      for (let i = 0; i < 4; i += 1) h.step(9000);
    }
    assert.deepStrictEqual([none.sends.length, off.sends.length], [0, 0]);
    assert.deepStrictEqual(off.calls, none.calls);
    assert.deepStrictEqual(off.traffic.status(), none.traffic.status());
    assert.ok(!("voice" in off.mf()));

    const r = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_ENABLED: "1",
      EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_LOCAL_GREET_ENABLED: "1" } });
    assert.deepStrictEqual(r.errors, []);
    assert.ok(r.warnings.some((w) => w.includes("localGreetEnabled without highsecLife.traffic.namesEnabled")),
      r.warnings.join("; "));
    assert.strictEqual(r.config.highsecLife.traffic.miningFleet.greetMeters, 30000);

    const ok = () => ({ ok: true });
    const bootScene = { readNodes: () => ({ ok: true, ...NODES }), readPlayers: () => ({ ok: true, ships: [] }),
      spawnCivilian: () => ({ ok: false, reason: "SPAWN_FAILED" }), warpTo: ok,
      readShips: (_id, ids) => ({ ok: true, sceneLoaded: true, live: [], gone: ids }), despawn: ok,
      listTrafficIds: () => ({ ok: true, ids: [] }), dockPointOf: () => ({ ok: false, reason: "NO_STATION" }),
      presentMiningBeams: ok, readBeltRocks: () => ({ ok: true, rocks: [] }) };
    const vc = { ensureOwnerIdentity: () => ({ ok: true }), getOwnerIdentity: () => ({ ok: true, state: "LINKED",
      characterIds: Array.from({ length: 10 }, (_, i) => 92000000 + i), refusedMemberCount: 0 }) };
    const boot = async (fleetOver, send) => {
      const lines = [];
      const base = HS.baseConfig();
      const traffic = { ...base.highsecLife.traffic, enabled: true, namesEnabled: true,
        miningFleet: { ...base.highsecLife.traffic.miningFleet, enabled: true, ...fleetOver } };
      const config = { ...base, highsecLife: { ...base.highsecLife, civilianHullsEnabled: true, traffic } };
      const started = startHighsecLife({ config, worldSeed: HS.SEED, clock: { now: () => T0 },
        telemetry: { count() {}, gauge() {}, observe() {} }, setTimer: () => ({ cancel() {}, hasRef: () => false }),
        getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph: HS.fakeGraph() }) }),
        getVirtualCorps: () => vc, listStations: () => ({ ok: true, stations: [] }),
        bloodlinesOf: (fid) => (VC_DATA.getById(fid) ? VC_DATA.getById(fid).bloodlineIds : null),
        getPresence: () => ({ observedSystems: () => [], getSystemPresence: () => null }),
        getTrafficScene: () => ({ ok: true, seam: bootScene }), trafficProfiles: TRAFFIC_HAULER_PROFILES,
        civilianHulls: CIV, logger: { log: (line) => lines.push(line) },
        ...(send ? { sendOccupantMessage: send } : {}) });
      assert.ok(started.ok, JSON.stringify(started));
      await started.highsecLife.whenReady();
      const mf = started.highsecLife.getStatus().traffic.miningFleets;
      started.highsecLife.stop();
      return { mf, lines };
    };
    const sender = () => ({ ok: true });
    const on = await boot({ localGreetEnabled: true }, sender);
    assert.ok(on.mf && "voice" in on.mf, JSON.stringify(on));
    for (const [over, send] of [[{ localGreetEnabled: false }, sender], [{ localGreetEnabled: true }, null]]) {
      const quiet = await boot(over, send);
      assert.ok(quiet.mf && !("voice" in quiet.mf), JSON.stringify(quiet.mf));
    }
    const bad = await boot({ localGreetEnabled: true, greetMeters: 0 }, sender);
    assert.ok(bad.mf && !("voice" in bad.mf));
    assert.ok(bad.lines.some((l) => l.includes("traffic mining fleet voice off - INVALID_SETTINGS:"
      + "traffic.miningFleet.greetMeters")), bad.lines.join("; "));
  });
};
