"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { createCustomsOwnerScene, SCENE_ANCHORS, MODULE_PATHS, checkSceneAnchors } = require("../../lib/adapter/customsOwnerScene");
const { runPresentationPass, planSceneChanges, normalizePresentationConfig, PRESENTATION_DEFAULTS } =
  require("../../lib/customsOffices/presentation");
const { buildCustomsOfficesStatusView, STATUS_VIEW_ID } = require("../../lib/customsOffices/statusView");
const { createViewRegistry } = require("../../lib/observer/views");
const { createCustomsOfficesService } = require("../../lib/customsOffices/service");
const { normalizeCustomsConfig } = require("../../lib/customsOffices/policy");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SERVER_SRC = path.resolve(MOD_DIR, "..", "..", "server", "src");

const OFFSET = 1_200_000_000_000;
const INTERBUS = 1000148;
const GROUP = 1025;
const SYS_A = 30000001;
const SYS_B = 30000002;
const SYS_EMPTY = 30000003;
const ABYSS_SYS = 32000001;
const ABYSS_KEY = "abyssal-run:7";
const PIRATE_CORP = 1000127;
const EMPIRE_CORP = 1000035;
const PLAYER_CORP = 98000001;
const KNOWN = new Set([PIRATE_CORP, EMPIRE_CORP]);

const OWNERS = new Map([
  [SYS_A, Object.freeze({ systemId: SYS_A, factionId: 500010, corporationId: PIRATE_CORP, allianceId: 0,
    ownerKind: "pirate", source: "WORLD_ROW" })],
  [SYS_B, Object.freeze({ systemId: SYS_B, factionId: 500001, corporationId: EMPIRE_CORP, allianceId: 0,
    ownerKind: "empire", source: "OWN_SPACE" })],
]);

const toInt = (v, fallback) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : fallback);

function vendorOffice(planetId, systemId, extra = {}) {
  return { itemID: OFFSET + planetId, typeID: 4318, groupID: GROUP, ownerID: INTERBUS, corporationID: INTERBUS,
    solarSystemID: systemId, planetID: planetId, ...extra };
}

function entityOf(orbital) {
  return {
    kind: "orbital",
    itemID: toInt(orbital.itemID, 0),
    typeID: toInt(orbital.typeID, 0),
    groupID: toInt(orbital.groupID, 0),
    ownerID: toInt(orbital.ownerID, 0),
    corporationID: toInt(orbital.corporationID, toInt(orbital.ownerID, 0)),
    allianceID: toInt(orbital.allianceID, 0),
    systemID: toInt(orbital.solarSystemID, 0),
    planetID: toInt(orbital.planetID, 0),
  };
}

function fakeScene(systemId, records, { players = 1, throwOnBroadcast = false, sceneKey = null } = {}) {
  const scene = {
    systemID: systemId,
    sceneKey,
    sessions: new Map(),
    staticEntities: [],
    staticEntitiesByID: new Map(),
    broadcasts: [],
    addStaticEntity(entity) {
      this.staticEntities.push(entity);
      this.staticEntitiesByID.set(entity.itemID, entity);
    },
    getEntityByID(id) {
      return this.staticEntitiesByID.get(Number(id)) || null;
    },
    broadcastSlimItemChanges(entities) {
      if (throwOnBroadcast) throw new Error("broadcast failed");
      this.broadcasts.push(entities.map((e) => [e.itemID, e.ownerID, e.corporationID, e.allianceID]));
      return entities.length;
    },
  };
  for (let k = 0; k < players; k += 1) scene.sessions.set(k + 1, { clientID: k + 1 });
  scene.addStaticEntity({ kind: "station", itemID: 60000001, ownerID: INTERBUS, groupID: 15, planetID: 0 });
  for (const r of records) scene.addStaticEntity(entityOf(r));
  return scene;
}

class FakeSceneRegistry extends Map {
  normalizeKey(key) {
    if (typeof key === "number") return key > 0 ? `solar-system:${Math.trunc(key)}` : "";
    if (typeof key === "string" && /^\d+$/.test(key.trim())) return `solar-system:${Number(key)}`;
    return key;
  }

  get(key) {
    return super.get(this.normalizeKey(key));
  }

  has(key) {
    return super.has(this.normalizeKey(key));
  }

  set(key, value) {
    return super.set(this.normalizeKey(key), value);
  }

  delete(key) {
    return super.delete(this.normalizeKey(key));
  }
}

function fakeGame(scenes) {
  const registry = new FakeSceneRegistry();
  for (const s of scenes) registry.set(s.sceneKey || s.systemID, s);
  const runtime = { scenes: registry };
  const orbitals = {
    GROUP_PLANETARY_CUSTOMS_OFFICES: GROUP,
    DEFAULT_CUSTOMS_OFFICE_OWNER_ID: INTERBUS,
    DEFAULT_CUSTOMS_OFFICE_ITEM_ID_OFFSET: OFFSET,
  };
  const byPath = { [MODULE_PATHS.runtime]: runtime, [MODULE_PATHS.orbitals]: orbitals };
  const requireGame = (p) => (byPath[p] ? { ok: true, exports: byPath[p] } : { ok: false, reason: "NOT_FOUND" });
  return { runtime, orbitals, adapter: createCustomsOwnerScene({ requireGame }) };
}

const lookupOf = (map) => (systemId) => map.get(systemId) || null;

function ownerOf(scene, itemId) {
  const e = scene.getEntityByID(itemId);
  return [e.ownerID, e.corporationID, e.allianceID];
}

module.exports = ({ test, skip }) => {
  test("CO11 customs presentation: owner change updates loaded office entities with one broadcast per scene", () => {
    const a = fakeScene(SYS_A, [vendorOffice(40000001, SYS_A), vendorOffice(40000002, SYS_A)]);
    const empty = fakeScene(SYS_EMPTY, [vendorOffice(40000031, SYS_EMPTY)], { players: 0 });
    const abyss = fakeScene(ABYSS_SYS, [vendorOffice(40000041, ABYSS_SYS)], { sceneKey: ABYSS_KEY });
    const { adapter, runtime } = fakeGame([a, empty, abyss]);
    assert.deepStrictEqual([...runtime.scenes.keys()], [`solar-system:${SYS_A}`, `solar-system:${SYS_EMPTY}`,
      ABYSS_KEY]);
    const owners = new Map([[SYS_A, OWNERS.get(SYS_A)], [SYS_EMPTY, OWNERS.get(SYS_A)],
      [ABYSS_SYS, OWNERS.get(SYS_A)]]);
    const r = runPresentationPass({ scenes: adapter, lookup: lookupOf(owners), knownOwnerIds: KNOWN });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(abyss.broadcasts, []);
    assert.deepStrictEqual(ownerOf(abyss, OFFSET + 40000041), [INTERBUS, INTERBUS, 0]);
    assert.strictEqual(r.scenes, 1);
    assert.strictEqual(r.updated, 2);
    assert.strictEqual(r.broadcasts, 1);
    assert.deepStrictEqual(a.broadcasts, [[[OFFSET + 40000001, PIRATE_CORP, PIRATE_CORP, 0],
      [OFFSET + 40000002, PIRATE_CORP, PIRATE_CORP, 0]]]);
    assert.deepStrictEqual(ownerOf(a, OFFSET + 40000001), [PIRATE_CORP, PIRATE_CORP, 0]);
    assert.strictEqual(a.getEntityByID(60000001).ownerID, INTERBUS);
    assert.deepStrictEqual(empty.broadcasts, []);
    assert.deepStrictEqual(ownerOf(empty, OFFSET + 40000031), [INTERBUS, INTERBUS, 0]);
  });

  test("CO12 customs presentation: no change and foreign owners give zero broadcasts; scene budget rotates", () => {
    const a = fakeScene(SYS_A, [
      vendorOffice(40000001, SYS_A, { ownerID: PIRATE_CORP, corporationID: PIRATE_CORP }),
      vendorOffice(40000002, SYS_A, { itemID: 9000000001, ownerID: PLAYER_CORP, corporationID: PLAYER_CORP }),
      vendorOffice(40000003, SYS_A, { ownerID: PLAYER_CORP, corporationID: PLAYER_CORP }),
    ]);
    const { adapter } = fakeGame([a]);
    const r = runPresentationPass({ scenes: adapter, lookup: lookupOf(OWNERS), knownOwnerIds: KNOWN });
    assert.deepStrictEqual([r.ok, r.updated, r.broadcasts, r.foreign], [true, 0, 0, 1]);
    assert.deepStrictEqual(a.broadcasts, []);
    assert.deepStrictEqual(ownerOf(a, 9000000001), [PLAYER_CORP, PLAYER_CORP, 0]);
    assert.deepStrictEqual(ownerOf(a, OFFSET + 40000003), [PLAYER_CORP, PLAYER_CORP, 0]);

    const ids = [30000010, 30000011, 30000012];
    const many = fakeGame(ids.map((id, k) => fakeScene(id, [vendorOffice(40000100 + k, id)]))).adapter;
    const all = new Map(ids.map((id) => [id, OWNERS.get(SYS_A)]));
    const first = runPresentationPass({ scenes: many, lookup: lookupOf(all), knownOwnerIds: KNOWN,
      cfg: { maxScenesPerPass: 2 } });
    assert.deepStrictEqual([first.scenes, first.updated, first.truncated, first.nextCursor], [2, 2, true, 30000011]);
    const second = runPresentationPass({ scenes: many, lookup: lookupOf(all), knownOwnerIds: KNOWN,
      cfg: { maxScenesPerPass: 2 }, cursor: first.nextCursor });
    assert.deepStrictEqual([second.scenes, second.updated, second.nextCursor], [2, 1, 30000010]);
    assert.deepStrictEqual(normalizePresentationConfig({ presentationRefreshMs: 1, maxScenesPerPass: "x" }),
      PRESENTATION_DEFAULTS);
    assert.deepStrictEqual(planSceneChanges({ entities: [], consts: null }), { ok: false, reason: "INVALID_INPUT" });
  });

  test("CO13 customs presentation: damaged office row and a stale previous owner get the current owner", () => {
    const damagedRow = vendorOffice(40000021, SYS_B, { armorDamage: 0.4, state: 2, allianceID: 0 });
    const a = fakeScene(SYS_B, [damagedRow, vendorOffice(40000022, SYS_B, { ownerID: PIRATE_CORP,
      corporationID: PIRATE_CORP })]);
    const { adapter } = fakeGame([a]);
    const r = runPresentationPass({ scenes: adapter, lookup: lookupOf(OWNERS), knownOwnerIds: KNOWN });
    assert.deepStrictEqual([r.updated, r.broadcasts], [2, 1]);
    assert.deepStrictEqual(ownerOf(a, OFFSET + 40000021), [EMPIRE_CORP, EMPIRE_CORP, 0]);
    assert.deepStrictEqual(ownerOf(a, OFFSET + 40000022), [EMPIRE_CORP, EMPIRE_CORP, 0]);
    assert.strictEqual(a.getEntityByID(OFFSET + 40000021).typeID, 4318);
    assert.strictEqual(a.broadcasts[0].length, 2);
  });

  test("CO14 customs presentation: inactive module and restore pass bring InterBus back; status view", () => {
    const a = fakeScene(SYS_A, [vendorOffice(40000001, SYS_A, { ownerID: PIRATE_CORP, corporationID: PIRATE_CORP })]);
    const idle = fakeScene(SYS_EMPTY, [vendorOffice(40000031, SYS_EMPTY, { ownerID: EMPIRE_CORP,
      corporationID: EMPIRE_CORP })], { players: 0 });
    const broken = fakeScene(SYS_B, [vendorOffice(40000021, SYS_B)], { throwOnBroadcast: true });
    const abyss = fakeScene(ABYSS_SYS, [vendorOffice(40000041, ABYSS_SYS, { ownerID: PIRATE_CORP,
      corporationID: PIRATE_CORP })], { sceneKey: ABYSS_KEY });
    const { adapter } = fakeGame([a, idle, broken, abyss]);
    const inactive = runPresentationPass({ scenes: adapter, lookup: () => null, knownOwnerIds: KNOWN });
    assert.deepStrictEqual([inactive.scenes, inactive.updated, inactive.broadcasts], [2, 1, 1]);
    assert.deepStrictEqual(ownerOf(a, OFFSET + 40000001), [INTERBUS, INTERBUS, 0]);
    assert.deepStrictEqual(ownerOf(idle, OFFSET + 40000031), [EMPIRE_CORP, EMPIRE_CORP, 0]);
    const restore = runPresentationPass({ scenes: adapter, lookup: lookupOf(OWNERS), knownOwnerIds: KNOWN,
      restore: true });
    assert.deepStrictEqual([restore.scenes, restore.updated, restore.failed], [3, 1, 0]);
    assert.deepStrictEqual(ownerOf(idle, OFFSET + 40000031), [INTERBUS, INTERBUS, 0]);
    assert.deepStrictEqual(ownerOf(abyss, OFFSET + 40000041), [PIRATE_CORP, PIRATE_CORP, 0]);
    const failing = runPresentationPass({ scenes: adapter, lookup: lookupOf(OWNERS), knownOwnerIds: KNOWN });
    assert.deepStrictEqual([failing.ok, failing.failed, failing.broadcasts, failing.updated], [true, 1, 1, 1]);
    assert.deepStrictEqual(ownerOf(broken, OFFSET + 40000021), [INTERBUS, INTERBUS, 0]);
    const noGame = createCustomsOwnerScene({ requireGame: () => ({ ok: false }) });
    assert.deepStrictEqual(runPresentationPass({ scenes: noGame, lookup: () => null }),
      { ok: false, reason: "SEAM_UNAVAILABLE" });
    const onlyAbyss = fakeGame([fakeScene(ABYSS_SYS, [], { sceneKey: ABYSS_KEY })]).adapter;
    assert.deepStrictEqual(runPresentationPass({ scenes: onlyAbyss, lookup: () => null }),
      { ok: false, reason: "DRIFT" });
    assert.strictEqual(onlyAbyss.listLoadedScenes().reason, "DRIFT");
    const noScenes = runPresentationPass({ scenes: fakeGame([]).adapter, lookup: () => null });
    assert.deepStrictEqual([noScenes.ok, noScenes.scenes], [true, 0]);

    const views = createViewRegistry();
    const view = buildCustomsOfficesStatusView({
      getStatus: () => ({ active: true, ownedSystems: 2, lastRebuildAt: 1000, lastError: null,
        overlayInstalled: true }),
      listOwners: () => OWNERS.values(),
      getPresentation: () => ({ lastPassAt: 2000, updated: 3 }),
      factionName: (id) => (id === 500010 ? "Guristas Pirates" : null),
    });
    assert.strictEqual(views.registerView(STATUS_VIEW_ID, view).ok, true);
    const data = view.getData();
    assert.deepStrictEqual([data.available, data.ownedSystems, data.factions.length], [true, 2, 2]);
    assert.deepStrictEqual(data.factions.map((f) => [f.factionId, f.systems, f.worldRow, f.ownSpace, f.name]),
      [[500001, 1, 0, 1, null], [500010, 1, 1, 0, "Guristas Pirates"]]);
    assert.deepStrictEqual(data.presentation, { lastPassAt: 2000, updated: 3 });
    const down = buildCustomsOfficesStatusView({ getStatus: () => { throw new Error("x"); } }).getData();
    assert.deepStrictEqual(down, { available: false, reason: "CUSTOMS_OFFICES_STATUS_UNAVAILABLE" });
  });

  test("CO16 customs service: presentation timer pass, status and restore to InterBus on stop", () => {
    const a = fakeScene(SYS_A, [vendorOffice(40000001, SYS_A)]);
    const { adapter } = fakeGame([a]);
    const timers = [];
    const service = createCustomsOfficesService({
      cfg: normalizeCustomsConfig({ enabled: true }),
      presentationCfg: { presentationRefreshMs: 5000 },
      customsScene: adapter,
      knownOwnerIds: KNOWN,
      setTimer: (fn, ms) => {
        const h = { fn, ms, cancelled: false, cancel() { this.cancelled = true; } };
        timers.push(h);
        return h;
      },
      now: () => 1000,
    });
    service.start();
    const tick = timers.find((t) => t.ms === 5000);
    assert.ok(tick, "presentation timer armed with presentationRefreshMs");
    assert.strictEqual(service.presentationPass().updated, 0);
    const pirate = new Map([[SYS_A, OWNERS.get(SYS_A)]]);
    assert.strictEqual(runPresentationPass({ scenes: adapter, lookup: lookupOf(pirate), knownOwnerIds: KNOWN })
      .updated, 1);
    tick.fn();
    assert.deepStrictEqual(ownerOf(a, OFFSET + 40000001), [INTERBUS, INTERBUS, 0]);
    const ticks = timers.filter((t) => t.ms === 5000);
    assert.strictEqual(ticks.length, 2);
    const st = service.getStatus();
    assert.deepStrictEqual([st.presentation.enabled, st.presentation.passes, st.presentation.updated], [true, 2, 1]);
    runPresentationPass({ scenes: adapter, lookup: lookupOf(pirate), knownOwnerIds: KNOWN });
    service.stop();
    assert.deepStrictEqual(ownerOf(a, OFFSET + 40000001), [INTERBUS, INTERBUS, 0]);
    assert.strictEqual(service.getStatus().presentation.restored, 1);
    assert.strictEqual(ticks[1].cancelled, true);
    assert.deepStrictEqual(service.listOwners(), []);
  });

  test("CO15 vendor facts: scene seam anchors for customs office presentation present once in server/src", () => {
    if (!fs.existsSync(SERVER_SRC)) return skip("CO15 customs scene vendor facts", "server/src not found");
    assert.strictEqual(SCENE_ANCHORS.length, 13);
    for (const a of SCENE_ANCHORS) {
      const text = fs.readFileSync(path.join(SERVER_SRC, a.file), "utf8").replace(/\r\n/g, "\n");
      assert.strictEqual(text.split(a.text).length - 1, 1, `${a.file}: ${a.text}`);
    }
    const read = (file) => fs.readFileSync(path.join(SERVER_SRC, file), "utf8");
    assert.deepStrictEqual(checkSceneAnchors(read), { ok: true });
    return undefined;
  });
};
