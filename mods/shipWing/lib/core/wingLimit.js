"use strict";

const DEFAULT_WING_RIG_BONUSES =
  "341662:5,341663:7,341664:6,341665:9,341666:8,341667:11,341668:10,341669:15,341690:10,341691:13,341692:16,341693:22";

function toInt(value, fallback) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) ? n : fallback;
}

function bonusOf(bonusesByTypeId, typeId) {
  if (bonusesByTypeId === null || typeof bonusesByTypeId !== "object") return 0;
  const raw = bonusesByTypeId instanceof Map
    ? bonusesByTypeId.get(typeId)
    : (Object.prototype.hasOwnProperty.call(bonusesByTypeId, typeId) ? bonusesByTypeId[typeId] : 0);
  const bonus = toInt(raw, 0);
  return bonus > 0 ? bonus : 0;
}

function rigBonus(bonusesByTypeId, fittedTypeIds) {
  if (!Array.isArray(fittedTypeIds)) return 0;
  let sum = 0;
  for (const typeId of fittedTypeIds) {
    const id = toInt(typeId, 0);
    if (id > 0) sum += bonusOf(bonusesByTypeId, id);
  }
  return sum;
}

/**
 * @param {{ base:number, enabled:boolean, bonusesByTypeId:Record<number,number>|Map<number,number>, fittedTypeIds:number[] }} input
 * @returns {number} base plus the sum of positive bonuses of fitted wing rigs, with no upper limit.
 */
function effectiveLimit(input) {
  const o = input !== null && typeof input === "object" ? input : {};
  const base = Math.max(0, toInt(o.base, 0));
  if (o.enabled !== true) return base;
  return base + rigBonus(o.bonusesByTypeId, o.fittedTypeIds);
}

const MAP_PAIR_RE = /^(\d+)\s*:\s*(\d+)$/;

/**
 * "typeID:bonus,..." or { typeID: bonus } -> frozen { typeID: bonus }.
 * @returns {Readonly<Record<number, number>>|null} null = not a non-empty map of distinct positive integers.
 */
function parseTypeMap(raw) {
  let pairs;
  if (typeof raw === "string") {
    pairs = raw.split(",").map((part) => part.trim()).filter((part) => part !== "").map((part) => {
      const match = MAP_PAIR_RE.exec(part);
      return match ? [match[1], match[2]] : [null, null];
    });
  } else if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
    pairs = Object.entries(raw).map(([typeId, bonus]) => [typeId, typeof bonus === "number" ? String(bonus) : bonus]);
  } else {
    return null;
  }
  if (pairs.length === 0) return null;
  const out = {};
  for (const [typeIdText, bonusText] of pairs) {
    if (typeof typeIdText !== "string" || typeof bonusText !== "string" || !/^\d+$/.test(typeIdText)
      || !/^\d+$/.test(bonusText)) {
      return null;
    }
    const typeId = Number(typeIdText);
    const bonus = Number(bonusText);
    if (!Number.isSafeInteger(typeId) || typeId <= 0 || !Number.isSafeInteger(bonus) || bonus <= 0
      || Object.prototype.hasOwnProperty.call(out, typeId)) {
      return null;
    }
    out[typeId] = bonus;
  }
  return Object.freeze(out);
}

/** { typeID: bonus } -> "typeID:bonus,..." in typeID order. */
function typeMapText(map) {
  return Object.keys(map).map(Number).sort((a, b) => a - b).map((typeId) => `${typeId}:${map[typeId]}`).join(",");
}

module.exports = { DEFAULT_WING_RIG_BONUSES, rigBonus, effectiveLimit, parseTypeMap, typeMapText };
