"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const modDir = path.resolve(__dirname, "..");
const packLib = require(path.join(modDir, "lib", "pack.js"));
const officer = require(path.join(modDir, "tools", "genOfficerBlueprints.js"));
const { serializePack } = require(path.join(modDir, "tools", "genPiBlueprints.js"));
const variant = require(path.join(modDir, "tools", "genVariantBlueprints.js"));

const GROUPS = Object.freeze([[18, 4], [268, 16], [447, 9], [40, 7], [120, 9], [83, 8], [165, 9], [25, 6], [105, 9],
  [300, 20], [301, 9]]);

const TYPES = Object.freeze([
  [34, "Tritanium", 18], [35, "Pyerite", 18], [3380, "Industry", 268], [3388, "Advanced Industry", 268],
  [33196, "Spatial Attunement Unit Blueprint", 447, { iconID: 2185 }],
  [1000, "Shield Booster I", 40, { metaGroupID: 1 }], [1001, "Shield Booster I Blueprint", 120, { basePrice: 100000 }],
  [1100, "Compact Shield Booster", 40, { metaGroupID: 1, parent: 1000 }],
  [1200, "Gurista Shield Booster", 40, { metaGroupID: 4, parent: 1000 }],
  [1300, "Claimed Shield Booster", 40, { metaGroupID: 4, parent: 1000 }],
  [1400, "Officer's Modified Shield Booster", 40, { metaGroupID: 5, parent: 1000 }],
  [1500, "Iconless Shield Booster", 40, { metaGroupID: 4, parent: 1000, iconID: null }],
  [1600, "Abyssal Shield Booster", 40, { metaGroupID: 15, parent: 1000 }],
  [1700, "Name Taken", 40, { metaGroupID: 4, parent: 1000 }], [1701, "Name Taken Blueprint", 120],
  [1800, "Hidden Shield Booster", 40, { metaGroupID: 4, parent: 1000, published: false }],
  [2000, "Antimatter Charge S", 83, { metaGroupID: 1 }], [2001, "Antimatter Charge S Blueprint", 165, { basePrice: 10000 }],
  [2100, "Guristas Antimatter Charge S", 83, { metaGroupID: 4, parent: 2000 }],
  [3000, "Orphan Module", 40, { metaGroupID: 1 }],
  [4000, "Frigate", 25, { metaGroupID: 1 }], [4001, "Frigate Blueprint", 105],
  [4100, "Navy Frigate", 25, { metaGroupID: 4, parent: 4000 }],
  [5000, "Implant", 300, { metaGroupID: 1 }], [5001, "Implant Blueprint", 301],
  [5100, "Improved Implant", 300, { metaGroupID: 4, parent: 5000 }],
]);

const BLUEPRINTS = Object.freeze([
  { _key: 1001, maxProductionLimit: 300, activities: { copying: { time: 480 },
    manufacturing: { materials: [{ quantity: 10, typeID: 34 }, { quantity: 3, typeID: 35 }],
      products: [{ quantity: 1, typeID: 1000 }], skills: [{ level: 1, typeID: 3380 }], time: 600 },
    research_material: { time: 210 }, research_time: { time: 210 }, invention: { time: 63900 } } },
  { _key: 2001, maxProductionLimit: 1000, activities: { manufacturing: { materials: [{ quantity: 5, typeID: 34 }],
    products: [{ quantity: 100, typeID: 2000 }], skills: [{ level: 4, typeID: 3388 }], time: 300 } } },
  { _key: 4001, maxProductionLimit: 30, activities: { manufacturing: { materials: [{ quantity: 1000, typeID: 34 }],
    products: [{ quantity: 1, typeID: 4000 }], time: 6000 } } },
  { _key: 5001, maxProductionLimit: 30, activities: { manufacturing: { materials: [{ quantity: 1000, typeID: 34 }],
    products: [{ quantity: 1, typeID: 5000 }], time: 6000 } } },
]);
const VANILLA_PRODUCTS = Object.freeze([1000]);

const SPEC = Object.freeze({
  specVersion: 1, packID: "research-blueprints", packVersion: 1, typeIDMin: 342000, typeIDMax: 342999,
  sourceTypeID: 33196, nameSuffix: " Blueprint", maxReprocessingYield: 0.9,
  materialFactor: { 1: 1.25, 3: 3, 4: 5, 6: 8 }, parentUnits: { 1: 0, 3: 1, 4: 1, 6: 2 },
  timeFactor: { 1: 1.5, 3: 3, 4: 4, 6: 6 }, extraSkillsByMeta: { 4: [[3388, 3]], 6: [[3388, 3]] },
  candidateSource: "realFits", fitCatalog: "fitCatalog.js", allocations: {},
});
const CANDIDATES = Object.freeze([1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 2100, 3000, 4100, 5100]);
const FITS = Object.freeze([
  ["a", 1, 1, 1, [1100, 11, 1200, 12, 1300, 13, 1400, 14, 1500, 15, 1600, 16, 1700, 17], [2100, 1], [1800, 1, 3000, 2]],
  ["b", 1, 1, 1, [1000, 11, 1100, 12, 5100, 13], [], [4100, 1, 2100, 300]],
]);

const groupOf = new Map(GROUPS);
const jsonl = (rows) => `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;

function sdeTexts(extraTypes = [], typeMaterials = []) {
  const types = [...TYPES, ...extraTypes].map(([typeID, name, groupID, extra = {}]) => {
    const row = { _key: typeID, groupID, name: { en: name }, published: extra.published !== false };
    if (extra.iconID !== null) row.iconID = extra.iconID || 84;
    if (extra.metaGroupID) row.metaGroupID = extra.metaGroupID;
    if (extra.parent) row.variationParentTypeID = extra.parent;
    if (extra.basePrice) row.basePrice = extra.basePrice;
    if (groupOf.get(groupID) === 8) row.portionSize = 100;
    return row;
  });
  const vanilla = VANILLA_PRODUCTS.map((typeID) => ({ _key: 9000 + typeID, activities: { manufacturing: {
    products: [{ quantity: 1, typeID }], time: 1 } }, maxProductionLimit: 1 }));
  return {
    types: jsonl(types),
    groups: jsonl(GROUPS.map(([groupID, categoryID]) => ({ _key: groupID, categoryID }))),
    blueprints: jsonl([...BLUEPRINTS, ...vanilla]),
    typeDogma: jsonl([{ _key: 33196, dogmaAttributes: [] }, { _key: 1000, dogmaAttributes: [] }]),
    typeMaterials: jsonl([{ _key: 1000, materials: [{ materialTypeID: 34, quantity: 5 }] },
      ...typeMaterials.map(([typeID, materials]) => ({ _key: typeID,
        materials: materials.map(([materialTypeID, quantity]) => ({ materialTypeID, quantity })) }))]),
  };
}

function sdeOf(texts) {
  const types = officer.parseTypesJsonl(texts.types);
  const groups = officer.parseGroupsJsonl(texts.groups);
  const byProduct = officer.parseBlueprintsJsonl(texts.blueprints);
  const records = variant.parseBlueprintRecordsJsonl(texts.blueprints);
  const dogma = officer.parseTypeDogmaJsonl(texts.typeDogma, new Set([33196]));
  const materials = variant.parseTypeMaterialsJsonl(texts.typeMaterials);
  for (const parsed of [types, groups, byProduct, records, dogma, materials]) assert.ok(parsed.ok, parsed.reason);
  return { types: types.types, groupCategory: groups.groupCategory, blueprintByProduct: byProduct.blueprintByProduct,
    blueprints: records.blueprints, dogma: dogma.dogma, typeMaterials: materials.typeMaterials };
}

const build = (sde, allocations = {}, extra = {}) => variant.buildVariantBlueprintPack(sde, { ...SPEC, allocations },
  { candidates: CANDIDATES, claimed: new Set([1300]), allocate: true, ...extra });
const blueprintOf = (built, productTypeID) => built.pack.blueprints.find((entry) => entry.productTypeID === productTypeID);
const typeOf = (built, typeID) => built.pack.types.find((entry) => entry.typeID === typeID);

function packFacts(texts) {
  const sde = sdeOf(texts);
  const itemTypeRows = [...sde.types.values()].map((type) => ({ typeID: type.typeID, groupID: type.groupID,
    categoryID: groupOf.get(type.groupID), groupName: `Group ${type.groupID}`, name: type.name, published: type.published,
    iconID: type.iconID }));
  const blueprintDefinitions = [...sde.blueprintByProduct].map(([productTypeID, blueprintTypeID]) => ({ blueprintTypeID,
    productTypeID }));
  return { itemTypeRows, blueprintDefinitions };
}

module.exports = function registerVariantBlueprintTests(test) {
  test("VB1 variant generator recipes: meta 1 x1.25 up, no parent; faction x5 + 1 parent per unit, Advanced Industry 3; charge quantity", () => {
    const built = build(sdeOf(sdeTexts()));
    assert.ok(built.ok, built.reason);
    const compact = blueprintOf(built, 1100);
    assert.deepStrictEqual(compact.activities, {
      copying: { time: 720 },
      manufacturing: { materials: [{ quantity: 13, typeID: 34 }, { quantity: 4, typeID: 35 }],
        products: [{ quantity: 1, typeID: 1100 }], skills: [{ level: 1, typeID: 3380 }], time: 900 },
      research_material: { time: 315 }, research_time: { time: 315 } });
    assert.strictEqual(compact.maxProductionLimit, 300);
    const faction = blueprintOf(built, 1200).activities.manufacturing;
    assert.deepStrictEqual(faction, { materials: [{ quantity: 50, typeID: 34 }, { quantity: 15, typeID: 35 },
      { quantity: 1, typeID: 1000 }], products: [{ quantity: 1, typeID: 1200 }],
    skills: [{ level: 1, typeID: 3380 }, { level: 3, typeID: 3388 }], time: 2400 });
    const charge = blueprintOf(built, 2100);
    assert.deepStrictEqual([charge.maxProductionLimit, charge.activities.manufacturing], [1000, {
      materials: [{ quantity: 25, typeID: 34 }, { quantity: 100, typeID: 2000 }], products: [{ quantity: 100, typeID: 2100 }],
      skills: [{ level: 4, typeID: 3388 }], time: 1200 }]);
    const type = typeOf(built, compact.blueprintTypeID);
    assert.deepStrictEqual(type, { typeID: compact.blueprintTypeID, sourceTypeID: 33196, overrides: {
      name: "Compact Shield Booster Blueprint", groupID: 120, iconID: 84, basePrice: 125000, published: true,
      marketGroupID: null, description: "Blueprint for Compact Shield Booster. Researched with !bpr." } });
    assert.strictEqual(typeOf(built, blueprintOf(built, 1200).blueprintTypeID).overrides.basePrice, 500000);
  });

  test("VB2 variant generator exclusions: one reason per candidate, in report order", () => {
    const built = build(sdeOf(sdeTexts()));
    assert.ok(built.ok, built.reason);
    assert.deepStrictEqual(built.report, { candidates: 13, generated: 3, excluded: {
      VANILLA_BLUEPRINT: [1000], NO_PARENT_BLUEPRINT: [3000], NO_ICON: [1500], SHIP_EXCLUDED: [4100],
      UNSUPPORTED_CATEGORY: [5100], OFFICER: [1400], CLAIMED_BY_PACK: [1300], UNSUPPORTED_META: [1600],
      NAME_COLLISION: [1700], NOT_PUBLISHED: [1800] } });
    const noDogma = { ...sdeTexts(), typeDogma: jsonl([{ _key: 1000, dogmaAttributes: [] }]) };
    assert.deepStrictEqual(build(sdeOf(noDogma)), { ok: false, reason: "spec.sourceTypeID 33196 has no typeDogma record" });
    assert.deepStrictEqual(variant.realFitsCandidates(FITS), [...CANDIDATES].sort((a, b) => a - b));
    assert.deepStrictEqual([...variant.claimedProducts([{ packID: "x", blueprints: [{ productTypeID: 7 }] },
      { packID: "research-blueprints", blueprints: [{ productTypeID: 8 }] }, { packID: "y" }], "research-blueprints")], [7]);
  });

  test("VB3 variant generator allocations: refused without --allocate, stable, new candidate gets the lowest free typeID", () => {
    const sde = sdeOf(sdeTexts([[342001, "Somebody Else", 40]]));
    assert.deepStrictEqual(build(sde, {}, { allocate: false }),
      { ok: false, reason: "product 1100 has no allocation (run --allocate)" });
    const first = build(sde);
    assert.deepStrictEqual([first.allocations, first.newAllocations], [{ 1100: 342000, 1200: 342002, 2100: 342003 }, 3]);
    const second = build(sde, first.allocations, { allocate: false });
    assert.strictEqual(second.newAllocations, 0);
    assert.strictEqual(serializePack(second.pack), serializePack(first.pack));
    const grown = sdeOf(sdeTexts([[342001, "Somebody Else", 40], [1150, "Upgraded Shield Booster", 40,
      { metaGroupID: 1, parent: 1000 }]]));
    const next = build(grown, first.allocations, { candidates: [...CANDIDATES, 1150] });
    assert.deepStrictEqual([next.allocations, next.newAllocations], [{ ...first.allocations, 1150: 342004 }, 1]);
    const shrunk = build(sde, next.allocations, { candidates: CANDIDATES.filter((id) => id !== 1200), allocate: false });
    assert.deepStrictEqual([shrunk.allocations, shrunk.pack.types.map((entry) => entry.typeID)],
      [next.allocations, [342000, 342003]]);
    assert.match(build(sde, { 1100: 342001 }).reason, /342001 \(product 1100\) already exists in the SDE/u);
  });

  test("VB4 variant pack passes pack.js and names overrides.iconID; isUpToDate compares with CRLF read as LF", () => {
    const texts = sdeTexts();
    const built = build(sdeOf(texts));
    const plan = packLib.buildPlan([{ file: "research-blueprints.json", pack: built.pack }], packFacts(texts));
    assert.deepStrictEqual(plan.rejected, []);
    assert.deepStrictEqual(plan.packs[0].definitions.map((entry) => entry.productTypeID), [1100, 1200, 2100]);
    assert.ok(built.pack.types.every((entry) => Number.isSafeInteger(entry.overrides.iconID) && entry.sourceTypeID === 33196));
    const text = serializePack(built.pack);
    assert.strictEqual(variant.isUpToDate(text.replace(/\n/gu, "\r\n"), text), true);
    assert.strictEqual(variant.isUpToDate(text.replace("342000", "342009"), text), false);
    assert.strictEqual(variant.isUpToDate(null, text), false);
  });

  test("VB6 variant recipe never yields more on reprocessing than it costs; names of other packs collide", () => {
    const productMaterials = [[1100, [[34, 30], [35, 2], [36, 9]]], [1200, [[34, 20]]], [2100, [[34, 40]]]];
    const built = build(sdeOf(sdeTexts([], productMaterials)));
    assert.ok(built.ok, built.reason);
    const materialsOf = (typeID) => blueprintOf(built, typeID).activities.manufacturing.materials;
    assert.deepStrictEqual(materialsOf(1100), [{ quantity: 34, typeID: 34 }, { quantity: 4, typeID: 35 },
      { quantity: 10, typeID: 36 }]);
    assert.deepStrictEqual(materialsOf(1200), [{ quantity: 50, typeID: 34 }, { quantity: 15, typeID: 35 },
      { quantity: 1, typeID: 1000 }]);
    assert.deepStrictEqual(materialsOf(2100), [{ quantity: 45, typeID: 34 }, { quantity: 100, typeID: 2000 }]);
    for (const [typeID, materials] of productMaterials) {
      const manufacturing = blueprintOf(built, typeID).activities.manufacturing;
      const portion = typeID === 2100 ? 100 : 1;
      for (const [materialTypeID, quantity] of materials) {
        const input = manufacturing.materials.find((entry) => entry.typeID === materialTypeID).quantity;
        assert.ok(input * SPEC.maxReprocessingYield >= quantity * manufacturing.products[0].quantity / portion,
          `${typeID}/${materialTypeID}`);
      }
    }
    const collided = build(sdeOf(sdeTexts()), {}, { packNames: variant.packTypeNames([{ packID: "other",
      types: [{ overrides: { name: "Compact Shield Booster Blueprint" } }] }, { packID: "research-blueprints",
      types: [{ overrides: { name: "Gurista Shield Booster Blueprint" } }] }], "research-blueprints") });
    assert.deepStrictEqual(collided.report.excluded.NAME_COLLISION, [1100, 1700]);
    assert.match(variant.buildVariantBlueprintPack(sdeOf(sdeTexts()), { ...SPEC, maxReprocessingYield: 1.5 },
      { candidates: CANDIDATES }).reason, /maxReprocessingYield/u);
  });

  test("VB7 extra spec: SDE candidates, products of the realfits pack claimed, range overflow refused without output", () => {
    const sde = sdeOf(sdeTexts());
    const candidates = variant.sdeCandidates(sde);
    assert.deepStrictEqual(candidates, [1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700, 2000, 2100, 3000]);
    const extraSpec = { ...SPEC, packID: "research-blueprints-extra", typeIDMin: 343000, typeIDMax: 346999,
      candidateSource: "sde", fitCatalog: undefined };
    const realfits = build(sde);
    const claimed = variant.claimedProducts([realfits.pack], extraSpec.packID);
    const extra = variant.buildVariantBlueprintPack(sde, extraSpec, { candidates, claimed, allocate: true });
    assert.ok(extra.ok, extra.reason);
    assert.deepStrictEqual(extra.report.excluded.CLAIMED_BY_PACK, [1100, 1200, 2100]);
    assert.deepStrictEqual(extra.pack.blueprints.map((entry) => entry.productTypeID), [1300]);
    assert.ok(/candidates from the SDE/u.test(extra.pack.source));
    const tight = variant.buildVariantBlueprintPack(sde, { ...extraSpec, typeIDMax: 343000 },
      { candidates, claimed: new Set(), allocate: true });
    assert.deepStrictEqual(tight, { ok: false, reason: "product 1200: typeID range 343000-343000 exhausted" });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ct-variant-extra-"));
    const logs = [];
    const { log, error } = console;
    console.log = (line) => logs.push(String(line));
    console.error = (line) => logs.push(String(line));
    try {
      const sdeDir = path.join(root, "sde");
      fs.mkdirSync(sdeDir);
      for (const [name, text] of Object.entries(sdeTexts())) fs.writeFileSync(path.join(sdeDir, `${name}.jsonl`), text);
      const specFile = path.join(root, "spec.json");
      const specText = `${JSON.stringify({ ...extraSpec, typeIDMax: 343000 }, null, 2)}\n`;
      fs.writeFileSync(specFile, specText);
      fs.mkdirSync(path.join(root, "data"));
      const out = path.join(root, "data", "extra.json");
      assert.strictEqual(variant.main(["--spec", specFile, "--sde", sdeDir, "--out", out, "--allocate"]), 1);
      assert.ok(logs.some((line) => /typeID range 343000-343000 exhausted/u.test(line)), logs.join("\n"));
      assert.deepStrictEqual([fs.existsSync(out), fs.readFileSync(specFile, "utf8")], [false, specText]);
    } finally {
      console.log = log;
      console.error = error;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("VB8 reprocessing check: a material below typeMaterials x units per run / portionSize / yield is listed", () => {
    const productMaterials = [[1100, [[34, 30]]], [2100, [[34, 40]]]];
    const sde = sdeOf(sdeTexts([], productMaterials));
    const built = build(sde);
    assert.deepStrictEqual(variant.reprocessingProblems(built.pack, sde, SPEC), []);
    const lowered = JSON.parse(JSON.stringify(built.pack));
    blueprintOf({ pack: lowered }, 1100).activities.manufacturing.materials[0].quantity = 33;
    blueprintOf({ pack: lowered }, 2100).activities.manufacturing.materials = [];
    const charge = blueprintOf(built, 2100).blueprintTypeID;
    assert.deepStrictEqual(variant.reprocessingProblems(lowered, sde, SPEC), [
      `blueprint ${blueprintOf(built, 1100).blueprintTypeID}: material 34 input 33 x 0.9 below 30 reprocessed`,
      `blueprint ${charge}: material 34 input 0 x 0.9 below 40 reprocessed`]);
  });

  test("VB9 shipped research packs: every material covers its reprocessed quantity at maxReprocessingYield", () => {
    const sdeDir = path.join(modDir, "..", "..", "_local", "sde", "eve-online-static-data-3724492-jsonl");
    if (!fs.existsSync(path.join(sdeDir, "typeMaterials.jsonl"))) return { skip: "needs local SDE 3724492" };
    const types = officer.parseTypesJsonl(fs.readFileSync(path.join(sdeDir, "types.jsonl"), "utf8"));
    const materials = variant.parseTypeMaterialsJsonl(fs.readFileSync(path.join(sdeDir, "typeMaterials.jsonl"), "utf8"));
    const sde = { types: types.types, typeMaterials: materials.typeMaterials };
    for (const name of ["realfits", "extra"]) {
      const spec = JSON.parse(fs.readFileSync(path.join(modDir, "tools", `variant-blueprints.${name}.spec.json`), "utf8"));
      const pack = JSON.parse(fs.readFileSync(path.join(modDir, "data", `${spec.packID}.json`), "utf8"));
      assert.ok(pack.blueprints.length > 0, name);
      assert.deepStrictEqual(variant.reprocessingProblems(pack, sde, spec), [], name);
    }
  });

  test("VB5 variant CLI: --allocate writes spec and pack, second run changes nothing, --check 0/1, no SDE 2", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ct-variant-"));
    const logs = [];
    const { log, error } = console;
    console.log = (line) => logs.push(String(line));
    console.error = (line) => logs.push(String(line));
    try {
      const sdeDir = path.join(root, "sde");
      const dataDir = path.join(root, "data");
      fs.mkdirSync(sdeDir);
      fs.mkdirSync(dataDir);
      for (const [name, text] of Object.entries(sdeTexts())) fs.writeFileSync(path.join(sdeDir, `${name}.jsonl`), text);
      const catalog = path.join(root, "fitCatalog.js");
      fs.writeFileSync(catalog, `"use strict";\nmodule.exports = { FITS: ${JSON.stringify(FITS)} };\n`);
      fs.writeFileSync(path.join(dataDir, "other.json"), JSON.stringify({ packID: "other", types: [],
        blueprints: [{ productTypeID: 1300 }] }));
      const specFile = path.join(root, "spec.json");
      fs.writeFileSync(specFile, `${JSON.stringify({ ...SPEC, fitCatalog: catalog }, null, 2)}\n`);
      const out = path.join(dataDir, "research-blueprints.json");
      const args = ["--spec", specFile, "--sde", sdeDir, "--out", out];
      assert.strictEqual(variant.main([...args, "--check"]), 1);
      assert.strictEqual(variant.main([...args, "--allocate", "--report"]), 0);
      const specText = fs.readFileSync(specFile, "utf8");
      const packText = fs.readFileSync(out, "utf8");
      assert.deepStrictEqual(JSON.parse(specText).allocations, { 1100: 342000, 1200: 342001, 2100: 342002 });
      assert.ok(logs.includes("  excluded by reason: VANILLA_BLUEPRINT 1, NO_PARENT_BLUEPRINT 1, NO_ICON 1, SHIP_EXCLUDED 1, "
        + "UNSUPPORTED_CATEGORY 1, OFFICER 1, CLAIMED_BY_PACK 1, UNSUPPORTED_META 1, NAME_COLLISION 1, NOT_PUBLISHED 1"), logs.join("\n"));
      assert.strictEqual(variant.main([...args, "--allocate"]), 0);
      assert.deepStrictEqual([fs.readFileSync(specFile, "utf8"), fs.readFileSync(out, "utf8")], [specText, packText]);
      assert.strictEqual(variant.main([...args, "--check"]), 0);
      fs.writeFileSync(out, packText.replace("Researched", "Found"));
      assert.strictEqual(variant.main([...args, "--check"]), 1);
      assert.strictEqual(variant.main(["--spec", specFile, "--sde", path.join(root, "none"), "--check"]), 2);
      assert.ok(logs.includes(`SDE not found at ${path.join(root, "none")}`));
    } finally {
      console.log = log;
      console.error = error;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("VB10 variant CLI --check: a shipped material below its reprocessed quantity fails with the reprocessing message", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ct-variant-reprocess-"));
    const logs = [];
    const { log, error } = console;
    console.log = (line) => logs.push(String(line));
    console.error = (line) => logs.push(String(line));
    try {
      const sdeDir = path.join(root, "sde");
      fs.mkdirSync(sdeDir);
      fs.mkdirSync(path.join(root, "data"));
      for (const [name, text] of Object.entries(sdeTexts([], [[1100, [[34, 30]]]]))) {
        fs.writeFileSync(path.join(sdeDir, `${name}.jsonl`), text);
      }
      const specFile = path.join(root, "spec.json");
      fs.writeFileSync(specFile, `${JSON.stringify({ ...SPEC, candidateSource: "sde", fitCatalog: undefined }, null, 2)}\n`);
      const out = path.join(root, "data", "research-blueprints.json");
      const args = ["--spec", specFile, "--sde", sdeDir, "--out", out];
      assert.strictEqual(variant.main([...args, "--allocate"]), 0);
      assert.strictEqual(variant.main([...args, "--check"]), 0);
      const pack = JSON.parse(fs.readFileSync(out, "utf8"));
      blueprintOf({ pack }, 1100).activities.manufacturing.materials[0].quantity = 1;
      fs.writeFileSync(out, serializePack(pack));
      logs.length = 0;
      assert.strictEqual(variant.main([...args, "--check"]), 1);
      assert.ok(logs.some((line) => line.endsWith(": 1 materials reprocess to more than they cost")), logs.join("\n"));
    } finally {
      console.log = log;
      console.error = error;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("VB11 variant allocation skips typeIDs of other packs", () => {
    const sde = sdeOf(sdeTexts());
    const reserved = variant.buildVariantBlueprintPack(sde, { ...SPEC, allocations: {} }, { candidates: CANDIDATES,
      claimed: new Set([1300]), allocate: true,
      reserved: officer.reservedTypeIDs([{ packID: "other", types: [{ typeID: 342000 }] },
        { packID: "research-blueprints", types: [{ typeID: 342001 }] }], "research-blueprints") });
    assert.ok(reserved.ok, reserved.reason);
    assert.deepStrictEqual(reserved.allocations, { 1100: 342001, 1200: 342002, 2100: 342003 });
  });

  test("VB12 variant CLI: --allocate skips a typeID of another pack in the --out directory, a pinned allocation it takes is refused", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ct-variant-reserved-"));
    const logs = [];
    const { log, error } = console;
    console.log = (line) => logs.push(String(line));
    console.error = (line) => logs.push(String(line));
    try {
      const sdeDir = path.join(root, "sde");
      const dataDir = path.join(root, "data");
      fs.mkdirSync(sdeDir);
      fs.mkdirSync(dataDir);
      for (const [name, text] of Object.entries(sdeTexts())) fs.writeFileSync(path.join(sdeDir, `${name}.jsonl`), text);
      const catalog = path.join(root, "fitCatalog.js");
      fs.writeFileSync(catalog, `"use strict";\nmodule.exports = { FITS: ${JSON.stringify(FITS)} };\n`);
      const other = path.join(dataDir, "other.json");
      fs.writeFileSync(other, JSON.stringify({ packID: "other", types: [{ typeID: 342000 }], blueprints: [{ productTypeID: 1300 }] }));
      const specFile = path.join(root, "spec.json");
      fs.writeFileSync(specFile, `${JSON.stringify({ ...SPEC, fitCatalog: catalog }, null, 2)}\n`);
      const out = path.join(dataDir, "research-blueprints.json");
      const args = ["--spec", specFile, "--sde", sdeDir, "--out", out];
      assert.strictEqual(variant.main([...args, "--allocate"]), 0, logs.join("\n"));
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(specFile, "utf8")).allocations, { 1100: 342001, 1200: 342002, 2100: 342003 });
      assert.strictEqual(variant.main([...args, "--check"]), 0, logs.join("\n"));
      fs.writeFileSync(other, JSON.stringify({ packID: "other", types: [{ typeID: 342002 }], blueprints: [{ productTypeID: 1300 }] }));
      logs.length = 0;
      assert.strictEqual(variant.main([...args, "--check"]), 1);
      assert.ok(logs.includes("refused: allocation 342002 collides with pack other"), logs.join("\n"));
    } finally {
      console.log = log;
      console.error = error;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
};
