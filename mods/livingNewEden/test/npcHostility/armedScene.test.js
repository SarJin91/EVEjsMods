"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { createNpcHostilityScene, SEAM_METHODS } = require("../../lib/adapter/npcHostilityScene");
const { navyFactionOfProfile, NAVY_PROFILES_BY_FACTION_ID } = require("../../lib/adapter/empireNavyCatalog");
const { createArmedCheck } = require("../../lib/adapter/npcArmed");
const { findServerSrcOnDisk } = require("../../lib/adapter/locator");
const { createNpcHostility } = require("../../lib/npcHostility/service");
const { createUnavailableNpcHostility } = require("../../lib/npcHostility");
const { NPC_HOSTILITY_METHODS } = require("../../lib/npcHostility/schema");
const { factionOfCandidate } = require("../../lib/npcHostility/rules");

const SYSTEM = 30000142;
const CALDARI = 500001;
const GURISTAS = 500010;
const PROBE = 100;
const STATE_BC = 301;
const PIRATE = 309;
const SITE_PIRATE = 307;
const STATE_BC_PROFILE = "parity_faction_warfare_entities_75359_state_battlecruiser";

function fakeVendor({ equipment = "full" } = {}) {
  const controllers = new Map();
  const entities = new Map();
  const npc = {
    getControllerByEntityID: (id) => controllers.get(id) || null,
    setBehaviorOverrides: () => ({ success: true }),
    issueManualOrder: () => ({ success: true }),
    wakeNpcController: () => ({ success: true }),
  };
  const scene = { getEntityByID: (id) => entities.get(id) || null, dynamicEntities: entities };
  const mods = {
    "space/runtime": { isSolarSystemSceneLoaded: (id) => id === SYSTEM, scenes: new Map([[SYSTEM, scene]]) },
    "space/npc/npcService": npc,
    "space/destiny/identity/interactionScope": { canEntitiesInteractLocally: (a, b) => a.scope === b.scope },
    "services/character/factionKillStandingRuntime": { resolveVictimFactionID: (e) => e.warFactionID || 0 },
    "services/character/standingRuntime": { listNpcStandings: () => [] },
  };
  if (equipment === "full") {
    mods["space/npc/npcEquipment"] = { getNpcWeaponModules: (e) => (e.unarmed ? [] : [{ typeID: 1 }]) };
  } else if (equipment === "noFunction") {
    mods["space/npc/npcEquipment"] = {};
  }
  const requireGame = (rel) => (mods[rel] ? { ok: true, exports: mods[rel] } : { ok: false });
  const add = (id, entity, controller) => {
    entities.set(id, { itemID: id, kind: "ship", nativeNpc: true, position: { x: id, y: 0, z: 0 }, scope: "main",
      ...entity });
    if (controller !== null) {
      controllers.set(id, { entityID: id, runtimeKind: "nativeCombat", behaviorOverrides: {}, manualOrder: null,
        ...controller });
    }
  };
  entities.set(PROBE, { itemID: PROBE, kind: "ship", position: { x: 0, y: 0, z: 0 }, scope: "main" });
  add(STATE_BC, { warFactionID: 0, corporationID: 1000035 },
    { definitionSnapshot: { profile: { profileID: STATE_BC_PROFILE } } });
  add(302, { unarmed: true }, {});
  add(303, {}, { runtimeKind: "nativeAmbient" });
  add(304, { npcEntityType: "concord" }, {});
  add(305, { mode: "WARP" }, {});
  add(306, {}, { operatorKind: "lneTraffic" });
  add(SITE_PIRATE, { warFactionID: GURISTAS, dungeonSiteInstanceID: 9 }, {});
  add(308, { capitalNpc: true }, {});
  add(PIRATE, { warFactionID: GURISTAS, ownerID: 3000001, corporationID: 1000127 }, {});
  add(310, { kind: "drone" }, {});
  return { requireGame, scene: createNpcHostilityScene({ requireGame, attackLock: null, dormancyGuard: null }) };
}

const ARMED_OPTS = Object.freeze({ maxScanEntities: 100, excludeKinds: Object.freeze(["lneTraffic"]),
  skipSiteContent: true });
const SCAN_OPTS = Object.freeze({ center: { x: 0, y: 0, z: 0 }, rangeMeters: 1e9, probeEntityId: PROBE,
  excludeIds: Object.freeze([]), excludeKinds: Object.freeze(["lneTraffic"]), maxScanEntities: 100 });

function srcDir() {
  const found = findServerSrcOnDisk(path.resolve(__dirname, "..", ".."), 5, fs.existsSync);
  assert.ok(found.ok, "EveJS server/src not found above the mod");
  return found.srcDir;
}

function fakeServiceScene() {
  const scene = {
    readCandidates: () => ({ ok: true, skipped: {}, candidates: [{ entityId: 201, distanceMeters: 100, liveKind: null,
      hasFlag: false, ownOrder: false, vendorFactionId: GURISTAS, ownerId: 0, corporationId: 0 }] }),
    inspect: () => ({ ok: true, attacker: "ok", target: "ok" }),
    engage: (systemId, input) => ({ ok: true, borrow: { attackerKindBefore: "beltNavy", attackerHadFlag: false,
      attackerGuarded: false, target: input.targetEngaged ? null
        : { kindBefore: null, hadFlag: false, retagged: true, guarded: true } } }),
    releaseAttacker: () => ({ ok: true, state: "released" }),
    releaseTarget: () => ({ ok: true, state: "released" }),
    readResponder: () => ({ ok: true, state: "none", orderTargetId: 0 }),
    respond: () => ({ ok: false, reason: "NO_ATTACKER" }),
    releaseResponder: () => ({ ok: true, state: "released" }),
  };
  return scene;
}

module.exports = ({ test }) => {
  test("AS1 readArmedNpcs: State navy hull by profile, one counter per skip reason, missing weapon seam refused", () => {
    const { scene } = fakeVendor();
    assert.ok(SEAM_METHODS.includes("readArmedNpcs"));
    assert.deepStrictEqual(Object.keys(scene), [...SEAM_METHODS]);
    const read = scene.readArmedNpcs(SYSTEM, ARMED_OPTS);
    assert.strictEqual(read.ok, true);
    assert.deepStrictEqual(read.ships.map((s) => s.entityId), [STATE_BC, PIRATE]);
    const bc = read.ships[0];
    assert.strictEqual(bc.profileId, STATE_BC_PROFILE);
    assert.strictEqual(bc.vendorFactionId, 0);
    assert.strictEqual(bc.navyFactionId, CALDARI);
    assert.strictEqual(bc.corporationId, 1000035);
    assert.deepStrictEqual(bc.position, { x: STATE_BC, y: 0, z: 0 });
    const pirate = read.ships[1];
    assert.deepStrictEqual([pirate.profileId, pirate.vendorFactionId, pirate.navyFactionId, pirate.ownerId],
      [null, GURISTAS, 0, 3000001]);
    assert.deepStrictEqual(read.skipped, { concord: 1, capital: 1, warp: 1, kind: 1, site: 1, ambient: 1,
      unarmed: 1, cap: 0 });

    const withSites = scene.readArmedNpcs(SYSTEM, { ...ARMED_OPTS, skipSiteContent: false });
    assert.deepStrictEqual(withSites.ships.map((s) => s.entityId), [STATE_BC, SITE_PIRATE, PIRATE]);
    assert.strictEqual(scene.readArmedNpcs(SYSTEM, { ...ARMED_OPTS, maxScanEntities: 2 }).skipped.cap, 1);
    assert.strictEqual(scene.readArmedNpcs(SYSTEM, { maxScanEntities: 100, excludeKinds: [] }).reason,
      "INVALID_INPUT");
    assert.strictEqual(scene.readArmedNpcs(SYSTEM + 1, ARMED_OPTS).reason, "SCENE_NOT_LOADED");

    for (const equipment of ["missing", "noFunction"]) {
      const broken = fakeVendor({ equipment }).scene;
      const refused = broken.readArmedNpcs(SYSTEM, ARMED_OPTS);
      assert.deepStrictEqual([refused.ok, refused.reason], [false, "SEAM_UNAVAILABLE"], equipment);
      const candidates = broken.readCandidates(SYSTEM, SCAN_OPTS);
      assert.strictEqual(candidates.ok, true, equipment);
      assert.ok(candidates.candidates.length > 0, equipment);
    }

    let calls = 0;
    const check = createArmedCheck({ getNpcWeaponModules: () => {
      calls += 1;
      throw new Error("boom");
    } });
    const entity = {};
    assert.deepStrictEqual([check.isArmed(entity), check.isArmed(entity), calls], [true, true, 1]);
    assert.strictEqual(createArmedCheck(null).available, false);
  });

  test("AS2 readCandidates: no site option keeps the old result, skipSiteContent drops dungeon content", () => {
    const { scene } = fakeVendor();
    const plain = scene.readCandidates(SYSTEM, SCAN_OPTS);
    assert.strictEqual(plain.ok, true);
    assert.deepStrictEqual(Object.keys(plain.skipped), ["concord", "capital", "warp", "scope", "kind", "own", "far",
      "cap"]);
    assert.ok(plain.candidates.some((c) => c.entityId === SITE_PIRATE));
    assert.deepStrictEqual(scene.readCandidates(SYSTEM, { ...SCAN_OPTS, skipSiteContent: false }), plain);
    const skipping = scene.readCandidates(SYSTEM, { ...SCAN_OPTS, skipSiteContent: true });
    assert.ok(!skipping.candidates.some((c) => c.entityId === SITE_PIRATE));
    assert.strictEqual(skipping.skipped.site, 1);
    assert.deepStrictEqual(skipping.candidates, plain.candidates.filter((c) => c.entityId !== SITE_PIRATE));
    assert.strictEqual(scene.readCandidates(SYSTEM, { ...SCAN_OPTS, skipSiteContent: 1 }).reason, "INVALID_INPUT");
  });

  test("AS3 navyFactionOfProfile: catalog profiles, vendor navy profile names, others zero", () => {
    for (const [factionId, hulls] of Object.entries(NAVY_PROFILES_BY_FACTION_ID)) {
      assert.strictEqual(navyFactionOfProfile(hulls.battlecruiser), Number(factionId), hulls.battlecruiser);
    }
    assert.strictEqual(navyFactionOfProfile("parity_faction_warfare_entities_32972_state_battlecruiser"), CALDARI);
    assert.strictEqual(navyFactionOfProfile("parity_faction_warfare_entities_92135_imperial_bestower"), 500003);
    assert.strictEqual(navyFactionOfProfile("parity_faction_warfare_entities_90841_renouncer_punisher"), 0);
    assert.strictEqual(navyFactionOfProfile(null), 0);
  });

  test("AS4 ownerOf: attacker and member owner keys, null for strangers and the unavailable stub", () => {
    const settings = Object.freeze({ enabled: true, hostileBelowStanding: 0, vetoFriendlyTable: true,
      excludeKinds: Object.freeze(["lneTraffic"]), maxScanEntities: 2000, maxCandidates: 16, maxEngaged: 3,
      maxRepairs: 1, ledgerTtlMs: 10000, maxSweepPerCall: 4, repairQuarantineMs: 5000 });
    const clock = { now: () => 1000000 };
    const svc = createNpcHostility({ scene: fakeServiceScene(), friendly: () => true, settings, clock,
      standingRows: [{ fromId: CALDARI, toId: GURISTAS, standing: -9 }], nowMs: () => 0 });
    const scan = svc.scan({ systemId: SYSTEM, selfFactionId: CALDARI, center: { x: 0, y: 0, z: 0 }, rangeMeters: 1,
      probeEntityId: 101, excludeIds: [101, 102] });
    assert.deepStrictEqual(scan.hostiles.map((h) => h.entityId), [201]);
    assert.strictEqual(svc.scan({ systemId: SYSTEM, selfFactionId: CALDARI, center: { x: 0, y: 0, z: 0 },
      rangeMeters: 1, probeEntityId: 101, excludeIds: [], skipSiteContent: "yes" }).reason, "INVALID_INPUT");
    const sync = svc.sync({ ownerKey: "fleet:7", systemId: SYSTEM,
      attackers: [{ entityId: 101, targetId: 201 }, { entityId: 102, targetId: 0 }] });
    assert.deepStrictEqual(sync.engaged, [101]);
    assert.strictEqual(svc.ownerOf(101), "fleet:7");
    assert.strictEqual(svc.ownerOf(102), "fleet:7");
    assert.strictEqual(svc.ownerOf(201), null);
    assert.strictEqual(svc.ownerOf(999), null);
    assert.strictEqual(createUnavailableNpcHostility("disabled_by_config").ownerOf(101), null);
    assert.ok(NPC_HOSTILITY_METHODS.includes("ownerOf"));
    for (const name of NPC_HOSTILITY_METHODS) assert.strictEqual(typeof svc[name], "function", name);
  });

  test("AS6 readArmedNpcs marks foreign orders, LNE sides and player targets; strict engage keeps them", () => {
    const v = fakeVendor();
    const ids = new Set();
    const guard = { protect: (id) => ids.add(id), release: (id) => ids.delete(id), isProtected: (id) => ids.has(id) };
    const scene = createNpcHostilityScene({ requireGame: v.requireGame, attackLock: null, dormancyGuard: guard });
    const PLAYER_SHIP = 900;
    const profile = { definitionSnapshot: { profile: { profileID: STATE_BC_PROFILE } } };
    const raw = v.requireGame("space/runtime").exports.scenes.get(SYSTEM).dynamicEntities;
    raw.set(PLAYER_SHIP, { itemID: PLAYER_SHIP, kind: "ship", nativeNpc: false, position: { x: 0, y: 0, z: 0 },
      scope: "main", session: { characterID: 90000001 } });
    const controllers = v.requireGame("space/npc/npcService").exports;
    const addShip = (id, controller) => {
      raw.set(id, { itemID: id, kind: "ship", nativeNpc: true, position: { x: id, y: 0, z: 0 }, scope: "main",
        warFactionID: 0 });
      const c = { entityID: id, runtimeKind: "nativeCombat", behaviorOverrides: {}, manualOrder: null, ...profile,
        ...controller };
      const original = controllers.getControllerByEntityID;
      controllers.getControllerByEntityID = (x) => (x === id ? c : original(x));
    };
    addShip(401, { manualOrder: { type: "attack", targetID: PIRATE } });
    addShip(402, { manualOrder: { type: "attack", targetID: PLAYER_SHIP }, currentTargetID: PLAYER_SHIP });
    addShip(403, { currentTargetID: PLAYER_SHIP });
    addShip(404, { operatorKind: "lne" });
    addShip(405, { behaviorOverrides: { allowFriendlyNpcTargets: true } });
    addShip(406, { manualOrder: { type: "attack", targetID: PIRATE, lneHostility: true }, currentTargetID: PIRATE });
    const read = scene.readArmedNpcs(SYSTEM, ARMED_OPTS);
    const flags = Object.fromEntries(read.ships.map((s) => [s.entityId,
      [s.foreignOrder, s.lneSide, s.playerTarget]]));
    assert.deepStrictEqual(flags[STATE_BC], [false, false, false]);
    assert.deepStrictEqual(flags[401], [true, false, false], "dangerNPC order shape");
    assert.deepStrictEqual(flags[402], [true, false, true], "customs order shape");
    assert.deepStrictEqual(flags[403], [false, false, true]);
    assert.deepStrictEqual(flags[404], [false, true, false]);
    assert.deepStrictEqual(flags[405], [false, true, false]);
    assert.deepStrictEqual(flags[406], [false, false, false], "own order");

    const engage = (attackerId, extra) => scene.engage(SYSTEM, { attackerId, targetId: PIRATE,
      engagementKind: "lneHostility", targetEngaged: false, ...extra }).reason || "ok";
    assert.strictEqual(engage(401, { strictOrder: true }), "FOREIGN_ORDER");
    assert.strictEqual(engage(402, { strictOrder: true }), "FOREIGN_ORDER");
    assert.strictEqual(engage(403, { strictOrder: true }), "BUSY_PLAYER");
    assert.strictEqual(engage(406, { strictOrder: true }), "ok");
    assert.strictEqual(engage(401, {}), "ok", "without strictOrder a plain attack order is still replaced");
    assert.strictEqual(engage(403, {}), "ok");
  });

  test("AS7 service: targetFactionIds filters before the candidate cap, strictOrders reaches engage", () => {
    const settings = Object.freeze({ enabled: true, hostileBelowStanding: 0, vetoFriendlyTable: true,
      excludeKinds: Object.freeze([]), maxScanEntities: 2000, maxCandidates: 1, maxEngaged: 3,
      maxRepairs: 1, ledgerTtlMs: 10000, maxSweepPerCall: 4, repairQuarantineMs: 5000 });
    const base = fakeServiceScene();
    const engaged = [];
    const scene = { ...base,
      readCandidates: () => ({ ok: true, skipped: {}, candidates: [
        { entityId: 201, distanceMeters: 100, liveKind: null, hasFlag: false, ownOrder: false,
          vendorFactionId: 500002, ownerId: 0, corporationId: 0 },
        { entityId: 202, distanceMeters: 900, liveKind: null, hasFlag: false, ownOrder: false,
          vendorFactionId: GURISTAS, ownerId: 0, corporationId: 0 }] }),
      engage: (systemId, input) => {
        engaged.push(input);
        return base.engage(systemId, input);
      } };
    const svc = createNpcHostility({ scene, friendly: () => true, settings, clock: { now: () => 1000000 },
      standingRows: [{ fromId: CALDARI, toId: GURISTAS, standing: -9 }, { fromId: CALDARI, toId: 500002, standing: -9 }],
      nowMs: () => 0 });
    const input = { systemId: SYSTEM, selfFactionId: CALDARI, center: { x: 0, y: 0, z: 0 }, rangeMeters: 1,
      probeEntityId: 101, excludeIds: [101, 102] };
    assert.deepStrictEqual(svc.scan(input).hostiles.map((h) => h.entityId), [201]);
    assert.deepStrictEqual(svc.scan({ ...input, targetFactionIds: [GURISTAS] }).hostiles.map((h) => h.entityId),
      [202]);
    assert.strictEqual(svc.scan({ ...input, targetFactionIds: [0] }).reason, "INVALID_INPUT");
    assert.strictEqual(svc.sync({ ownerKey: "navyWatch:1", systemId: SYSTEM, strictOrders: "yes",
      attackers: [] }).reason, "INVALID_INPUT");
    svc.sync({ ownerKey: "navyWatch:1", systemId: SYSTEM, strictOrders: true,
      attackers: [{ entityId: 101, targetId: 202 }] });
    svc.sync({ ownerKey: "fleet:2", systemId: SYSTEM, attackers: [{ entityId: 102, targetId: 202 }] });
    assert.deepStrictEqual(engaged.map((e) => [e.attackerId, e.strictOrder]), [[101, true], [102, undefined]]);
  });

  test("AS5 vendor facts: npcEquipment exports getNpcWeaponModules, vendor faction wins only without a registry hit", () => {
    const text = fs.readFileSync(path.join(srcDir(), "space", "npc", "npcEquipment.js"), "utf8");
    assert.ok(/\nfunction getNpcWeaponModules\(entity\)/.test(text));
    assert.ok(/module\.exports = \{[\s\S]*\n {2}getNpcWeaponModules,/.test(text));
    const candidate = { ownerId: 98000001, corporationId: 1000127, vendorFactionId: GURISTAS };
    const empty = { chainOf: () => ({ ok: true, found: false }) };
    assert.strictEqual(factionOfCandidate(candidate, empty).factionId, GURISTAS);
    const knows = { chainOf: (ref) => (ref.characterId === 98000001
      ? { ok: true, found: true, factionId: CALDARI } : { ok: true, found: false }) };
    assert.deepStrictEqual(factionOfCandidate(candidate, knows), { factionId: CALDARI, source: "pilot" });
  });
};
