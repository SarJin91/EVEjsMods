"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const seams = require("../../lib/adapter/highsecTrafficScene");
const { MINING_SITES_PATH, isPublicInstance, readMiningSites } = require("../../lib/adapter/miningSites");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const REPO = path.resolve(MOD_DIR, "..", "..");
const SERVER_SRC = path.join(REPO, "server", "src");
const SYS = 30000144;
const BELT = 40001;
const OPTS = Object.freeze({ families: Object.freeze(["ore", "moon_r4"]), maxSites: 8, minRocks: 3 });

function readSource(rel) {
  return fs.readFileSync(path.join(SERVER_SRC, rel), "utf8").replace(/\r\n/g, "\n");
}

function block(src, name) {
  const start = src.indexOf(`\nfunction ${name}(`);
  assert.ok(start >= 0, `function ${name}`);
  const end = src.indexOf("\nfunction ", start + 1);
  return src.slice(start, end < 0 ? src.length : end);
}

const PUBLIC = Object.freeze({ visibilityScope: "public", characterID: null, corporationID: null, fleetID: null,
  missionOwnerCharacterID: null, sharedWithCharacterIDs: [], metadata: {} });

function summary(instanceID, siteFamily, extra) {
  const more = extra || {};
  return { instanceID, siteFamily, siteKind: more.siteKind || "anomaly", instanceScope: "shared",
    position: { x: 1, y: 2, z: 3 }, ownership: { ...PUBLIC, ...(more.ownership || {}) },
    runtimeFlags: more.runtimeFlags || {}, metadata: more.metadata || {} };
}

function siteRock(itemID, siteId, x, z) {
  return { itemID, kind: "asteroid", radius: 400, position: { x, y: 0, z }, dungeonMaterializedMiningRock: true,
    dungeonSiteInstanceID: siteId };
}

function rig(o) {
  const opts = o || {};
  const calls = [];
  const list = [
    summary(1, "ore"),
    summary(2, "moon_r4", { metadata: { privateMoonOreAnomaly: true } }),
    summary(3, "ore", { ownership: { visibilityScope: "private" } }),
    summary(4, "ore", { ownership: { characterID: 91 } }),
    summary(5, "ore", { ownership: { corporationID: 98000001 } }),
    summary(6, "ore", { ownership: { fleetID: 77 } }),
    summary(7, "ore", { ownership: { missionOwnerCharacterID: 92 } }),
    summary(8, "ore", { ownership: { sharedWithCharacterIDs: [5] } }),
    summary(9, "ore", { siteKind: "mission" }),
    summary(10, "combat"),
    summary(11, "ore"),
  ];
  const statics = [
    siteRock(801, 1, 1e7 - 1000, 0), siteRock(802, 1, 1e7, 300), siteRock(803, 1, 1e7 + 1000, 600),
    { itemID: 800, kind: "asteroid", radius: 9000, position: { x: 1e7, y: 0, z: 0 }, generatedMiningSiteAnchor: true,
      dungeonMaterializedMiningRock: true, dungeonSiteInstanceID: 1 },
    siteRock(811, 2, 2e7, 0), siteRock(812, 2, 2e7, 900), siteRock(813, 2, 2e7, 1800), siteRock(814, 2, 2e7, 2700),
    ...[3, 4, 5, 6, 7, 8, 9, 10].flatMap((id) => [0, 1, 2].map((k) => siteRock(900 + id * 10 + k, id, id * 1e7, k))),
    siteRock(1111, 11, 11e7, 0),
    { itemID: 701, kind: "asteroid", radius: 500, beltID: BELT, position: { x: 3e8, y: 0, z: 0 } },
    { itemID: 702, kind: "asteroid", radius: 500, beltID: BELT, position: { x: 3e8 + 1000, y: 0, z: 0 } },
  ];
  const scene = { staticEntities: statics, staticEntitiesByID: new Map(statics.map((e) => [e.itemID, e])),
    dynamicEntities: new Map(), getEntityByID: () => null };
  const runtime = { listActiveInstancesBySystem: (...args) => {
    calls.push(args);
    return list;
  } };
  const mods = {
    "space/runtime": { scenes: new Map([[SYS, scene]]), isSolarSystemSceneLoaded: (id) => opts.loaded !== false
      && id === SYS },
    "space/npc/nativeNpcService": { spawnNativeNpcEntityInSystem: () => ({ success: false }) },
    "space/npc/npcService": { destroyNpcControllerByEntityID: () => ({ success: true }) },
    "space/npc/nativeNpcStore": { listNativeControllersForSystem: () => [], getNativeEntity: () => null,
      upsertNativeEntity: () => ({ success: true }) },
    "space/npc/npcRuntime": { warpToPoint: () => ({ success: true }) },
    [MINING_SITES_PATH]: runtime,
  };
  const { createAdapter } = require("../../lib/adapter");
  const fakeSrc = path.join(path.sep, "fake-evejs", "src");
  const cache = {};
  for (const [rel, exports] of Object.entries(mods)) cache[path.join(fakeSrc, `${rel}.js`)] = { exports };
  const adapter = createAdapter({ moduleApi: { _cache: cache } });
  assert.strictEqual(adapter.setServerSrc(fakeSrc).ok, true);
  const tools = adapter.getHighsecTrafficScene();
  assert.strictEqual(tools.ok, true, JSON.stringify(tools));
  return { seam: tools.seam, calls, scene };
}

module.exports = ({ test }) => {
  test("MS1 public ore and moon anomalies through createAdapter: owner, share, private scope and mission skip with "
    + "counters, a foreign family is not counted, too few rocks is bare, the moon template marker passes; site rocks "
    + "by instance without the anchor or belt rocks; refusals", () => {
    const r = rig();
    const read = r.seam.readMiningSites(SYS, OPTS);
    assert.deepStrictEqual(r.calls, [[SYS]]);
    assert.deepStrictEqual(read, { ok: true, read: 11, skipped: { owned: 6, mission: 1, bare: 1 }, sites: [
      { instanceId: 1, family: "ore", position: { x: 1e7, y: 0, z: 300 }, rockCount: 3 },
      { instanceId: 2, family: "moon_r4", position: { x: 2e7, y: 0, z: 1350 }, rockCount: 4 }] });
    assert.deepStrictEqual(r.seam.readMiningSites(SYS, { ...OPTS, maxSites: 1 }).sites.map((s) => s.instanceId), [1]);
    assert.deepStrictEqual(r.seam.readMiningSites(SYS, { ...OPTS, minRocks: 1 }).skipped,
      { owned: 6, mission: 1, bare: 0 });

    const rocks = r.seam.readSiteRocks(SYS, 1, { maxRocks: 16 });
    assert.deepStrictEqual(rocks, { ok: true, rocks: [
      { itemId: 801, position: { x: 1e7 - 1000, y: 0, z: 0 }, radius: 400 },
      { itemId: 802, position: { x: 1e7, y: 0, z: 300 }, radius: 400 },
      { itemId: 803, position: { x: 1e7 + 1000, y: 0, z: 600 }, radius: 400 }] });
    assert.deepStrictEqual(r.seam.readBeltRocks(SYS, BELT, { maxRocks: 16 }).rocks.map((x) => x.itemId), [701, 702]);
    assert.deepStrictEqual(r.seam.readSiteRocks(SYS, BELT, { maxRocks: 16 }), { ok: true, rocks: [] });
    assert.deepStrictEqual(r.seam.readSiteRocks(SYS, 2, { maxRocks: 2 }).rocks.map((x) => x.itemId), [811, 812]);
    r.scene.staticEntitiesByID.delete(802);
    assert.deepStrictEqual(r.seam.readSiteRocks(SYS, 1, { maxRocks: 16 }).rocks.map((x) => x.itemId), [801, 803]);
    for (const bad of [{ maxRocks: 0 }, { maxRocks: 513 }, null]) {
      assert.deepStrictEqual(r.seam.readSiteRocks(SYS, 1, bad), { ok: false, reason: "INVALID_INPUT" });
    }

    const before = r.calls.length;
    for (const bad of [{ ...OPTS, families: [] }, { ...OPTS, families: [""] }, { ...OPTS, maxSites: 0 },
      { ...OPTS, minRocks: 1.5 }, null]) {
      assert.deepStrictEqual(r.seam.readMiningSites(SYS, bad), { ok: false, reason: "INVALID_INPUT" });
    }
    assert.deepStrictEqual(r.seam.readMiningSites(0, OPTS), { ok: false, reason: "INVALID_INPUT" });
    assert.strictEqual(r.calls.length, before, "refused input reads nothing");
    const off = rig({ loaded: false });
    assert.deepStrictEqual(off.seam.readMiningSites(SYS, OPTS), { ok: false, reason: "SCENE_NOT_LOADED" });
    assert.strictEqual(off.calls.length, 0);
    assert.deepStrictEqual(readMiningSites(null, r.scene, SYS, OPTS), { ok: false, reason: "SEAM_UNAVAILABLE" });
    assert.deepStrictEqual(readMiningSites({ listActiveInstancesBySystem: () => null }, r.scene, SYS, OPTS),
      { ok: false, reason: "READ_FAILED", detail: "NOT_A_LIST" });
    assert.deepStrictEqual(readMiningSites({ listActiveInstancesBySystem: () => { throw new Error("x".repeat(300)); } },
      r.scene, SYS, OPTS), { ok: false, reason: "READ_FAILED", detail: "x".repeat(120) });

    assert.deepStrictEqual(isPublicInstance(summary(1, "ore")), { ok: true });
    assert.deepStrictEqual(isPublicInstance({ ...summary(1, "ore"), instanceScope: " Private " }),
      { ok: false, reason: "OWNED" });
    assert.deepStrictEqual(isPublicInstance({ ...summary(1, "ore"), ownership: null }), { ok: false, reason: "OWNED" });
    assert.deepStrictEqual(isPublicInstance(summary(1, "ore", { runtimeFlags: { missionRuntime: true } })),
      { ok: false, reason: "MISSION" });
    assert.deepStrictEqual(isPublicInstance(summary(1, "ore", { metadata: { missionRuntime: true } })),
      { ok: false, reason: "MISSION" });

    const dungeon = GAME_MODULES.find((m) => m.path === MINING_SITES_PATH);
    const entry = dungeon.symbols.find((s) => s.name === "listActiveInstancesBySystem");
    assert.deepStrictEqual([entry.kind, entry.consumers], ["export", ["highsecTraffic.miningSites"]]);
    assert.ok(seams.MINING_SITE_METHODS.every((m) => typeof r.seam[m] === "function"));
  });

  test("MS2 vendor facts: the active instance list is a summary read with the six ownership fields, mining rocks "
    + "carry the instance id and no belt id, the anchor flag exists; the moon template marker is not ownership; "
    + "the site reader writes nothing", () => {
    const runtime = readSource("services/dungeon/dungeonRuntime.js");
    assert.ok(block(runtime, "listActiveInstancesBySystem").includes("activeOnly: true"));
    assert.ok(runtime.includes("\n  listActiveInstancesBySystem,\n"), "exported");
    const owner = block(runtime, "normalizeOwnership");
    for (const field of ["visibilityScope:", "characterID:", "corporationID:", "fleetID:", "missionOwnerCharacterID:",
      "sharedWithCharacterIDs"]) {
      assert.ok(owner.includes(field), field);
    }
    const state = block(readSource("services/dungeon/dungeonRuntimeState.js"), "buildInstanceSummary");
    assert.ok(state.includes("ownership: instance.ownership") && state.includes("siteFamily: instance.siteFamily"));
    const siteSrc = readSource("services/dungeon/dungeonUniverseSiteService.js");
    const rocks = block(siteSrc, "buildMiningRockEntities");
    assert.ok(rocks.includes("dungeonMaterializedMiningRock: true") && rocks.includes("dungeonSiteInstanceID: instanceID"));
    assert.ok(!rocks.includes("beltID"), "anomaly rocks have no belt id");
    assert.ok(siteSrc.includes("entity.generatedMiningSiteAnchor = true"));
    const overlay = path.join(REPO, "mods", "moonOreAnomalies", "lib", "contentOverlay.js");
    if (fs.existsSync(overlay)) {
      const text = fs.readFileSync(overlay, "utf8");
      assert.ok(text.includes("privateMoonOreAnomaly: true") && !text.includes("visibilityScope"));
    }
    const own = fs.readFileSync(path.join(MOD_DIR, "lib", "adapter", "miningSites.js"), "utf8");
    for (const word of ["createInstance", "setLifecycleState", "ensureSiteContentsMaterialized", "privateMoonOreAnomaly",
      "full: true"]) {
      assert.ok(!own.includes(word), word);
    }
  });
};
