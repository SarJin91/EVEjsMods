"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const killObservation = require("../../lib/adapter/killObservation");
const bountyVictims = require("../../lib/adapter/bountyVictims");
const liveProfiles = require("../../lib/adapter/data/liveProfiles");
const { createNpcSpawn } = require("../../lib/adapter/npcSpawn");
const dormancyGuard = require("../../lib/adapter/dormancyGuard");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const SYSTEM = 30002510;
const BOSS = 9100000001;

function readSource(rel) {
  return fs.readFileSync(path.join(SERVER_SRC, rel), "utf8").replace(/\r\n/g, "\n");
}

module.exports = ({ test }) => {
  test("L1 a registered bounty ship reaches only the bounty listener ({skipped:\"BOUNTY\"} for the world)", () => {
    bountyVictims.resetBountyVictimsForTests();
    const seen = { liberation: 0, standings: 0, playerActivity: 0, frontJobs: 0, bounty: [] };
    const world = (name) => ({ onNpcKill() { seen[name] += 1; return { ok: true }; } });
    const bountyListener = { onNpcKill(obs) { seen.bounty.push(obs); return { ok: true, outcome: "KILLED" }; } };
    const deps = { resolveVictimFactionID: () => 500010, getLiberation: () => world("liberation"),
      getStandings: () => world("standings"), getPlayerActivity: () => world("playerActivity"),
      getFrontJobs: () => world("frontJobs"), bountyShipOf: bountyVictims.bountyShipOf, getBounty: () => bountyListener };
    assert.deepStrictEqual(bountyVictims.markBountyShips([BOSS], { wantedId: "bnt:3:1", version: 4, role: "boss",
      cap: 64 }), { ok: true, marked: 1, evicted: 0 });
    const r = killObservation.observeKill(null, { itemID: BOSS, systemID: SYSTEM, warFactionID: 500010 }, 42,
      { nowMs: 1700000000000, systemID: SYSTEM }, deps);
    assert.strictEqual(r.skipped, "BOUNTY");
    assert.deepStrictEqual(r.bounty, { ok: true, outcome: "KILLED" });
    assert.deepStrictEqual(seen.bounty, [{ characterId: 42, victimId: BOSS, wantedId: "bnt:3:1", version: 4,
      role: "boss", systemId: SYSTEM, atMs: 1700000000000 }]);
    assert.deepStrictEqual([seen.liberation, seen.standings, seen.playerActivity, seen.frontJobs], [0, 0, 0, 0]);
    const before = killObservation.killObservationCounters().bountyVictimSeen;
    killObservation.setBounty(bountyListener);
    killObservation.setLiberation(world("liberation"));
    try {
      const wrap = killObservation.wrapNpcKillStandingLoss(() => ({ applied: true }),
        { resolveVictimFactionID: () => 500010 });
      wrap.wrapped({ itemID: BOSS, systemID: SYSTEM }, 43, { nowMs: 5, systemID: SYSTEM });
      assert.strictEqual(seen.bounty.length, 2);
      assert.strictEqual(seen.bounty[1].characterId, 43);
      assert.strictEqual(seen.liberation, 0);
      assert.strictEqual(killObservation.killObservationCounters().bountyVictimSeen, before + 1);
      bountyVictims.forgetBountyShips([BOSS]);
      wrap.wrapped({ itemID: BOSS, systemID: SYSTEM }, 43, { nowMs: 6, systemID: SYSTEM });
      assert.deepStrictEqual([seen.bounty.length, seen.liberation], [2, 1]);
    } finally {
      killObservation.setBounty(null);
      killObservation.setLiberation(null);
      bountyVictims.resetBountyVictimsForTests();
    }
  });

  test("L3 spawnShip purpose bounty: slimNameOverride, lneBounty, no ownerIDOverride; BOUNTY_BEHAVIOR keys; vendor "
    + "facts; GAME_MODULES consumer", () => {
    const spawns = [];
    const modules = {
      "space/runtime": { isSolarSystemSceneLoaded: (id) => id === SYSTEM, scenes: new Map() },
      "space/npc/nativeNpcService": { spawnNativeNpcEntityInSystem: (systemId, options) => {
        spawns.push([systemId, options]);
        return { success: true, data: { entity: { itemID: BOSS + spawns.length } } };
      } },
    };
    const requireGame = (rel) => (modules[rel] ? { ok: true, exports: modules[rel] } : { ok: false, reason: "missing" });
    const spawn = createNpcSpawn({ requireGame, navyProfiles: {}, data: liveProfiles });
    const anchorDescriptor = { kind: "entity", itemID: 40000001 };
    const r = spawn.spawnShip(SYSTEM, { profileId: "parity_guristas_frigate_1", anchorDescriptor, purpose: "bounty",
      archetype: "RUNNER", slimName: "Kaito 'Viper' Ishimura", ownerId: 98000001 });
    assert.deepStrictEqual(r, { ok: true, entityId: BOSS + 1 });
    const o = spawns[0][1];
    assert.strictEqual(o.slimNameOverride, "Kaito 'Viper' Ishimura");
    assert.strictEqual(o.operatorKind, "lneBounty");
    assert.ok(!Object.prototype.hasOwnProperty.call(o, "ownerIDOverride"), "never ownerIDOverride");
    assert.deepStrictEqual(o.behaviorOverrides, { autoAggro: false, proximityAggroRangeMeters: 0 });
    assert.deepStrictEqual([o.transient, o.broadcast], [true, false]);
    spawn.spawnShip(SYSTEM, { profileId: "p", anchorDescriptor, purpose: "bounty", archetype: "ESCORT" });
    assert.ok(!Object.prototype.hasOwnProperty.call(spawns[1][1], "slimNameOverride"));
    spawn.spawnShip(SYSTEM, { profileId: "p", anchorDescriptor, purpose: "bounty", archetype: "KITER", capital: true });
    assert.deepStrictEqual(spawns[2][1].behaviorOverrides, { autoAggro: true, autoActivateWeapons: true });
    for (const bad of [{ archetype: "PIRATE" }, { archetype: "RUNNER", slimName: "<b>x</b>" },
      { archetype: "RUNNER", slimName: "ab" }, { archetype: "RUNNER", guard: {} }]) {
      assert.strictEqual(spawn.spawnShip(SYSTEM, { profileId: "p", anchorDescriptor, purpose: "bounty", ...bad }).reason,
        "INVALID_INPUT", JSON.stringify(bad));
    }
    for (const id of [BOSS + 1, BOSS + 2, BOSS + 3]) dormancyGuard.release(id);

    for (const [name, b] of Object.entries(liveProfiles.BOUNTY_BEHAVIOR)) {
      for (const key of ["allowFriendlyNpcTargets", "targetPreference", "autoAggroTargetClasses"]) {
        assert.ok(!Object.prototype.hasOwnProperty.call(b, key), `${name}.${key}`);
      }
    }

    const native = readSource("space/npc/nativeNpcService.js");
    assert.ok(native.includes("options.slimNameOverride"), "slimNameOverride");
    const inSystem = native.slice(native.indexOf("function spawnNativeNpcEntityInSystem("));
    assert.ok(inSystem.slice(0, inSystem.indexOf("\n}\n")).includes("...options,"), "...options in InSystem");
    assert.ok(readSource("space/npc/npcBehaviorLoop.js").includes("manualOrder.type === \"warpOff\""), "warpOff");
    assert.ok(readSource("services/security/crimewatchState.js").includes("\"NON_PLAYER_COMBAT\""), "NON_PLAYER_COMBAT");
    assert.ok(readSource("space/npc/npcDefaultConcordRules.js")
      .includes("npcDefaultConcordGateAutoAggroNpcsEnabled === true"), "gate NPC aggro only under the flag");

    const consumer = (p, name) => (GAME_MODULES.find((e) => e.path === p && e.symbols.some((s) => s.name === name))
      || { symbols: [] }).symbols.find((s) => s.name === name && s.consumers.includes("bounty"));
    for (const [p, name] of [["space/npc/nativeNpcService", "spawnNativeNpcEntityInSystem"],
      ["space/npc/nativeNpcService", "spawnNativeDefinitionsInContext"], ["space/npc/beltRatRuntime",
        "buildBeltRatSpawnPlan"], ["space/npc/npcService", "getControllerByEntityID"],
      ["space/npc/npcService", "issueManualOrder"], ["space/npc/npcService", "wakeNpcController"],
      ["space/runtime", "isSolarSystemSceneLoaded"], ["space/runtime", "scenes"]]) {
      assert.ok(consumer(p, name), `${p}.${name}`);
    }
  });

  test("L4: spawnGroup wakes the autoAggro ships after the publish "
    + "(BRAWLER / KITER boss, ESCORT), never a passive archetype; a refused / throwing wake is counted; vendor facts",
  () => {
    const native = readSource("space/npc/nativeNpcService.js");
    const record = native.slice(native.indexOf("function buildNativeControllerRecord("));
    assert.match(record.slice(0, record.indexOf("\n}\n")),
      /options\.skipInitialBehaviorTick === true \|\|[\s\S]{0,80}\? Number\.MAX_SAFE_INTEGER/);
    assert.ok(readSource("space/npc/npcBehaviorLoop.js")
      .includes("if (toFiniteNumber(controller.nextThinkAtMs, 0) > now) {"), "think gate");
    const spawnSrc = fs.readFileSync(path.join(__dirname, "..", "..", "lib", "adapter", "npcSpawn.js"), "utf8");
    const bountyCall = spawnSrc.slice(spawnSrc.indexOf("bounty !== null ? {"));
    assert.ok(bountyCall.slice(0, bountyCall.indexOf("} : {")).includes("skipInitialBehaviorTick: true"),
      "the bounty spawn skips the initial tick");

    const bountyScene = require("../../lib/adapter/bountyScene");
    const belt = { kind: "asteroidBelt", itemID: 40000001, position: { x: 1, y: 2, z: 3 } };
    const scenes = new Map([[SYSTEM, { staticEntities: [belt], getEntityByID: () => null }]]);
    const calls = [];
    let wakeMode = "ok";
    const npc = { getControllerByEntityID() {}, issueManualOrder() {},
      wakeNpcController(id, when) {
        calls.push(["wake", id, when]);
        if (wakeMode === "throw") throw new Error("boom");
        return wakeMode === "refuse" ? { success: false, errorMsg: "NPC_NOT_FOUND" } : { success: true };
      } };
    const modules = { "space/runtime": { isSolarSystemSceneLoaded: (id) => scenes.has(id), scenes },
      "space/npc/npcService": npc };
    let next = 8000000;
    const spawn = { resolveProfiles: () => ({ ok: true, profiles: ["parity_guristas_frigate_1"] }),
      spawnShip: () => ({ ok: true, entityId: (next += 1) }),
      publish: (_sys, ids) => { calls.push(["publish", ids.slice()]); return { ok: true }; },
      despawn: () => ({ ok: true }) };
    const seam = bountyScene.createBountyScene({ requireGame: (rel) => (modules[rel] ? { ok: true,
      exports: modules[rel] } : { ok: false }), getSpawn: () => spawn, getSpawnTools: () => ({ ok: false }) });
    const spec = (archetype, extra = {}) => ({ systemId: SYSTEM, anchor: { kind: "belt", index: 0 }, factionId: 500010,
      boss: { kind: "hull", hullClass: "frigate" }, escorts: [{ hullClass: "frigate" }], slimName: "Bo Brawler",
      archetype, seedKey: "bnt:1:1", ...extra });

    const r = seam.spawnGroup(spec("BRAWLER"));
    assert.deepStrictEqual([r.ok, r.bossId, r.escortIds, r.wake], [true, 8000001, [8000002], { woken: 2, failed: 0 }]);
    assert.deepStrictEqual(calls, [["publish", [8000001, 8000002]], ["wake", 8000001, 0], ["wake", 8000002, 0]],
      "boss and escort woken after the publish");
    calls.length = 0;
    assert.deepStrictEqual(seam.spawnGroup(spec("KITER")).wake, { woken: 2, failed: 0 });
    calls.length = 0;
    assert.deepStrictEqual(seam.spawnGroup(spec("RUNNER")).wake, { woken: 1, failed: 0 });
    assert.deepStrictEqual(calls.filter((c) => c[0] === "wake").map((c) => c[1]), [8000006]);
    calls.length = 0;
    assert.deepStrictEqual(seam.spawnGroup(spec("SMUGGLER")).wake, { woken: 1, failed: 0 });
    assert.deepStrictEqual(calls.filter((c) => c[0] === "wake").map((c) => c[1]), [8000008]);
    calls.length = 0;
    assert.deepStrictEqual(seam.spawnGroup(spec("HUNTER")).wake, { woken: 0, failed: 0 });
    assert.strictEqual(calls.filter((c) => c[0] === "wake").length, 0, "passive archetypes never woken");
    assert.deepStrictEqual(seam.spawnGroup(spec("AMBUSH", { escorts: [] })).wake, { woken: 0, failed: 0 });
    const late = seam.spawnGroup(spec("AMBUSH", { boss: null, slimName: null, anchor: { kind: "belt", index: 0 } }));
    assert.deepStrictEqual([late.ok, late.bossId, late.wake], [true, null, { woken: 1, failed: 0 }]);
    wakeMode = "refuse";
    const refused = seam.spawnGroup(spec("BRAWLER"));
    assert.deepStrictEqual([refused.ok, refused.wake], [true, { woken: 0, failed: 2 }]);
    wakeMode = "throw";
    const thrown = seam.spawnGroup(spec("BRAWLER"));
    assert.deepStrictEqual([thrown.ok, thrown.wake], [true, { woken: 0, failed: 2 }]);
    for (let id = 8000001; id <= next; id += 1) dormancyGuard.release(id);
  });

  test("BTA4: fleeToGate picks the gate by destinationSolarSystemID, align + warp without "
    + "forceImmediateStart, TOO_CLOSE -> approach, in range -> atGate; jumpAtGate JumpOut at the gate; gateTo anchor",
  () => {
    const bountyScene = require("../../lib/adapter/bountyScene");
    const TO = 30002511;
    const belt = { kind: "asteroidBelt", itemID: 40000001, position: { x: -5e6, y: 0, z: 0 } };
    const gate = { kind: "stargate", itemID: 50000010, destinationSolarSystemID: TO, radius: 5000,
      position: { x: 1e7, y: 0, z: 0 } };
    const other = { kind: "stargate", itemID: 50000005, destinationSolarSystemID: 30002599, radius: 5000,
      position: { x: 0, y: 1e7, z: 0 } };
    const boss = { itemID: BOSS, kind: "ship", mode: "STOP", position: { x: 0, y: 0, z: 0 } };
    const calls = [];
    let warpResult = { success: true };
    let fxThrows = false;
    const scene = { staticEntities: [belt, other, gate],
      getEntityByID: (id) => (id === BOSS ? boss : null),
      warpDynamicEntityToPoint(...args) {
        calls.push(["warp", ...args]);
        return warpResult;
      },
      broadcastSpecialFx(...args) {
        calls.push(["fx", ...args]);
        if (fxThrows) throw new Error("fx");
      } };
    const npc = { getControllerByEntityID: (id) => (id === BOSS ? { lastAggressorID: 0 } : null),
      issueManualOrder(id, order) { calls.push(["order", id, order]); return { success: true }; },
      wakeNpcController(id, at) { calls.push(["wake", id, at]); return { success: true }; } };
    const modules = { "space/runtime": { isSolarSystemSceneLoaded: (id) => id === SYSTEM,
      scenes: new Map([[SYSTEM, scene]]) }, "space/npc/npcService": npc };
    let next = 8100000;
    const spawn = { resolveProfiles: () => ({ ok: true, profiles: ["parity_guristas_frigate_1"] }),
      spawnShip: (_sys, o) => {
        calls.push(["spawn", o.anchorDescriptor.itemID]);
        return { ok: true, entityId: (next += 1) };
      },
      publish: () => ({ ok: true }), despawn: () => ({ ok: true }) };
    const seam = bountyScene.createBountyScene({ requireGame: (rel) => (modules[rel] ? { ok: true,
      exports: modules[rel] } : { ok: false }), getSpawn: () => spawn, getSpawnTools: () => ({ ok: false }) });
    assert.ok(bountyScene.SEAM_METHODS.includes("fleeToGate") && bountyScene.SEAM_METHODS.includes("jumpAtGate"));
    const o = { landingMeters: 2000, jumpRangeMeters: 2500 };

    assert.deepStrictEqual(seam.fleeToGate(SYSTEM, BOSS, TO, o), { ok: true, gateId: 50000010, mode: "warp" });
    const landing = { x: 1e7 - 7000, y: 0, z: 0 };
    assert.deepStrictEqual(calls, [["order", BOSS, { type: "align", direction: landing }], ["wake", BOSS, 0],
      ["warp", boss, landing]], "align + wake, then a plain warp (no options = no forceImmediateStart)");
    assert.deepStrictEqual(seam.fleeToGate(SYSTEM, BOSS, 30002600, o), { ok: false, reason: "NO_GATE" });
    assert.strictEqual(seam.fleeToGate(SYSTEM, BOSS + 1, TO, o).reason, "GONE");
    assert.strictEqual(seam.fleeToGate(SYSTEM, BOSS, TO, { landingMeters: -1, jumpRangeMeters: 1 }).reason,
      "INVALID_INPUT");
    warpResult = { success: false, errorMsg: "WARP_DISTANCE_TOO_CLOSE" };
    assert.deepStrictEqual(seam.fleeToGate(SYSTEM, BOSS, TO, o), { ok: true, gateId: 50000010, mode: "approach" });
    warpResult = { success: false, errorMsg: "WARP_SCRAMBLED" };
    assert.deepStrictEqual(seam.fleeToGate(SYSTEM, BOSS, TO, o), { ok: false, reason: "ORDER_FAILED",
      detail: "WARP_SCRAMBLED" });

    calls.length = 0;
    assert.deepStrictEqual(seam.jumpAtGate(SYSTEM, BOSS, 50000010, o), { ok: true, jumped: false,
      distanceMeters: 1e7 - 5000 });
    boss.position = { x: 1e7 - 6000, y: 0, z: 0 };
    assert.deepStrictEqual(seam.fleeToGate(SYSTEM, BOSS, TO, o), { ok: true, gateId: 50000010, mode: "atGate" });
    assert.deepStrictEqual(calls, [], "atGate: nothing ordered");
    boss.mode = "WARP";
    assert.strictEqual(seam.jumpAtGate(SYSTEM, BOSS, 50000010, o).jumped, false, "in warp");
    boss.mode = "STOP";
    assert.deepStrictEqual(seam.jumpAtGate(SYSTEM, BOSS, 50000010, o), { ok: true, jumped: true, fx: true });
    assert.deepStrictEqual(calls, [["fx", BOSS, "effects.JumpOut", { targetID: 50000010,
      graphicInfo: { type: "tuple", items: [TO, null] }, start: true, active: false }, boss]]);
    fxThrows = true;
    assert.deepStrictEqual(seam.jumpAtGate(SYSTEM, BOSS, 50000010, o), { ok: true, jumped: true, fx: false });
    assert.strictEqual(seam.jumpAtGate(SYSTEM, BOSS, 50000099, o).reason, "NO_GATE");
    assert.deepStrictEqual(seam.readAggression(SYSTEM, [BOSS]).ships[0].position, boss.position);

    calls.length = 0;
    const spec = (systemId) => ({ systemId: SYSTEM, anchor: { kind: "gateTo", systemId, index: 0, gateFallback: true },
      factionId: 500010, boss: { kind: "hull", hullClass: "frigate" }, escorts: [], slimName: null,
      archetype: "RUNNER", seedKey: "bnt:1:1" });
    const r = seam.spawnGroup(spec(TO));
    assert.deepStrictEqual([r.ok, r.arrivalGate, calls[0]], [true, true, ["spawn", 50000010]]);
    assert.deepStrictEqual(calls[1].slice(0, 4), ["fx", r.bossId, "effects.JumpIn", { duration: 5000 }]);
    calls.length = 0;
    const fallback = seam.spawnGroup(spec(30002600));
    assert.deepStrictEqual([fallback.ok, fallback.arrivalGate, calls], [true, false, [["spawn", 40000001]]]);
    for (let id = 8100001; id <= next; id += 1) dormancyGuard.release(id);
  });

  test("BTA9: readAggression threat fields from pilot ships with a session (lock, pending lock, nearest pilot); "
    + "alignToGate orders align without a warp, atGate in range; vendor facts", () => {
    const bountyScene = require("../../lib/adapter/bountyScene");
    const TO = 30002511;
    const PILOT = 140000001;
    const OTHER = 140000002;
    const NPC_SHIP = 9100000009;
    const gate = { kind: "stargate", itemID: 50000010, destinationSolarSystemID: TO, radius: 5000,
      position: { x: 1e7, y: 0, z: 0 } };
    const boss = { itemID: BOSS, kind: "ship", mode: "STOP", position: { x: 0, y: 0, z: 0 } };
    const pilot = { itemID: PILOT, kind: "ship", position: { x: 40000, y: 0, z: 0 } };
    const other = { itemID: OTHER, kind: "ship", position: { x: 0, y: 25000, z: 0 } };
    const entities = new Map([[BOSS, boss], [PILOT, pilot], [OTHER, other]]);
    const targeters = new Map();
    const pending = new Map();
    const calls = [];
    const scene = { staticEntities: [gate],
      sessions: new Map([[1, { characterID: 90000001, _space: { shipID: PILOT } }],
        [2, { characterID: 90000002, _space: { shipID: OTHER } }],
        [3, { characterID: 90000003, stationid: 60000001 }], [4, { characterID: 0 }]]),
      getShipEntityForSession: (s) => entities.get(s._space && s._space.shipID) || null,
      getEntityByID: (id) => entities.get(id) || null,
      getTargetersForEntity: (e) => targeters.get(e.itemID) || [],
      getSortedPendingTargetLocks: (e) => pending.get(e.itemID) || [],
      warpDynamicEntityToPoint(...args) {
        calls.push(["warp", ...args]);
        return { success: true };
      } };
    const npc = { getControllerByEntityID: (id) => (id === BOSS ? { lastAggressorID: 0 } : null),
      issueManualOrder(id, order) { calls.push(["order", id, order]); return { success: true }; },
      wakeNpcController(id, at) { calls.push(["wake", id, at]); return { success: true }; } };
    const modules = { "space/runtime": { isSolarSystemSceneLoaded: (id) => id === SYSTEM,
      scenes: new Map([[SYSTEM, scene]]) }, "space/npc/npcService": npc };
    const seam = bountyScene.createBountyScene({ requireGame: (rel) => (modules[rel] ? { ok: true,
      exports: modules[rel] } : { ok: false }) });
    const threat = () => {
      const s = seam.readAggression(SYSTEM, [BOSS]).ships[0];
      return [s.targetedByPlayer, s.nearestPlayerMeters];
    };
    assert.deepStrictEqual(threat(), [false, 25000], "nearest pilot ship with a session");
    targeters.set(BOSS, [NPC_SHIP]);
    assert.deepStrictEqual(threat(), [false, 25000], "an NPC lock is no threat");
    targeters.set(BOSS, [NPC_SHIP, PILOT]);
    assert.deepStrictEqual(threat(), [true, 25000], "a pilot lock");
    targeters.clear();
    pending.set(OTHER, [{ targetID: BOSS, completeAtMs: 1 }]);
    assert.deepStrictEqual(threat(), [true, 25000], "a pending pilot lock");
    pending.clear();
    scene.sessions = new Map();
    assert.deepStrictEqual(threat(), [false, null], "no pilot in the scene");
    assert.deepStrictEqual(seam.readAggression(SYSTEM, [BOSS + 1]).ships[0],
      { entityId: BOSS + 1, alive: false, aggressorId: null, npcAggressorId: null, aggressedAtMs: null, inWarp: false,
        position: null, targetedByPlayer: false,
        nearestPlayerMeters: null, combatTargetId: null, combatTargetMeters: null, hpPermille: null, scrambled: null,
        nearestPlayerId: null });

    assert.ok(bountyScene.SEAM_METHODS.includes("alignToGate"));
    const o = { landingMeters: 2000, jumpRangeMeters: 2500 };
    assert.deepStrictEqual(seam.alignToGate(SYSTEM, BOSS, TO, o), { ok: true, gateId: 50000010, mode: "aligned",
      position: { x: 0, y: 0, z: 0 } });
    assert.deepStrictEqual(calls, [["order", BOSS, { type: "align", direction: { x: 1e7 - 7000, y: 0, z: 0 } }],
      ["wake", BOSS, 0]], "align only, no warp");
    assert.deepStrictEqual(seam.alignToGate(SYSTEM, BOSS, 30002600, o), { ok: false, reason: "NO_GATE" });
    assert.strictEqual(seam.alignToGate(SYSTEM, BOSS, TO, { landingMeters: 1 }).reason, "INVALID_INPUT");
    calls.length = 0;
    boss.position = { x: 1e7 - 6000, y: 0, z: 0 };
    assert.deepStrictEqual(seam.alignToGate(SYSTEM, BOSS, TO, o), { ok: true, gateId: 50000010, mode: "atGate" });
    assert.deepStrictEqual(calls, []);

    const origin = { x: 0, y: 0, z: 0 };
    boss.position = { x: 29000, y: 0, z: 0 };
    assert.strictEqual(seam.alignToGate(SYSTEM, BOSS, TO, { ...o, origin, maxDriftMeters: 30000 }).mode, "aligned",
      "under the drift limit the align is renewed");
    assert.strictEqual(calls[0][2].type, "align");
    calls.length = 0;
    boss.position = { x: 31000, y: 0, z: 0 };
    assert.deepStrictEqual(seam.alignToGate(SYSTEM, BOSS, TO, { ...o, origin, maxDriftMeters: 30000 }),
      { ok: true, gateId: 50000010, mode: "held", position: { x: 31000, y: 0, z: 0 } });
    assert.deepStrictEqual(calls, [["order", BOSS, { type: "stop" }], ["wake", BOSS, 0]], "past the limit: stop");
    calls.length = 0;
    assert.strictEqual(seam.alignToGate(SYSTEM, BOSS, TO, { ...o, origin, maxDriftMeters: 0 }).mode, "aligned",
      "0 = no limit");
    calls.length = 0;
    const hold = { ...o, origin, maxDriftMeters: 30000, holdOnly: true };
    assert.strictEqual(seam.alignToGate(SYSTEM, BOSS, TO, hold).mode, "held", "hold-only past the limit: stop");
    calls.length = 0;
    boss.position = { x: 29000, y: 0, z: 0 };
    assert.deepStrictEqual(seam.alignToGate(SYSTEM, BOSS, TO, hold), { ok: true, gateId: null, mode: "free" });
    assert.deepStrictEqual(calls, [], "hold-only under the limit: no order");
    boss.position = { x: 31000, y: 0, z: 0 };
    const issue = npc.issueManualOrder;
    npc.issueManualOrder = () => ({ success: false, errorMsg: "NPC_NOT_FOUND" });
    assert.deepStrictEqual(seam.alignToGate(SYSTEM, BOSS, TO, hold),
      { ok: false, reason: "ORDER_FAILED", step: "stop", detail: "NPC_NOT_FOUND" });
    npc.issueManualOrder = issue;
    calls.length = 0;

    const loop = readSource("space/npc/npcBehaviorLoop.js");
    const fn = loop.slice(loop.indexOf("function isNpcTargetedByPlayer("));
    const body = fn.slice(0, fn.indexOf("\n}\n"));
    assert.ok(body.includes("scene.getTargetersForEntity(entity)") && body.includes("getSortedPendingTargetLocks"),
      "vendor lock check");
    assert.ok(readSource("space/runtime/scene/targeting.js").includes("getSortedPendingTargetLocks(entity) {"));
    assert.ok(loop.includes("stop: \"stop\",") && loop.includes("manualOrder.type === \"stop\""),
      "vendor stop order");
  });

  test("BTA10: a cloaked pilot ship (module cloak or stargate jump cloak) is no distance threat, its lock still "
    + "counts; vendor cloak fields", () => {
    const bountyScene = require("../../lib/adapter/bountyScene");
    const PILOT = 140000001;
    const OTHER = 140000002;
    const boss = { itemID: BOSS, kind: "ship", mode: "STOP", position: { x: 0, y: 0, z: 0 } };
    const pilot = { itemID: PILOT, kind: "ship", position: { x: 40000, y: 0, z: 0 } };
    const other = { itemID: OTHER, kind: "ship", position: { x: 0, y: 25000, z: 0 } };
    const entities = new Map([[BOSS, boss], [PILOT, pilot], [OTHER, other]]);
    const pending = new Map();
    const scene = { staticEntities: [],
      sessions: new Map([[1, { characterID: 90000001, _space: { shipID: PILOT } }],
        [2, { characterID: 90000002, _space: { shipID: OTHER } }]]),
      getShipEntityForSession: (s) => entities.get(s._space && s._space.shipID) || null,
      getEntityByID: (id) => entities.get(id) || null,
      getTargetersForEntity: () => [],
      getSortedPendingTargetLocks: (e) => pending.get(e.itemID) || [] };
    const npc = { getControllerByEntityID: (id) => (id === BOSS ? { lastAggressorID: 0 } : null),
      issueManualOrder: () => ({ success: true }), wakeNpcController: () => ({ success: true }) };
    const modules = { "space/runtime": { isSolarSystemSceneLoaded: (id) => id === SYSTEM,
      scenes: new Map([[SYSTEM, scene]]) }, "space/npc/npcService": npc };
    const seam = bountyScene.createBountyScene({ requireGame: (rel) => (modules[rel] ? { ok: true,
      exports: modules[rel] } : { ok: false }) });
    const threat = () => {
      const s = seam.readAggression(SYSTEM, [BOSS]).ships[0];
      return [s.targetedByPlayer, s.nearestPlayerMeters];
    };
    Object.assign(other, { isCloaked: 1, cloakMode: 1, cloaked: true });
    assert.deepStrictEqual(threat(), [false, 40000], "a module cloak hides the nearer pilot");
    Object.assign(pilot, { isCloaked: 2, cloakMode: 2, cloaked: true, stargateJumpCloak: true });
    assert.deepStrictEqual(threat(), [false, null], "a stargate jump cloak hides the pilot");
    pending.set(OTHER, [{ targetID: BOSS, completeAtMs: 1 }]);
    assert.deepStrictEqual(threat(), [true, null], "a pending lock from a cloaked pilot still counts");
    pending.clear();
    Object.assign(pilot, { isCloaked: 0, cloakMode: 0, cloaked: false, stargateJumpCloak: false });
    assert.deepStrictEqual(threat(), [false, 40000], "uncloaked again");
    delete other.isCloaked;
    delete other.cloakMode;
    assert.deepStrictEqual(threat(), [false, 40000], "a bare cloaked flag counts");
    delete other.cloaked;
    assert.deepStrictEqual(threat(), [false, 25000], "no cloak fields: a visible pilot");

    const cloak = readSource("space/runtime/shipCloak.js").replace(/\s+/g, " ");
    assert.ok(cloak.includes("entity.isCloaked ?? entity.cloakMode ?? entity.cloaked"), "vendor cloak mode read");
    const jump = cloak.slice(cloak.indexOf("function applyStargateJumpCloakState("));
    assert.ok(jump.includes("entity.isCloaked = DESTINY_CLOAK_MODE_RESTORE;")
      && jump.includes("entity.cloaked = true;"), "stargate jump cloak sets the cloak fields");
    assert.ok(cloak.includes("const DESTINY_CLOAK_MODE_RESTORE = 2;"), "restore cloak mode");
    const scloak = readSource("space/runtime/scene/cloaking.js").replace(/\s+/g, " ");
    assert.ok(scloak.includes("entity.isCloaked = cloakMode;") && scloak.includes("entity.isCloaked = 0;"),
      "module cloak sets and clears the cloak fields");
  });

  test("BTA5 vendor facts: align order, syncNpcAlign, effects.JumpOut, destinationSolarSystemID "
    + "WARP_DISTANCE_TOO_CLOSE", () => {
    const loop = readSource("space/npc/npcBehaviorLoop.js");
    assert.ok(loop.includes("manualOrder.type === \"align\""), "align order");
    assert.ok(loop.includes("function syncNpcAlign"), "syncNpcAlign");
    assert.ok(readSource("space/runtime/spaceRuntime/stargateJump.js").includes("\"effects.JumpOut\""), "JumpOut");
    assert.ok(readSource("space/runtime/staticSceneEntity.js").includes("destinationSolarSystemID"), "gate field");
    assert.ok(readSource("space/destiny/commands/warpCommands.js").includes("WARP_DISTANCE_TOO_CLOSE"), "too close");
  });

  test("BTA15: readCoverTargets orders the aggressor, then lockers and pending lockers by distance, deduplicated, "
    + "capped, cloaked lockers counted; readAggression combat target fields; vendor facts", () => {
    const bountyScene = require("../../lib/adapter/bountyScene");
    const ESCORT = 9100000002;
    const AGG = 140000009;
    const NEAR = 140000001;
    const FAR = 140000002;
    const PEND = 140000003;
    const ship = (itemID, x) => ({ itemID, kind: "ship", mode: "STOP", position: { x, y: 0, z: 0 } });
    const boss = ship(BOSS, 0);
    const escort = ship(ESCORT, 3000);
    const entities = new Map([[BOSS, boss], [ESCORT, escort], [AGG, ship(AGG, 90000)], [NEAR, ship(NEAR, 8000)],
      [FAR, ship(FAR, 40000)], [PEND, ship(PEND, 2000)]]);
    const pilots = [AGG, NEAR, FAR, PEND];
    const targeters = [FAR, NEAR, AGG, 9100000077];
    const pending = new Map([[PEND, [{ targetID: BOSS, completeAtMs: 1 }]], [NEAR, [{ targetID: BOSS }]]]);
    const controllers = new Map([[BOSS, { lastAggressorID: AGG }], [ESCORT, { currentTargetID: NEAR }]]);
    const scene = { staticEntities: [],
      sessions: new Map(pilots.map((id, i) => [i + 1, { characterID: 90000001 + i, _space: { shipID: id } }])),
      getShipEntityForSession: (s) => entities.get(s._space && s._space.shipID) || null,
      getEntityByID: (id) => entities.get(id) || null,
      getTargetersForEntity: (e) => (e.itemID === BOSS ? targeters : []),
      getSortedPendingTargetLocks: (e) => pending.get(e.itemID) || [] };
    const npc = { getControllerByEntityID: (id) => controllers.get(id) || null,
      issueManualOrder: () => ({ success: true }), wakeNpcController: () => ({ success: true }) };
    const modules = { "space/runtime": { isSolarSystemSceneLoaded: (id) => id === SYSTEM,
      scenes: new Map([[SYSTEM, scene]]) }, "space/npc/npcService": npc };
    const seam = bountyScene.createBountyScene({ requireGame: (rel) => (modules[rel] ? { ok: true,
      exports: modules[rel] } : { ok: false }) });
    assert.ok(bountyScene.SEAM_METHODS.includes("readCoverTargets"));

    assert.deepStrictEqual(seam.readCoverTargets(SYSTEM, BOSS, 16), { ok: true, targetIds: [AGG, NEAR, FAR, PEND] });
    assert.deepStrictEqual(seam.readCoverTargets(SYSTEM, BOSS, 2), { ok: true, targetIds: [AGG, NEAR] });
    Object.assign(entities.get(FAR), { isCloaked: 1, cloaked: true });
    assert.deepStrictEqual(seam.readCoverTargets(SYSTEM, BOSS, 16).targetIds, [AGG, NEAR, FAR, PEND],
      "a cloaked locker counts");
    entities.delete(AGG);
    assert.deepStrictEqual(seam.readCoverTargets(SYSTEM, BOSS, 16).targetIds, [NEAR, FAR, PEND],
      "an aggressor outside the scene is skipped");
    assert.deepStrictEqual(seam.readCoverTargets(SYSTEM, BOSS + 5, 3), { ok: false, reason: "GONE" });
    for (const bad of [[0, BOSS, 3], [SYSTEM, 0, 3], [SYSTEM, BOSS, 0], [SYSTEM, BOSS, 17], [SYSTEM, BOSS, 1.5]]) {
      assert.strictEqual(seam.readCoverTargets(...bad).reason, "INVALID_INPUT", JSON.stringify(bad));
    }
    assert.strictEqual(seam.readCoverTargets(SYSTEM + 1, BOSS, 3).reason, "SCENE_NOT_LOADED");

    const combat = () => {
      const s = seam.readAggression(SYSTEM, [ESCORT]).ships[0];
      return [s.combatTargetId, s.combatTargetMeters];
    };
    assert.deepStrictEqual(combat(), [NEAR, 5000]);
    controllers.get(ESCORT).currentTargetID = AGG;
    assert.deepStrictEqual(combat(), [null, null], "a target outside the scene");
    controllers.get(ESCORT).currentTargetID = 0;
    assert.deepStrictEqual(combat(), [null, null], "no target");

    const NAVY = 9100000050;
    entities.set(AGG, ship(AGG, 90000));
    entities.set(NAVY, ship(NAVY, 1000));
    controllers.set(NAVY, { lastAggressorID: 0 });
    const aggression = () => {
      const s = seam.readAggression(SYSTEM, [BOSS]).ships[0];
      return [s.aggressorId, s.npcAggressorId];
    };
    assert.deepStrictEqual(aggression(), [AGG, null], "a pilot aggressor as before");
    controllers.get(BOSS).lastAggressorID = NAVY;
    assert.deepStrictEqual(aggression(), [null, NAVY], "an NPC aggressor is never the bounty aggressor");
    assert.ok(!seam.readCoverTargets(SYSTEM, BOSS, 16).targetIds.includes(NAVY), "no cover order on an NPC");
    controllers.get(BOSS).lastAggressedAtMs = 4242;
    assert.strictEqual(seam.readAggression(SYSTEM, [BOSS]).ships[0].aggressedAtMs, 4242);
    controllers.delete(NAVY);
    entities.delete(NAVY);
    assert.deepStrictEqual(aggression(), [null, null], "a dead NPC aggressor is no pilot aggressor");
    controllers.get(BOSS).lastAggressorID = AGG;
    entities.delete(AGG);
    assert.deepStrictEqual(aggression(), [null, null], "an aggressor ship gone from the scene");

    const loop = readSource("space/npc/npcBehaviorLoop.js");
    assert.ok(loop.includes("controller.currentTargetID = manualTargetID"), "manual target");
    assert.ok(loop.includes("manualOrder.type === \"attack\""), "attack order");
  });

  test("BTA21: readAggression hpPermille from the damage module, scrambled from the scene, nearestPlayerId "
    + "without cloaked pilots, a dead ship null x3; spawnGroup anchorGateTo; vendor facts", () => {
    const bountyScene = require("../../lib/adapter/bountyScene");
    const TO = 30002511;
    const NEAR = 140000001;
    const FAR = 140000002;
    const belt = { kind: "asteroidBelt", itemID: 40000001, position: { x: 0, y: 0, z: 0 } };
    const gate = { kind: "stargate", itemID: 50000010, destinationSolarSystemID: TO, radius: 5000,
      position: { x: 1e7, y: 0, z: 0 } };
    const boss = { itemID: BOSS, kind: "ship", mode: "STOP", position: { x: 0, y: 0, z: 0 },
      max: { shield: 1000, armor: 1000, structure: 2000 }, cur: { shield: 0, armor: 500, structure: 2000 } };
    const near = { itemID: NEAR, kind: "ship", position: { x: 9000, y: 0, z: 0 } };
    const far = { itemID: FAR, kind: "ship", position: { x: 0, y: 30000, z: 0 } };
    const entities = new Map([[BOSS, boss], [NEAR, near], [FAR, far]]);
    const scrams = new Set();
    let scramThrows = false;
    const scene = { staticEntities: [belt, gate],
      sessions: new Map([[1, { characterID: 90000001, _space: { shipID: NEAR } }],
        [2, { characterID: 90000002, _space: { shipID: FAR } }]]),
      getShipEntityForSession: (s) => entities.get(s._space && s._space.shipID) || null,
      getEntityByID: (id) => entities.get(id) || null,
      getTargetersForEntity: () => [],
      getSortedPendingTargetLocks: () => [],
      isShipWarpScrambled(entity) {
        if (scramThrows) throw new Error("scram");
        return scrams.has(entity.itemID);
      } };
    const damage = { getEntityMaxHealthLayers: (e) => e.max,
      getEntityCurrentHealthLayers: (e, max) => (max === e.max ? e.cur : null) };
    const npc = { getControllerByEntityID: () => ({ lastAggressorID: 0 }),
      issueManualOrder: () => ({ success: true }), wakeNpcController: () => ({ success: true }) };
    const modules = { "space/runtime": { isSolarSystemSceneLoaded: (id) => id === SYSTEM,
      scenes: new Map([[SYSTEM, scene]]) }, "space/npc/npcService": npc, "space/combat/damage": damage };
    let next = 8200000;
    const spawn = { resolveProfiles: () => ({ ok: true, profiles: ["parity_guristas_frigate_1"] }),
      spawnShip: () => ({ ok: true, entityId: (next += 1) }), publish: () => ({ ok: true }),
      despawn: () => ({ ok: true }) };
    const seam = bountyScene.createBountyScene({ requireGame: (rel) => (modules[rel] ? { ok: true,
      exports: modules[rel] } : { ok: false }), getSpawn: () => spawn, getSpawnTools: () => ({ ok: false }) });
    const read = () => {
      const s = seam.readAggression(SYSTEM, [BOSS]).ships[0];
      return [s.hpPermille, s.scrambled, s.nearestPlayerId];
    };

    assert.strictEqual(bountyScene.PATHS.damage, "space/combat/damage");
    assert.strictEqual(bountyScene.FUNCTIONS.damage, undefined, "the damage module is optional");
    assert.deepStrictEqual(read(), [625, false, NEAR], "(0 + 500 + 2000) / 4000");
    scrams.add(BOSS);
    assert.deepStrictEqual(read(), [625, true, NEAR]);
    Object.assign(near, { isCloaked: 1, cloaked: true });
    assert.deepStrictEqual(read(), [625, true, FAR], "a cloaked pilot is skipped");
    far.position = { x: 9000, y: 0, z: 0 };
    Object.assign(near, { isCloaked: 0, cloaked: false });
    assert.deepStrictEqual(read()[2], NEAR, "a tie goes to the lower id");
    boss.max = { shield: 0, armor: 0, structure: 0 };
    assert.strictEqual(read()[0], null, "no max hit points");
    boss.max = { shield: 1000, armor: 1000, structure: 2000 };
    boss.cur = { shield: 1000, armor: 1000, structure: 2000 };
    assert.strictEqual(read()[0], 1000);
    damage.getEntityMaxHealthLayers = () => {
      throw new Error("hp");
    };
    assert.strictEqual(read()[0], null, "a throwing module");
    delete modules["space/combat/damage"];
    assert.strictEqual(read()[0], null, "no damage module");
    scramThrows = true;
    assert.strictEqual(read()[1], null, "a throwing scram check");
    delete scene.isShipWarpScrambled;
    assert.strictEqual(read()[1], null, "no scram method");
    const dead = seam.readAggression(SYSTEM, [BOSS + 1]).ships[0];
    assert.deepStrictEqual([dead.alive, dead.hpPermille, dead.scrambled, dead.nearestPlayerId],
      [false, null, null, null]);
    scene.sessions = new Map();
    assert.strictEqual(read()[2], null, "no pilot");

    const spec = (anchor) => ({ systemId: SYSTEM, anchor, factionId: 500010, boss: { kind: "hull",
      hullClass: "frigate" }, escorts: [], slimName: null, archetype: "RUNNER", seedKey: "bnt:1:1" });
    const atGate = seam.spawnGroup(spec({ kind: "gateTo", systemId: TO, index: 0, gateFallback: true }));
    assert.deepStrictEqual([atGate.ok, atGate.anchorGateTo], [true, TO]);
    const indexed = seam.spawnGroup(spec({ kind: "gate", index: 0 }));
    assert.deepStrictEqual([indexed.ok, indexed.anchorGateTo], [true, TO]);
    const atBelt = seam.spawnGroup(spec({ kind: "belt", index: 0 }));
    assert.deepStrictEqual([atBelt.ok, atBelt.anchorGateTo], [true, null]);
    for (let id = 8200001; id <= next; id += 1) dormancyGuard.release(id);

    const dmg = readSource("space/combat/damage.js");
    const exported = dmg.slice(dmg.indexOf("module.exports = {"));
    assert.ok(exported.includes("getEntityMaxHealthLayers,") && exported.includes("getEntityCurrentHealthLayers,"),
      "damage exports");
    assert.ok(dmg.includes("conditionState.shieldCharge"), "shield charge read");
    assert.ok(readSource("space/runtime/scene/pilotCommands.js").includes("isShipWarpScrambled(entity) {"),
      "scene scram check");
  });
};
