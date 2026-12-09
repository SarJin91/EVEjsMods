"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { createBountyService } = require("../../lib/bounty/service");
const { escortsOf, formatLiveStatusLine, LIVE_STATUS_COUNTERS } = require("../../lib/bounty/live");
const { createJournal } = require("../../lib/persistence/journal");
const R = require("../../lib/bounty/repository");
const { LEVELS } = require("../../lib/bounty/data/levels");
const { loadDriver, withStore } = require("../notices/storeHelper");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = 1760000000000;
const HOUR = 3600000;
const SIDE = 30;
const FACTIONS = Object.freeze([500010, 500011, 500012, 500019, 500020]);
const AGGRESSOR = 140000001;
const HIGHSEC = 13;

let base = null;
const PLAIN_GATE_AMBUSH = Object.freeze({ gateJumpMinGridMs: 0, gateReapproachMeters: 0, ambushThreatEnabled: false,
  ambushAtAggressor: false });
function defaults(over = {}) {
  if (!base) {
    const r = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } });
    assert.deepStrictEqual(r.errors || [], []);
    base = r.config.bountyHunters;
  }
  return { ...base, enabled: true, liveEnabled: true, ...over };
}
function settings(over = {}) {
  return defaults({ ...PLAIN_GATE_AMBUSH, ...over });
}

function grid() {
  const idOf = (x, y) => y * SIDE + x + 1;
  return {
    getSystem: (id) => (Number.isInteger(id) && id >= 1 && id <= SIDE * SIDE ? { id,
      secClass: id === HIGHSEC ? "highsec"
        : Math.floor(Math.floor((id - 1) / SIDE) / 2) % 2 === 0 ? "lowsec" : "nullsec",
      regionId: 10000001, constellationId: 20000001 } : null),
    getNeighbors: (id) => {
      const x = (id - 1) % SIDE;
      const y = Math.floor((id - 1) / SIDE);
      const out = [];
      if (x > 0) out.push(idOf(x - 1, y));
      if (x < SIDE - 1) out.push(idOf(x + 1, y));
      if (y > 0) out.push(idOf(x, y - 1));
      if (y < SIDE - 1) out.push(idOf(x, y + 1));
      return out;
    },
    getSystemIds: () => Array.from({ length: SIDE * SIDE }, (_v, i) => i + 1),
  };
}
const factionOfId = (id) => FACTIONS[Math.floor(((id - 1) % SIDE) / 6)];
const systemFactionsOf = (ids) => ({ ok: true, entries: ids.map((systemId) => ({ systemId,
  factionId: factionOfId(systemId) })) });

function fakeScene() {
  let next = 5000000000;
  const s = { calls: [], alive: new Map(), noBelts: false, warpRefuse: 0 };
  Object.assign(s, {
    isSceneLoaded: () => true,
    spawnGroup(spec) {
      s.calls.push(["spawnGroup", spec]);
      if (s.noBelts && spec.anchor.kind === "belt" && spec.anchor.gateFallback === false) {
        return { ok: false, reason: "NO_ANCHOR" };
      }
      const bossId = spec.boss ? (next += 1) : null;
      const escortIds = spec.escorts.map(() => (next += 1));
      for (const id of [bossId, ...escortIds]) if (id) s.alive.set(id, { aggressorId: null, inWarp: false });
      return { ok: true, bossId, escortIds, anchorPoint: { x: 0, y: 0, z: 0 },
        arrivalGate: spec.anchor.kind === "gateTo" };
    },
    readAggression: (_sys, ids) => ({ ok: true, ships: ids.map((entityId) => {
      const a = s.alive.get(entityId);
      return a ? { entityId, alive: true, aggressorId: a.aggressorId, inWarp: a.inWarp }
        : { entityId, alive: false, aggressorId: null, inWarp: false };
    }) }),
    warpOff(_sys, ids, from) {
      s.calls.push(["warpOff", ids.slice(), from]);
      if (s.warpRefuse > 0) {
        s.warpRefuse -= 1;
        return { ok: true, ordered: [], gone: [], failed: ids.slice() };
      }
      return { ok: true, ordered: ids.filter((id) => s.alive.has(id)), gone: [], failed: [] };
    },
    orderAttack(_sys, id, target) {
      s.calls.push(["orderAttack", id, target]);
      return { ok: true };
    },
    despawn(_sys, ids) {
      s.calls.push(["despawn", ids.slice()]);
      for (const id of ids) s.alive.delete(id);
      return { ok: true, removed: ids.length, missing: 0 };
    },
    listAlive: (_sys, ids) => ids.filter((id) => s.alive.has(id)),
    markShips(ids, o) {
      s.calls.push(["mark", ids.slice(), o.role, o.version]);
      return { ok: true, marked: ids.length, evicted: 0 };
    },
    forgetShips(ids) {
      s.calls.push(["forget", ids.slice()]);
      return { ok: true, forgotten: ids.length };
    },
  });
  s.of = (name) => s.calls.filter((c) => c[0] === name);
  return s;
}

const GATE_BASE = 70000000;
function addGates(s) {
  Object.assign(s, { noGate: false, jumpReady: false, fleeFail: 0 });
  s.fleeToGate = (sys, id, to, o) => {
    s.calls.push(["fleeToGate", sys, id, to, o]);
    if (s.noGate) return { ok: false, reason: "NO_GATE" };
    if (s.fleeFail > 0) {
      s.fleeFail -= 1;
      return { ok: false, reason: "ORDER_FAILED", detail: "WARP_SCRAMBLED" };
    }
    return { ok: true, gateId: GATE_BASE + to, mode: "warp" };
  };
  s.jumpAtGate = (sys, id, gateId, o) => {
    s.calls.push(["jumpAtGate", sys, id, gateId, o]);
    return s.jumpReady ? { ok: true, jumped: true, fx: true } : { ok: true, jumped: false, distanceMeters: 50000 };
  };
  return s;
}

function addThreat(s) {
  addGates(s);
  s.readAggression = (_sys, ids) => ({ ok: true, ships: ids.map((entityId) => {
    const a = s.alive.get(entityId);
    return a ? { entityId, alive: true, aggressorId: a.aggressorId, inWarp: a.inWarp,
      targetedByPlayer: a.targeted === true, nearestPlayerMeters: a.nearest === undefined ? 900000 : a.nearest }
      : { entityId, alive: false, aggressorId: null, inWarp: false, targetedByPlayer: false,
        nearestPlayerMeters: null };
  }) });
  s.alignToGate = (sys, id, to, o) => {
    s.calls.push(["alignToGate", sys, id, to, o]);
    return s.noGate ? { ok: false, reason: "NO_GATE" } : { ok: true, gateId: GATE_BASE + to, mode: "aligned" };
  };
  return s;
}

function fakePresence() {
  const p = { space: new Map() };
  p.observedSystems = () => [...p.space.keys()];
  p.getSystemPresence = (id) => (p.space.has(id) ? { systemId: id, space: p.space.get(id), docked: 0, transit: 0 }
    : null);
  return p;
}

let slotSeq = 0;
function seed(opened, rows) {
  const r = opened.store.transaction("lt.seed", (tx) => rows.map((row) => {
    slotSeq += 1;
    const made = R.createInTx(tx, { slot: slotSeq, cycle: 1, factionId: factionOfId(row.systemId),
      characterId: 91000000 + slotSeq, level: 1, archetype: "BRAWLER", smuggler: 0, nextMoveAt: T0 + 10 * HOUR,
      expiresAt: T0 + 24 * HOUR, rewardIsk: 3000000, seed: 77 + slotSeq, ...row }, T0);
    assert.ok(made.ok, JSON.stringify(made));
    return made.target.wantedId;
  }));
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

function rowOf(opened, wantedId) {
  const r = opened.store.transaction("lt.read", (db) => ({ ...db.prepare("SELECT * FROM world_bounty_targets "
    + "WHERE wanted_id = ?").get(wantedId) }));
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

function rig(opened, P, extra = {}) {
  const scene = fakeScene();
  const presence = fakePresence();
  const g = grid();
  let sceneReads = 0;
  const svc = createBountyService({ ...extra, store: opened.store, worldSeed: 7, settings: P, factionIds: FACTIONS,
    levels: LEVELS, getGraph: () => g, getVirtualCorps: () => null,
    homeStationOf: () => ({ stationId: 60000001, corporationId: 1000127, systemId: 466 }),
    bloodlinesOf: () => [1], ownerCharacterBudget: 2048, systemFactionsOf, getPresence: () => presence,
    getBountyScene: () => {
      sceneReads += 1;
      return scene;
    },
    characterNameOf: () => "Kaito 'Viper' Ishimura" });
  assert.strictEqual(svc.boot(T0).ok, true);
  const pass = (t) => {
    const r = svc.runPass(t);
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    return r;
  };
  return { svc, scene, presence, pass, sceneReads: () => sceneReads };
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("L2/L4/L5 bounty LIVE on a store", `better-sqlite3 unavailable (${driver.detail})`);
    return;
  }

  test("L2 onNpcKill: escort -> escorts_lost + 1, boss -> KILLED + PENDING, a second observation NOOP", () => {
    withStore(driver, (opened) => {
      const P = settings();
      const [id] = seed(opened, [{ systemId: 63, level: 3 }]);
      const { svc, scene, presence, pass } = rig(opened, P);
      presence.space.set(63, 1);
      pass(T0 + 5000);
      const [, spec] = scene.of("spawnGroup")[0];
      assert.deepStrictEqual(spec.boss, { kind: "hull", hullClass: "cruiser" });
      const marks = scene.of("mark");
      const bossId = marks[0][1][0];
      const escortIds = marks[1][1];
      const version = marks[0][3];
      assert.ok(escortIds.length >= 2 && escortIds.length <= 3, String(escortIds.length));
      const obs = (role, victimId) => ({ characterId: 42, victimId, wantedId: id, version, role, systemId: 63,
        atMs: T0 + 9000 });
      assert.deepStrictEqual(svc.onNpcKill(obs("escort", escortIds[0]), T0 + 9000), { ok: true,
        outcome: "ESCORT_LOST" });
      let row = rowOf(opened, id);
      assert.deepStrictEqual([row.state, row.escorts_lost, row.version], ["LIVE", 1, version]);
      assert.deepStrictEqual(svc.onNpcKill(obs("boss", bossId), T0 + 10000), { ok: true, outcome: "KILLED" });
      row = rowOf(opened, id);
      assert.deepStrictEqual([row.state, row.killed_by, row.killed_at, row.ended_at, row.payout_state],
        ["KILLED", 42, T0 + 10000, T0 + 10000, "PENDING"]);
      assert.deepStrictEqual(svc.onNpcKill(obs("boss", bossId), T0 + 11000), { ok: true, outcome: "NOOP" });
      assert.strictEqual(rowOf(opened, id).version, row.version, "nothing written by the second observation");
      assert.strictEqual(svc.getStatus().counters.killLate, 1);
      assert.deepStrictEqual(svc.residentsFor([63], T0 + 11000).bySystem.size, 0, "the boss left Local");
      const despawnsBefore = scene.of("despawn").length;
      pass(T0 + 10000 + P.killedDespawnMs - 1000);
      assert.strictEqual(scene.of("despawn").length, despawnsBefore, "escort still there");
      pass(T0 + 10000 + P.killedDespawnMs);
      assert.strictEqual(scene.of("despawn").length, despawnsBefore + 1);
      assert.ok(scene.of("forget").some((c) => c[1].includes(bossId)));
      assert.strictEqual(svc.getStatus().live.groups, 0);
    });
  });

  test("L4 off = no seam call; spawn, RUNNER warp-off, tackle fight-back, escape with a move, idle despawn, docked, "
    + "highsec NO_ANCHOR retry, 300 targets / 2 observed systems", () => {
    withStore(driver, (opened) => {
      const [id] = seed(opened, [{ systemId: 3, archetype: "RUNNER" }]);
      const off = rig(opened, settings({ liveEnabled: false }));
      off.presence.space.set(3, 1);
      off.pass(T0 + 5000);
      off.pass(T0 + 10000);
      assert.strictEqual(off.sceneReads(), 0, "liveEnabled off -> no seam");
      assert.strictEqual(rowOf(opened, id).state, "ROAMING");
      off.svc.stop();

      const P = settings();
      const { svc, scene, presence, pass } = rig(opened, P);
      presence.space.set(3, 0);
      pass(T0 + 5000);
      assert.strictEqual(scene.of("spawnGroup").length, 0, "docked pilot only -> no spawn");
      presence.space.set(3, 1);
      let t = T0 + 10000;
      pass(t);
      const [, spec] = scene.of("spawnGroup")[0];
      assert.deepStrictEqual([spec.systemId, spec.anchor, spec.slimName, spec.archetype, spec.boss.hullClass,
        spec.escorts.length, spec.seedKey], [3, { kind: "belt", index: 0, gateFallback: true },
        "Kaito 'Viper' Ishimura", "RUNNER", "frigate", 0, id]);
      assert.strictEqual(rowOf(opened, id).state, "LIVE");
      const bossId = scene.of("mark")[0][1][0];
      pass((t += 5000));
      assert.strictEqual(scene.of("warpOff").length, 0, "no aggression -> no warp-off");
      scene.alive.get(bossId).aggressorId = AGGRESSOR;
      pass((t += 5000));
      assert.deepStrictEqual(scene.of("warpOff")[0], ["warpOff", [bossId], AGGRESSOR]);
      pass((t += P.runnerWarpRetryMs));
      assert.deepStrictEqual(scene.of("orderAttack"), [["orderAttack", bossId, AGGRESSOR]]);
      pass((t += P.runnerWarpRetryMs));
      assert.strictEqual(scene.of("warpOff").length, 2);
      scene.alive.delete(bossId);
      pass((t += 1000));
      assert.strictEqual(rowOf(opened, id).state, "LIVE", "escapeConfirmMs not over");
      pass((t += P.escapeConfirmMs));
      let row = rowOf(opened, id);
      assert.deepStrictEqual([row.state, row.trace_system_id, row.stay_index, row.trace_at], ["ROAMING", 3, 1, t]);
      assert.ok([2, 4].includes(row.system_id), String(row.system_id));
      assert.strictEqual(svc.getStatus().counters.escaped, 1);
      const there = row.system_id;
      presence.space.set(there, 1);
      pass((t += 5000));
      assert.strictEqual(scene.of("spawnGroup").length, 2);
      presence.space.set(there, 0);
      pass((t += P.idleDespawnMs - 5000));
      assert.strictEqual(rowOf(opened, id).state, "LIVE");
      pass((t += 5000));
      row = rowOf(opened, id);
      assert.deepStrictEqual([row.state, row.system_id, row.stay_index], ["ROAMING", there, 1]);
      assert.strictEqual(svc.getStatus().counters.despawned, 1);
      svc.stop();
    });

    withStore(driver, (opened) => {
      const [id] = seed(opened, [{ systemId: HIGHSEC }]);
      const P = settings();
      const { svc, scene, presence, pass } = rig(opened, P);
      scene.noBelts = true;
      presence.space.set(HIGHSEC, 1);
      pass(T0 + 5000);
      assert.strictEqual(scene.of("spawnGroup")[0][1].anchor.gateFallback, false, "highsec: belt only");
      assert.strictEqual(rowOf(opened, id).state, "ROAMING");
      assert.deepStrictEqual([svc.getStatus().counters.spawnFailed, svc.getStatus().counters.liveNoAnchor], [1, 1]);
      pass(T0 + 10000);
      pass(T0 + 5000 + P.liveRetryMs - 1000);
      assert.strictEqual(scene.of("spawnGroup").length, 1, "liveRetryMs not over");
      assert.ok(svc.getStatus().counters.liveRetryWait >= 2);
      pass(T0 + 5000 + P.liveRetryMs);
      assert.strictEqual(scene.of("spawnGroup").length, 2);
      svc.stop();
    });

    withStore(driver, (opened) => {
      const rows = Array.from({ length: 300 }, (_v, i) => ({ systemId: i + 1, level: i + 1 === 20 ? 2 : 1 }))
        .filter((r) => r.systemId !== HIGHSEC);
      const ids = seed(opened, rows);
      assert.strictEqual(ids.length, 299);
      const { svc, scene, presence, pass } = rig(opened, settings());
      presence.space.set(10, 1);
      presence.space.set(20, 2);
      pass(T0 + 5000);
      assert.deepStrictEqual(scene.of("spawnGroup").map((c) => c[1].systemId), [20], "level 2 first, one per pass");
      pass(T0 + 10000);
      pass(T0 + 15000);
      assert.deepStrictEqual(scene.of("spawnGroup").map((c) => c[1].systemId), [20, 10]);
      assert.strictEqual(svc.getStatus().live.groups, 2);
      svc.stop();
    });
  });

  test("L6: onResidentsChanged after a boss kill / an escape (never a despawn or a late "
    + "observation); the wake result of spawnGroup counted (liveWoken / liveWakeFailed + log)", () => {
    withStore(driver, (opened) => {
      const [id] = seed(opened, [{ systemId: 63, level: 3 }]);
      const changed = [];
      const lines = [];
      const P = settings();
      const { svc, scene, presence, pass } = rig(opened, P, { onResidentsChanged: (sid) => changed.push(sid),
        logger: { log: (l) => lines.push(l) } });
      const spawnGroup = scene.spawnGroup;
      scene.spawnGroup = (spec) => ({ ...spawnGroup(spec), wake: { woken: 2, failed: 1 } });
      presence.space.set(63, 1);
      pass(T0 + 5000);
      assert.deepStrictEqual([svc.getStatus().counters.liveWoken, svc.getStatus().counters.liveWakeFailed], [2, 1]);
      assert.ok(lines.some((l) => l.includes(`live wake ${id} (BRAWLER) refused for 1 ship(s)`)), lines.join("\n"));
      const marks = scene.of("mark");
      const bossId = marks[0][1][0];
      const obs = { characterId: 42, victimId: bossId, wantedId: id, version: marks[0][3], role: "boss", systemId: 63,
        atMs: T0 + 9000 };
      assert.deepStrictEqual(changed, [], "spawn -> no nudge");
      assert.deepStrictEqual(svc.onNpcKill(obs, T0 + 9000), { ok: true, outcome: "KILLED" });
      assert.deepStrictEqual(changed, [63], "the kill nudges the Local of the system");
      assert.deepStrictEqual(svc.onNpcKill(obs, T0 + 9500), { ok: true, outcome: "NOOP" });
      assert.deepStrictEqual(changed, [63], "a late observation -> no second nudge");
      svc.stop();
    });

    withStore(driver, (opened) => {
      const [id] = seed(opened, [{ systemId: 3, archetype: "RUNNER" }]);
      const changed = [];
      const P = settings();
      const { svc, scene, presence, pass } = rig(opened, P, { onResidentsChanged: (sid) => changed.push(sid) });
      presence.space.set(3, 1);
      let t = T0 + 10000;
      pass(t);
      const bossId = scene.of("mark")[0][1][0];
      scene.alive.get(bossId).aggressorId = AGGRESSOR;
      pass((t += 5000));
      scene.alive.delete(bossId);
      pass((t += 1000));
      pass((t += P.escapeConfirmMs));
      const row = rowOf(opened, id);
      assert.strictEqual(row.state, "ROAMING");
      assert.deepStrictEqual(changed, [3], "the escape nudges the system it left");
      presence.space.set(row.system_id, 1);
      pass((t += 5000));
      presence.space.set(row.system_id, 0);
      pass((t += P.idleDespawnMs));
      assert.strictEqual(svc.getStatus().counters.despawned, 1);
      assert.deepStrictEqual(changed, [3], "despawn -> no nudge");
      svc.stop();
    });
  });

  test("L5 AMBUSH escort after ambushDelayMs; maxLive 4; escorts cut to maxShipsPerTarget - 1", () => {
    withStore(driver, (opened) => {
      seed(opened, [{ systemId: 63, level: 3, archetype: "AMBUSH" }]);
      const P = settings();
      const { svc, scene, presence, pass } = rig(opened, P);
      presence.space.set(63, 1);
      pass(T0 + 5000);
      assert.strictEqual(scene.of("spawnGroup")[0][1].escorts.length, 0, "the escort waits");
      const bossId = scene.of("mark")[0][1][0];
      scene.alive.get(bossId).aggressorId = AGGRESSOR;
      pass(T0 + 10000);
      pass(T0 + 10000 + P.ambushDelayMs - 1000);
      assert.strictEqual(scene.of("spawnGroup").length, 1);
      assert.strictEqual(scene.of("warpOff").length, 0, "an ambush boss never warps off");
      pass(T0 + 10000 + P.ambushDelayMs);
      const late = scene.of("spawnGroup")[1][1];
      assert.deepStrictEqual([late.boss, late.anchor], [null, { kind: "entity", entityId: bossId }]);
      assert.ok(late.escorts.length >= 2 && late.escorts.length <= 3);
      assert.deepStrictEqual(scene.of("mark")[1].slice(2), ["escort", scene.of("mark")[0][3]]);
      pass(T0 + 60000);
      assert.strictEqual(scene.of("spawnGroup").length, 2, "one late escort");
      svc.stop();
    });

    withStore(driver, (opened) => {
      const systems = [61, 63, 65, 67, 69, 71];
      seed(opened, systems.map((systemId) => ({ systemId, level: 6 })));
      const P = settings({ maxShipsPerTarget: 3 });
      const { svc, scene, presence, pass } = rig(opened, P);
      for (const s of systems) presence.space.set(s, 1);
      for (let i = 1; i <= 8; i += 1) pass(T0 + i * 5000);
      const spawns = scene.of("spawnGroup");
      assert.strictEqual(spawns.length, P.maxLive, "maxLive 4");
      assert.strictEqual(svc.getStatus().live.groups, 4);
      assert.ok(svc.getStatus().counters.liveDeferred >= 2);
      for (const [, spec] of spawns) {
        assert.strictEqual(spec.escorts.length, 2, "maxShipsPerTarget 3 -> 2 escorts");
        assert.deepStrictEqual(spec.boss, { kind: "capital", hullClass: "battleship" });
      }
      svc.stop();
    });
  });

  test("LN1: a refused bounty.kill (not CAS_LOST) is retried -> KILLED + PENDING, never an escape "
    + "The killed boss goes to despawn too", () => {
    withStore(driver, (opened) => {
      const P = settings();
      const [id] = seed(opened, [{ systemId: 3, archetype: "RUNNER" }]);
      let refuse = 1;
      const store = { ...opened.store, transaction(name, fn) {
        if (name === "bounty.kill" && refuse > 0) {
          refuse -= 1;
          return { ok: false, reason: "TX_FAILED" };
        }
        return opened.store.transaction(name, fn);
      } };
      const { svc, scene, presence, pass } = rig({ ...opened, store }, P);
      presence.space.set(3, 1);
      let t = T0 + 5000;
      pass(t);
      const [, bossIds, , version] = scene.of("mark")[0];
      const bossId = bossIds[0];
      scene.alive.get(bossId).aggressorId = AGGRESSOR;
      pass((t += 5000));
      assert.strictEqual(scene.of("warpOff").length, 1, "RUNNER warped off");
      const killAt = t + 1000;
      const obs = { characterId: 42, victimId: bossId, wantedId: id, version, role: "boss", systemId: 3, atMs: killAt };
      assert.deepStrictEqual(svc.onNpcKill(obs, killAt), { ok: false, reason: "TX_FAILED" });
      assert.strictEqual(svc.getStatus().live.pendingKills, 1);
      scene.alive.delete(bossId);
      pass((t += P.escapeConfirmMs + 5000));
      const row = rowOf(opened, id);
      assert.deepStrictEqual([row.state, row.killed_by, row.killed_at, row.payout_state],
        ["KILLED", 42, killAt, "PENDING"]);
      const c = svc.getStatus().counters;
      assert.deepStrictEqual([c.escaped, c.lostScene, c.killRetry, c.killed, svc.getStatus().live.pendingKills],
        [0, 0, 1, 1, 0]);
      pass((t += P.killedDespawnMs));
      const last = scene.of("despawn").pop();
      assert.ok(last && last[1].includes(bossId), "allIds released");
      assert.strictEqual(svc.getStatus().live.groups, 0);
      svc.stop();
    });
  });

  test("P6 LIVE: smuggler freighter (2 escorts, warp-off after smugglerWarpOffDelayMs) with loot in the hold "
    + "the kill -> payout PENDING, journal BOUNTY_CLAIMED, claim line to the killer next pass", () => {
    withStore(driver, (opened) => {
      const P = settings({ smugglerEnabled: true, lootEnabled: true, maxShipsPerTarget: 12 });
      const [id] = seed(opened, [{ systemId: 63, level: 6, smuggler: 1, archetype: "RUNNER" }]);
      const lines = [];
      const officer = [];
      const journal = createJournal({ clock: { now: () => T0 }, maxPayloadBytes: 4096, maxRows: 500 });
      const { svc, scene, presence, pass } = rig(opened, P, { journal,
        sendCharacterSystemLine: (spec) => {
          lines.push(spec);
          return { ok: true };
        },
        rollOfficerLoot: (factionId, s) => {
          officer.push([factionId, s]);
          return { ok: true, items: [{ typeId: 99001, quantity: 1 }], skipped: 0 };
        } });
      presence.space.set(63, 1);
      let t = T0 + 5000;
      pass(t);
      const [, spec] = scene.of("spawnGroup")[0];
      assert.deepStrictEqual([spec.boss, spec.archetype], [{ kind: "freighter", hullClass: "battleship", jump: true },
        "SMUGGLER"]);
      const plain = escortsOf(R.toTarget(rowOf(opened, id)), LEVELS, 12, 0).length;
      assert.strictEqual(spec.escorts.length, plain + 2, "smuggler + 2 escorts");
      assert.ok(spec.cargo.some((it) => it.typeId === 99001) && spec.cargo.length >= 2, JSON.stringify(spec.cargo));
      assert.strictEqual(officer.length, 1);
      assert.strictEqual(svc.getStatus().counters.smugglerSpawned, 1);
      const [, bossIds, , version] = scene.of("mark")[0];
      scene.alive.get(bossIds[0]).aggressorId = AGGRESSOR;
      pass((t += 5000));
      pass((t += P.smugglerWarpOffDelayMs - 5000));
      assert.strictEqual(scene.of("warpOff").length, 0, "not before smugglerWarpOffDelayMs");
      pass((t += 5000));
      assert.strictEqual(scene.of("warpOff").length, 1);
      const obs = { characterId: 42, victimId: bossIds[0], wantedId: id, version, role: "boss", systemId: 63,
        atMs: t };
      assert.deepStrictEqual(svc.onNpcKill(obs, t), { ok: true, outcome: "KILLED" });
      const row = rowOf(opened, id);
      const pay = opened.store.transaction("lt.pay", (tx) => ({ ...tx.prepare("SELECT * FROM world_bounty_payouts")
        .get() }));
      assert.deepStrictEqual([pay.value.payout_key, pay.value.state, pay.value.amount_isk, pay.value.character_id],
        [`lne:bounty:${id}:${row.created_at}`, "PENDING", row.reward_isk, 42]);
      const j = opened.store.transaction("lt.j", (tx) => journal.listAfter(tx, { afterId: 0, uptoId: 1000000,
        aggregateTypes: ["bounty"], limit: 10 }));
      assert.ok(j.ok && j.value.ok, JSON.stringify(j));
      assert.deepStrictEqual(j.value.entries.map((e) => [e.aggregateType, e.eventType, e.payload.wantedId]),
        [["bounty", "BOUNTY_CLAIMED", id]]);
      assert.strictEqual(JSON.stringify(j.value.entries[0].payload).includes("42"), false, "no player in the fact");
      assert.strictEqual(lines.length, 0, "the line waits for the pass");
      pass((t += 1000));
      assert.deepStrictEqual(lines.map((l) => [l.characterId, l.systemId]), [[42, 63]]);
      assert.ok(lines[0].text.includes("Kaito 'Viper' Ishimura") && lines[0].text.includes("ISK"), lines[0].text);
      svc.stop();
    });
  });

  test("LN2: runnerWarpRetryMs 0 - a refused first warp-off is ordered again", () => {
    withStore(driver, (opened) => {
      seed(opened, [{ systemId: 3, archetype: "RUNNER" }]);
      const { svc, scene, presence, pass } = rig(opened, settings({ runnerWarpRetryMs: 0 }));
      presence.space.set(3, 1);
      pass(T0 + 5000);
      const bossId = scene.of("mark")[0][1][0];
      scene.alive.get(bossId).aggressorId = AGGRESSOR;
      scene.warpRefuse = 1;
      pass(T0 + 10000);
      pass(T0 + 15000);
      assert.ok(scene.of("warpOff").length >= 2, String(scene.of("warpOff").length));
      assert.strictEqual(svc.getStatus().live.live[0].phase, "warp");
      assert.strictEqual(svc.getStatus().counters.warpOff, 1);
      svc.stop();
    });
  });

  test("SN7: a group refused by the scene NPC budget - no write, no spawnFailed, retry after "
    + "liveRetryMs; a seam refusal after the pre-check is not spawnFailed either", () => {
    withStore(driver, (opened) => {
      const P = settings();
      const [id] = seed(opened, [{ systemId: 63, level: 3 }]);
      let full = true;
      const gates = [];
      const { svc, scene, presence, pass } = rig(opened, P, { admitScene: (sys, n, source) => {
        gates.push([sys, n, source]);
        return full ? { ok: false, reason: "SCENE_NPC_BUDGET", count: 150, cap: 150 } : { ok: true, count: 0, cap: 150 };
      } });
      presence.space.set(63, 1);
      const before = rowOf(opened, id);
      pass(T0 + 5000);
      const after = rowOf(opened, id);
      assert.deepStrictEqual([after.state, after.version], [before.state, before.version], "no transaction");
      let c = svc.getStatus().counters;
      assert.deepStrictEqual([scene.of("spawnGroup").length, c.liveSceneRefused, c.spawnFailed], [0, 1, 0]);
      pass(T0 + 5000 + P.liveRetryMs - 1000);
      assert.strictEqual(gates.length, 1, "liveRetryMs not over");
      full = false;
      pass(T0 + 5000 + P.liveRetryMs);
      const [, spec] = scene.of("spawnGroup")[0];
      assert.deepStrictEqual(gates[1], [63, 1 + spec.escorts.length, "bounty"], "the whole group (boss + escorts)");
      assert.strictEqual(rowOf(opened, id).state, "LIVE");
      svc.stop();
    });
    withStore(driver, (opened) => {
      const P = settings();
      const [id] = seed(opened, [{ systemId: 63, level: 3 }]);
      const { svc, scene, presence, pass } = rig(opened, P, { admitScene: () => ({ ok: true, count: 0, cap: 150 }) });
      scene.spawnGroup = () => ({ ok: false, reason: "SCENE_NPC_BUDGET", count: 150, cap: 150 });
      presence.space.set(63, 1);
      pass(T0 + 5000);
      const c = svc.getStatus().counters;
      assert.deepStrictEqual([rowOf(opened, id).state, c.liveSceneRefused, c.spawnFailed], ["ROAMING", 1, 0]);
      svc.stop();
    });
  });

  function fleeing(opened, P, extra = {}) {
    const [id] = seed(opened, [{ systemId: 3, archetype: "RUNNER" }]);
    const r = rig(opened, P, extra);
    addGates(r.scene);
    r.presence.space.set(3, 1);
    let t = T0 + 10000;
    r.pass(t);
    const bossId = r.scene.of("mark")[0][1][0];
    r.scene.alive.get(bossId).aggressorId = AGGRESSOR;
    r.pass((t += 5000));
    const flee = r.scene.of("fleeToGate");
    assert.strictEqual(flee.length, 1, "one flee order at the first aggression");
    return { ...r, id, bossId, t, x: flee[0][3] };
  }

  function jumpOut(f, P, t0) {
    let t = t0;
    f.scene.jumpReady = true;
    f.pass((t += 5000));
    assert.strictEqual(f.svc.getStatus().live.live[0].phase, "jumping");
    f.pass((t += P.gateJumpDespawnMs));
    return t;
  }

  test("BTA1: RUNNER aggressed -> fleeToGate to the pickEscape neighbour (no warpOff), jump "
    + "at the gate -> escaped after gateJumpDespawnMs, row ROAMING in that system, trace = origin", () => {
    withStore(driver, (opened) => {
      const P = settings();
      const lines = [];
      const f = fleeing(opened, P, { logger: { log: (l) => lines.push(l) } });
      let t = f.t;
      assert.ok(grid().getNeighbors(3).includes(f.x), String(f.x));
      assert.deepStrictEqual(f.scene.of("fleeToGate")[0], ["fleeToGate", 3, f.bossId, f.x,
        { landingMeters: P.gateLandingMeters, jumpRangeMeters: P.gateJumpRangeMeters }]);
      assert.strictEqual(f.scene.of("warpOff").length, 0, "no vendor warp-off");
      assert.strictEqual(f.svc.getStatus().live.live[0].phase, "gate");
      const checks = f.scene.of("jumpAtGate").length;
      f.scene.alive.get(f.bossId).inWarp = true;
      f.pass((t += 5000));
      assert.strictEqual(f.scene.of("jumpAtGate").length, checks, "in warp: no jump check");
      f.scene.alive.get(f.bossId).inWarp = false;
      f.scene.jumpReady = true;
      f.pass((t += 5000));
      assert.deepStrictEqual(f.scene.of("jumpAtGate").pop(), ["jumpAtGate", 3, f.bossId, GATE_BASE + f.x,
        { jumpRangeMeters: P.gateJumpRangeMeters }]);
      f.pass((t += P.gateJumpDespawnMs - 1000));
      assert.strictEqual(rowOf(opened, f.id).state, "LIVE", "gateJumpDespawnMs not over");
      f.pass((t += 1000));
      const row = rowOf(opened, f.id);
      assert.deepStrictEqual([row.state, row.system_id, row.trace_system_id, row.stay_index], ["ROAMING", f.x, 3, 1]);
      assert.ok(f.scene.of("despawn").some((c) => c[1].includes(f.bossId)), "the group left the scene");
      assert.strictEqual(f.scene.of("fleeToGate").length, 1);
      const c = f.svc.getStatus().counters;
      assert.deepStrictEqual([c.escaped, c.gateJump, c.fleeGate, c.fleeNoGate, c.warpOff], [1, 1, 1, 0, 0]);
      assert.strictEqual(lines.filter((l) => l.includes(`live escape ${f.id} RUNNER 3->${f.x} via gate `
        + `${GATE_BASE + f.x}`)).length, 1, lines.join("\n"));
      f.svc.stop();
    });
  });

  test("BTA2: held on grid -> fleeToGate again after fleeRetryMs (fleeRetry); NO_GATE -> "
    + "warpOff (fleeNoGate) with the saved move; escapeViaGate false -> warpOff as before", () => {
    withStore(driver, (opened) => {
      const P = settings({ runnerWarpRetryMs: 0 });
      const [id] = seed(opened, [{ systemId: 3, archetype: "RUNNER" }]);
      const r = rig(opened, P);
      addGates(r.scene);
      r.scene.fleeFail = 1;
      r.presence.space.set(3, 1);
      let t = T0 + 10000;
      r.pass(t);
      const bossId = r.scene.of("mark")[0][1][0];
      r.scene.alive.get(bossId).aggressorId = AGGRESSOR;
      r.pass((t += 5000));
      const t1 = t;
      r.pass((t += 5000));
      assert.deepStrictEqual([r.scene.of("fleeToGate").length, r.scene.of("jumpAtGate").length], [1, 0],
        "no gate id yet, no retry before fleeRetryMs");
      r.pass((t = t1 + P.fleeRetryMs));
      assert.strictEqual(r.scene.of("fleeToGate").length, 2, "retried");
      r.pass((t += 5000));
      assert.strictEqual(r.scene.of("jumpAtGate").length, 1, "held, not at the gate");
      r.pass((t = t1 + 2 * P.fleeRetryMs));
      const flee = r.scene.of("fleeToGate");
      assert.strictEqual(flee.length, 3, "held (not in warp, not jumped) -> retried");
      assert.ok(flee.every((c) => c[3] === flee[0][3]), "one escape system");
      const c = r.svc.getStatus().counters;
      assert.deepStrictEqual([c.fleeGate, c.fleeRetry, c.warpOff, rowOf(opened, id).state], [1, 2, 0, "LIVE"]);
      r.svc.stop();
    });

    withStore(driver, (opened) => {
      const P = settings();
      const lines = [];
      const [id] = seed(opened, [{ systemId: 3, archetype: "RUNNER" }]);
      const r = rig(opened, P, { logger: { log: (l) => lines.push(l) } });
      addGates(r.scene);
      r.scene.noGate = true;
      r.presence.space.set(3, 1);
      let t = T0 + 10000;
      r.pass(t);
      const bossId = r.scene.of("mark")[0][1][0];
      r.scene.alive.get(bossId).aggressorId = AGGRESSOR;
      r.pass((t += 5000));
      assert.deepStrictEqual(r.scene.of("warpOff")[0], ["warpOff", [bossId], AGGRESSOR]);
      const x = r.scene.of("fleeToGate")[0][3];
      pass2(r, P, t);
      assert.strictEqual(r.scene.of("fleeToGate").length, 1, "after NO_GATE the group keeps the warp-off");
      assert.strictEqual(r.scene.of("warpOff").length, 2);
      r.scene.alive.delete(bossId);
      r.pass((t += 2 * P.runnerWarpRetryMs + 1000));
      r.pass((t += P.escapeConfirmMs));
      const row = rowOf(opened, id);
      assert.deepStrictEqual([row.state, row.system_id, row.trace_system_id], ["ROAMING", x, 3], "the saved move");
      const c = r.svc.getStatus().counters;
      assert.deepStrictEqual([c.fleeNoGate, c.fleeGate, c.escaped, c.gateJump], [1, 0, 1, 0]);
      assert.strictEqual(lines.filter((l) => l.includes(`live flee ${id} (RUNNER) without a gate - NO_GATE`)).length,
        1, lines.join("\n"));
      r.svc.stop();
    });

    withStore(driver, (opened) => {
      seed(opened, [{ systemId: 3, archetype: "RUNNER" }]);
      const r = rig(opened, settings({ escapeViaGate: false }));
      addGates(r.scene);
      r.presence.space.set(3, 1);
      r.pass(T0 + 10000);
      const bossId = r.scene.of("mark")[0][1][0];
      r.scene.alive.get(bossId).aggressorId = AGGRESSOR;
      r.pass(T0 + 15000);
      assert.deepStrictEqual([r.scene.of("warpOff").length, r.scene.of("fleeToGate").length], [1, 0]);
      r.svc.stop();
    });
  });

  function pass2(r, P, t0) {
    r.pass(t0 + P.runnerWarpRetryMs);
    r.pass(t0 + 2 * P.runnerWarpRetryMs);
  }

  test("BTA3: after a jump the next spawn in X within followSpawnWindowMs anchors at the gate "
    + "back to the origin (arrivalSpawn); after the window the belt", () => {
    withStore(driver, (opened) => {
      const P = settings();
      const f = fleeing(opened, P);
      let t = jumpOut(f, P, f.t);
      assert.strictEqual(rowOf(opened, f.id).system_id, f.x);
      f.presence.space.set(f.x, 1);
      f.pass((t += 5000));
      const spawns = f.scene.of("spawnGroup");
      assert.strictEqual(spawns.length, 2);
      assert.deepStrictEqual(spawns[1][1].anchor, { kind: "gateTo", systemId: 3, index: 1, gateFallback: true });
      assert.strictEqual(f.svc.getStatus().counters.arrivalSpawn, 1);
      f.svc.stop();
    });

    withStore(driver, (opened) => {
      const P = settings();
      const f = fleeing(opened, P);
      const t = jumpOut(f, P, f.t);
      f.presence.space.set(f.x, 1);
      f.pass(t + P.followSpawnWindowMs);
      const spawns = f.scene.of("spawnGroup");
      assert.strictEqual(spawns.length, 2);
      assert.deepStrictEqual(spawns[1][1].anchor, { kind: "belt", index: 1, gateFallback: true });
      assert.strictEqual(f.svc.getStatus().counters.arrivalSpawn, 0);
      f.svc.stop();
    });
  });

  test("GCE4 bounty live: gate controller flag on -> Departure of the boss at its gate before the despawn, the "
    + "follow spawn asks for gateEvents and counts the arrivals; flag off -> no call, no gateEvents", () => {
    const withDeparture = (s) => {
      s.presentGateDeparture = (sys, id, gateId) => {
        s.calls.push(["departure", sys, id, gateId]);
        return { ok: true, sent: true, queued: 1 };
      };
      const spawnGroup = s.spawnGroup;
      s.spawnGroup = (spec) => {
        const r = spawnGroup(spec);
        return spec.gateEvents === true ? { ...r, arrivals: 1 + r.escortIds.length } : r;
      };
    };
    withStore(driver, (opened) => {
      const P = settings({ gateControllerEventsEnabled: true });
      const f = fleeing(opened, P);
      withDeparture(f.scene);
      let t = jumpOut(f, P, f.t);
      const dep = f.scene.calls.findIndex((c) => c[0] === "departure");
      const gone = f.scene.calls.findIndex((c) => c[0] === "despawn" && c[1].includes(f.bossId));
      assert.deepStrictEqual(f.scene.calls[dep], ["departure", 3, f.bossId, GATE_BASE + f.x]);
      assert.ok(gone > dep, "Departure before the despawn");
      f.presence.space.set(f.x, 1);
      f.pass((t += 5000));
      const follow = f.scene.of("spawnGroup")[1][1];
      assert.deepStrictEqual([follow.anchor.kind, follow.gateEvents], ["gateTo", true]);
      const c = f.svc.getStatus().counters;
      assert.deepStrictEqual([c.gateDepartureEvents, c.gateArrivalEvents > 0], [1, true]);
      assert.ok(!("gateEvents" in f.scene.of("spawnGroup")[0][1]), "belt spawn: no gateEvents");
      f.svc.stop();
    });
    withStore(driver, (opened) => {
      const P = settings();
      const f = fleeing(opened, P);
      withDeparture(f.scene);
      let t = jumpOut(f, P, f.t);
      f.presence.space.set(f.x, 1);
      f.pass((t += 5000));
      assert.deepStrictEqual(f.scene.of("departure"), []);
      assert.ok(f.scene.of("spawnGroup").every((c) => !("gateEvents" in c[1])));
      const c = f.svc.getStatus().counters;
      assert.deepStrictEqual([c.gateDepartureEvents, c.gateArrivalEvents], [0, 0]);
      f.svc.stop();
    });
  });

  function threatened(opened, P, row) {
    const [id] = seed(opened, [{ systemId: 3, archetype: "RUNNER", ...row }]);
    const r = rig(opened, P);
    addThreat(r.scene);
    r.presence.space.set(3, 1);
    const t = T0 + 10000;
    r.pass(t);
    return { ...r, id, t, bossId: r.scene.of("mark")[0][1][0] };
  }

  test("BTA6: a lock without aggression starts the RUNNER escape at once; a pilot in threatRangeMeters starts "
    + "the SMUGGLER escape after smugglerThreatDelayMs", () => {
    withStore(driver, (opened) => {
      const P = settings({ preAlignEnabled: false });
      const f = threatened(opened, P, {});
      let t = f.t;
      f.pass((t += 5000));
      assert.strictEqual(f.scene.of("fleeToGate").length, 0, "no threat yet");
      f.scene.alive.get(f.bossId).targeted = true;
      f.pass((t += 5000));
      const flee = f.scene.of("fleeToGate");
      assert.deepStrictEqual([flee.length, flee[0][2], f.scene.of("warpOff").length], [1, f.bossId, 0]);
      assert.strictEqual(f.svc.getStatus().live.live[0].phase, "gate");
      const c = f.svc.getStatus().counters;
      assert.deepStrictEqual([c.threat, c.fleeGate, c.runnerFightBack], [1, 1, 0]);
      f.svc.stop();
    });
    withStore(driver, (opened) => {
      const P = settings({ preAlignEnabled: false, smugglerEnabled: true });
      const f = threatened(opened, P, { smuggler: 1 });
      assert.strictEqual(f.scene.of("spawnGroup")[0][1].archetype, "SMUGGLER");
      let t = f.t;
      f.scene.alive.get(f.bossId).nearest = P.threatRangeMeters + 1;
      f.pass((t += 5000));
      f.scene.alive.get(f.bossId).nearest = P.threatRangeMeters - 1;
      f.pass((t += 5000));
      const t1 = t;
      assert.strictEqual(f.svc.getStatus().counters.threat, 1);
      f.pass((t = t1 + P.smugglerThreatDelayMs - 1000));
      assert.strictEqual(f.scene.of("fleeToGate").length, 0, "not before smugglerThreatDelayMs");
      f.pass((t = t1 + P.smugglerThreatDelayMs));
      assert.strictEqual(f.scene.of("fleeToGate").length, 1);
      assert.ok(P.smugglerThreatDelayMs < P.smugglerWarpOffDelayMs, "the threat delay is shorter by default");
      f.svc.stop();
    });
  });

  test("BTA7: pre-align at the spawn -> alignToGate to the escape neighbour, phase aligned; the flee warps to the "
    + "same neighbour; renewed after fleeRetryMs while a pilot is in the scene", () => {
    withStore(driver, (opened) => {
      const P = settings();
      const f = threatened(opened, P, {});
      let t = f.t;
      const align = f.scene.of("alignToGate");
      assert.strictEqual(align.length, 1, "aligned at the spawn");
      const x = align[0][3];
      assert.ok(grid().getNeighbors(3).includes(x), String(x));
      assert.deepStrictEqual(align[0], ["alignToGate", 3, f.bossId, x,
        { landingMeters: P.gateLandingMeters, jumpRangeMeters: P.gateJumpRangeMeters }]);
      assert.strictEqual(f.svc.getStatus().live.live[0].phase, "aligned");
      f.pass((t += 5000));
      assert.strictEqual(f.scene.of("alignToGate").length, 1, "no renew before fleeRetryMs");
      f.pass((t = f.t + P.fleeRetryMs));
      assert.strictEqual(f.scene.of("alignToGate").length, 2, "renewed");
      f.scene.alive.get(f.bossId).aggressorId = AGGRESSOR;
      f.pass((t += 5000));
      const flee = f.scene.of("fleeToGate");
      assert.deepStrictEqual([flee.length, flee[0][3]], [1, x], "the flee follows the aligned course");
      assert.strictEqual(f.svc.getStatus().live.live[0].phase, "gate");
      f.scene.jumpReady = true;
      f.pass((t += 5000));
      f.pass((t += P.gateJumpDespawnMs));
      const row = rowOf(opened, f.id);
      assert.deepStrictEqual([row.state, row.system_id], ["ROAMING", x]);
      const c = f.svc.getStatus().counters;
      assert.deepStrictEqual([c.preAlign, c.fleeGate, c.gateJump], [1, 1, 1]);
      f.svc.stop();
    });
  });

  test("BTA7b: pre-align drift limit -> renewals carry the first align point and preAlignMaxDriftMeters, a held "
    + "answer counts preAlignDriftHold once and shows in the status line; 0 -> renewals without a limit", () => {
    withStore(driver, (opened) => {
      const run = (P) => {
        seed(opened, [{ systemId: 3, archetype: "RUNNER" }]);
        const r = rig(opened, P);
        addThreat(r.scene);
        const origin = { x: 1, y: 2, z: 3 };
        r.scene.alignToGate = (sys, id, to, o) => {
          r.scene.calls.push(["alignToGate", sys, id, to, o]);
          return { ok: true, gateId: GATE_BASE + to, mode: r.scene.held && o.origin ? "held" : "aligned",
            position: r.scene.held ? { x: 40000, y: 0, z: 0 } : origin };
        };
        r.presence.space.set(3, 1);
        let t = T0 + 10000;
        r.pass(t);
        r.pass((t += P.fleeRetryMs));
        return { r, origin, next: () => r.pass((t += P.fleeRetryMs)) };
      };
      const P = settings();
      assert.strictEqual(P.preAlignMaxDriftMeters, 30000, "on by default");
      const { r, origin, next } = run(P);
      const align = r.scene.of("alignToGate");
      assert.strictEqual(align.length, 2);
      assert.strictEqual(align[0][4].origin, undefined, "the spawn align has no limit yet");
      assert.deepStrictEqual([align[1][4].origin, align[1][4].maxDriftMeters], [origin, 30000]);
      assert.strictEqual(r.svc.getStatus().counters.preAlignDriftHold, 0, "under the limit");
      r.scene.held = true;
      next();
      next();
      const c = r.svc.getStatus().counters;
      assert.deepStrictEqual([r.scene.of("alignToGate").length, c.preAlignDriftHold], [4, 1], "held once");
      assert.strictEqual(r.svc.getStatus().live.live[0].phase, "aligned");
      assert.ok(formatLiveStatusLine(r.svc.getStatus().live, c).includes("preAlignDriftHold=1"));
      r.svc.stop();

      const off = run(settings({ preAlignMaxDriftMeters: 0 })).r;
      const plain = off.scene.of("alignToGate");
      assert.deepStrictEqual(plain[1][4], { landingMeters: P.gateLandingMeters, jumpRangeMeters: P.gateJumpRangeMeters });
      off.svc.stop();
    });
  });

  test("BTA7c: only a cloaked pilot in the scene -> the drift check still runs hold-only, past the limit the boss "
    + "is stopped and preAlignDriftHold counts; a failed stop counts preAlignDriftHoldFailed", () => {
    withStore(driver, (opened) => {
      const P = settings();
      seed(opened, [{ systemId: 3, archetype: "RUNNER" }]);
      const r = rig(opened, P);
      addThreat(r.scene);
      r.scene.alignToGate = (sys, id, to, o) => {
        r.scene.calls.push(["alignToGate", sys, id, to, o]);
        if (!o.origin) return { ok: true, gateId: GATE_BASE + to, mode: "aligned", position: { x: 0, y: 0, z: 0 } };
        if (r.scene.stopFails) return { ok: false, reason: "ORDER_FAILED", step: "stop", detail: "STOP_FAILED" };
        return r.scene.held ? { ok: true, gateId: GATE_BASE + to, mode: "held", position: { x: 40000, y: 0, z: 0 } }
          : { ok: true, gateId: null, mode: "free" };
      };
      r.presence.space.set(3, 1);
      let t = T0 + 10000;
      r.pass(t);
      const bossId = r.scene.of("mark")[0][1][0];
      r.scene.alive.get(bossId).nearest = null;
      r.pass((t += P.fleeRetryMs));
      const align = r.scene.of("alignToGate");
      assert.strictEqual(align.length, 2, "checked without a visible pilot");
      assert.deepStrictEqual([align[1][4].holdOnly, align[1][4].maxDriftMeters], [true, P.preAlignMaxDriftMeters]);
      assert.strictEqual(r.svc.getStatus().counters.preAlignDriftHold, 0, "under the limit");
      r.scene.held = true;
      r.pass((t += P.fleeRetryMs));
      let c = r.svc.getStatus().counters;
      assert.deepStrictEqual([c.preAlignDriftHold, r.svc.getStatus().live.live[0].phase], [1, "aligned"]);
      r.scene.stopFails = true;
      r.pass((t += P.fleeRetryMs));
      c = r.svc.getStatus().counters;
      assert.deepStrictEqual([c.preAlignDriftHoldFailed, c.preAlignDriftHold], [1, 1]);
      r.svc.stop();
    });
  });

  test("BTA8: threatEnabled and preAlignEnabled off -> no align at the spawn, a lock does nothing, the first "
    + "aggression flees as before", () => {
    withStore(driver, (opened) => {
      const P = settings({ threatEnabled: false, preAlignEnabled: false });
      const f = threatened(opened, P, {});
      let t = f.t;
      f.scene.alive.get(f.bossId).targeted = true;
      f.scene.alive.get(f.bossId).nearest = 100;
      f.pass((t += 5000));
      f.pass((t += P.fleeRetryMs));
      assert.deepStrictEqual([f.scene.of("alignToGate").length, f.scene.of("fleeToGate").length], [0, 0]);
      assert.strictEqual(f.svc.getStatus().live.live[0].phase, "idle");
      f.scene.alive.get(f.bossId).aggressorId = AGGRESSOR;
      f.pass((t += 5000));
      assert.strictEqual(f.scene.of("fleeToGate").length, 1);
      const c = f.svc.getStatus().counters;
      assert.deepStrictEqual([c.threat, c.preAlign, c.fleeGate], [0, 0, 1]);
      f.svc.stop();
    });
  });

  test("BTA11: a cloaked pursuer (no nearest pilot from the seam) does not start the RUNNER escape; "
    + "its lock does", () => {
    withStore(driver, (opened) => {
      const P = settings({ preAlignEnabled: false });
      const f = threatened(opened, P, {});
      let t = f.t;
      f.scene.alive.get(f.bossId).nearest = null;
      f.pass((t += 5000));
      f.pass((t += P.fleeRetryMs));
      assert.strictEqual(f.scene.of("fleeToGate").length, 0, "a cloaked pilot is no threat");
      assert.strictEqual(f.svc.getStatus().counters.threat, 0);
      f.scene.alive.get(f.bossId).targeted = true;
      f.pass((t += 5000));
      assert.strictEqual(f.scene.of("fleeToGate").length, 1, "the lock decloaks and counts");
      assert.strictEqual(f.svc.getStatus().counters.threat, 1);
      f.svc.stop();
    });
  });

  const A2 = 140000002;
  const COVER_SYSTEM = 63;

  function addCover(s) {
    addThreat(s);
    Object.assign(s, { coverTargets: [AGGRESSOR], jumpReadyIds: new Set() });
    s.readCoverTargets = (sys, bossId, max) => {
      s.calls.push(["readCoverTargets", sys, bossId, max]);
      return { ok: true, targetIds: s.coverTargets.slice(0, max) };
    };
    const read = s.readAggression;
    s.readAggression = (sys, ids) => {
      const r = read(sys, ids);
      for (const ship of r.ships) {
        const a = s.alive.get(ship.entityId);
        ship.combatTargetId = a && a.combat ? a.combat : null;
        ship.combatTargetMeters = a && a.combat ? a.combatMeters : null;
      }
      return r;
    };
    s.jumpAtGate = (sys, id, gateId, o) => {
      s.calls.push(["jumpAtGate", sys, id, gateId, o]);
      return s.jumpReadyIds.has(id) ? { ok: true, jumped: true, fx: true }
        : { ok: true, jumped: false, distanceMeters: 50000 };
    };
    return s;
  }

  function covered(opened, P, targets) {
    const [id] = seed(opened, [{ systemId: COVER_SYSTEM, archetype: "RUNNER", level: 3 }]);
    const r = rig(opened, P);
    addCover(r.scene);
    r.scene.coverTargets = targets;
    r.presence.space.set(COVER_SYSTEM, 1);
    const t = T0 + 10000;
    r.pass(t);
    const marks = r.scene.of("mark");
    const escorts = marks[1][1].slice().sort((a, b) => a - b);
    assert.ok(escorts.length >= 2 && escorts.length <= 3, String(escorts.length));
    return { ...r, id, t, bossId: marks[0][1][0], version: marks[0][3], escorts };
  }

  const escortAttacks = (f) => f.scene.of("orderAttack").filter((c) => f.escorts.includes(c[1]))
    .map((c) => [c[1], c[2]]);

  function escapeJump(f, P, t0) {
    let t = t0;
    f.scene.jumpReadyIds.add(f.bossId);
    f.pass((t += 5000));
    assert.strictEqual(f.svc.getStatus().live.live[0].phase, "jumping");
    f.pass((t += P.gateJumpDespawnMs));
    return t;
  }

  test("BTA12: the escape start orders every escort to attack the pilots holding the boss, round robin, "
    + "once; escortCoverTargets caps the targets; no target yet -> retried every pass", () => {
    withStore(driver, (opened) => {
      const P = settings();
      const f = covered(opened, P, [AGGRESSOR, A2]);
      let t = f.t;
      f.scene.alive.get(f.bossId).aggressorId = AGGRESSOR;
      f.pass((t += 5000));
      assert.deepStrictEqual(escortAttacks(f), f.escorts.map((id, i) => [id, [AGGRESSOR, A2][i % 2]]));
      assert.deepStrictEqual(f.scene.of("readCoverTargets"), [["readCoverTargets", COVER_SYSTEM, f.bossId,
        P.escortCoverTargets]]);
      assert.strictEqual(f.svc.getStatus().counters.escortCover, f.escorts.length);
      f.pass((t += 5000));
      assert.strictEqual(escortAttacks(f).length, f.escorts.length, "the cover is given once");
      assert.strictEqual(f.scene.of("readCoverTargets").length, 1);
      f.svc.stop();
    });
    withStore(driver, (opened) => {
      const P = settings({ escortCoverTargets: 1 });
      const f = covered(opened, P, [AGGRESSOR, A2]);
      f.scene.alive.get(f.bossId).aggressorId = AGGRESSOR;
      f.pass(f.t + 5000);
      assert.deepStrictEqual(escortAttacks(f), f.escorts.map((id) => [id, AGGRESSOR]));
      assert.strictEqual(f.scene.of("readCoverTargets")[0][3], 1);
      f.svc.stop();
    });
    withStore(driver, (opened) => {
      const P = settings();
      const f = covered(opened, P, []);
      let t = f.t;
      f.scene.alive.get(f.bossId).aggressorId = AGGRESSOR;
      f.pass((t += 5000));
      f.pass((t += 5000));
      assert.deepStrictEqual([escortAttacks(f).length, f.scene.of("readCoverTargets").length], [0, 2],
        "no target: pending, read again in the next pass");
      f.scene.coverTargets = [A2];
      f.pass((t += 5000));
      assert.deepStrictEqual(escortAttacks(f), f.escorts.map((id) => [id, A2]));
      f.pass((t += 5000));
      assert.strictEqual(f.scene.of("readCoverTargets").length, 3);
      assert.strictEqual(f.svc.getStatus().counters.escortCover, f.escorts.length);
      f.svc.stop();
    });
  });

  test("BTA13: after the jump of the boss only the boss despawns; a free escort flies to the same gate, jumps and "
    + "despawns after gateJumpDespawnMs; a fighting escort stays until escortTailMs", () => {
    withStore(driver, (opened) => {
      const P = settings();
      const f = covered(opened, P, [AGGRESSOR]);
      let t = f.t;
      f.scene.alive.get(f.bossId).aggressorId = AGGRESSOR;
      f.pass((t += 5000));
      const x = f.scene.of("fleeToGate")[0][3];
      assert.ok(grid().getNeighbors(COVER_SYSTEM).includes(x), String(x));
      const [engaged, ...free] = f.escorts;
      Object.assign(f.scene.alive.get(engaged), { combat: AGGRESSOR, combatMeters: 5000 });
      t = escapeJump(f, P, t);
      const tj = t;
      const row = rowOf(opened, f.id);
      assert.deepStrictEqual([row.state, row.system_id], ["ROAMING", x]);
      assert.deepStrictEqual(f.scene.of("despawn"), [["despawn", [f.bossId]]]);
      assert.ok(f.scene.of("forget").every((c) => f.escorts.every((id) => !c[1].includes(id))), "escorts kept");
      assert.deepStrictEqual([f.svc.getStatus().counters.escortTail, f.svc.getStatus().live.tails], [1, 1]);

      f.pass((t += 5000));
      const flee = f.scene.of("fleeToGate").filter((c) => f.escorts.includes(c[2]));
      assert.deepStrictEqual(flee, free.map((id) => ["fleeToGate", COVER_SYSTEM, id, x,
        { landingMeters: P.gateLandingMeters, jumpRangeMeters: P.gateJumpRangeMeters }]));
      assert.strictEqual(f.svc.getStatus().counters.escortFlee, free.length);
      for (const id of free) f.scene.jumpReadyIds.add(id);
      f.pass((t += 5000));
      assert.deepStrictEqual(f.scene.of("jumpAtGate").filter((c) => free.includes(c[2])).map((c) => c[3]),
        free.map(() => GATE_BASE + x), "the gate of the boss");
      assert.strictEqual(f.svc.getStatus().counters.escortJump, free.length);
      f.pass((t += P.gateJumpDespawnMs));
      assert.deepStrictEqual(f.scene.of("despawn").slice(1), free.map((id) => ["despawn", [id]]));
      assert.ok(f.scene.of("despawn").every((c) => !c[1].includes(engaged)), "the fighting escort stays");
      f.pass(tj + P.escortTailMs - 1000);
      assert.strictEqual(f.svc.getStatus().live.tails, 1);
      f.pass(tj + P.escortTailMs);
      assert.deepStrictEqual(f.scene.of("despawn").pop(), ["despawn", [engaged]]);
      assert.ok(f.scene.of("forget").some((c) => c[1].includes(engaged)));
      assert.strictEqual(f.svc.getStatus().live.tails, 0);
      f.svc.stop();
    });
  });

  test("BTA14: a kill of a tail escort is a NOOP without a write or resync; escortCoverEnabled off -> no cover, "
    + "the whole group despawns with the boss", () => {
    withStore(driver, (opened) => {
      const P = settings();
      const f = covered(opened, P, [AGGRESSOR]);
      let t = f.t;
      f.scene.alive.get(f.bossId).aggressorId = AGGRESSOR;
      f.pass((t += 5000));
      t = escapeJump(f, P, t);
      const before = rowOf(opened, f.id);
      const resyncs = f.svc.getStatus().counters.resync;
      const obs = { characterId: 42, victimId: f.escorts[0], wantedId: f.id, version: f.version, role: "escort",
        systemId: COVER_SYSTEM, atMs: t };
      assert.deepStrictEqual(f.svc.onNpcKill(obs, t), { ok: true, outcome: "NOOP" });
      const after = rowOf(opened, f.id);
      assert.deepStrictEqual([after.escorts_lost, after.version], [before.escorts_lost, before.version]);
      f.pass((t += 5000));
      const c = f.svc.getStatus().counters;
      assert.deepStrictEqual([c.escortTailKilled, c.liveEndFailed, c.killLate, c.resync], [1, 0, 0, resyncs]);
      f.svc.stop();
    });
    withStore(driver, (opened) => {
      const P = settings({ escortCoverEnabled: false });
      const f = covered(opened, P, [AGGRESSOR]);
      let t = f.t;
      f.scene.alive.get(f.bossId).aggressorId = AGGRESSOR;
      f.pass((t += 5000));
      f.pass((t += 5000));
      assert.deepStrictEqual([f.scene.of("readCoverTargets").length, escortAttacks(f).length], [0, 0]);
      escapeJump(f, P, t);
      assert.deepStrictEqual(f.scene.of("despawn").map((c) => c[1].slice().sort((a, b) => a - b)),
        [[f.bossId, ...f.escorts].sort((a, b) => a - b)]);
      const c = f.svc.getStatus().counters;
      assert.deepStrictEqual([c.escortTail, f.svc.getStatus().live.tails], [0, 0]);
      f.svc.stop();
    });
  });

  const P1 = 140000005;

  function addCombat(s) {
    addCover(s);
    Object.assign(s, { fleeModes: [], jumpDistance: 50000, anchorGateTo: null, noAnchorIds: new Set() });
    const read = s.readAggression;
    s.readAggression = (sys, ids) => {
      const r = read(sys, ids);
      for (const ship of r.ships) {
        const a = s.alive.get(ship.entityId);
        if (!a) continue;
        ship.hpPermille = a.hp === undefined ? null : a.hp;
        ship.scrambled = a.scram === undefined ? null : a.scram;
        ship.nearestPlayerId = a.nearestId === undefined ? null : a.nearestId;
      }
      return r;
    };
    const flee = s.fleeToGate;
    s.fleeToGate = (sys, id, to, o) => {
      const r = flee(sys, id, to, o);
      return r.ok === true && s.fleeModes.length > 0 ? { ...r, mode: s.fleeModes.shift() } : r;
    };
    s.jumpAtGate = (sys, id, gateId, o) => {
      s.calls.push(["jumpAtGate", sys, id, gateId, o]);
      return s.jumpReadyIds.has(id) ? { ok: true, jumped: true, fx: true }
        : { ok: true, jumped: false, distanceMeters: s.jumpDistance };
    };
    const spawnGroup = s.spawnGroup;
    s.spawnGroup = (spec) => {
      if (spec.anchor.kind === "entity" && s.noAnchorIds.has(spec.anchor.entityId)) {
        s.calls.push(["spawnGroup", spec]);
        return { ok: false, reason: "NO_ANCHOR" };
      }
      return { ...spawnGroup(spec), anchorGateTo: s.anchorGateTo };
    };
    return s;
  }

  function spawned(opened, P, row, extra = {}) {
    const [id] = seed(opened, [row]);
    const r = rig(opened, P, extra);
    addCombat(r.scene);
    if (extra.anchorGateTo !== undefined) r.scene.anchorGateTo = extra.anchorGateTo;
    r.presence.space.set(row.systemId, 1);
    const t = T0 + 10000;
    r.pass(t);
    const bossId = r.scene.of("mark")[0][1][0];
    return { ...r, id, t, bossId, boss: r.scene.alive.get(bossId) };
  }

  const bossFlees = (f) => f.scene.of("fleeToGate").filter((c) => c[2] === f.bossId);

  test("BTA16: a BRAWLER below brawlerFleePermille flees through the gate (latched), escapes to a neighbour; "
    + "flag off -> it fights on", () => {
    withStore(driver, (opened) => {
      const P = defaults({ gateJumpMinGridMs: 0, gateReapproachMeters: 0 });
      const lines = [];
      const f = spawned(opened, P, { systemId: 3, archetype: "BRAWLER" }, { logger: { log: (l) => lines.push(l) } });
      let t = f.t;
      f.boss.hp = 300;
      f.pass((t += 5000));
      assert.strictEqual(bossFlees(f).length, 0, "300 per mille: no flee");
      f.boss.hp = 200;
      f.pass((t += 5000));
      const flee = bossFlees(f);
      assert.strictEqual(flee.length, 1);
      const x = flee[0][3];
      assert.ok(grid().getNeighbors(3).includes(x), String(x));
      assert.strictEqual(f.svc.getStatus().counters.brawlerFlee, 1);
      f.boss.hp = 900;
      f.pass((t += 5000));
      assert.strictEqual(f.svc.getStatus().live.live[0].phase, "gate", "a shield regen does not stop the escape");
      f.scene.jumpReadyIds.add(f.bossId);
      f.pass((t += 5000));
      assert.strictEqual(f.svc.getStatus().live.live[0].phase, "jumping");
      f.pass((t += P.gateJumpDespawnMs));
      const row = rowOf(opened, f.id);
      assert.deepStrictEqual([row.state, row.system_id], ["ROAMING", x]);
      const c = f.svc.getStatus().counters;
      assert.deepStrictEqual([c.escaped, c.brawlerFlee, c.kiterFlee], [1, 1, 0]);
      assert.ok(lines.some((l) => l.includes(`live escape ${f.id} BRAWLER (hp) 3->${x}`)), lines.join("\n"));
      f.svc.stop();
    });
    withStore(driver, (opened) => {
      const P = defaults({ brawlerFleeEnabled: false });
      const f = spawned(opened, P, { systemId: 3, archetype: "BRAWLER" });
      f.boss.hp = 100;
      f.pass(f.t + 5000);
      f.pass(f.t + 10000);
      assert.deepStrictEqual([bossFlees(f).length, f.svc.getStatus().counters.brawlerFlee], [0, 0]);
      f.svc.stop();
    });
  });

  test("BTA17: a KITER scrambled by a pilot within kiterMinRangeMeters flees; unscrambled or far -> nothing; "
    + "flag off -> nothing", () => {
    withStore(driver, (opened) => {
      const P = defaults({ gateJumpMinGridMs: 0, gateReapproachMeters: 0 });
      const f = spawned(opened, P, { systemId: 3, archetype: "KITER" });
      let t = f.t;
      Object.assign(f.boss, { nearest: 12000, scram: false });
      f.pass((t += 5000));
      Object.assign(f.boss, { nearest: 20000, scram: true });
      f.pass((t += 5000));
      assert.strictEqual(bossFlees(f).length, 0, "not scrambled or too far");
      Object.assign(f.boss, { nearest: 12000, scram: true });
      f.pass((t += 5000));
      assert.strictEqual(bossFlees(f).length, 1);
      assert.ok(grid().getNeighbors(3).includes(bossFlees(f)[0][3]));
      assert.deepStrictEqual([f.svc.getStatus().counters.kiterFlee, f.svc.getStatus().counters.brawlerFlee], [1, 0]);
      f.svc.stop();
    });
    withStore(driver, (opened) => {
      const P = defaults({ kiterFleeEnabled: false });
      const f = spawned(opened, P, { systemId: 3, archetype: "KITER" });
      Object.assign(f.boss, { nearest: 5000, scram: true });
      f.pass(f.t + 5000);
      f.pass(f.t + 10000);
      assert.deepStrictEqual([bossFlees(f).length, f.svc.getStatus().counters.kiterFlee], [0, 0]);
      f.svc.stop();
    });
  });

  test("BTA18: the AMBUSH escort starts after a threat, at the aggressor, then the nearest pilot (NO_ANCHOR), "
    + "flags off -> after the aggression at the boss", () => {
    const ambush = { systemId: 63, level: 3, archetype: "AMBUSH" };
    const lateOf = (f) => f.scene.of("spawnGroup").slice(1).map((c) => c[1].anchor.entityId);
    withStore(driver, (opened) => {
      const P = defaults();
      const f = spawned(opened, P, ambush);
      Object.assign(f.boss, { nearest: 20000, nearestId: P1 });
      const threatAt = f.t + 5000;
      f.pass(threatAt);
      f.pass(threatAt + P.ambushDelayMs - 1000);
      assert.deepStrictEqual(lateOf(f), [], "ambushDelayMs not over");
      f.pass(threatAt + P.ambushDelayMs);
      assert.deepStrictEqual(lateOf(f), [P1]);
      const c = f.svc.getStatus().counters;
      assert.deepStrictEqual([c.threat, c.ambushThreat, c.ambushAtAggressor, c.ambush], [1, 1, 1, 1]);
      f.svc.stop();
    });
    withStore(driver, (opened) => {
      const P = defaults();
      const f = spawned(opened, P, ambush);
      Object.assign(f.boss, { aggressorId: AGGRESSOR, nearestId: P1 });
      f.pass(f.t + 5000);
      f.pass(f.t + 5000 + P.ambushDelayMs);
      assert.deepStrictEqual(lateOf(f), [AGGRESSOR]);
      const c = f.svc.getStatus().counters;
      assert.deepStrictEqual([c.ambushThreat, c.ambushAtAggressor], [0, 1]);
      f.svc.stop();
    });
    withStore(driver, (opened) => {
      const P = defaults();
      const f = spawned(opened, P, ambush);
      f.scene.noAnchorIds.add(AGGRESSOR);
      Object.assign(f.boss, { aggressorId: AGGRESSOR, nearestId: P1 });
      f.pass(f.t + 5000);
      f.pass(f.t + 5000 + P.ambushDelayMs);
      assert.deepStrictEqual(lateOf(f), [AGGRESSOR, P1], "NO_ANCHOR -> the next candidate");
      f.pass(f.t + 10000 + P.ambushDelayMs);
      assert.strictEqual(lateOf(f).length, 2, "once per group");
      f.svc.stop();
    });
    withStore(driver, (opened) => {
      const P = defaults({ ambushThreatEnabled: false, ambushAtAggressor: false });
      const f = spawned(opened, P, ambush);
      Object.assign(f.boss, { nearest: 20000, nearestId: P1 });
      let t = f.t;
      f.pass((t += 5000));
      f.pass((t += P.ambushDelayMs));
      assert.deepStrictEqual(lateOf(f), [], "a threat alone starts nothing");
      f.boss.aggressorId = AGGRESSOR;
      f.pass((t += 5000));
      const aggrAt = t;
      f.pass(aggrAt + P.ambushDelayMs);
      assert.deepStrictEqual(lateOf(f), [f.bossId]);
      const c = f.svc.getStatus().counters;
      assert.deepStrictEqual([c.threat, c.ambushThreat, c.ambushAtAggressor], [0, 0, 0]);
      f.svc.stop();
    });
  });

  test("BTA19: the escape avoids the spawn gate (fallback when it is the only neighbour), the jump waits "
    + "gateJumpMinGridMs, a flee warp landing short of the jump range flies at the gate at once; flags off -> "
    + "as before", () => {
    const corner = { systemId: 1, archetype: "RUNNER" };
    const aggress = (f, t) => {
      f.boss.aggressorId = AGGRESSOR;
      f.pass(t);
    };
    withStore(driver, (opened) => {
      assert.deepStrictEqual(grid().getNeighbors(1).sort((a, b) => a - b), [2, 31]);
      const f = spawned(opened, defaults({ gateJumpMinGridMs: 0 }), corner, { anchorGateTo: 31 });
      aggress(f, f.t + 5000);
      assert.strictEqual(bossFlees(f)[0][3], 2, "not back through the spawn gate");
      assert.strictEqual(f.svc.getStatus().counters.escapeAvoidFallback, 0);
      f.svc.stop();
    });
    withStore(driver, (opened) => {
      seed(opened, [{ systemId: 2 }]);
      const f = spawned(opened, defaults({ gateJumpMinGridMs: 0 }), corner, { anchorGateTo: 31 });
      aggress(f, f.t + 5000);
      assert.strictEqual(bossFlees(f)[0][3], 31, "the only free neighbour");
      assert.ok(f.svc.getStatus().counters.escapeAvoidFallback >= 1);
      f.svc.stop();
    });
    withStore(driver, (opened) => {
      const P = defaults({ gateReapproachMeters: 0 });
      const f = spawned(opened, P, corner);
      f.scene.jumpReadyIds.add(f.bossId);
      aggress(f, f.t + 5000);
      f.pass(f.t + 10000);
      const jumps = () => f.scene.of("jumpAtGate").filter((c) => c[2] === f.bossId).length;
      assert.deepStrictEqual([jumps(), f.svc.getStatus().counters.gateJumpHeld], [0, 1], "held once");
      f.pass(f.t + P.gateJumpMinGridMs);
      assert.deepStrictEqual([jumps(), f.svc.getStatus().live.live[0].phase], [1, "jumping"]);
      f.svc.stop();
    });
    withStore(driver, (opened) => {
      const P = defaults({ gateJumpMinGridMs: 0 });
      const f = spawned(opened, P, corner);
      f.scene.jumpDistance = 4000;
      f.scene.fleeModes.push("warp", "approach");
      f.boss.inWarp = true;
      aggress(f, f.t + 5000);
      assert.strictEqual(bossFlees(f).length, 1);
      f.boss.inWarp = false;
      f.pass(f.t + 10000);
      assert.deepStrictEqual([bossFlees(f).length, f.svc.getStatus().counters.gateReapproach], [2, 1],
        "out of the warp: at the gate at once");
      f.pass(f.t + 15000);
      assert.strictEqual(bossFlees(f).length, 2, "approach: no third order");
      f.svc.stop();
    });
    withStore(driver, (opened) => {
      const P = settings({ escapeAvoidSpawnGate: false });
      const f = spawned(opened, P, corner, { anchorGateTo: 31 });
      f.scene.jumpDistance = 4000;
      aggress(f, f.t + 5000);
      f.pass(f.t + 10000);
      assert.strictEqual(bossFlees(f).length, 1, "no re-approach");
      f.scene.jumpReadyIds.add(f.bossId);
      f.pass(f.t + 15000);
      assert.strictEqual(f.svc.getStatus().live.live[0].phase, "jumping", "no min grid time");
      f.pass(f.t + 15000 + P.gateJumpDespawnMs);
      const c = f.svc.getStatus().counters;
      assert.deepStrictEqual([rowOf(opened, f.id).state, c.escaped, c.gateJumpHeld, c.gateReapproach,
        c.escapeAvoidFallback], ["ROAMING", 1, 0, 0, 0]);
      f.svc.stop();
    });
  });

  test("BTA20: formatLiveStatusLine exact text; the service logs it every liveStatusLogMs, skips an idle repeat, "
    + "0 = off", () => {
    const status = { groups: 2, tails: 1, live: [
      { wantedId: "bnt:2:1", systemId: 7, archetype: "RUNNER", phase: "gate" },
      { wantedId: "bnt:1:1", systemId: 3, archetype: "KITER", phase: "idle" }] };
    const counters = { live: 5, escaped: 2, killed: 1, fleeGate: 3, gateJump: 2, kiterFlee: 1, ambushAtAggressor: 9 };
    assert.strictEqual(formatLiveStatusLine(status, counters), "live status groups=2 tails=1 phases=gate:1,idle:1 "
      + "archetypes=KITER:1,RUNNER:1 live=5 escaped=2 killed=1 despawned=0 lostScene=0 spawnFailed=0 fleeGate=3 "
      + "fleeRetry=0 fleeNoGate=0 fleeApproach=0 gateJump=2 gateReapproach=0 gateJumpHeld=0 brawlerFlee=0 "
      + "kiterFlee=1 ambush=0 ambushThreat=0 escortTail=0 lostToNpc=0 preAlignDriftHold=0 "
      + "list=bnt:2:1:RUNNER:gate@7,bnt:1:1:KITER:idle@3");
    const idle = "live status groups=0 tails=0 phases=- archetypes=- "
      + LIVE_STATUS_COUNTERS.map((n) => `${n}=0`).join(" ");
    assert.strictEqual(formatLiveStatusLine({ groups: 0, tails: 0, live: [] }, {}), idle);

    withStore(driver, (opened) => {
      const P = defaults({ liveStatusLogMs: 60000 });
      const lines = [];
      const r = rig(opened, P, { logger: { log: (l) => lines.push(l) } });
      const statusLines = () => lines.filter((l) => l.startsWith("bounty: live status "));
      const t = T0 + 5000;
      r.pass(t);
      r.pass(t + P.liveStatusLogMs - 1000);
      assert.strictEqual(statusLines().length, 0, "not before liveStatusLogMs");
      r.pass(t + P.liveStatusLogMs);
      assert.deepStrictEqual(statusLines(), [`bounty: ${idle}`]);
      r.pass(t + 2 * P.liveStatusLogMs);
      assert.strictEqual(statusLines().length, 1, "idle and unchanged: skipped");
      r.svc.stop();
    });
    withStore(driver, (opened) => {
      const lines = [];
      const r = rig(opened, defaults({ liveStatusLogMs: 0 }), { logger: { log: (l) => lines.push(l) } });
      for (let i = 1; i <= 4; i += 1) r.pass(T0 + i * 400000);
      assert.strictEqual(lines.filter((l) => l.includes("live status")).length, 0);
      r.svc.stop();
    });
  });
};

module.exports.harness = { settings, seed, rowOf, rig, loadDriver, withStore, T0, AGGRESSOR };
