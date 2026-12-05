"use strict";

const WING_RIG_BONUS_BY_TIER = Object.freeze({ t1: 1, t2: 2 });

function toInt(value, fallback) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) ? n : fallback;
}

function buildBonusMap(typeIdsByTier, bonusByTier = WING_RIG_BONUS_BY_TIER) {
  const out = {};
  if (typeIdsByTier === null || typeof typeIdsByTier !== "object") return Object.freeze(out);
  for (const [tier, ids] of Object.entries(typeIdsByTier)) {
    const bonus = toInt(bonusByTier && bonusByTier[tier], 0);
    if (!(bonus > 0) || !Array.isArray(ids)) continue;
    for (const raw of ids) {
      const id = toInt(raw, 0);
      if (id > 0) out[id] = bonus;
    }
  }
  return Object.freeze(out);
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

/** The cap never drops the limit below `base`, so a cap set under the base only turns the bonus off. */
function effectiveLimit(input) {
  const o = input !== null && typeof input === "object" ? input : {};
  const base = Math.max(0, toInt(o.base, 0));
  if (o.enabled !== true) return base;
  const bonus = rigBonus(o.bonusesByTypeId, o.fittedTypeIds);
  if (bonus <= 0) return base;
  const cap = Math.max(base, toInt(o.hardCap, base));
  return Math.min(cap, base + bonus);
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

module.exports = { WING_RIG_BONUS_BY_TIER, buildBonusMap, rigBonus, effectiveLimit, parseTypeMap, typeMapText };
