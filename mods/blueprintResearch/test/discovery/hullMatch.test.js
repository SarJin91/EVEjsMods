"use strict";

const assert = require("node:assert/strict");
const { openStore } = require("../../lib/store/blueprintResearchStore");
const { createRuntime } = require("../../lib/runtime");
const { loadHullGraphics } = require("../../lib/adapter/hullGraphicsFile");
const { buildHullGraphics } = require("../../tools/hullGraphics");
const { cfg, sqliteDatabase, tempDir, removeDir } = require("../helpers");

const CHAR = 90000001;
const FIRST_NPC_ITEM = 3000000001;
const SYSTEM = 30000142;
const SHIP_CATEGORY_ID = 6;
const ENTITY_CATEGORY_ID = 11;
const KESTREL = 602;
const RAVEN_NAVY_ISSUE = 17636;
const CYNABAL = 17720;
const NO_BLUEPRINT_SHIP = 11;
const OUTLAW_DESTRUCTOR = 21982;
const ANGEL_MARAUDER = 11896;
const SERPENTIS_INITIATE = 2370;
const NPC_WITH_SHIP_GRAPHIC = 99001;

const SHIP_GRAPHICS = Object.freeze({ 593: 60, 602: 313, 624: 57, 627: 63, 629: 302, 638: 43, 17636: 2123,
  17720: 337, 17722: 1815 });
const NPC_GRAPHICS = Object.freeze({ [OUTLAW_DESTRUCTOR]: 1830, 11044: 1759, 11935: 2158, 10286: 1818, 15325: 1804,
  15324: 1885, [ANGEL_MARAUDER]: 337, [SERPENTIS_INITIATE]: 1816, [NPC_WITH_SHIP_GRAPHIC]: 2123 });
const BY_HULL = Object.freeze([["Outlaw Destructor", OUTLAW_DESTRUCTOR, KESTREL], ["Blood Revenant", 11044, 624],
  ["Guristas Extinguisher", 11935, 638], ["Serpentis Defender", 10286, 593],
  ["Federation Navy Thorax", 15325, 627], ["Republic Fleet Rupture", 15324, 629]]);

function typeTable() {
  const types = new Map();
  const add = (typeID, categoryID, graphicID, published) => types.set(typeID, { typeID, name: `type ${typeID}`,
    categoryID, groupID: 1, basePrice: 0, graphicID, published });
  for (const [id, graphicID] of Object.entries(SHIP_GRAPHICS)) {
    add(Number(id), SHIP_CATEGORY_ID, graphicID, true);
    add(Number(id) + 100000, 9, null, true);
  }
  for (const [id, graphicID] of Object.entries(NPC_GRAPHICS)) add(Number(id), ENTITY_CATEGORY_ID, graphicID, false);
  add(NO_BLUEPRINT_SHIP, SHIP_CATEGORY_ID, SHIP_GRAPHICS[KESTREL], true);
  return types;
}

function fakeAdapter() {
  const types = typeTable();
  const definitions = Object.keys(SHIP_GRAPHICS).map(Number).map((productTypeID) => ({
    blueprintTypeID: productTypeID + 100000, productTypeID, maxProductionLimit: 10,
    activities: { manufacturing: { materials: [], products: [{ typeID: productTypeID, quantity: 1 }] } } }));
  const modules = {
    "services/industry/industryStaticData": { listBlueprintDefinitions: () => definitions },
    "services/inventory/itemTypeRegistry": { resolveItemByTypeID: (typeId) => types.get(Number(typeId)) || null },
    "services/inventory/blueprintRewardState": { isBlueprintCopyRewardType: () => true },
    "space/npc/nativeNpcStore": { getNativeEntity: () => ({ loadoutID: "npc_x" }) },
  };
  return {
    runProbe: () => ({ passed: true, problems: [], pillars: { core: "ok", claim: "drift", discovery: "ok",
      market: "drift", noPoints: "drift", client: "drift" } }),
    moduleCount: 1,
    getServerSrc: () => "/srv",
    requireGame: (relPath) => (modules[relPath] ? { ok: true, exports: modules[relPath] }
      : { ok: false, reason: "not_in_game_modules" }),
  };
}

function boot(deps = {}, settings = {}) {
  const root = tempDir("hull-match");
  const lines = [];
  const opened = openStore({ Database: sqliteDatabase(), filePath: ":memory:", now: () => 1000 });
  assert.equal(opened.ok, true, opened.detail);
  const runtime = createRuntime({
    settings: cfg({ marketFilterEnabled: false, noPointsEnabled: false, clientWindowEnabled: false, labEnabled: false,
      starterTypeIds: [], scanPoints: 25, killPoints: 50, dropChance: 0, ...settings }),
    dataDir: root, now: () => 1000,
    logger: { log: (line) => lines.push(line), logError: (line) => lines.push(`ERROR ${line}`), debug() {} },
    resolveDriver: () => ({ ok: true, Database: null }), openStore: () => opened, bootId: "boot-hull", ...deps,
  });
  assert.equal(runtime.start(fakeAdapter(), {}).ok, true, lines.join("\n"));
  let nextItem = FIRST_NPC_ITEM;
  const scan = (npcTypeId) => {
    const target = { itemID: nextItem, typeID: npcTypeId, nativeNpc: true };
    nextItem += 1;
    runtime.onScanResult({ session: { characterID: CHAR }, effectState: { targetID: target.itemID },
      callbacks: { getEntityByID: () => target } },
    { success: true, data: { scanKind: "ship", payload: [target.itemID, 1, 1, []], rows: [] } });
    const entry = runtime.scanRegistry.get(CHAR, target.itemID);
    return { target, hull: entry ? entry.hullTypeId : 0 };
  };
  const kill = (target) => {
    const ctx = runtime.beginKill(SYSTEM, target, { ownerCharacterID: CHAR });
    runtime.endKill(ctx);
    runtime.finishKill(ctx, { success: true, data: { wreck: { wreckID: 1, ownerID: CHAR } } });
  };
  const close = () => {
    runtime.stop();
    removeDir(root);
  };
  return { runtime, store: opened.store, hullLines: lines.filter((line) => line.startsWith("hulls:")), scan, kill,
    close };
}

function checkScanAndKill() {
  const world = boot();
  assert.deepEqual(world.hullLines.map((line) => line.replace(/\d+ graphics/, "N graphics")),
    ["hulls: on (N graphics, SDE 3724492)"]);
  const { target, hull } = world.scan(OUTLAW_DESTRUCTOR);
  assert.equal(hull, KESTREL);
  assert.equal(world.store.getProgress(CHAR, KESTREL).pointsScan, 25);
  world.kill(target);
  const row = world.store.getProgress(CHAR, KESTREL);
  assert.deepEqual([row.pointsScan, row.pointsKill, row.points], [25, 50, 75]);
  world.close();
}

function checkExamples() {
  const world = boot();
  for (const [name, npcTypeId, shipTypeId] of BY_HULL) assert.equal(world.scan(npcTypeId).hull, shipTypeId, name);
  world.close();
}

function checkGraphicFirst() {
  const world = boot();
  assert.equal(world.scan(ANGEL_MARAUDER).hull, CYNABAL);
  assert.equal(world.scan(NPC_WITH_SHIP_GRAPHIC).hull, RAVEN_NAVY_ISSUE);
  world.close();
}

function checkNoPair() {
  assert.equal(loadHullGraphics().hulls.get(NPC_GRAPHICS[SERPENTIS_INITIATE]), "gf1_t1");
  const world = boot();
  assert.equal(world.scan(SERPENTIS_INITIATE).hull, 0);
  assert.deepEqual(world.runtime.counters.scan.skipped, { NO_SHIP_MATCH: 1 });
  assert.equal(world.runtime.scanRegistry.size(), 0);
  assert.deepEqual(world.store.listProgress(CHAR, { limit: 20 }), []);
  world.close();
}

function checkBadFile() {
  const doc = (hulls, extra = {}) => JSON.stringify({ version: 1, sde: 1, hulls, ...extra });
  const missing = () => {
    throw new Error("ENOENT");
  };
  const readers = [missing, () => "{ not json", () => "null", () => "[]", () => doc([]), () => doc({}),
    () => doc({ 1830: "cf6_t1" }, { version: 2 }), () => doc({ 1830: "cf6_t1" }, { sde: "x" }),
    () => doc({ 1830: "cf6_t1", "01": "cf6_t1" }), () => doc({ 1830: "cf6_t1", 313: 7 })];
  for (const [index, readFile] of readers.entries()) {
    const world = boot({ loadHullGraphics: () => loadHullGraphics(readFile) });
    assert.equal(world.hullLines.length, 1, `reader ${index}`);
    assert.match(world.hullLines[0], /^hulls: off - .+ - npcs are matched by graphicID only$/);
    assert.equal(world.scan(ANGEL_MARAUDER).hull, CYNABAL, `reader ${index}`);
    assert.equal(world.scan(OUTLAW_DESTRUCTOR).hull, 0, `reader ${index}`);
    assert.deepEqual(world.runtime.counters.scan.skipped, { NO_SHIP_MATCH: 1 });
    world.close();
  }
  const vanillaOff = boot({}, { discoveryVanillaShips: false });
  assert.deepEqual(vanillaOff.hullLines, []);
  vanillaOff.close();
}

function checkTool() {
  const graphics = [{ _key: 30, sofHullName: "b_t1" }, { _key: 4, sofHullName: " a_t1 " }, { _key: 5 },
    { _key: 6, sofHullName: "" }, { _key: 7, sofHullName: "station" }];
  const types = [{ categoryID: 11, graphicID: 30 }, { categoryID: 6, graphicID: 4 }, { categoryID: 6, graphicID: 5 },
    { categoryID: 11, graphicID: 6 }, { categoryID: 3, graphicID: 7 }, { categoryID: 11, graphicID: null }];
  const table = { source: { buildNumber: 42 }, types };
  const text = JSON.stringify(buildHullGraphics(graphics, table));
  assert.equal(text, '{"version":1,"sde":42,"hulls":{"4":"a_t1","30":"b_t1"}}');
  assert.equal(JSON.stringify(buildHullGraphics([...graphics].reverse(), { ...table, types: [...types].reverse() })),
    text);
}

module.exports = ({ test }) => {
  test("npc in faction colours pays scan and kill points for the player ship with the same hull", checkScanAndKill);
  test("shipped hull file matches known npcs to their player ships", checkExamples);
  test("the same graphicID wins over the same hull", checkGraphicFirst);
  test("npc whose hull has no player ship gives nothing", checkNoPair);
  test("missing or broken hull file keeps matching by graphicID and logs one line", checkBadFile);
  test("hull file tool keeps ship and npc graphics in a repeatable order", checkTool);
};
