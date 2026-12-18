"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { rollFitDrops, parseMetaPermille, withFuelCargo } = require("../../lib/realFits/loot");
const fitLoot = require("../../lib/adapter/fitLoot");
const { createRealFits } = require("../../lib/realFits/runtime");
const { createRng } = require("../../lib/util/rng");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");
const loader = require("../../loader");

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");
const SERVER_SRC = path.join(REPO_ROOT, "server", "src");
const DEFAULT_META = "1:1000,2:1000,3:1000,4:1000,5:0,6:0";

const readText = (file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");

const META = { 2000: 1, 2001: 2, 2002: 5, 2003: 6, 2004: 1, 3000: 1, 3001: 1 };
const metaOf = (typeId) => META[typeId] || 0;

const FIT = Object.freeze({
  fitKey: "100-aaaaaaaaaa",
  modules: [
    { typeId: 2000, flagId: 27 }, { typeId: 2000, flagId: 28 }, { typeId: 2001, flagId: 19 },
    { typeId: 2002, flagId: 20 }, { typeId: 2003, flagId: 11 }, { typeId: 2004, flagId: 92 },
    { typeId: 2004, flagId: 93 },
  ],
  cargo: [{ typeId: 3000, qty: 40 }, { typeId: 3001, qty: 5000 }],
});

function params(overrides) {
  return { modulePermille: 500, cargoPermille: 500, metaPermille: parseMetaPermille(DEFAULT_META),
    maxItemsPerWreck: 8, maxUnitsPerStack: 100, ...overrides };
}

function itemType(typeId) {
  return { typeID: typeId, name: `Type ${typeId}`, categoryID: 7 };
}

function installOpts(extra) {
  return {
    fitOf: (key) => (key === FIT.fitKey ? FIT : null),
    roll: rollFitDrops,
    params: params({ modulePermille: 1000, cargoPermille: 1000 }),
    metaOf,
    resolveItem: (typeId) => itemType(typeId),
    random: createRng(7).nextFloat,
    ...extra,
  };
}

function blueprintStyleWrap(exportsObj, mark) {
  const orig = exportsObj.rollNpcLootEntries;
  exportsObj.rollNpcLootEntries = function foreign(lootTable, ...rest) {
    const entries = orig.call(this, lootTable, ...rest);
    entries.push({ typeID: mark, quantity: 1 });
    return entries;
  };
}

module.exports = ({ test }) => {
  test("RL1 rollFitDrops: same random = same result; rigs never; officer and deadspace 0 with default meta; "
    + "item and stack limits; capped counted", () => {
    const run = (seed, p) => rollFitDrops({ fit: FIT, random: createRng(seed).nextFloat, metaOf, params: params(p) });
    assert.deepStrictEqual(run(11), run(11));
    const all = run(3, { modulePermille: 1000, cargoPermille: 1000, maxUnitsPerStack: 100000 });
    assert.strictEqual(all.ok, true);
    const byType = new Map(all.items.map((i) => [i.typeId, i]));
    assert.strictEqual(byType.has(2004), false, "rigs never drop");
    assert.strictEqual(byType.has(2002), false, "officer never drops");
    assert.strictEqual(byType.has(2003), false, "deadspace never drops");
    assert.deepStrictEqual(byType.get(2000), { typeId: 2000, quantity: 2, kind: "module" });
    assert.deepStrictEqual(byType.get(2001), { typeId: 2001, quantity: 1, kind: "module" });
    assert.deepStrictEqual([byType.get(3000).quantity, byType.get(3001).quantity], [40, 5000]);
    assert.strictEqual(all.capped, 0);

    const limited = run(3, { modulePermille: 1000, cargoPermille: 1000, maxItemsPerWreck: 2, maxUnitsPerStack: 30 });
    assert.deepStrictEqual(limited.items.map((i) => i.kind), ["module", "module"], "modules first");
    assert.strictEqual(limited.capped, 2);
    const stacks = run(3, { modulePermille: 1000, cargoPermille: 1000, maxUnitsPerStack: 30 });
    assert.ok(stacks.items.every((i) => i.quantity <= 30));
    assert.strictEqual(run(3, { maxItemsPerWreck: 0 }).items.length, 0);
    assert.deepStrictEqual(rollFitDrops({ fit: FIT, random: null, metaOf, params: params() }),
      { ok: false, reason: "INVALID_INPUT" });

    const counts = [];
    for (let seed = 1; seed <= 200; seed += 1) {
      const r = run(seed, { maxUnitsPerStack: 100000 });
      const big = r.items.find((i) => i.typeId === 3001);
      counts.push(big ? big.quantity : 0);
    }
    const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
    assert.ok(mean > 2450 && mean < 2550, `mean of the 5000 stack ${mean}`);
    assert.ok(counts.every((c) => c > 2300 && c < 2700), "spread of the one-step draw");
  });

  test("RL2 parseMetaPermille: pairs, ranges, duplicates; config default parses and a bad env falls back", () => {
    assert.deepStrictEqual(parseMetaPermille("1:1000, 2:0"), { 1: 1000, 2: 0 });
    for (const bad of ["", "1:1001", "1:5,1:6", "x:1", "1-5", "1:"]) assert.strictEqual(parseMetaPermille(bad), null, bad);
    const { resolveConfig } = require("../../config");
    const ok = resolveConfig({ modDir: path.join(__dirname, "..", ".."),
      env: { EVEJS_LNE_REAL_FITS_LOOT_META_PERMILLE: "1:5,1:6", EVEJS_LNE_REAL_FITS_LOOT_ENABLED: "1" } });
    const loot = ok.config.realFits.loot;
    assert.strictEqual(loot.metaPermille, DEFAULT_META);
    assert.deepStrictEqual([loot.enabled, loot.modulePermille, loot.cargoPermille, loot.maxItemsPerWreck,
      loot.maxUnitsPerStack, loot.summaryEvery], [true, 500, 500, 24, 100, 50]);
    assert.ok(ok.warnings.some((w) => w.includes("(W365)")), ok.warnings.join("\n"));
  });

  test("RL3 wrap: other profiles get the vendor result untouched; lne_fit_ adds entries; original called once; "
    + "foreign wrap under and over ours; throws stay inside; second install = alreadyInstalled", () => {
    const calls = [];
    const vendorEntry = { typeID: 1, quantity: 1 };
    const make = () => ({ rollNpcLootEntries(table, options) {
      calls.push(options);
      return [vendorEntry];
    } });
    const outcomes = [];
    const exportsObj = make();
    const r = fitLoot.install(exportsObj, installOpts({ onOutcome: (o) => outcomes.push(o) }));
    assert.deepStrictEqual([r.ok, r.alreadyInstalled], [true, false]);
    const pirate = exportsObj.rollNpcLootEntries({}, { source: { profileID: "belt_rat_1" } });
    assert.deepStrictEqual(pirate, [vendorEntry]);
    assert.deepStrictEqual(exportsObj.rollNpcLootEntries({}, {}), [vendorEntry]);
    assert.deepStrictEqual(exportsObj.rollNpcLootEntries({}, { source: { profileID: "lne_fit_500010_999-x" } }),
      [vendorEntry], "unknown fit");
    calls.length = 0;
    const real = exportsObj.rollNpcLootEntries({}, { source: { profileID: `lne_fit_500010_${FIT.fitKey}` } });
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(real[0], vendorEntry);
    const added = real.slice(1);
    assert.deepStrictEqual(added.map((e) => e.typeID), [2001, 2000, 3000, 3001]);
    assert.deepStrictEqual(added[0], { itemType: itemType(2001), typeID: 2001, name: "Type 2001", quantity: 1,
      singleton: false });
    assert.deepStrictEqual(outcomes, [{ fitKey: FIT.fitKey, modules: 3, cargoUnits: 140, capped: 0,
      missingTypes: 0 }]);
    assert.deepStrictEqual(fitLoot.install(exportsObj, installOpts()), { ok: true, alreadyInstalled: true });

    const lne = { source: { profileID: `lne_fit_500011_${FIT.fitKey}` } };
    for (const order of ["foreign-first", "ours-first"]) {
      calls.length = 0;
      const e = make();
      if (order === "foreign-first") blueprintStyleWrap(e, 77);
      assert.strictEqual(fitLoot.install(e, installOpts()).ok, true);
      if (order === "ours-first") blueprintStyleWrap(e, 77);
      const out = e.rollNpcLootEntries({}, lne);
      assert.strictEqual(calls.length, 1, order);
      assert.strictEqual(out.filter((x) => x.typeID === 77).length, 1, order);
      assert.strictEqual(out.filter((x) => x.typeID === 2000).length, 1, order);
    }

    const broken = make();
    const thrower = fitLoot.install(broken, installOpts({ roll: () => {
      throw new Error("boom");
    } }));
    assert.deepStrictEqual(broken.rollNpcLootEntries({}, lne), [vendorEntry]);
    assert.strictEqual(thrower.stats().errors, 1);
    const missingTypes = make();
    fitLoot.install(missingTypes, installOpts({ resolveItem: () => null }));
    assert.deepStrictEqual(missingTypes.rollNpcLootEntries({}, lne), [vendorEntry]);
    assert.strictEqual(fitLoot.install({}, installOpts()).reason, "NOT_A_FUNCTION");
    assert.strictEqual(fitLoot.install(make(), { fitOf: () => null }).reason, "BAD_OPTIONS");
    assert.strictEqual(fitLoot.fitKeyOfProfile("lne_fit_100-aaaaaaaaaa"), null, "loadout id is not a profile id");
  });

  test("RL4 loader: realFits.loot off = no wrap; on = wrapped without loading the catalogue", () => {
    const NPC_LOOT = path.join(path.sep, "x", "server", "src", "space", "npc", "npcLoot");
    const PARENT = { filename: path.join(path.sep, "x", "server", "src", "space", "npc", "nativeNpcWreckService.js") };
    const original = () => [];
    const logger = { log: () => {}, logError: () => {}, debug: () => {} };
    const run = (lootEnabled) => {
      const lootExports = { rollNpcLootEntries: original };
      const moduleApi = { _cache: {}, _load: (request) => (request === NPC_LOOT ? lootExports : {}) };
      const ctx = { state: {}, logger, loadConfig: () => ({ ok: true, sources: {}, warnings: [], errors: [],
        config: { enabled: true, debug: false, dataDir: "/x", modules: { materialization: { enabled: false } },
          materialization: { capitalLiveEnabled: false, factionProfilesEnabled: false },
          realFits: { enabled: true, profiles: { enabled: false }, skills: { enabled: false },
            loot: { enabled: lootEnabled, modulePermille: 500, cargoPermille: 500, metaPermille: DEFAULT_META,
              maxItemsPerWreck: 8, maxUnitsPerStack: 100, summaryEvery: 50 } } } }) };
      loader.installModuleHook(moduleApi, loader.buildHooks(ctx), logger);
      moduleApi._load(NPC_LOOT, PARENT);
      return { ctx, lootExports };
    };
    const off = run(false);
    assert.strictEqual(off.ctx.state.realFitLoot, "disabled");
    assert.strictEqual(off.lootExports.rollNpcLootEntries, original);
    const on = run(true);
    assert.strictEqual(on.ctx.state.realFitLoot, "wrapped");
    assert.notStrictEqual(on.lootExports.rollNpcLootEntries, original);
    assert.deepStrictEqual(on.lootExports.rollNpcLootEntries(null, { source: { profileID: "x" } }), []);
  });

  test("RL5 runtime: noteLoot counts realFits.loot.* and logs a summary every N wrecks; lootSetup refused when off",
    () => {
      const lines = [];
      const counts = [];
      const cfg = { enabled: true, profiles: { enabled: false }, skills: { enabled: false },
        loot: { enabled: true, modulePermille: 500, cargoPermille: 500, metaPermille: DEFAULT_META,
          maxItemsPerWreck: 8, maxUnitsPerStack: 100, summaryEvery: 2 } };
      const rf = createRealFits({ config: cfg, logger: { log: (l) => lines.push(l) },
        getTelemetry: () => ({ count: (name, n) => counts.push(`${name}=${n}`), gauge: () => {} }),
        loadCatalog: () => ({ ok: true, catalog: { get: (k) => (k === "a" ? FIT : null), metaOf } }) });
      const setup = rf.lootSetup();
      assert.strictEqual(setup.ok, true);
      assert.strictEqual(setup.fitOf("a"), FIT);
      assert.strictEqual(setup.metaOf(2002), 5);
      assert.strictEqual(setup.params.metaPermille["5"], 0);
      rf.noteLoot({ modules: 2, cargoUnits: 10, capped: 0, missingTypes: 0 });
      assert.strictEqual(lines.length, 0);
      rf.noteLoot({ modules: 1, cargoUnits: 0, capped: 3, missingTypes: 0 });
      assert.deepStrictEqual(lines, ["realFits loot: 2 wreck(s), 3 module(s), 10 cargo unit(s), capped 3, "
        + "unknown types 0"]);
      assert.deepStrictEqual(counts, ["realFits.loot.wrecks=1", "realFits.loot.modules=2",
        "realFits.loot.cargoUnits=10", "realFits.loot.wrecks=1", "realFits.loot.modules=1", "realFits.loot.capped=3"]);
      const off = createRealFits({ config: { ...cfg, loot: { ...cfg.loot, enabled: false } } });
      assert.deepStrictEqual(off.lootSetup(), { ok: false, reason: "disabled_by_config" });
    });

  test("RL6 vendor facts: the wreck service destructures rollNpcLootEntries and passes source.profileID; "
    + "npcLoot exports it; GAME_MODULES first-load wrap with the realFits consumer", () => {
    const wreck = readText(path.join(SERVER_SRC, "space", "npc", "nativeNpcWreckService.js"));
    assert.ok(/const \{\n {2}rollNpcLootEntries,\n\} = require\(path\.join\(__dirname, "\.\/npcLoot"\)\);/.test(wreck));
    const call = wreck.slice(wreck.indexOf("rollNpcLootEntries(lootTable, {"));
    assert.ok(/^rollNpcLootEntries\(lootTable, \{\n {4}random: options\.random,\n {4}source: \{/.test(call));
    assert.ok(call.slice(0, 600).includes("profileID: nativeEntityRecord && nativeEntityRecord.profileID,"));
    const loot = readText(path.join(SERVER_SRC, "space", "npc", "npcLoot.js"));
    assert.match(loot, /^ {2}rollNpcLootEntries,$/m);
    assert.ok(loot.includes("source.random = options.random || source.random ||"));
    const entry = GAME_MODULES.find((e) => e.path === "space/npc/npcLoot");
    const s = entry.symbols.find((x) => x.name === "rollNpcLootEntries");
    assert.deepStrictEqual([s.firstLoad, s.wrap, s.consumers.includes("realFits")], [true, true, true]);
    const types = GAME_MODULES.find((e) => e.path === fitLoot.ITEM_TYPES_PATH);
    assert.ok(types.symbols.find((x) => x.name === "resolveItemByTypeID").consumers.includes("realFits"));
  });

  const fuelSurvival = (on) => ({ fuelOn: () => on, fuelTypeIds: () => (on ? [16274, 17888] : []),
    unitsPerJumpForType: (typeId) => (on && typeId === 100 ? 7 : 0), bayJumps: () => (on ? 3 : 0) });

  test("RL7 withFuelCargo: fuel on appends units x bayJumps of the first isotope to a copy; fuel off = same fit", () => {
    const fueled = withFuelCargo(FIT, fuelSurvival(true), 100);
    assert.notStrictEqual(fueled, FIT);
    assert.deepStrictEqual(fueled.cargo, [...FIT.cargo, { typeId: 16274, qty: 21 }]);
    assert.deepStrictEqual(fueled.modules, FIT.modules);
    assert.strictEqual(FIT.cargo.length, 2);
    assert.strictEqual(withFuelCargo(FIT, fuelSurvival(false), 100), FIT);
    assert.strictEqual(withFuelCargo(FIT, null, 100), FIT);
  });

  test("RL8 rollFitDrops with cargoPermille 1000 drops the isotopes of a fueled fit from the loot setup", () => {
    const fit = Object.freeze({ ...FIT, shipTypeId: 100 });
    const cfg = { enabled: true, profiles: { enabled: false }, skills: { enabled: false },
      loot: { enabled: true, modulePermille: 500, cargoPermille: 1000, metaPermille: DEFAULT_META,
        maxItemsPerWreck: 20, maxUnitsPerStack: 1000, summaryEvery: 2 } };
    const setupOf = (survival) => createRealFits({ config: cfg, getSurvival: () => survival,
      loadCatalog: () => ({ ok: true, catalog: { get: (k) => (k === "a" ? fit : null), metaOf } }) }).lootSetup();
    const setup = setupOf(fuelSurvival(true));
    const r = setup.roll({ fit: setup.fitOf("a"), random: createRng(5).nextFloat, metaOf: setup.metaOf,
      params: setup.params });
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepStrictEqual(r.items.filter((i) => i.typeId === 16274), [{ typeId: 16274, quantity: 21, kind: "cargo" }]);
    const off = setupOf(fuelSurvival(false));
    assert.strictEqual(off.fitOf("a"), fit);
    assert.strictEqual(off.metaOf(16274), 0);
  });
};
