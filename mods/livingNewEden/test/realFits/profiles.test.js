"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { buildFitRows } = require("../../lib/realFits/profiles");
const doctrines = require("../../lib/realFits/data/doctrines");
const { createFitCatalog } = require("../../lib/realFits/catalog");
const { createFitReference } = require("../../lib/realFits/reference");
const { resolveConfig } = require("../../config");
const fitProfiles = require("../../lib/adapter/fitProfiles");
const loader = require("../../loader");
const { npcSetupTables } = require("../_support/setupTables");

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");
const MOD_DIR = path.resolve(__dirname, "..", "..");
const SERVER_SRC = path.join(REPO_ROOT, "server", "src");
const GURISTAS = 500010;
const ANGEL = 500011;

const readText = (file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");

function fit(fitKey, shipTypeId, hullGroup, raceId, factionId, sizeClass) {
  return {
    fitKey, shipTypeId, hullGroup, raceId, factionId, sizeClass, tier: 1, prop: 0,
    modules: [{ typeId: 2000, flagId: 27 }, { typeId: 2001, flagId: 28 }],
    charges: [{ typeId: 3000, cap: 100 }],
  };
}

const BASE_FITS = [
  fit("100-a", 100, "frigate", 1, 0, 1),
  fit("101-a", 101, "frigate", 2, 0, 1),
  fit("102-a", 102, "cruiser", 8, 0, 2),
  fit("103-a", 103, "frigate", 1, GURISTAS, 1),
];

function catalogOf(fits) {
  const groups = [...new Set(fits.map((f) => f.hullGroup))].sort();
  return {
    list: (group) => fits.filter((f) => f.hullGroup === group),
    hull: (typeId) => ({ name: `Hull${typeId}` }),
    hullGroups: () => groups,
  };
}

function input(overrides) {
  return {
    catalog: catalogOf(BASE_FITS), doctrines, factions: [GURISTAS, ANGEL],
    maxFitsPerGroup: 12, maxRows: 1500, maxChargesPerModule: 40, ...overrides,
  };
}

module.exports = ({ test }) => {
  test("RP1 buildFitRows: Guristas gets its races and own hull, Angel its race, sdeEntityNpc hardware, charges capped,"
    + " fits without reference or below the dps median share are skipped", () => {
    const r = buildFitRows(input());
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    const ids = r.rows.npcProfiles.map((p) => p.profileID);
    assert.deepStrictEqual(ids, [
      "lne_fit_500010_102-a", "lne_fit_500010_100-a", "lne_fit_500010_103-a", "lne_fit_500011_101-a"]);
    assert.strictEqual(r.rows.npcLoadouts.length, 4);
    for (const p of r.rows.npcProfiles) {
      assert.strictEqual(p.hardwareFamily, "sdeEntityNpc");
      assert.strictEqual(p.entityType, "npc");
      assert.ok(p.loadoutID.startsWith("lne_fit_"));
    }
    const cruiser = r.rows.npcProfiles[0];
    assert.deepStrictEqual([cruiser.behaviorProfileID, cruiser.lootTableID, cruiser.corporationID, cruiser.factionID],
      [doctrines.BY_SIZE[2].behaviorProfileId, "loot_belt_normal_medium", 1000127, GURISTAS]);
    const loadout = r.rows.npcLoadouts.find((l) => l.loadoutID === "lne_fit_100-a");
    assert.deepStrictEqual(loadout.modules, [{ typeID: 2000, flagID: 27, quantity: 1 }, { typeID: 2001, flagID: 28,
      quantity: 1 }]);
    assert.deepStrictEqual(loadout.charges, [{ typeID: 3000, quantityPerModule: 40 }]);
    assert.deepStrictEqual(r.index.get(`${GURISTAS}:frigate`), ["lne_fit_500010_100-a", "lne_fit_500010_103-a"]);

    const refs = { "100-a": 100, "101-a": 100, "102-a": 200, "103-a": 110, "105-a": 10 };
    const reference = { get: (key) => (refs[key] === undefined ? null : { dps: { total: refs[key] } }) };
    const fits = [...BASE_FITS, fit("104-a", 104, "frigate", 1, 0, 1), fit("105-a", 105, "frigate", 1, 0, 1)];
    const filtered = buildFitRows(input({ catalog: catalogOf(fits), reference, minDpsPermille: 500 }));
    assert.strictEqual(filtered.ok, true);
    assert.deepStrictEqual(filtered.rows.npcProfiles.map((p) => p.profileID), ids);
    assert.deepStrictEqual([filtered.skippedNoRef, filtered.skippedLowDps], [1, 1]);
    assert.strictEqual(buildFitRows(input({ maxRows: 0 })).reason, "INVALID_INPUT");
  });

  test("RP2 limits: maxFitsPerGroup and maxRows count skipped rows, order by fitKey", () => {
    const perGroup = buildFitRows(input({ factions: [GURISTAS], maxFitsPerGroup: 1 }));
    assert.deepStrictEqual(perGroup.rows.npcProfiles.map((p) => p.profileID),
      ["lne_fit_500010_102-a", "lne_fit_500010_100-a"]);
    assert.strictEqual(perGroup.skipped, 1);
    const rows = buildFitRows(input({ factions: [GURISTAS], maxRows: 2 }));
    assert.deepStrictEqual(rows.rows.npcProfiles.map((p) => p.profileID), ["lne_fit_500010_102-a"]);
    assert.strictEqual(rows.rows.npcLoadouts.length, 1);
    assert.strictEqual(rows.skipped, 2);
  });

  test("RP2b every hull gives one fit before a second one, and every faction gets its share of the rows", () => {
    const many = [fit("100-a", 100, "frigate", 1, 0, 1), fit("100-b", 100, "frigate", 1, 0, 1),
      fit("100-c", 100, "frigate", 1, 0, 1), fit("101-a", 101, "frigate", 2, 0, 1), fit("104-a", 104, "frigate", 1, 0, 1)];
    const turns = buildFitRows(input({ catalog: catalogOf(many), factions: [GURISTAS], maxFitsPerGroup: 3 }));
    assert.deepStrictEqual(turns.rows.npcProfiles.map((p) => p.shipTypeID), [100, 104, 100]);
    const shared = buildFitRows(input({ catalog: catalogOf(many), maxRows: 4 }));
    assert.deepStrictEqual(shared.rows.npcProfiles.map((p) => p.factionID), [GURISTAS, ANGEL]);
  });

  test("RP2c shipped catalog and default limits: every faction has frigates, cruisers and battleships of many hulls", () => {
    const catalog = createFitCatalog().catalog;
    const reference = createFitReference({ catalog }).reference;
    const p = resolveConfig({ modDir: MOD_DIR, env: {} }).config.realFits.profiles;
    const factions = Object.keys(doctrines.FACTIONS).map(Number);
    const r = buildFitRows({ catalog, reference, doctrines, factions, maxFitsPerGroup: p.maxFitsPerGroup,
      maxRows: p.maxRows, maxChargesPerModule: p.maxChargesPerModule, minDpsPermille: p.minDpsPermille });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    const hullOf = new Map(r.rows.npcProfiles.map((row) => [row.profileID, row.shipTypeID]));
    for (const factionId of factions) {
      for (const group of ["frigate", "cruiser", "battleship"]) {
        const hulls = new Set((r.index.get(`${factionId}:${group}`) || []).map((id) => hullOf.get(id)));
        assert.ok(hulls.size >= 3, `${factionId}:${group} has ${hulls.size} hulls`);
      }
    }
  });

  test("RP3 wrap: vendor rows plus ours for npcProfiles and npcLoadouts, same array on the second call, second install"
    + " is alreadyInstalled", () => {
    fitProfiles._resetForTest();
    try {
      const vendorProfiles = Object.freeze([{ profileID: "vendor" }]);
      const original = (table) => (table === "npcProfiles" ? vendorProfiles : table === "npcLoadouts" ? [] : null);
      const exportsObj = { getCapitalNpcGeneratedRows: original };
      const outcomes = [];
      const r = fitProfiles.install(exportsObj, { build: () => buildFitRows(input()),
        onOutcome: (o) => outcomes.push(o) });
      assert.deepStrictEqual(r, { ok: true, alreadyInstalled: false });
      const first = exportsObj.getCapitalNpcGeneratedRows("npcProfiles");
      assert.strictEqual(first.length, 5);
      assert.strictEqual(first[0].profileID, "vendor");
      assert.strictEqual(exportsObj.getCapitalNpcGeneratedRows("npcProfiles"), first);
      assert.strictEqual(exportsObj.getCapitalNpcGeneratedRows("npcLoadouts").length, 4);
      assert.strictEqual(exportsObj.getCapitalNpcGeneratedRows("other"), null);
      assert.deepStrictEqual(outcomes, ["built"]);
      assert.strictEqual(fitProfiles.stats().rows, 8);
      assert.deepStrictEqual(fitProfiles.installedIndex().index[`${ANGEL}:frigate`], ["lne_fit_500011_101-a"]);
      assert.deepStrictEqual(fitProfiles.install(exportsObj, { build: () => null }),
        { ok: true, alreadyInstalled: true });
      assert.strictEqual(fitProfiles.install({}, { build: () => null }).reason, "NOT_A_FUNCTION");
    } finally {
      fitProfiles._resetForTest();
    }
  });

  test("RP4 disabled module: the hook does not wrap and builds no real fits runtime", () => {
    const CATALOG = path.join(path.sep, "x", "server", "src", "space", "npc", "capitals", "capitalNpcCatalog");
    const PARENT = { filename: path.join(path.sep, "x", "server", "src", "space", "npc", "npcData.js") };
    const original = () => [];
    const logger = { log: () => {}, logError: () => {}, debug: () => {} };
    const run = (profilesEnabled) => {
      const catalogExports = { getCapitalNpcGeneratedRows: original };
      const moduleApi = { _cache: {}, _load: (request) => (request === CATALOG ? catalogExports : {}) };
      const ctx = { state: {}, logger, loadConfig: () => ({ ok: true, sources: {}, warnings: [], errors: [],
        config: { enabled: true, debug: false, dataDir: "/x", modules: { materialization: { enabled: false } },
          materialization: { capitalLiveEnabled: false, factionProfilesEnabled: false },
          realFits: { enabled: true, profiles: { enabled: profilesEnabled }, skills: { enabled: false } } } }) };
      loader.installModuleHook(moduleApi, loader.buildHooks(ctx), logger);
      moduleApi._load(CATALOG, PARENT);
      return { ctx, catalogExports };
    };
    fitProfiles._resetForTest();
    try {
      const off = run(false);
      assert.strictEqual(off.ctx.state.realFitProfiles, "disabled");
      assert.strictEqual(off.catalogExports.getCapitalNpcGeneratedRows, original);
      assert.strictEqual(off.ctx.state.realFitsRuntime, undefined);
      const on = run(true);
      assert.strictEqual(on.ctx.state.realFitProfiles, "wrapped");
      assert.notStrictEqual(on.catalogExports.getCapitalNpcGeneratedRows, original);
      assert.strictEqual(on.ctx.state.realFitsRuntime, undefined, "the catalogue loads on the first table read");
    } finally {
      fitProfiles._resetForTest();
    }
  });

  test("RP5 vendor facts: npcData destructures getCapitalNpcGeneratedRows, sdeEntityNpc succeeds early, doctrine"
    + " behaviour profiles and loot tables exist", () => {
    const npcData = readText(path.join(SERVER_SRC, "space", "npc", "npcData.js"));
    assert.ok(/const\s*\{\s*getCapitalNpcGeneratedRows\s*,?\s*\}\s*=\s*require\(/.test(npcData), "destructuring");
    const hw = readText(path.join(SERVER_SRC, "space", "npc", "npcHardwareCatalog.js"));
    assert.ok(hw.includes("normalizeHardwareFamilyName(\"sdeEntityNpc\")"), "family name");
    assert.ok(/if \(family === HARDWARE_FAMILY_SDE_ENTITY_NPC\) \{\n\s*return \{\n\s*success: true,/.test(hw),
      "early success");
    const setupTables = npcSetupTables();
    if (!setupTables.ok) return;
    const ids = (name, list, key) => new Set(setupTables.tables[name][list].map((r) => r[key]));
    const behaviours = ids("npcBehaviorProfiles", "behaviorProfiles", "behaviorProfileID");
    const loot = ids("npcLootTables", "lootTables", "lootTableID");
    for (const size of Object.values(doctrines.BY_SIZE)) {
      assert.ok(behaviours.has(size.behaviorProfileId), String(size.behaviorProfileId));
      assert.ok(loot.has(size.lootTableId), size.lootTableId);
    }
    for (const id of Object.values(doctrines.BEHAVIOR_BY_GROUP)) assert.ok(behaviours.has(id), String(id));
  });
};
