"use strict";

const BASE_PERMILLE = 1000;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function targetOf(signals, P) {
  const s = signals || {};
  const sum = BASE_PERMILLE + (s.supply || 0) + (s.demand || 0) + (s.war || 0);
  return clamp(Math.round(sum), P.minIndexPermille, P.maxIndexPermille);
}

function stepOf(prev, target, P) {
  const diff = target - prev;
  let step = Math.trunc((diff * P.smoothingPermille) / BASE_PERMILLE);
  if (step === 0 && diff !== 0) step = Math.sign(diff);
  step = clamp(step, -P.maxStepPermille, P.maxStepPermille);
  return clamp(prev + step, P.minIndexPermille, P.maxIndexPermille);
}

function boundedStep(prev, next, P) {
  return clamp(clamp(next, prev - P.maxStepPermille, prev + P.maxStepPermille), P.minIndexPermille,
    P.maxIndexPermille);
}

function weightedOf(values, weights, fallback) {
  let sum = 0;
  let total = 0;
  for (const [key, w] of Object.entries(weights)) {
    if (!(w > 0)) continue;
    const v = values.has(key) ? values.get(key) : fallback;
    sum += v * w;
    total += w;
  }
  return total > 0 ? Math.round(sum / total) : fallback;
}

function oreIndexOf(mineralIdx, bandMix) {
  return weightedOf(mineralIdx, bandMix, BASE_PERMILLE);
}

function supplyOf(stock, mean, weight) {
  if (!(mean > 0)) return 0;
  return Math.round(weight * clamp(1 - stock / mean, -1, 1));
}

function ratioOf(value, ref, weight) {
  if (!(value > 0) || !(ref > 0)) return 0;
  return Math.round(weight * Math.min(1, value / ref));
}

function demandOf(lost, P) {
  return ratioOf(lost, P.demandRefUnits, P.demandWeightPermille);
}

function warOf(lostIsk, weight, P) {
  return ratioOf(lostIsk, P.warRefIsk, weight);
}

function mineralDemandOf(hullDemand, weights) {
  let sum = 0;
  let total = 0;
  for (const [hull, w] of weights) {
    sum += (hullDemand.get(hull) || 0) * w;
    total += w;
  }
  return total > 0 ? Math.round(sum / total) : 0;
}

function warWeightOf(warClass, P) {
  if (warClass === "hull") return P.warWeightHullPermille;
  if (warClass === "ammo") return P.warWeightAmmoPermille;
  if (warClass === "mineral") return P.warWeightMineralPermille;
  return 0;
}

function decide(out, ex, input) {
  const { regionId, commodity, bucket, day, target, next, supply, demand, war } = input;
  const prev = ex ? ex.indexPermille : BASE_PERMILLE;
  const changed = ex ? next !== ex.indexPermille || target !== ex.targetPermille || supply !== ex.supplyPermille
    || demand !== ex.demandPermille || war !== ex.warPermille : next !== BASE_PERMILLE;
  if (!changed) return;
  out.push(Object.freeze({ row: Object.freeze({ regionId, commodity, indexPermille: next, targetPermille: target,
    supplyPermille: supply, demandPermille: demand, warPermille: war, passBucket: bucket }),
  move: next !== prev ? Object.freeze({ day, regionId, commodity, from: prev, to: next }) : null }));
}

function planRegion(input, catalog, P) {
  const { regionId, bucket, day, existing, stock, hasStations, means, demandLost, lostIsk } = input;
  const out = [];
  const hullDemand = new Map(catalog.HULL_COMMODITIES.map((c) => [c,
    demandOf(demandLost ? demandLost.get(c) || 0 : 0, P)]));
  const values = { target: new Map(), next: new Map(), supply: new Map(), demand: new Map(), war: new Map() };
  const note = (c, target, next, supply, demand, war) => {
    values.target.set(c, target);
    values.next.set(c, next);
    values.supply.set(c, supply);
    values.demand.set(c, demand);
    values.war.set(c, war);
  };
  const fresh = (c) => {
    const ex = existing.get(c) || null;
    if (ex && ex.passBucket === bucket) {
      note(c, ex.targetPermille, ex.indexPermille, ex.supplyPermille, ex.demandPermille, ex.warPermille);
      return null;
    }
    return { ex };
  };
  for (const c of [...catalog.MINERAL_COMMODITIES, ...catalog.HULL_COMMODITIES, catalog.AMMO]) {
    const slot = fresh(c);
    if (slot === null) continue;
    const warClass = catalog.warClassOf(c);
    const supply = hasStations && warClass !== "ammo" && stock
      ? supplyOf(stock.get(c) || 0, means.get(c) || 0, P.supplyWeightPermille) : 0;
    let demand = 0;
    if (warClass === "hull") demand = hullDemand.get(c) || 0;
    else if (warClass === "mineral" && P.mineralDemandFromHulls === true) {
      demand = mineralDemandOf(hullDemand, catalog.MINERAL_HULL_WEIGHTS[c] || []);
    }
    const war = warOf(lostIsk || 0, warWeightOf(warClass, P), P);
    const target = targetOf({ supply, demand, war }, P);
    const prev = slot.ex ? slot.ex.indexPermille : BASE_PERMILLE;
    const next = stepOf(prev, target, P);
    note(c, target, next, supply, demand, war);
    decide(out, slot.ex, { regionId, commodity: c, bucket, day, target, next, supply, demand, war });
  }
  for (const c of catalog.ORE_COMMODITIES) {
    const slot = fresh(c);
    if (slot === null) continue;
    const mix = catalog.ORE_BAND_MIX[c];
    const prev = slot.ex ? slot.ex.indexPermille : BASE_PERMILLE;
    const target = clamp(weightedOf(values.target, mix, BASE_PERMILLE), P.minIndexPermille, P.maxIndexPermille);
    const next = boundedStep(prev, oreIndexOf(values.next, mix), P);
    const supply = weightedOf(values.supply, mix, 0);
    const demand = Math.max(0, weightedOf(values.demand, mix, 0));
    const war = Math.max(0, weightedOf(values.war, mix, 0));
    decide(out, slot.ex, { regionId, commodity: c, bucket, day, target, next, supply, demand, war });
  }
  return out;
}

module.exports = { BASE_PERMILLE, targetOf, stepOf, boundedStep, oreIndexOf, weightedOf, supplyOf, demandOf, warOf,
  mineralDemandOf, warWeightOf, planRegion };
