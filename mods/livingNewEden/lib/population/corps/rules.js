"use strict";

const { ARCHETYPE } = require("../schema");
const { FOCUS, OPS_STATE, OPS_CLASS, OPS_ACTOR_BASE, isOpsOpen } = require("./schema");
const { pickWeighted } = require("../rules");
const { nearestWhere } = require("../../graph/jumpReach");

const FOCUS_OF_ARCHETYPE = Object.freeze({ [ARCHETYPE.TRADER]: FOCUS.TRADE, [ARCHETYPE.MINER]: FOCUS.MINING,
  [ARCHETYPE.RATTER]: FOCUS.PVE, [ARCHETYPE.EXPLORER]: FOCUS.EXPLORE, [ARCHETYPE.COMMUTER]: FOCUS.TRADE });

function focusOf(archetype) {
  return FOCUS_OF_ARCHETYPE[archetype] || FOCUS.TRADE;
}

function accepts(corp, pilot, distance, u, S) {
  if (!pilot || pilot.corpId !== 0) return false;
  if (!(Number.isFinite(distance) && distance <= S.joinMaxDistance)) return false;
  const permille = focusOf(pilot.archetype) === corp.focus ? S.focusMatchPermille : S.otherFocusPermille;
  return u * 1000 < permille;
}

function leaveCount(members, rng, S) {
  if (!(members > 0)) return 0;
  return Math.min(members, Math.floor((members * S.leavePermille) / 1000 + rng.nextFloat()));
}

function shouldDissolve(corp, members, now, S) {
  if (members <= 0) return { dissolve: true, lowSince: corp.lowSince > 0 ? corp.lowSince : now };
  if (members >= S.membersMin) return { dissolve: false, lowSince: 0 };
  const lowSince = corp.lowSince > 0 ? corp.lowSince : now;
  return { dissolve: now - lowSince >= S.dissolveAfterMs, lowSince };
}

function shouldDissolveActive(corp, members, active, now, S) {
  if (members <= 0) return { ...shouldDissolve(corp, 0, now, S), inactive: false };
  if (active >= S.membersMin) return { dissolve: false, lowSince: 0, inactive: false };
  const lowSince = corp.lowSince > 0 ? corp.lowSince : now;
  const dissolve = now - lowSince >= S.dissolveAfterMs;
  return { dissolve, lowSince, inactive: dissolve && members >= S.membersMin };
}

function tierBounds(k, C) {
  const max = C.sizeTiers.tierMax;
  const lo = Math.max(C.membersMin, k === 0 ? 1 : max[k - 1] + 1);
  return { lo, hi: Math.max(lo, max[k]) };
}

function pickSizeTarget(rng, C) {
  const weights = C.sizeTiers.tierPermille;
  const picked = pickWeighted(weights, rng);
  const tier = picked >= 0 ? picked : 0;
  const { lo, hi } = tierBounds(tier, C);
  return { tier, target: lo + Math.floor(rng.nextFloat() * (hi - lo + 1)) };
}

function tierOfTarget(target, C) {
  const max = C.sizeTiers.tierMax;
  for (let k = 0; k < max.length; k += 1) if (target <= max[k]) return k;
  return max.length - 1;
}

function recruitQuota(sizeTarget, members, C) {
  const T = C.sizeTiers;
  if (!T || T.enabled !== true || !(sizeTarget > 0)) return C.recruitsPerReview;
  const gap = Math.max(0, sizeTarget - members);
  if (gap === 0) return 0;
  return Math.min(C.scanPerReview, gap, C.recruitsPerReview + Math.floor((gap * T.growthPermille) / 1000));
}

function membersCapOf(C) {
  const T = C.sizeTiers;
  if (!T || T.enabled !== true) return C.membersMax;
  return Math.max(C.membersMax, T.tierMax[T.tierMax.length - 1]);
}

function homeBandAllowed(bandName, C) {
  const H = C && C.home;
  if (!H || H.enabled !== true) return true;
  return H.secClasses.includes(bandName);
}

function pickRelocation(graph, homeId, isAllowedStationSystem, C) {
  const r = nearestWhere(graph, homeId, isAllowedStationSystem, { maxJumps: C.home.relocateMaxJumps });
  return r.ok && r.systemId > 0 ? { systemId: r.systemId, jumps: r.jumps } : null;
}

function scoreOpsTarget(cand, cls, crowd, C) {
  const O = C.ops;
  const base = cls === OPS_CLASS.FREE ? O.freeWeight : cls === OPS_CLASS.PIRATE ? O.pirateWeight : null;
  if (base === null) return -Infinity;
  return base - cand.jumps * O.jumpPenalty - Math.max(0, crowd) * O.crowdPenalty;
}

function pickOpsTarget(cands, classOf, crowdOf, C) {
  if (!cands || cands.length < 2) return null;
  let best = null;
  for (let k = 0; k + 1 < cands.length; k += 2) {
    const cand = { systemId: cands[k], jumps: cands[k + 1] };
    const cls = classOf(cand.systemId);
    const score = scoreOpsTarget(cand, cls, crowdOf(cand.systemId), C);
    if (score === -Infinity) continue;
    if (best === null || score > best.score || (score === best.score && cand.systemId < best.systemId)) {
      best = { systemId: cand.systemId, jumps: cand.jumps, cls, score };
    }
  }
  return best;
}

function opsResult(state, progress, since, event, reason) {
  return { state, progress, since, event, reason };
}

function noPresence(ops, obs, C, event) {
  const progress = Math.min(0, ops.progress) - 1;
  if (progress <= -C.ops.holdGraceReviews) {
    return opsResult(OPS_STATE.COOLDOWN, 0, obs.now, event, "NO_PRESENCE");
  }
  return opsResult(ops.state, progress, ops.since, null, null);
}

function nextOpsState(ops, obs, C) {
  const O = C.ops;
  const same = opsResult(ops.state, ops.progress, ops.since, null, null);
  const { cls, presence, now } = obs;
  if (ops.state === OPS_STATE.COOLDOWN) {
    return now >= ops.since + O.cooldownMs ? opsResult(OPS_STATE.NONE, 0, now, "RESET", null) : same;
  }
  if (!isOpsOpen(ops.state)) return same;
  if (ops.state === OPS_STATE.STAGING) {
    if (cls === OPS_CLASS.EXCLUDED) return opsResult(OPS_STATE.COOLDOWN, 0, now, "WITHDRAWN", "TARGET_LOST");
    if (cls !== OPS_CLASS.UNKNOWN && presence >= O.minPresence) {
      return opsResult(OPS_STATE.DEPLOYED, 0, now, "DEPLOYED", null);
    }
    if (ops.progress + 1 >= O.stagingMaxReviews) {
      return opsResult(OPS_STATE.COOLDOWN, 0, now, "WITHDRAWN", "STAGING_TIMEOUT");
    }
    return opsResult(OPS_STATE.STAGING, ops.progress + 1, ops.since, null, null);
  }
  if (cls === OPS_CLASS.UNKNOWN) return same;
  if (O.maxDurationMs > 0 && now >= ops.since + O.maxDurationMs) {
    return opsResult(OPS_STATE.COOLDOWN, 0, now, ops.state === OPS_STATE.DEPLOYED ? "WITHDRAWN" : "CLAIM_LOST",
      "DURATION");
  }
  if (ops.state === OPS_STATE.DEPLOYED) {
    if (cls === OPS_CLASS.EXCLUDED) return opsResult(OPS_STATE.COOLDOWN, 0, now, "WITHDRAWN", "TARGET_LOST");
    if (presence < O.minPresence) return noPresence(ops, obs, C, "WITHDRAWN");
    if (cls === OPS_CLASS.PIRATE) return opsResult(OPS_STATE.DEPLOYED, 0, ops.since, null, null);
    const progress = Math.max(0, ops.progress) + 1;
    if (progress >= O.claimReviews) return opsResult(OPS_STATE.HOLDING, 0, now, "CLAIMED", null);
    return opsResult(OPS_STATE.DEPLOYED, progress, ops.since, null, null);
  }
  if (cls === OPS_CLASS.EXCLUDED) return opsResult(OPS_STATE.COOLDOWN, 0, now, "CLAIM_LOST", "TARGET_LOST");
  if (cls === OPS_CLASS.PIRATE) return opsResult(OPS_STATE.DEPLOYED, 0, now, "CLAIM_LOST", "PIRATE");
  if (presence < O.minPresence) return noPresence(ops, obs, C, "CLAIM_LOST");
  return opsResult(OPS_STATE.HOLDING, 0, ops.since, null, null);
}

const ZERO_SKIRMISH = Object.freeze({ kills: 0, losses: 0 });

function resolveOpsSkirmish(presence, threat, rng, C) {
  const F = C.ops.fight;
  if (!(threat === 1 || threat === 2) || !(presence > 0)) return ZERO_SKIRMISH;
  const kills = Math.min(F.killsMaxPerReview,
    Math.floor((presence * F.killsPerMemberPermille) / 1000 + rng.nextFloat()));
  const lossPermille = threat === 2 ? F.lossPermillePirate : F.lossPermilleContested;
  const losses = Math.min(F.lossesMaxPerReview, presence,
    Math.floor((presence * lossPermille) / 1000 + rng.nextFloat()));
  return { kills, losses };
}

function pickCasualties(ids, k, rng) {
  const arr = [...ids].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < k && arr.length > 0; i += 1) {
    const j = rng.nextInt(0, arr.length - 1);
    out.push(arr[j]);
    arr[j] = arr[arr.length - 1];
    arr.pop();
  }
  return out;
}

function opsKillOf(corpId, systemId, factionId, dueAt, seq, k, C) {
  return Object.freeze({ characterId: OPS_ACTOR_BASE + corpId, victimFactionId: factionId, systemId, atMs: dueAt,
    victimId: seq * C.ops.fight.killsMaxPerReview + k + 1, virtual: true });
}

module.exports = { focusOf, accepts, leaveCount, shouldDissolve, shouldDissolveActive, tierBounds, pickSizeTarget,
  tierOfTarget, recruitQuota, membersCapOf, homeBandAllowed, pickRelocation, scoreOpsTarget, pickOpsTarget,
  nextOpsState, resolveOpsSkirmish, pickCasualties, opsKillOf };
