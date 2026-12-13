"use strict";

const { planSettingsOf } = require("../factionPos/settings");

const KEYS = Object.freeze(["maxWorld", "maxPerFaction", "maxPerSystem", "buildCostIsk", "reserveIsk", "elitePct",
  "maxBuildsPerReview", "maxCandidateSystems", "anchorGapMeters", "escortEliteBattleships",
  "escortCapitalCostIsk"]);
const GUARD_KEYS = Object.freeze(["refillHours", "refillLossPct", "reviewBatch", "maxMobilizationsPerReview",
  "moveWindowMs"]);

function factionPosParamsOf(config) {
  const c = config || {};
  const strategyOn = Boolean(c.modules && c.modules.strategy && c.modules.strategy.enabled === true);
  const F = c.factionPos;
  if (!strategyOn || !F || F.enabled !== true) return null;
  const plan = planSettingsOf(F);
  if (!plan.ok) return null;
  return Object.freeze({ ...Object.fromEntries(KEYS.map((k) => [k, F[k]])), ...plan.settings });
}

function guardPostsParamsOf(config) {
  const G = config && config.guardPosts;
  if (!G || G.enabled !== true) return null;
  const fp = factionPosParamsOf(config);
  if (fp === null) return null;
  return Object.freeze({ ...Object.fromEntries(GUARD_KEYS.map((k) => [k, G[k]])), escortTemplate: fp.escortTemplate,
    escortEliteBattleships: fp.escortEliteBattleships, escortNullCapitals: fp.escortNullCapitals,
    escortCapitalCostIsk: fp.escortCapitalCostIsk });
}

module.exports = { factionPosParamsOf, guardPostsParamsOf };
