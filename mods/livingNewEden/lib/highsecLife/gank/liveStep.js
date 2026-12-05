"use strict";

const CONCORD = Object.freeze({ WAIT: "WAIT", FIGHT: "FIGHT", LEAVE: "LEAVE" });
const OUTCOME = Object.freeze({ KILLED: "VICTIM_KILLED", SURVIVED: "VICTIM_SURVIVED", ESCAPED: "VICTIM_ESCAPED" });
const END = Object.freeze({ GANKERS_DEAD: "GANKERS_DEAD", LEFT: "LEFT", TIMEOUT: "TIMEOUT",
  SCENE_UNLOADED: "SCENE_UNLOADED" });
const VICTIM_KIND = Object.freeze({ PILOT: "PILOT", PLAYER: "PLAYER" });

function survivedOutcomeOf(g, facts) {
  if (g.victimKind === VICTIM_KIND.PLAYER && !facts.victimAlive && !facts.victimInCapsule) return OUTCOME.ESCAPED;
  return OUTCOME.SURVIVED;
}

function killedOutcomeOf(g, facts) {
  if (g.victimKind === VICTIM_KIND.PLAYER && !facts.victimInCapsule) return OUTCOME.ESCAPED;
  return OUTCOME.KILLED;
}

function liveStep(g, facts, now, L) {
  const actions = [];
  const next = { ...g };
  const end = (reason) => {
    actions.push({ type: "end", reason });
    return { actions: Object.freeze(actions), next };
  };
  const settle = (outcome) => {
    if (next.settled) return;
    actions.push({ type: "settle", outcome });
    next.settled = true;
  };
  if (!facts || facts.sceneLoaded !== true) {
    if (!next.settled) actions.push({ type: "abort", reason: END.SCENE_UNLOADED });
    return end(END.SCENE_UNLOADED);
  }
  if (now >= next.deadlineAt) {
    settle(survivedOutcomeOf(next, facts));
    return end(END.TIMEOUT);
  }
  if (!next.settled && !facts.victimAlive) settle(killedOutcomeOf(next, facts));
  if (next.concord === CONCORD.WAIT && now >= next.concordAt) actions.push({ type: "spawnConcord" });
  if (next.concord === CONCORD.FIGHT) {
    if (now >= next.leaveAt) {
      actions.push({ type: "warpOut" });
      next.concord = CONCORD.LEAVE;
      next.leaveAt = now + L.leaveMs;
    } else {
      actions.push({ type: "concordAttack" });
    }
  } else if (next.concord === CONCORD.LEAVE && now >= next.leaveAt) {
    settle(survivedOutcomeOf(next, facts));
    return end(END.LEFT);
  }
  const alive = Array.isArray(facts.gankersAlive) ? facts.gankersAlive : [];
  if (alive.length === 0) {
    settle(survivedOutcomeOf(next, facts));
    return end(END.GANKERS_DEAD);
  }
  if (next.concord === CONCORD.WAIT && facts.victimAlive && !next.settled) {
    actions.push({ type: "attack", targets: [next.victimEntityId] });
  }
  return { actions: Object.freeze(actions), next };
}

function playerCandidatesOf(players, groupIds, onCooldown) {
  const out = [];
  const seen = new Set();
  for (const p of Array.isArray(players) ? players : []) {
    if (!p || !Number.isSafeInteger(p.characterId) || p.characterId <= 0 || !Number.isSafeInteger(p.entityId)
      || p.entityId <= 0 || seen.has(p.characterId)) continue;
    if (p.inWarp === true || p.cloaked === true || p.capsule === true) continue;
    if (!Number.isSafeInteger(p.groupId) || !groupIds.has(p.groupId) || !Number.isSafeInteger(p.typeId)) continue;
    if (typeof onCooldown === "function" && onCooldown(p.characterId) === true) continue;
    seen.add(p.characterId);
    out.push({ characterId: p.characterId, entityId: p.entityId, typeId: p.typeId, groupId: p.groupId });
  }
  return out.sort((a, b) => a.characterId - b.characterId);
}

function liveCrewOf(victimClass, rng, G) {
  const n = victimClass === "FREIGHTER" ? rng.nextInt(G.gankersFreighterMin, G.gankersFreighterMax)
    : rng.nextInt(G.gankersHaulerMin, G.gankersHaulerMax);
  return Math.max(1, Math.min(G.maxLiveGankers, n));
}

module.exports = { CONCORD, OUTCOME, END, VICTIM_KIND, liveStep, playerCandidatesOf, liveCrewOf };
