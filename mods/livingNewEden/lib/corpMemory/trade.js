"use strict";

const { TIER, TIER_ORDER, FAVOR_TIER, FAVOR_TIER_ORDER, MAX_LIST_LIMIT } = require("./schema");

const PERMILLE_MAX = 1000;
const NEUTRAL = Object.freeze({ refuse: false, favored: false, bonusPermille: 0 });

const isPermille = (v) => Number.isSafeInteger(v) && v >= 0 && v <= PERMILLE_MAX;

function tradeSettingsOf(config) {
  const t = config && config.corpMemory && config.corpMemory.trade;
  if (!t || typeof t !== "object") return { ok: false, detail: "corpMemory.trade missing" };
  if (t.enabled !== true) return { ok: true, settings: Object.freeze({ enabled: false }) };
  if (!FAVOR_TIER_ORDER.includes(t.favoredMinTier) || t.favoredMinTier === FAVOR_TIER.NONE) {
    return { ok: false, detail: `favoredMinTier ${t.favoredMinTier}` };
  }
  if (!TIER_ORDER.includes(t.refuseMinTier) || t.refuseMinTier === TIER.NONE) {
    return { ok: false, detail: `refuseMinTier ${t.refuseMinTier}` };
  }
  for (const key of ["trustedBonusPermille", "honoredBonusPermille"]) {
    if (!isPermille(t[key])) return { ok: false, detail: `${key} is not 0-1000` };
  }
  if (!Number.isSafeInteger(t.maxFavoredPerReview) || t.maxFavoredPerReview < 0
    || t.maxFavoredPerReview > MAX_LIST_LIMIT) {
    return { ok: false, detail: `maxFavoredPerReview is not 0-${MAX_LIST_LIMIT}` };
  }
  return { ok: true, settings: Object.freeze({ enabled: true, favoredMinTier: t.favoredMinTier,
    refuseMinTier: t.refuseMinTier, trustedBonusPermille: t.trustedBonusPermille,
    honoredBonusPermille: t.honoredBonusPermille, maxFavoredPerReview: t.maxFavoredPerReview }) };
}

function bonusOf(favorTier, p) {
  return favorTier === FAVOR_TIER.HONORED ? p.honoredBonusPermille : p.trustedBonusPermille;
}

function tradeStanceOf(input, p) {
  if (!p || p.enabled !== true || !input) return NEUTRAL;
  const grudgeRank = TIER_ORDER.indexOf(input.grudgeTier);
  const refuseRank = TIER_ORDER.indexOf(p.refuseMinTier);
  if (refuseRank > 0 && grudgeRank >= refuseRank) {
    return Object.freeze({ refuse: true, favored: false, bonusPermille: 0 });
  }
  const favorRank = FAVOR_TIER_ORDER.indexOf(input.favorTier);
  const minRank = FAVOR_TIER_ORDER.indexOf(p.favoredMinTier);
  if (minRank < 1 || favorRank < minRank) return NEUTRAL;
  return Object.freeze({ refuse: false, favored: true, bonusPermille: bonusOf(input.favorTier, p) });
}

module.exports = { tradeSettingsOf, tradeStanceOf, bonusOf, NEUTRAL };
