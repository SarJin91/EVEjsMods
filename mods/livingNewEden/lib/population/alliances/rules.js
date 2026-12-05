"use strict";

const { RELATION } = require("./schema");
const { GOAL_NAMES } = require("../corps/schema");

const within = (distance, max) => Number.isFinite(distance) && distance <= max;

function founderOk(view, A) {
  return Boolean(view) && view.allianceId === 0 && view.members >= A.founderMinMembers;
}

function joinOk(view, distance, inReach, A) {
  return Boolean(view) && view.allianceId === 0 && view.members > 0 && inReach === true
    && within(distance, A.joinMaxDistance);
}

function leaveOf(distance, u, A) {
  if (!Number.isFinite(distance) || distance > A.leaveMinDistance) return "DISTANCE";
  return u * 1000 < A.leavePermille ? "RANDOM" : null;
}

function executorOf(list) {
  let best = null;
  let pilots = 0;
  for (const c of list) {
    pilots += c.members;
    if (best === null || c.members > best.members || (c.members === best.members && c.corpId < best.corpId)) best = c;
  }
  return best === null ? { corpId: 0, profile: 0, pilots: 0 }
    : { corpId: best.corpId, profile: best.profile, pilots };
}

function allianceGoalOf(list) {
  const weight = new Array(GOAL_NAMES.length + 1).fill(0);
  const seen = new Array(GOAL_NAMES.length + 1).fill(false);
  for (const c of list) {
    if (!(Number.isInteger(c.goal) && c.goal >= 1 && c.goal <= GOAL_NAMES.length)) continue;
    seen[c.goal] = true;
    weight[c.goal] += Math.max(0, c.members);
  }
  let best = 0;
  for (let g = 1; g <= GOAL_NAMES.length; g += 1) {
    if (seen[g] && (best === 0 || weight[g] > weight[best])) best = g;
  }
  return best;
}

function shouldDissolve(rec, corps, now, A) {
  if (corps <= 0) return { dissolve: true, lowSince: rec.lowSince > 0 ? rec.lowSince : now };
  if (corps >= A.minCorps) return { dissolve: false, lowSince: 0 };
  const lowSince = rec.lowSince > 0 ? rec.lowSince : now;
  return { dissolve: now - lowSince >= A.dissolveAfterMs, lowSince };
}

function sizeRatioOk(px, py, A) {
  const big = Math.max(px, py);
  const small = Math.min(px, py);
  return small > 0 && big * 1000 <= A.warSizeRatioPermille * small;
}

function napBreakDistance(A) {
  return A.napMaxDistance + (A.warMinDistance - A.napMaxDistance) / 2;
}

const result = (next, event) => ({ next, event });

function relationStep(p, u, A) {
  const roll = u * 1000;
  if (p.state === RELATION.WAR) {
    const age = p.now - p.since;
    if (age >= A.warMaxMs) return result(RELATION.NEUTRAL, "peace");
    if (age >= A.warMinMs && roll < A.peacePermille) return result(RELATION.NEUTRAL, "peace");
    return result(RELATION.WAR, null);
  }
  if (p.state === RELATION.NAP) {
    const drift = !Number.isFinite(p.distance) || p.distance > napBreakDistance(A);
    if ((drift || (!p.near && !p.commonEnemy)) && roll < A.napPermille) return result(RELATION.NEUTRAL, "napBroken");
    return result(RELATION.NAP, null);
  }
  if (!Number.isFinite(p.distance)) return result(RELATION.NEUTRAL, null);
  if (p.distance <= A.napMaxDistance && (p.near || p.commonEnemy) && roll < A.napPermille) {
    const room = p.xRelations < A.relationsMax && p.yRelations < A.relationsMax;
    return room ? result(RELATION.NAP, "nap") : result(RELATION.NEUTRAL, "capRefused");
  }
  if (p.distance >= A.warMinDistance && p.near && sizeRatioOk(p.xPilots, p.yPilots, A) && roll < A.warPermille) {
    const room = p.xRelations < A.relationsMax && p.yRelations < A.relationsMax && p.xWars < A.warsMax
      && p.yWars < A.warsMax;
    return room ? result(RELATION.WAR, "war") : result(RELATION.NEUTRAL, "capRefused");
  }
  return result(RELATION.NEUTRAL, null);
}

function upkeepOf(isk, corps, A) {
  const due = Math.max(0, corps) * A.upkeepIskPerCorp;
  const paid = Math.min(Math.max(0, isk), due);
  return { paid, unpaid: due - paid };
}

function taxOf(earned, isk, taxPermille) {
  if (!(earned > 0) || !(isk > 0) || !(taxPermille > 0)) return 0;
  return Math.min(isk, Math.floor((earned * taxPermille) / 1000));
}

module.exports = { founderOk, joinOk, leaveOf, executorOf, allianceGoalOf, shouldDissolve, sizeRatioOk, napBreakDistance,
  relationStep, upkeepOf, taxOf };
