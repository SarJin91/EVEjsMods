"use strict";

const { planFlow } = require("./flow");
const { targetPoints } = require("./research");
const { PATH, pathsOfBlueprint } = require("./packPaths");

const COVERAGE_PATH = Object.freeze({ COMBAT: "combat", STARTER: "starter", FLOW: "flow", LAB: "lab",
  GRANT: "grant" });
const DECLARED_PREFIX = "declared:";
const POINT_PATHS = Object.freeze(new Set([COVERAGE_PATH.COMBAT, COVERAGE_PATH.LAB, COVERAGE_PATH.GRANT]));
const NOT_COVERING = Object.freeze(new Set([`${DECLARED_PREFIX}${PATH.RESEARCH}`,
  `${DECLARED_PREFIX}${PATH.EXCLUDED}`]));
const NONE = Object.freeze([]);

function count(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function idSet(list) {
  return new Set((Array.isArray(list) ? list : []).map(count).filter((id) => id > 0));
}

function combatSources(cfg) {
  return cfg.discoveryEnabled === true || cfg.analysisEnabled === true || cfg.usageEnabled === true;
}

function isCovering(path) {
  return !NOT_COVERING.has(path);
}

function isCoveredPaths(paths) {
  return Array.isArray(paths) && paths.some(isCovering);
}

function packBlueprintsOf(rows, packPaths) {
  const out = [];
  const seen = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    const blueprintTypeId = count(row && row.blueprintTypeId);
    const productTypeId = count(row && row.productTypeId);
    if (blueprintTypeId === 0 || productTypeId === 0 || seen.has(blueprintTypeId)) continue;
    if (pathsOfBlueprint(packPaths, blueprintTypeId).length === 0) continue;
    seen.add(blueprintTypeId);
    out.push({ blueprintTypeId, productTypeId, name: String(row.productName || `type ${productTypeId}`) });
  }
  return out.sort((a, b) => a.blueprintTypeId - b.blueprintTypeId);
}

function collectItems(entries, packBlueprints, packPaths, starters, combatIds) {
  const items = new Map();
  const declare = (paths, blueprintTypeId) => {
    for (const path of pathsOfBlueprint(packPaths, blueprintTypeId)) paths.add(`${DECLARED_PREFIX}${path}`);
  };
  for (const entry of Array.isArray(entries) ? entries : []) {
    const productTypeId = count(entry && entry.productTypeId);
    if (productTypeId === 0 || items.has(productTypeId)) continue;
    const paths = new Set();
    if (combatIds.has(count(entry.categoryId))) paths.add(COVERAGE_PATH.COMBAT);
    if (entry.starter === true || starters.has(productTypeId) || starters.has(count(entry.blueprintTypeId))) {
      paths.add(COVERAGE_PATH.STARTER);
    }
    declare(paths, count(entry.blueprintTypeId));
    items.set(productTypeId, { typeId: productTypeId, blueprintTypeId: count(entry.blueprintTypeId),
      name: String(entry.productName || `type ${productTypeId}`), entry, paths });
  }
  for (const pack of Array.isArray(packBlueprints) ? packBlueprints : []) {
    const productTypeId = count(pack && pack.productTypeId);
    const blueprintTypeId = count(pack && pack.blueprintTypeId);
    if (productTypeId === 0 || blueprintTypeId === 0 || items.has(productTypeId)) continue;
    const paths = new Set();
    if (starters.has(productTypeId) || starters.has(blueprintTypeId)) paths.add(COVERAGE_PATH.STARTER);
    declare(paths, blueprintTypeId);
    items.set(productTypeId, { typeId: productTypeId, blueprintTypeId,
      name: String(pack.name || `type ${productTypeId}`), entry: null, paths });
  }
  return items;
}

function hasPointPath(item) {
  return [...item.paths].some((path) => POINT_PATHS.has(path)) && !item.paths.has(COVERAGE_PATH.STARTER);
}

function addFlow(items, graph, cfg, requires) {
  const percent = count(cfg.claimComponentPercent);
  const flowOn = cfg.flowEnabled === true;
  if (!graph || (!flowOn && percent === 0)) return;
  const catalog = { byProduct: (typeId) => {
    const item = items.get(count(typeId));
    return item && item.entry ? item.entry : null;
  } };
  const roots = [...items.values()].filter((item) => item.entry !== null && hasPointPath(item));
  const flowed = flowOn ? planFlow(roots.map((item) => ({ productTypeId: item.typeId, pointsBefore: 0,
    add: targetPoints(item.entry, cfg) })), graph, catalog, cfg) : new Map();
  for (const item of items.values()) {
    if (item.entry === null || item.paths.has(COVERAGE_PATH.STARTER)) continue;
    const target = targetPoints(item.entry, cfg);
    const flowCap = Math.floor((target * count(cfg.flowMaxPercent)) / 100);
    let total = Math.min(flowed.get(item.typeId) || 0, flowCap);
    if (percent > 0) {
      const each = Math.min(Math.ceil((percent * target) / 100), target);
      for (const consumerId of graph.consumersOf(item.typeId)) {
        if (requires && requires(consumerId, item.typeId)) continue;
        const consumer = items.get(consumerId);
        if (consumerId !== item.typeId && consumer && consumer.entry !== null && hasPointPath(consumer)) total += each;
      }
    }
    if (total >= target) item.paths.add(COVERAGE_PATH.FLOW);
  }
}

function addLab(items, labInputs, cfg) {
  if (cfg.labEnabled !== true || !(cfg.labMaxPercent > 0) || typeof labInputs !== "function") return;
  for (const item of items.values()) {
    if (item.entry === null || item.paths.has(COVERAGE_PATH.STARTER)) continue;
    const inputs = labInputs(item.entry);
    if (inputs && inputs.size > 0) item.paths.add(COVERAGE_PATH.LAB);
  }
}

function computeCoverage({ entries, graph = null, packBlueprints = NONE, packPaths = null, starterIds = NONE,
  cfg, labInputs = null, requires = null }) {
  const combatIds = combatSources(cfg) ? idSet(cfg.coverageCombatCategoryIds) : new Set();
  const items = collectItems(entries, packBlueprints, packPaths, idSet(starterIds), combatIds);
  addLab(items, labInputs, cfg);
  addFlow(items, graph, cfg, typeof requires === "function" ? requires : null);
  const byPath = {};
  const pathsByType = new Map();
  const orphans = [];
  let covered = 0;
  let excluded = 0;
  let labOnly = 0;
  for (const item of items.values()) {
    const paths = Object.freeze([...item.paths].sort());
    pathsByType.set(item.typeId, paths);
    for (const path of paths) byPath[path] = (byPath[path] || 0) + 1;
    const covering = paths.filter(isCovering);
    if (covering.length > 0) {
      covered += 1;
      if (covering.length === 1 && covering[0] === COVERAGE_PATH.LAB) labOnly += 1;
    } else if (item.paths.has(`${DECLARED_PREFIX}${PATH.EXCLUDED}`)) {
      excluded += 1;
    } else {
      orphans.push(Object.freeze({ typeId: item.typeId, blueprintTypeId: item.blueprintTypeId, name: item.name }));
    }
  }
  orphans.sort((a, b) => a.typeId - b.typeId);
  return Object.freeze({
    total: items.size,
    covered,
    byPath: Object.freeze(byPath),
    labOnly,
    excluded,
    orphans: Object.freeze(orphans),
    pathsOf: (productTypeId) => pathsByType.get(count(productTypeId)) || NONE,
  });
}

module.exports = { COVERAGE_PATH, DECLARED_PREFIX, isCoveredPaths, packBlueprintsOf, computeCoverage };
