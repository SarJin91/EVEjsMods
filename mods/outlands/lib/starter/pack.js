"use strict";

const SKILL_LEVEL_PATTERN = /^(\d+):([1-5])$/;

/** @returns {{typeID:number, level:number}|null} */
function parseSkillLevel(text) {
  if (typeof text !== "string") return null;
  const match = SKILL_LEVEL_PATTERN.exec(text.trim());
  if (!match) return null;
  const typeID = Number(match[1]);
  if (!Number.isSafeInteger(typeID) || typeID <= 0) return null;
  return { typeID, level: Number(match[2]) };
}

/** @returns {boolean} */
function skillLevelsValid(items) {
  if (!Array.isArray(items)) return false;
  const seen = new Set();
  for (const item of items) {
    const parsed = parseSkillLevel(item);
    if (parsed === null || seen.has(parsed.typeID)) return false;
    seen.add(parsed.typeID);
  }
  return true;
}

function positiveIds(list) {
  return Array.isArray(list) ? list.filter((id) => Number.isSafeInteger(id) && id > 0) : [];
}

/** @returns {number[]} */
function starterBlueprintIds(settings) {
  const opts = settings || {};
  if (opts.starterKitEnabled !== true) return [];
  const lists = [opts.starterKitTypeIds];
  if (opts.starterKitSurvivalEnabled === true) lists.push(opts.starterKitSurvivalTypeIds);
  if (opts.starterKitMiningEnabled === true) lists.push(opts.starterKitMiningTypeIds);
  const ids = [];
  for (const list of lists) {
    for (const id of positiveIds(list)) if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** @returns {{typeID:number, level:number}[]} */
function starterSkillLevels(settings) {
  const opts = settings || {};
  if (opts.starterSkillsEnabled !== true) return [];
  const lists = [];
  if (opts.starterKitSurvivalEnabled === true) lists.push(opts.starterSurvivalSkillLevels);
  if (opts.starterKitMiningEnabled === true) lists.push(opts.starterMiningSkillLevels);
  const best = new Map();
  for (const list of lists) {
    for (const item of Array.isArray(list) ? list : []) {
      const parsed = parseSkillLevel(item);
      if (parsed !== null && parsed.level > (best.get(parsed.typeID) || 0)) best.set(parsed.typeID, parsed.level);
    }
  }
  return [...best.entries()].sort((a, b) => a[0] - b[0]).map(([typeID, level]) => ({ typeID, level }));
}

/** @returns {string[]} */
function starterParts(settings) {
  const opts = settings || {};
  const parts = [];
  if (opts.starterKitSurvivalEnabled === true) parts.push("survival");
  if (opts.starterKitMiningEnabled === true) parts.push("mining");
  return parts;
}

module.exports = { parseSkillLevel, skillLevelsValid, starterBlueprintIds, starterSkillLevels, starterParts };
