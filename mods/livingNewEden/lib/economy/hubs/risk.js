"use strict";

const LOWSEC = "lowsec";
const NULLSEC = "nullsec";

function jumpRisk(route, secClassOf, P) {
  let sum = 0;
  for (let i = 1; i < route.systems.length; i += 1) {
    const sec = secClassOf(route.systems[i]);
    if (sec === LOWSEC) sum += P.riskLowsecPerJumpPermille;
    else if (sec === NULLSEC) sum += P.riskNullsecPerJumpPermille;
  }
  return sum;
}

function warRisk(route, regionLossIsk, P) {
  if (!(regionLossIsk instanceof Map)) return 0;
  let best = 0;
  for (const regionId of route.regions) {
    const lost = regionLossIsk.get(regionId);
    if (!(lost > 0)) continue;
    const part = Math.floor(P.riskWarWeightPermille * Math.min(lost, P.riskWarRefIsk) / P.riskWarRefIsk);
    if (part > best) best = part;
  }
  return best;
}

function gankRisk(route, gankKills, P) {
  if (!(gankKills instanceof Map)) return 0;
  let sum = 0;
  for (const systemId of route.systems) {
    const kills = gankKills.get(systemId);
    if (!(kills > 0)) continue;
    sum += Math.min(P.riskGankCapPermille, kills * P.riskGankPerKillPermille);
  }
  return sum;
}

function riskOf(route, inputs, P) {
  const i = inputs || {};
  const secClassOf = typeof i.secClassOf === "function" ? i.secClassOf : () => null;
  const total = jumpRisk(route, secClassOf, P) + warRisk(route, i.regionLossIsk || null, P)
    + gankRisk(route, i.gankKills || null, P);
  return Math.max(0, Math.min(P.riskMaxPermille, Math.floor(total)));
}

module.exports = { riskOf };
