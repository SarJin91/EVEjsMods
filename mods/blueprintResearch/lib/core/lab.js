"use strict";

const { isStarter, targetPoints } = require("./research");

const RULE = Object.freeze({ RECIPE: "recipe", DATACORE: "datacore", RELATED: "related", OVERRIDE: "override" });
const OVERRIDE_MODE = Object.freeze({ ADD: "add", REPLACE: "replace" });
const ROUNDING = 1e-9;

function positive(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
}

function factsOf(typeFacts, typeId) {
  return typeof typeFacts === "function" ? typeFacts(typeId) : null;
}

function offer(map, typeId, pointsPerUnit, rule) {
  if (!(pointsPerUnit > 0)) return;
  const held = map.get(typeId);
  if (!held || pointsPerUnit > held.pointsPerUnit) map.set(typeId, { pointsPerUnit, rule });
}

function addRecipe(map, entry, target, sources, cfg) {
  const { graph } = sources;
  const efficiency = positive(cfg.labRecipeEfficiency);
  if (!graph || efficiency === 0) return;
  for (const part of graph.componentsOf(entry.productTypeId)) {
    offer(map, part.typeId, (target * efficiency * part.share) / part.quantity, RULE.RECIPE);
    if (cfg.labRecipeDepth < 2) continue;
    const output = typeof sources.outputPerRun === "function" ? positive(sources.outputPerRun(part.typeId)) : 0;
    const runs = part.quantity / (output || 1);
    const factor = positive(cfg.flowFactor);
    for (const child of graph.componentsOf(part.typeId)) {
      offer(map, child.typeId, (target * efficiency * part.share * child.share * factor) / (child.quantity * runs),
        RULE.RECIPE);
    }
  }
}

function addDatacores(map, entry, sources, cfg) {
  const { graph, typeFacts } = sources;
  const points = positive(cfg.labDatacorePoints);
  if (!graph || points === 0 || typeof graph.inventedFrom !== "function") return;
  const groups = new Set(Array.isArray(cfg.labDatacoreGroupIds) ? cfg.labDatacoreGroupIds : []);
  const perUnit = (points * targetPoints(entry, cfg)) / cfg.pointsToBpo;
  for (const source of graph.inventedFrom(entry.blueprintTypeId)) {
    for (const material of source.materials) {
      const facts = factsOf(typeFacts, material.typeId);
      if (facts && groups.has(facts.groupId)) offer(map, material.typeId, perUnit, RULE.DATACORE);
    }
  }
}

function addRelated(map, entry, target, sources, cfg) {
  const { typeFacts, groupTypes } = sources;
  const efficiency = positive(cfg.labRelatedEfficiency);
  if (efficiency === 0 || typeof groupTypes !== "function" || !(entry.groupId > 0)) return;
  const own = factsOf(typeFacts, entry.productTypeId);
  const ownPrice = own ? positive(own.basePrice) : 0;
  if (ownPrice === 0) return;
  for (const typeId of groupTypes(entry.groupId)) {
    if (typeId === entry.productTypeId) continue;
    const facts = factsOf(typeFacts, typeId);
    const price = facts && facts.published !== false ? positive(facts.basePrice) : 0;
    if (price > 0) offer(map, typeId, target * efficiency * Math.min(1, price / ownPrice), RULE.RELATED);
  }
}

function overrideOf(overrides, productTypeId) {
  const held = overrides && typeof overrides === "object" ? overrides[String(productTypeId)] : null;
  if (!held || !Array.isArray(held.inputs)) return null;
  const mode = held.mode === OVERRIDE_MODE.REPLACE ? OVERRIDE_MODE.REPLACE : OVERRIDE_MODE.ADD;
  const inputs = held.inputs
    .map((input) => ({ typeId: Number(input && input.typeId), pointsPerUnit: positive(input && input.pointsPerUnit) }))
    .filter((input) => Number.isSafeInteger(input.typeId) && input.typeId > 0 && input.pointsPerUnit > 0);
  return { mode, inputs };
}

function parseLabOverrides(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return { ok: false, problems: ["root must be an object"] };
  const problems = [];
  const overrides = {};
  for (const [key, value] of Object.entries(doc)) {
    const productTypeId = Number(key);
    if (!Number.isSafeInteger(productTypeId) || productTypeId <= 0) {
      problems.push(`${key}: key must be a product typeID`);
      continue;
    }
    const mode = value && value.mode;
    if (mode !== OVERRIDE_MODE.ADD && mode !== OVERRIDE_MODE.REPLACE) {
      problems.push(`${key}: mode must be add or replace`);
      continue;
    }
    const inputs = value && Array.isArray(value.inputs) ? value.inputs : null;
    if (!inputs || inputs.some((input) => !(Number.isSafeInteger(input && input.typeId) && input.typeId > 0)
      || !(positive(input && input.pointsPerUnit) > 0))) {
      problems.push(`${key}: inputs must be a list of { typeId, pointsPerUnit > 0 }`);
      continue;
    }
    overrides[key] = Object.freeze({ mode, inputs: Object.freeze(inputs.map((input) => Object.freeze({
      typeId: input.typeId, pointsPerUnit: Number(input.pointsPerUnit) }))) });
  }
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, overrides: Object.freeze(overrides) };
}

function labInputsFor(entry, sources, cfg) {
  const map = new Map();
  if (!entry || isStarter(entry)) return map;
  const target = targetPoints(entry, cfg);
  const override = overrideOf(sources.overrides, entry.productTypeId);
  if (!override || override.mode !== OVERRIDE_MODE.REPLACE) {
    addRecipe(map, entry, target, sources, cfg);
    addDatacores(map, entry, sources, cfg);
    addRelated(map, entry, target, sources, cfg);
  }
  if (override) {
    for (const input of override.inputs) map.set(input.typeId, { pointsPerUnit: input.pointsPerUnit, rule: RULE.OVERRIDE });
  }
  map.delete(entry.productTypeId);
  return map;
}

function labRemaining({ row, entry, cfg, dayType, dayCharacter }) {
  const target = targetPoints(entry, cfg);
  const points = row ? Math.max(0, Number(row.points) || 0) : 0;
  const claimed = Boolean(row) && row.claimedAtMs !== null && row.claimedAtMs !== undefined;
  if (isStarter(entry) || claimed || points >= target) return { remaining: 0, reason: "TARGET_COMPLETE" };
  const byPercent = Math.floor((target * cfg.labMaxPercent) / 100) - points;
  if (byPercent <= 0) return { remaining: 0, reason: "LAB_MAX_PERCENT" };
  const byDay = Math.min(cfg.labDailyPointsPerType - dayType, cfg.labDailyPointsPerCharacter - dayCharacter);
  if (byDay <= 0) return { remaining: 0, reason: "DAILY_LIMIT" };
  return { remaining: Math.min(byPercent, byDay), reason: null };
}

function labQuoteLine(input, quantity, state) {
  if (!input) return { units: 0, gain: 0, reason: "NOT_ACCEPTED" };
  if (!(state.remaining > 0)) return { units: 0, gain: 0, reason: state.reason || "DAILY_LIMIT" };
  const units = Math.min(quantity, Math.ceil(state.remaining / input.pointsPerUnit - ROUNDING));
  const gain = Math.min(state.remaining, Math.floor(units * input.pointsPerUnit + ROUNDING));
  if (units <= 0 || gain <= 0) return { units: 0, gain: 0, reason: "BELOW_ONE_POINT" };
  return { units, gain };
}

module.exports = { RULE, OVERRIDE_MODE, parseLabOverrides, labInputsFor, labRemaining, labQuoteLine };
