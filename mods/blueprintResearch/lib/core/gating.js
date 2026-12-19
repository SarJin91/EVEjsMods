"use strict";

const { STATE, isStarter, statusOf } = require("./research");
const { isCoveredPaths } = require("./coverage");

const WHY = Object.freeze({ RECIPE: "recipe", INVENTION: "invention" });
const NONE = Object.freeze([]);
const CATEGORY_PERCENT = /^\s*(\d+)\s*:\s*(\d+)\s*$/;

function count(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function parseCategoryPercents(list) {
  const map = new Map();
  const problems = [];
  for (const item of Array.isArray(list) ? list : []) {
    const match = CATEGORY_PERCENT.exec(String(item));
    const categoryId = match ? count(match[1]) : 0;
    const percent = match ? Number(match[2]) : -1;
    if (categoryId === 0 || !(percent >= 0 && percent <= 100)) {
      problems.push(`gatingCategoryPercents entry ${JSON.stringify(item)} must be "<categoryId>:<0-100>" - entry skipped`);
      continue;
    }
    map.set(categoryId, percent);
  }
  return { map, problems };
}

function gateOf(byType, extra = {}) {
  const pairs = new Map();
  let edges = 0;
  let invention = 0;
  for (const [typeId, list] of byType) {
    pairs.set(typeId, new Set(list.map((prereq) => prereq.typeId)));
    edges += list.length;
    invention += list.filter((prereq) => prereq.why === WHY.INVENTION).length;
  }
  const types = Object.freeze([...byType.keys()].sort((a, b) => a - b));
  return Object.freeze({
    prerequisitesOf: (productTypeId) => byType.get(count(productTypeId)) || NONE,
    requires: (consumerTypeId, componentTypeId) => {
      const set = pairs.get(count(consumerTypeId));
      return set !== undefined && set.has(count(componentTypeId));
    },
    types,
    size: Object.freeze({ gated: byType.size, edges, invention, ...extra }),
  });
}

function planPrerequisites({ entries, catalog, graph, isStarterType, cfg }) {
  const percents = parseCategoryPercents(cfg.gatingCategoryPercents).map;
  const starterType = typeof isStarterType === "function" ? isStarterType : () => false;
  const ungated = (entry) => !entry || isStarter(entry) || starterType(entry.productTypeId) === true;
  const max = count(cfg.gatingMaxPrerequisites);
  const minShare = Number(cfg.gatingMinShare) || 0;
  const withInvention = cfg.gatingInventionPrerequisite === true && graph && typeof graph.inventedFrom === "function";
  const byType = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const productTypeId = count(entry && entry.productTypeId);
    if (productTypeId === 0 || byType.has(productTypeId) || ungated(entry)) continue;
    const categoryPercent = percents.get(count(entry.categoryId));
    const need = categoryPercent === undefined ? count(cfg.gatingRequirePercent) : categoryPercent;
    if (need === 0 || max === 0) continue;
    const list = [];
    const taken = new Set([productTypeId]);
    const add = (part, why) => {
      list.push(Object.freeze({ typeId: part.productTypeId, blueprintTypeId: part.blueprintTypeId, need, why }));
      taken.add(part.productTypeId);
    };
    if (withInvention) {
      for (const source of graph.inventedFrom(entry.blueprintTypeId)) {
        const part = catalog.byBlueprint(source.blueprintTypeId);
        if (ungated(part) || taken.has(part.productTypeId)) continue;
        add(part, WHY.INVENTION);
        break;
      }
    }
    const components = graph && typeof graph.componentsOf === "function" ? graph.componentsOf(productTypeId) : NONE;
    for (const component of components) {
      if (list.length >= max) break;
      if (component.researchable !== true || component.share < minShare || taken.has(component.typeId)) continue;
      const part = catalog.byProduct(component.typeId);
      if (ungated(part)) continue;
      add(part, WHY.RECIPE);
    }
    if (list.length > 0) byType.set(productTypeId, Object.freeze(list));
  }
  return gateOf(byType);
}

function isReachable(prereq, gatedPathsOf, starterType) {
  return starterType(prereq.typeId) === true || isCoveredPaths(gatedPathsOf(prereq.typeId));
}

function finalizeGate(candidates, gatedPathsOf, isStarterType) {
  const starterType = typeof isStarterType === "function" ? isStarterType : () => false;
  const byType = new Map();
  const dropped = [];
  for (const typeId of candidates.types) {
    const kept = [];
    for (const prereq of candidates.prerequisitesOf(typeId)) {
      if (isReachable(prereq, gatedPathsOf, starterType)) kept.push(prereq);
      else dropped.push(Object.freeze({ typeId, componentTypeId: prereq.typeId }));
    }
    if (kept.length > 0) byType.set(typeId, Object.freeze(kept));
  }
  const gate = gateOf(byType, { droppedUncovered: dropped.length });
  return Object.freeze({ ...gate, dropped: Object.freeze(dropped) });
}

function deadEndsOf(gate, gatedPathsOf, isStarterType) {
  const starterType = typeof isStarterType === "function" ? isStarterType : () => false;
  const out = [];
  for (const typeId of gate.types) {
    for (const prereq of gate.prerequisitesOf(typeId)) {
      if (!isReachable(prereq, gatedPathsOf, starterType)) out.push({ typeId, componentTypeId: prereq.typeId });
    }
  }
  return out;
}

function lockOf(entry, prerequisites, progressByType, catalog, cfg) {
  const blockers = [];
  if (isStarter(entry)) return { locked: false, blockers };
  for (const prereq of Array.isArray(prerequisites) ? prerequisites : NONE) {
    const part = catalog.byProduct(prereq.typeId);
    if (!part || isStarter(part)) continue;
    const row = progressByType instanceof Map ? progressByType.get(prereq.typeId) || null : null;
    const status = statusOf(row, part, cfg);
    if (status.state === STATE.CLAIMED || status.percent >= prereq.need) continue;
    blockers.push({ typeId: prereq.typeId, name: part.productName, pct: status.percent, need: prereq.need });
  }
  return { locked: blockers.length > 0, blockers };
}

module.exports = { WHY, parseCategoryPercents, planPrerequisites, finalizeGate, deadEndsOf, lockOf };
