"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const seams = require("../../lib/adapter/highsecTrafficScene");
const owner = require("../../lib/adapter/trafficOwner");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const SYSTEM = 30000144;
const GATE = { kind: "stargate", itemID: 50001, radius: 15000, position: { x: 1e9, y: 0, z: 0 } };
const CORP = 98000011;
const CHAR = 140000001;
const NO_CORP = 98000099;
const THROW_CORP = 98000077;

function readSource(rel) {
  return fs.readFileSync(path.join(SERVER_SRC, rel), "utf8").replace(/\r\n/g, "\n");
}

function block(src, name) {
  const start = src.indexOf(`\nfunction ${name}(`);
  assert.ok(start >= 0, `function ${name}`);
  const end = src.indexOf("\nfunction ", start + 1);
  return src.slice(start, end < 0 ? src.length : end);
}

function fakeGame() {
  const calls = { spawn: [], publish: [], order: [], peek: [], corp: [] };
  const byId = new Map();
  const records = new Map();
  let nextId = 9000;
  const scene = {
    staticEntities: [GATE],
    dynamicEntities: byId,
    getEntityByID: (id) => byId.get(id) || (id === GATE.itemID ? GATE : null),
    broadcastAddBalls: (list) => {
      calls.order.push(["publish", list.map((e) => [e.itemID, e.corporationID])]);
      calls.publish.push(list.map((e) => e.itemID));
    },
  };
  const mods = {
    "space/runtime": { scenes: new Map([[SYSTEM, scene]]), isSolarSystemSceneLoaded: (id) => id === SYSTEM },
    "space/npc/nativeNpcService": {
      spawnNativeNpcEntityInSystem(systemId, options) {
        calls.spawn.push(options);
        calls.order.push(["spawn"]);
        nextId += 1;
        const entity = { itemID: nextId, kind: "ship", nativeNpc: true, operatorKind: options.operatorKind,
          position: { x: 0, y: 0, z: 0 }, bounty: 0, ownerID: options.ownerIDOverride || 1000129,
          corporationID: 1000129 };
        byId.set(nextId, entity);
        records.set(nextId, { entityID: nextId, transient: true, operatorKind: options.operatorKind, bounty: 0 });
        return { success: true, data: { entity } };
      },
    },
    "space/npc/npcService": {
      destroyNpcControllerByEntityID(id) {
        byId.delete(id);
        return { success: true };
      },
    },
    "space/npc/nativeNpcStore": {
      listNativeControllersForSystem: () => [],
      getNativeEntity: (id) => (records.has(id) ? { ...records.get(id) } : null),
      upsertNativeEntity: (record) => {
        records.set(record.entityID, { ...record });
        return { success: true };
      },
    },
    "space/npc/npcRuntime": { warpToPoint: () => ({ success: true }) },
    "space/npc/pirateHullProfiles": { resolveFactionHullProfileID: () => null },
    "space/worldData": { getStargatesForSystem: () => [], getStationsForSystem: () => [],
      getAsteroidBeltsForSystem: () => [] },
    "services/character/characterState": {
      peekCharacterRecord: (id) => {
        calls.peek.push(id);
        return id === CHAR ? { characterID: CHAR } : null;
      },
    },
    "services/corporation/corporationState": {
      getCorporationRecord: (id) => {
        calls.corp.push(id);
        if (id === THROW_CORP) throw new Error("alliance recovery failed");
        return id === CORP || id === CHAR ? { corporationID: id } : null;
      },
    },
  };
  return { calls, mods, scene, byId };
}

function adapterOf(g) {
  const { createAdapter } = require("../../lib/adapter");
  const fakeSrc = path.join(path.sep, "fake-evejs", "src");
  const cache = {};
  for (const [rel, exp] of Object.entries(g.mods)) cache[path.join(fakeSrc, `${rel}.js`)] = { exports: exp };
  const adapter = createAdapter({ moduleApi: { _cache: cache } });
  assert.strictEqual(adapter.setServerSrc(fakeSrc).ok, true);
  const tools = adapter.getHighsecTrafficScene();
  assert.strictEqual(tools.ok, true, JSON.stringify(tools));
  return tools.seam;
}

const SPEC = Object.freeze({ profileId: "ore_mining_badger_hauler", gateId: GATE.itemID, spawnOffsetMeters: 3000 });

module.exports = ({ test }) => {
  test("TSO1 vendor facts: crimewatch reads npcEntityType before the owner, the owner override changes only ownerID, "
    + "slim ownerID / corpID from the entity, loot right only for a character owner, killmail corporation first", () => {
    const actor = block(readSource("services/security/crimewatchState.js"), "getEntityActorKind");
    const npcAt = actor.indexOf("npcEntityType");
    const ownerAt = actor.indexOf("resolveEntityPlayerCharacterID(entity)");
    assert.ok(npcAt >= 0 && ownerAt > npcAt, "npcEntityType is checked before the owner");
    assert.ok(block(readSource("services/security/crimewatchState.js"), "resolveEntityPlayerCharacterID")
      .includes("return resolveCharacterRecord(ownerID) ? ownerID : 0"), "an owner is a player only with a record");
    const npc = readSource("space/npc/nativeNpcService.js");
    assert.ok(npc.includes("ownerID: ownerIDOverride ||"), "ownerIDOverride");
    assert.ok(npc.includes("corporationID: identity.corporationID"), "the corporation stays the profile one");
    const destiny = readSource("space/destiny/index.js");
    assert.ok(destiny.includes("[\"ownerID\", entity.ownerID || 0]"), "slim ownerID");
    assert.ok(destiny.includes("[\"corpID\", entity.corporationID || 0]"), "slim corpID");
    assert.ok(readSource("services/_shared/spaceLootEntitlement.js").includes("if (!isPlayerCharacterOwner(ownerID))"),
      "a wreck of a non-character owner is free");
    const victim = block(readSource("space/combat/killmailTracker.js"), "resolveVictimIdentity");
    const corpAt = victim.lastIndexOf("targetEntity.corporationID");
    assert.ok(corpAt >= 0 && victim.indexOf("targetEntity.ownerID", corpAt) > corpAt,
      "the killmail reads the entity corporation before the owner");
  });

  test("TSO2 spawnCivilian with ownerId through the real createAdapter: a corporation is the override, a character "
    + "is refused, no ownerId = the old options; readTrafficOwner verdicts and the consumer entries", () => {
    const g = fakeGame();
    const seam = adapterOf(g);
    const base = seam.spawnCivilian(SYSTEM, SPEC);
    assert.deepStrictEqual(base, { ok: true, entityId: 9001 });
    const plain = g.calls.spawn[0];
    assert.ok(!("ownerIDOverride" in plain));

    const corp = seam.spawnCivilian(SYSTEM, { ...SPEC, ownerId: CORP });
    assert.deepStrictEqual(corp, { ok: true, entityId: 9002, owner: { applied: true } });
    const withOwner = g.calls.spawn[1];
    assert.deepStrictEqual([withOwner.ownerIDOverride, withOwner.operatorKind], [CORP, "lneTraffic"]);
    const { ownerIDOverride, ...rest } = withOwner;
    assert.strictEqual(ownerIDOverride, CORP);
    assert.deepStrictEqual(rest, plain, "only the override differs");
    assert.strictEqual(g.byId.get(9002).corporationID, 1000129, "without corporationId the entity is untouched");

    const char = seam.spawnCivilian(SYSTEM, { ...SPEC, ownerId: CHAR });
    assert.deepStrictEqual(char, { ok: true, entityId: 9003, owner: { applied: false, reason: "OWNER_IS_CHARACTER" } });
    assert.ok(!("ownerIDOverride" in g.calls.spawn[2]), "a character id is never the owner");
    assert.deepStrictEqual(g.calls.spawn[2], plain);

    for (const bad of [{ ownerId: 0 }, { ownerId: "98000011" }, { ownerId: 1.5 }, { corporationId: CORP },
      { ownerId: CORP, corporationId: CORP + 1 }]) {
      assert.deepStrictEqual(seam.spawnCivilian(SYSTEM, { ...SPEC, ...bad }), { ok: false, reason: "INVALID_INPUT" },
        JSON.stringify(bad));
    }
    assert.strictEqual(g.calls.spawn.length, 3, "no vendor call for a refused spec");

    assert.deepStrictEqual(seam.readTrafficOwner(CORP), { ok: true, usable: true, reason: "OK" });
    assert.deepStrictEqual(seam.readTrafficOwner(CHAR), { ok: true, usable: false, reason: "OWNER_IS_CHARACTER" });
    assert.ok(!g.calls.corp.includes(CHAR), "a character is not looked up as a corporation");
    assert.deepStrictEqual(seam.readTrafficOwner(NO_CORP), { ok: true, usable: false, reason: "NO_CORPORATION" });
    assert.deepStrictEqual(seam.readTrafficOwner(THROW_CORP), { ok: false, reason: "READ_FAILED",
      detail: "alliance recovery failed" });
    assert.deepStrictEqual(seam.readTrafficOwner(0), { ok: false, reason: "INVALID_INPUT" });
    assert.deepStrictEqual(owner.ownerVerdictFrom(null, null, CORP), { ok: false, reason: "SEAM_UNAVAILABLE" });
    assert.deepStrictEqual(owner.isCharacterFrom({ peekCharacterRecord: () => { throw new Error("x"); } }, CORP),
      { ok: false, reason: "READ_FAILED", detail: "x" });

    const blind = seams.createHighsecTrafficScene({ requireGame: (rel) => (rel.startsWith("services/")
      ? { ok: false } : { ok: true, exports: g.mods[rel] }), getNpcSpawn: () => null, getHuntScene: () => null });
    assert.deepStrictEqual(blind.readTrafficOwner(CORP), { ok: false, reason: "SEAM_UNAVAILABLE" });
    assert.deepStrictEqual(seams.OWNER_PATHS, owner.OWNER_PATHS);
    assert.ok(!Object.values(seams.PATHS).includes(owner.OWNER_PATHS.character), "not a required scene path");
    for (const [key, fns] of Object.entries(owner.OWNER_FUNCTIONS)) {
      for (const fn of fns) {
        const hits = GAME_MODULES.filter((e) => e.path === owner.OWNER_PATHS[key])
          .flatMap((e) => e.symbols.filter((s) => s.name === fn));
        assert.ok(hits.some((s) => s.consumers.includes("highsecTraffic.owner")), `${key}.${fn}`);
        assert.ok(hits.every((s) => !s.consumers.includes("highsecTraffic")), `${key}.${fn} not the module consumer`);
      }
    }
  });

  test("TSO6 corporationId: the entity corporation is set after spawnShip and before publish; a missing entity "
    + "publishes on with corporation false; a character owner leaves the entity untouched", () => {
    const g = fakeGame();
    const seam = adapterOf(g);
    const r = seam.spawnCivilian(SYSTEM, { ...SPEC, ownerId: CORP, corporationId: CORP });
    assert.deepStrictEqual(r, { ok: true, entityId: 9001, owner: { applied: true, corporation: true } });
    assert.deepStrictEqual(g.calls.order, [["spawn"], ["publish", [[9001, CORP]]]], "corporation before publish");
    assert.strictEqual(g.byId.get(9001).ownerID, CORP);

    const char = seam.spawnCivilian(SYSTEM, { ...SPEC, ownerId: CHAR, corporationId: CHAR });
    assert.deepStrictEqual(char.owner, { applied: false, reason: "OWNER_IS_CHARACTER" });
    assert.strictEqual(g.byId.get(char.entityId).corporationID, 1000129);

    const getEntity = g.scene.getEntityByID;
    let hidden = false;
    g.scene.getEntityByID = (id) => {
      if (id === 9003 && !hidden) {
        hidden = true;
        return null;
      }
      return getEntity(id);
    };
    const lost = seam.spawnCivilian(SYSTEM, { ...SPEC, ownerId: CORP, corporationId: CORP });
    assert.deepStrictEqual(lost, { ok: true, entityId: 9003, owner: { applied: true, corporation: false } });
    assert.deepStrictEqual(g.calls.publish.at(-1), [9003]);
  });
};
