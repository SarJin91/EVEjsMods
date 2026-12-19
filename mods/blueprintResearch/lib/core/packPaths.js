"use strict";

const PATH = Object.freeze({ RESEARCH: "research", STARTER: "starter", LOOT: "loot", SHOP: "shop",
  EXCLUDED: "excluded" });
const KNOWN_PATHS = Object.freeze(new Set(Object.values(PATH)));
const PACK_KEYS = Object.freeze(new Set(["blueprintTypeIdMin", "blueprintTypeIdMax", "paths", "types", "note"]));
const NONE = Object.freeze([]);
const EMPTY = Object.freeze({ ok: true, packs: NONE, researchRanges: NONE, problems: NONE });

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function pathList(value, label, problems) {
  if (!Array.isArray(value)) {
    problems.push(`${label}: paths must be a list`);
    return null;
  }
  const unknown = value.filter((item) => !KNOWN_PATHS.has(item));
  if (unknown.length > 0) {
    problems.push(`${label}: unknown path ${unknown.map((item) => JSON.stringify(item)).join(", ")}`);
    return null;
  }
  return Object.freeze([...new Set(value)].sort());
}

function parsePack(id, raw, problems) {
  const label = `pack ${id}`;
  if (!isPlainObject(raw)) {
    problems.push(`${label}: entry must be an object`);
    return null;
  }
  const extra = Object.keys(raw).filter((key) => !PACK_KEYS.has(key));
  if (extra.length > 0) {
    problems.push(`${label}: unknown key ${extra.join(", ")}`);
    return null;
  }
  const paths = pathList(raw.paths, label, problems);
  if (paths === null) return null;
  const hasMin = raw.blueprintTypeIdMin !== undefined;
  const hasMax = raw.blueprintTypeIdMax !== undefined;
  if (hasMin !== hasMax) {
    problems.push(`${label}: blueprintTypeIdMin and blueprintTypeIdMax go together`);
    return null;
  }
  if (!hasMin) {
    if (paths.length > 0 || raw.types !== undefined) {
      problems.push(`${label}: paths and types need a blueprint range`);
      return null;
    }
    return Object.freeze({ id, min: 0, max: 0, paths, types: new Map() });
  }
  const min = raw.blueprintTypeIdMin;
  const max = raw.blueprintTypeIdMax;
  if (!positiveInt(min) || !positiveInt(max) || min > max) {
    problems.push(`${label}: blueprint range must be positive integers with min <= max`);
    return null;
  }
  const types = new Map();
  if (raw.types !== undefined) {
    if (!isPlainObject(raw.types)) {
      problems.push(`${label}: types must be an object`);
      return null;
    }
    for (const [key, value] of Object.entries(raw.types)) {
      const typeId = Number(key);
      if (!positiveInt(typeId) || String(typeId) !== key || typeId < min || typeId > max) {
        problems.push(`${label}: type ${key} is not a blueprint of the range ${min}-${max}`);
        return null;
      }
      const list = pathList(value, `${label} type ${key}`, problems);
      if (list === null) return null;
      types.set(typeId, list);
    }
  }
  return Object.freeze({ id, min, max, paths, types });
}

function researchRangeOf(pack) {
  const except = [...pack.types].filter(([, list]) => !list.includes(PATH.RESEARCH)).map(([typeId]) => typeId);
  const only = [...pack.types].filter(([, list]) => list.includes(PATH.RESEARCH)).map(([typeId]) => typeId);
  if (pack.paths.includes(PATH.RESEARCH)) {
    return [Object.freeze({ min: pack.min, max: pack.max, except: Object.freeze(except.sort((a, b) => a - b)) })];
  }
  return only.sort((a, b) => a - b).map((typeId) => Object.freeze({ min: typeId, max: typeId, except: NONE }));
}

function parsePackPaths(doc) {
  const problems = [];
  if (!isPlainObject(doc) || doc.version !== 1 || !isPlainObject(doc.packs)) {
    return { ok: false, packs: NONE, researchRanges: NONE,
      problems: Object.freeze(["file must be an object with version 1 and a packs object"]) };
  }
  const packs = [];
  for (const id of Object.keys(doc.packs).sort()) {
    const pack = parsePack(id, doc.packs[id], problems);
    if (pack !== null) packs.push(pack);
  }
  const ranged = packs.filter((pack) => pack.min > 0).sort((a, b) => a.min - b.min || a.max - b.max);
  for (let index = 1; index < ranged.length; index += 1) {
    const before = ranged[index - 1];
    const pack = ranged[index];
    if (pack.min <= before.max) {
      problems.push(`pack ${pack.id}: range ${pack.min}-${pack.max} overlaps pack ${before.id} `
        + `${before.min}-${before.max}`);
    }
  }
  if (problems.length > 0) {
    return { ok: false, packs: NONE, researchRanges: NONE, problems: Object.freeze(problems) };
  }
  const researchRanges = ranged.flatMap(researchRangeOf);
  return { ok: true, packs: Object.freeze(packs), researchRanges: Object.freeze(researchRanges), problems: NONE };
}

function packOfBlueprint(packPaths, blueprintTypeId) {
  const packs = packPaths && Array.isArray(packPaths.packs) ? packPaths.packs : NONE;
  return packs.find((pack) => pack.min > 0 && blueprintTypeId >= pack.min && blueprintTypeId <= pack.max) || null;
}

function pathsOfBlueprint(packPaths, blueprintTypeId) {
  const pack = packOfBlueprint(packPaths, Number(blueprintTypeId));
  if (pack === null) return NONE;
  return pack.types.get(Number(blueprintTypeId)) || pack.paths;
}

function isResearchBlueprint(blueprintTypeId, researchRanges) {
  if (!Array.isArray(researchRanges)) return false;
  for (const range of researchRanges) {
    if (blueprintTypeId >= range.min && blueprintTypeId <= range.max) return !range.except.includes(blueprintTypeId);
  }
  return false;
}

module.exports = { PATH, KNOWN_PATHS, EMPTY, parsePackPaths, packOfBlueprint, pathsOfBlueprint,
  isResearchBlueprint };
