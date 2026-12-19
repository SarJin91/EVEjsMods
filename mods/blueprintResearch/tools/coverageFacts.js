"use strict";

const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { buildCatalog } = require("../lib/core/catalog");
const { applyMaterialValues } = require("../lib/core/itemValue");
const { buildRecipeGraph } = require("../lib/core/recipes");
const { computeCoverage, packBlueprintsOf, COVERAGE_PATH } = require("../lib/core/coverage");
const { planPrerequisites, finalizeGate, deadEndsOf, parseCategoryPercents } = require("../lib/core/gating");
const { parsePackPaths, EMPTY } = require("../lib/core/packPaths");
const { parseLabOverrides, labInputsFor } = require("../lib/core/lab");

const MOD_DIR = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(MOD_DIR, "..", "..");
const DEFAULT_SDE = path.join(REPO_ROOT, "_local", "sde", "eve-online-static-data-3724492-jsonl");
const DEFAULT_PACKS = path.join(REPO_ROOT, "mods", "customTypes", "data");
const FACTS_FILE = path.join(MOD_DIR, "test", "coverage", "vanilla-facts.json");
const EXCEPTIONS_FILE = path.join(MOD_DIR, "test", "coverage", "orphan-exceptions.json");
const PACK_PATHS_FILE = path.join(MOD_DIR, "data", "pack-paths.json");
const LAB_OVERRIDES_FILE = path.join(MOD_DIR, "data", "lab-overrides.json");
const OUTLANDS_CONFIG = path.join(REPO_ROOT, "mods", "outlands", "config.js");
const BLUEPRINT_CATEGORY_ID = 9;
const FORMULA_GROUP_IDS = Object.freeze([1888, 1889, 1890, 4097]);
const RECIPE_ACTIVITIES = Object.freeze(["manufacturing", "reaction"]);

function readJson(file) {
  const text = fs.readFileSync(file, "utf8");
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
}

function readPacks(dir) {
  if (!fs.existsSync(dir)) return null;
  return fs.readdirSync(dir).filter((name) => name.endsWith(".json")).sort()
    .map((name) => ({ file: name, pack: readJson(path.join(dir, name)) }));
}

function isCopyable(type) {
  return Number(type.categoryId) === BLUEPRINT_CATEGORY_ID && !FORMULA_GROUP_IDS.includes(Number(type.groupId))
    && !/reaction formula/i.test(`${type.groupName || ""} ${type.name || ""}`);
}

function recipeOf(activities) {
  for (const activity of RECIPE_ACTIVITIES) {
    const block = activities && activities[activity];
    const product = block && Array.isArray(block.products) ? block.products[0] : null;
    const productTypeId = Number(product && product.typeID);
    if (!Number.isSafeInteger(productTypeId) || productTypeId <= 0) continue;
    const materials = (Array.isArray(block.materials) ? block.materials : [])
      .map((m) => [Number(m && m.typeID), Number(m && m.quantity)])
      .filter(([typeId, quantity]) => Number.isSafeInteger(typeId) && typeId > 0 && quantity > 0);
    return { activity, productTypeId, materials, outputPerRun: Number(product.quantity) || 1 };
  }
  return null;
}

function inventedBlueprintsOf(activities) {
  const products = activities && activities.invention && activities.invention.products;
  return (Array.isArray(products) ? products : []).map((product) => Number(product && product.typeID))
    .filter((typeId) => Number.isSafeInteger(typeId) && typeId > 0);
}

function inventionRows(blueprintTypeIds) {
  return (Array.isArray(blueprintTypeIds) ? blueprintTypeIds : [])
    .map((blueprintTypeId) => ({ blueprintTypeId, materials: [] }));
}

function packReferences(packs) {
  const ids = new Set();
  for (const { pack } of packs || []) {
    for (const type of Array.isArray(pack.types) ? pack.types : []) {
      if (Number.isSafeInteger(type.sourceTypeID)) ids.add(type.sourceTypeID);
    }
    for (const blueprint of Array.isArray(pack.blueprints) ? pack.blueprints : []) {
      const recipe = recipeOf(blueprint.activities);
      if (Number.isSafeInteger(blueprint.productTypeID)) ids.add(blueprint.productTypeID);
      for (const [typeId] of recipe ? recipe.materials : []) ids.add(typeId);
    }
  }
  return ids;
}

async function readTypes(file, wanted) {
  const out = new Map();
  const lines = readline.createInterface({ input: fs.createReadStream(file, "utf8"), crlfDelay: Infinity });
  for await (const line of lines) {
    const match = /^\{"_key": (\d+)/.exec(line);
    if (!match || !wanted.has(Number(match[1]))) continue;
    const row = JSON.parse(line);
    const basePrice = Number(row.basePrice);
    out.set(row._key, { groupId: Number(row.groupID) || 0, published: row.published !== false,
      basePrice: Number.isFinite(basePrice) && basePrice > 0 ? basePrice : 0,
      name: String((row.name && row.name.en) || "") });
  }
  return out;
}

function readJsonl(file) {
  return fs.readFileSync(file, "utf8").split(/\r?\n/).filter((line) => line.trim() !== "").map((line) => JSON.parse(line));
}

async function buildFacts(sdeDir, packs) {
  const blueprints = [];
  for (const row of readJsonl(path.join(sdeDir, "blueprints.jsonl"))) {
    const recipe = recipeOf(row.activities);
    if (recipe) {
      blueprints.push({ blueprintTypeId: row._key, ...recipe, invented: inventedBlueprintsOf(row.activities) });
    }
  }
  const wanted = packReferences(packs);
  for (const blueprint of blueprints) {
    wanted.add(blueprint.blueprintTypeId);
    wanted.add(blueprint.productTypeId);
    for (const [typeId] of blueprint.materials) wanted.add(typeId);
  }
  const types = await readTypes(path.join(sdeDir, "types.jsonl"), wanted);
  const groups = new Map(readJsonl(path.join(sdeDir, "groups.jsonl")).map((row) => [row._key,
    { categoryId: Number(row.categoryID) || 0, name: String((row.name && row.name.en) || "") }]));
  const full = (typeId) => {
    const type = types.get(typeId);
    if (!type) return null;
    const group = groups.get(type.groupId) || { categoryId: 0, name: "" };
    return { ...type, categoryId: group.categoryId, groupName: group.name };
  };
  const facts = { sde: path.basename(sdeDir), blueprints: [], materials: {}, types: {}, groups: {} };
  const products = new Set();
  for (const blueprint of blueprints.sort((a, b) => a.blueprintTypeId - b.blueprintTypeId)) {
    const bp = full(blueprint.blueprintTypeId);
    const product = full(blueprint.productTypeId);
    if (!bp || !product) continue;
    products.add(blueprint.productTypeId);
    facts.blueprints.push([blueprint.blueprintTypeId, blueprint.productTypeId, blueprint.activity, bp.published ? 1 : 0,
      isCopyable(bp) ? 1 : 0, product.categoryId, product.groupId, product.basePrice, product.name,
      blueprint.materials, blueprint.outputPerRun, blueprint.invented]);
    for (const [typeId] of blueprint.materials) {
      const material = types.get(typeId);
      if (material && material.basePrice > 0) facts.materials[typeId] = material.basePrice;
    }
  }
  for (const typeId of [...packReferences(packs)].sort((a, b) => a - b)) {
    const type = full(typeId);
    if (!type || products.has(typeId)) continue;
    facts.types[typeId] = [type.categoryId, type.groupId, type.basePrice, type.published ? 1 : 0, type.name];
  }
  for (const [groupId, group] of [...groups].sort((a, b) => a[0] - b[0])) {
    facts.groups[groupId] = [group.categoryId, group.name];
  }
  return facts;
}

function vanillaIndex(facts) {
  const byType = new Map();
  for (const [typeId, row] of Object.entries(facts.types || {})) {
    byType.set(Number(typeId), { categoryId: row[0], groupId: row[1], basePrice: row[2], published: row[3] === 1,
      name: row[4] });
  }
  for (const row of facts.blueprints || []) {
    if (byType.has(row[1])) continue;
    byType.set(row[1], { categoryId: row[5], groupId: row[6], basePrice: row[7], published: true, name: row[8] });
  }
  return byType;
}

function groupOf(facts, groupId) {
  const row = facts.groups && facts.groups[groupId];
  return row ? { categoryId: row[0], name: row[1] } : { categoryId: 0, name: "" };
}

function packTypes(facts, packs, vanilla) {
  const out = new Map();
  for (const { pack } of packs || []) {
    for (const type of Array.isArray(pack.types) ? pack.types : []) {
      const source = vanilla.get(type.sourceTypeID) || { categoryId: 0, groupId: 0, basePrice: 0, published: true,
        name: "" };
      const overrides = type.overrides && typeof type.overrides === "object" ? type.overrides : {};
      const resolved = { ...source };
      if (overrides.name !== undefined) resolved.name = String(overrides.name);
      if (overrides.groupID !== undefined) {
        resolved.groupId = Number(overrides.groupID) || 0;
        resolved.categoryId = groupOf(facts, resolved.groupId).categoryId;
      }
      if (overrides.basePrice !== undefined) resolved.basePrice = Number(overrides.basePrice) || 0;
      if (overrides.published !== undefined) resolved.published = overrides.published !== false;
      resolved.groupName = groupOf(facts, resolved.groupId).name;
      out.set(type.typeID, resolved);
    }
  }
  return out;
}

function rowsFromFacts(facts, packs, cfg) {
  const vanilla = vanillaIndex(facts);
  const custom = packTypes(facts, packs, vanilla);
  const typeOf = (typeId) => custom.get(typeId) || vanilla.get(typeId) || null;
  const typeFacts = (typeId) => {
    const id = Number(typeId);
    const type = typeOf(id);
    const material = Number(facts.materials && facts.materials[id]) || 0;
    return { basePrice: material || (type ? type.basePrice : 0), groupId: type ? type.groupId : 0,
      categoryId: type ? type.categoryId : 0, published: true, name: type ? type.name : "" };
  };
  const priceOf = (typeId) => typeFacts(typeId).basePrice;
  const rows = [];
  for (const row of facts.blueprints || []) {
    rows.push({ blueprintTypeId: row[0], productTypeId: row[1], maxRuns: 0, outputPerRun: row[10] || 1,
      bpPublished: row[3] === 1, copyable: row[4] === 1, productCategoryId: row[5], productName: row[8],
      blueprintName: "", activity: row[2], materials: row[9].map(([typeId, quantity]) => ({ typeId, quantity })),
      inventions: inventionRows(row[11]), reaction: row[2] === "reaction", productGroupId: row[6],
      productBasePrice: row[7] });
  }
  for (const { pack } of packs || []) {
    for (const blueprint of Array.isArray(pack.blueprints) ? pack.blueprints : []) {
      const recipe = recipeOf(blueprint.activities);
      const bp = typeOf(blueprint.blueprintTypeID);
      const product = typeOf(blueprint.productTypeID);
      if (!bp || !product) continue;
      rows.push({ blueprintTypeId: blueprint.blueprintTypeID, productTypeId: blueprint.productTypeID, maxRuns: 0,
        outputPerRun: recipe ? recipe.outputPerRun : 1, bpPublished: false, copyable: isCopyable(bp),
        productCategoryId: product.categoryId, productName: product.name, blueprintName: bp.name,
        activity: recipe ? recipe.activity : "",
        materials: recipe ? recipe.materials.map(([typeId, quantity]) => ({ typeId, quantity })) : [],
        inventions: inventionRows(inventedBlueprintsOf(blueprint.activities)),
        reaction: recipe !== null && recipe.activity === "reaction",
        productGroupId: product.groupId, productBasePrice: product.basePrice });
    }
  }
  return { rows: applyMaterialValues(rows, priceOf, cfg), typeFacts };
}

function checkPackDeclarations(packs, packPaths) {
  const problems = [];
  const declared = new Map((packPaths.packs || []).map((pack) => [pack.id, pack]));
  for (const { file, pack } of packs || []) {
    const id = String(pack.packID || file);
    const entry = declared.get(id);
    if (!entry) {
      problems.push(`pack ${id} has no declared path - add the pack to data/pack-paths.json`);
      continue;
    }
    for (const blueprint of Array.isArray(pack.blueprints) ? pack.blueprints : []) {
      const blueprintTypeId = blueprint.blueprintTypeID;
      if (entry.min > 0 && blueprintTypeId >= entry.min && blueprintTypeId <= entry.max) continue;
      problems.push(`pack ${id}: blueprint ${blueprintTypeId} is outside the declared range `
        + `${entry.min}-${entry.max}`);
    }
  }
  return problems;
}

function groupIndexOf(facts, packs) {
  const vanilla = vanillaIndex(facts);
  const all = new Map([...vanilla, ...packTypes(facts, packs, vanilla)]);
  const index = new Map();
  for (const [typeId, type] of all) {
    if (type.published === false || !(type.basePrice > 0)) continue;
    const ids = index.get(type.groupId) || [];
    ids.push(typeId);
    index.set(type.groupId, ids);
  }
  for (const ids of index.values()) ids.sort((a, b) => a - b);
  return (groupId) => index.get(Number(groupId)) || [];
}

function labInputsOf({ facts, packs, labOverridesDoc, graph, catalog, typeFacts, cfg }) {
  if (cfg.labEnabled !== true) return { labInputs: null, problems: [] };
  const parsed = parseLabOverrides(labOverridesDoc === undefined ? readJson(LAB_OVERRIDES_FILE) : labOverridesDoc);
  const overrides = parsed.ok ? parsed.overrides : {};
  const groupTypes = groupIndexOf(facts, packs);
  const outputPerRun = (typeId) => {
    const entry = catalog.byProduct(typeId);
    return entry ? entry.outputPerRun : 1;
  };
  return { labInputs: (entry) => labInputsFor(entry, { graph, typeFacts, overrides, groupTypes, outputPerRun }, cfg),
    problems: parsed.ok ? [] : parsed.problems.map((problem) => `lab overrides: ${problem}`) };
}

function starterTypeOf(result, starterIds) {
  const ids = new Set((Array.isArray(starterIds) ? starterIds : []).map(Number));
  return (typeId) => ids.has(Number(typeId)) || result.pathsOf(typeId).includes(COVERAGE_PATH.STARTER);
}

function runGating(base, result, cfg) {
  const isStarterType = starterTypeOf(result, base.starterIds);
  const candidates = planPrerequisites({ entries: base.entries, catalog: base.catalog, graph: base.graph,
    isStarterType, cfg });
  const candidateResult = computeCoverage({ ...base, requires: candidates.requires });
  const gate = finalizeGate(candidates, candidateResult.pathsOf, isStarterType);
  const gatedResult = computeCoverage({ ...base, requires: gate.requires });
  return { gate, candidates, candidateResult, gatedResult, isStarterType,
    deadEnds: deadEndsOf(gate, gatedResult.pathsOf, isStarterType) };
}

function runCoverage({ facts, packs, packPathsDoc, labOverridesDoc, cfg, starterIds = cfg.starterTypeIds,
  gating = false }) {
  const parsed = cfg.packPathsEnabled === true ? parsePackPaths(packPathsDoc) : EMPTY;
  const packPaths = parsed.ok ? parsed : EMPTY;
  const { rows, typeFacts } = rowsFromFacts(facts, packs, cfg);
  const catalog = buildCatalog(rows, cfg, packPaths.researchRanges);
  const graph = buildRecipeGraph(rows, catalog, typeFacts, cfg);
  const lab = labInputsOf({ facts, packs, labOverridesDoc, graph, catalog, typeFacts, cfg });
  const base = { entries: catalog.sortedByName(), graph, packBlueprints: packBlueprintsOf(rows, packPaths), packPaths,
    starterIds, cfg, labInputs: lab.labInputs };
  const result = computeCoverage(base);
  const run = { result, packPaths, problems: [...(parsed.problems || []), ...lab.problems], catalog, graph };
  if (gating !== true) return run;
  const gated = runGating({ ...base, catalog }, result, cfg);
  return { ...run, ...gated, problems: [...run.problems,
    ...parseCategoryPercents(cfg.gatingCategoryPercents).problems] };
}

function outlandsStarterIds() {
  if (!fs.existsSync(OUTLANDS_CONFIG)) return null;
  const ids = require(OUTLANDS_CONFIG).DEFAULTS.starterKitTypeIds;
  return Array.isArray(ids) ? [...ids] : [];
}

function newOrphans(result, exceptions) {
  const known = exceptions && typeof exceptions === "object" ? exceptions : {};
  return result.orphans.filter((orphan) => !Object.prototype.hasOwnProperty.call(known, String(orphan.typeId)));
}

module.exports = { MOD_DIR, REPO_ROOT, DEFAULT_SDE, DEFAULT_PACKS, FACTS_FILE, EXCEPTIONS_FILE, PACK_PATHS_FILE,
  readJson, readPacks, buildFacts, rowsFromFacts, checkPackDeclarations, runCoverage, newOrphans, OUTLANDS_CONFIG,
  outlandsStarterIds };
