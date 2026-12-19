"use strict";

const PERMILLE = 1000;
const SHARE_SCALE = 1000000;
const CRITICAL = "CRITICAL";
const SHORT = "SHORT";
const SURPLUS = "SURPLUS";
const OTHER_RANK = 2;
const RANKS = Object.freeze({ [CRITICAL]: 0, [SHORT]: 1 });

function statusesOf(profile) {
  if (!profile || profile.ok !== true || !Array.isArray(profile.items)) return null;
  const map = new Map();
  for (const row of profile.items) {
    if (row && typeof row.itemKey === "string" && typeof row.status === "string") map.set(row.itemKey, row.status);
  }
  return map;
}

function shortageRankOf(statuses, itemKey) {
  if (statuses === null) return OTHER_RANK;
  const status = statuses.get(itemKey);
  return Object.prototype.hasOwnProperty.call(RANKS, status) ? RANKS[status] : OTHER_RANK;
}

function keysWithStatus(statuses, wanted) {
  const out = new Set();
  if (statuses === null) return out;
  for (const [itemKey, status] of statuses) if (wanted.includes(status)) out.add(itemKey);
  return out;
}

const shortKeysOf = (statuses) => keysWithStatus(statuses, [CRITICAL, SHORT]);
const surplusKeysOf = (statuses) => keysWithStatus(statuses, [SURPLUS]);

function shortagePremiumOf(statuses, itemKey, maxPermille) {
  if (statuses === null || !Number.isSafeInteger(maxPermille) || maxPermille <= 0) return 0;
  const status = statuses.get(itemKey);
  if (status === CRITICAL) return maxPermille;
  if (status === SHORT) return Math.floor(maxPermille / 2);
  return 0;
}

function premiumPriceOf(unitMilli, premiumPermille, capMilli) {
  if (!(premiumPermille > 0) || !Number.isSafeInteger(unitMilli) || unitMilli <= 0) return unitMilli;
  const priced = Math.floor((unitMilli * (PERMILLE + premiumPermille)) / PERMILLE);
  if (!Number.isSafeInteger(capMilli) || capMilli <= 0) return priced;
  return Math.max(unitMilli, Math.min(priced, capMilli));
}

function shortageShareOf(mix, shortKeys) {
  if (!mix || typeof mix !== "object" || shortKeys.size === 0) return 0;
  let total = 0;
  for (const v of Object.values(mix)) if (Number.isFinite(v) && v > 0) total += v;
  if (!(total > 0)) return 0;
  let share = 0;
  for (const key of shortKeys) {
    const v = mix[key];
    if (Number.isFinite(v) && v > 0) share += Math.floor((v * SHARE_SCALE) / total);
  }
  return share;
}

module.exports = { statusesOf, shortageRankOf, shortKeysOf, surplusKeysOf, shortagePremiumOf, premiumPriceOf,
  shortageShareOf, SHARE_SCALE };
