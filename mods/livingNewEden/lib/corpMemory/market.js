"use strict";

const { applyMarketModifier } = require("../fame/market");
const { TIER, TIER_ORDER } = require("./schema");

const ZERO = Object.freeze({ taxPermille: 0, brokerPermille: 0 });
const PERMILLE_MAX = 1000;

const isPermille = (v) => Number.isSafeInteger(v) && v >= 0 && v <= PERMILLE_MAX;
const isId = (v) => Number.isSafeInteger(v) && v > 0;

function marketSettingsOf(config) {
  const m = config && config.corpMemory && config.corpMemory.market;
  if (!m || typeof m !== "object") return { ok: false, detail: "corpMemory.market missing" };
  if (m.enabled !== true) return { ok: true, settings: Object.freeze({ enabled: false }) };
  if (!TIER_ORDER.includes(m.minTier) || m.minTier === TIER.NONE) {
    return { ok: false, detail: `minTier ${m.minTier}` };
  }
  for (const key of ["hostilePermille", "vendettaPermille", "maxSurchargePermille"]) {
    if (!isPermille(m[key])) return { ok: false, detail: `${key} is not 0-1000` };
  }
  return { ok: true, settings: Object.freeze({ enabled: true, minTier: m.minTier, hostilePermille: m.hostilePermille,
    vendettaPermille: m.vendettaPermille, maxSurchargePermille: m.maxSurchargePermille }) };
}

function surchargeOf(tier, p) {
  if (!p || !TIER_ORDER.includes(tier) || tier === TIER.NONE) return ZERO;
  const minRank = TIER_ORDER.indexOf(p.minTier);
  if (minRank < 1 || TIER_ORDER.indexOf(tier) < minRank) return ZERO;
  const permille = tier === TIER.VENDETTA ? p.vendettaPermille : p.hostilePermille;
  if (!isPermille(permille) || permille === 0) return ZERO;
  return Object.freeze({ taxPermille: permille, brokerPermille: permille });
}

function createMarketSlot({ heatOf, settings, bump }) {
  const count = typeof bump === "function" ? bump : () => {};
  const cap = Object.freeze({ maxSurchargePermille: settings.maxSurchargePermille });
  return function corpMemoryMarketSlot(context) {
    if (!context || typeof context !== "object") return context;
    count("marketCalls");
    const ownerId = Number(context.station && context.station.ownerID);
    const characterId = Number(context.characterID);
    if (context.isStation !== true || !isId(ownerId) || !isId(characterId)) {
      count("marketNoStation");
      return context;
    }
    const heat = heatOf(characterId, ownerId);
    const mod = surchargeOf(heat && heat.tier, settings);
    if (mod === ZERO) return context;
    const next = applyMarketModifier(context, mod, cap);
    if (next !== context) count("marketModified");
    return next;
  };
}

module.exports = { marketSettingsOf, surchargeOf, createMarketSlot };
