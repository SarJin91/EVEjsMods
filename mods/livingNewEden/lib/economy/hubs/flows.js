"use strict";

const { TIER, PERMILLE_MAX } = require("./schema");
const { MINERAL_COMMODITIES, ORE_COMMODITIES, HULL_COMMODITIES } = require("../prices/catalog");

const FLOW_GROUPS = Object.freeze([
  Object.freeze({ weightKey: "weightMineralPermille", commodities: MINERAL_COMMODITIES }),
  Object.freeze({ weightKey: "weightOrePermille", commodities: ORE_COMMODITIES }),
  Object.freeze({ weightKey: "weightHullPermille", commodities: HULL_COMMODITIES }),
]);
const FLOW_COMMODITIES = Object.freeze(FLOW_GROUPS.flatMap((g) => g.commodities));

const byFlow = (x, y) => (y.flowIsk - x.flowIsk) || (x.commodity < y.commodity ? -1 : x.commodity > y.commodity ? 1 : 0);

function baseShares(baseIsk, P) {
  const total = FLOW_GROUPS.reduce((s, g) => s + P[g.weightKey], 0);
  const out = new Map();
  for (const g of FLOW_GROUPS) {
    const share = total > 0 ? Math.floor(baseIsk * P[g.weightKey] / (total * g.commodities.length)) : 0;
    for (const c of g.commodities) out.set(c, share);
  }
  return out;
}

function readIndex(indexOf, regionId, commodity) {
  const v = regionId === null ? PERMILLE_MAX : indexOf(regionId, commodity);
  return Number.isFinite(v) ? v : PERMILLE_MAX;
}

function flowsOf(route, riskPermille, indexOf, P) {
  const primary = route.tier === TIER.PRIMARY;
  const baseIsk = primary ? P.baseFlowPrimaryIskPerDay : P.baseFlowRegionalIskPerDay;
  const capIsk = primary ? P.capacityPrimaryIskPerDay : P.capacityRegionalIskPerDay;
  const keep = PERMILLE_MAX - Math.max(0, Math.min(PERMILLE_MAX, riskPermille));
  const base = baseShares(baseIsk, P);
  const tieToward = route.bPrimary && !route.aPrimary ? route.b : route.a;
  const read = typeof indexOf === "function" ? indexOf : () => PERMILLE_MAX;
  const all = [];
  for (const commodity of FLOW_COMMODITIES) {
    const gap = readIndex(read, route.regionB, commodity) - readIndex(read, route.regionA, commodity);
    const over = Math.abs(gap) - P.minGapPermille;
    const arb = over > 0
      ? Math.floor(capIsk * Math.min(PERMILLE_MAX, Math.floor(over * PERMILLE_MAX / P.gapRefPermille)) / PERMILLE_MAX)
      : 0;
    const flowIsk = Math.floor((base.get(commodity) + arb) * keep / PERMILLE_MAX);
    if (flowIsk <= 0) continue;
    const toward = gap > 0 ? route.b : gap < 0 ? route.a : tieToward;
    all.push(Object.freeze({ commodity, flowIsk, toward }));
  }
  all.sort(byFlow);
  const items = all.slice(0, P.maxFlowsPerRoute);
  return { flowIsk: items.reduce((s, x) => s + x.flowIsk, 0), items: Object.freeze(items) };
}

module.exports = { FLOW_COMMODITIES, flowsOf };
