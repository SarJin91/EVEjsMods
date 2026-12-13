"use strict";

const FORMING = "FORMING";
const UNDERSTRENGTH = "UNDERSTRENGTH";

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;

function shipsOf(spec) {
  return Object.values(spec.template).reduce((s, n) => s + n, 0) + spec.capitals.length;
}

function compositionOf(spec, capitalClasses) {
  const out = Object.keys(spec.template).map((g) => ({ hullGroup: g, typeId: null, count: spec.template[g] }));
  for (const g of spec.capitals) {
    const typeId = capitalClasses && capitalClasses[g];
    if (!isId(typeId)) return null;
    out.push({ hullGroup: g, typeId, count: 1 });
  }
  return out;
}

function capitalPriceOf(group, valueByGroup, fallbackIsk) {
  const v = valueByGroup && valueByGroup[group];
  return Number.isSafeInteger(v) && v > 0 ? v : (isCount(fallbackIsk) ? fallbackIsk : 0);
}

function priceOfGroups(groups, valueByGroup, fallbackIsk) {
  return groups.reduce((s, g) => s + capitalPriceOf(g, valueByGroup, fallbackIsk), 0);
}

function needsFleet(post, at) {
  if (post.state === FORMING) return post.fleetId === null;
  if (post.state !== UNDERSTRENGTH) return false;
  return isTime(post.refillAfter) && post.refillAfter <= at;
}

module.exports = { FORMING, UNDERSTRENGTH, shipsOf, compositionOf, capitalPriceOf, priceOfGroups, needsFleet };
