"use strict";

const CLS_LEGACY = "legacy";
const CLS_NPC = "npc";
const CLS_NONE = "none";
const SHARE_EPSILON = 1e-9;

function isId(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function keptCount(n, keepShare) {
  const share = Number.isFinite(keepShare) ? Math.min(1, Math.max(0, keepShare)) : 1;
  return Math.min(n, Math.max(0, Math.ceil(share * n - SHARE_EPSILON)));
}

function assignHuntTargets(input) {
  const { shipIds, playerTargets, legacyAggressorOf, npcAttackerOf, npcHostiles, mode, keepShare } = input || {};
  const ships = [...new Set((Array.isArray(shipIds) ? shipIds : []).filter(isId))].sort((a, b) => a - b);
  const legacyOf = legacyAggressorOf instanceof Map ? legacyAggressorOf : new Map();
  const attackerOf = npcAttackerOf instanceof Map ? npcAttackerOf : new Map();
  const initiative = (Array.isArray(npcHostiles) ? npcHostiles : []).filter(isId);
  const players = (Array.isArray(playerTargets) ? playerTargets : []).filter(isId);
  const out = new Map();
  const rest = [];
  for (const ship of ships) {
    const aggressor = legacyOf.get(ship);
    if (isId(aggressor)) out.set(ship, { cls: CLS_LEGACY, targetId: aggressor });
    else rest.push(ship);
  }
  const attacked = rest.filter((ship) => isId(attackerOf.get(ship)));
  if (players.length > 0) {
    const maxNpc = ships.length - keptCount(ships.length, keepShare);
    const countering = new Set(attacked.slice(0, Math.max(0, maxNpc)));
    for (const ship of rest) {
      out.set(ship, countering.has(ship) ? { cls: CLS_NPC, targetId: attackerOf.get(ship) }
        : { cls: CLS_LEGACY, targetId: 0 });
    }
    return out;
  }
  const idle = [];
  for (const ship of rest) {
    if (isId(attackerOf.get(ship))) out.set(ship, { cls: CLS_NPC, targetId: attackerOf.get(ship) });
    else idle.push(ship);
  }
  idle.forEach((ship, i) => {
    out.set(ship, mode === "engage" && initiative.length > 0
      ? { cls: CLS_NPC, targetId: initiative[i % initiative.length] } : { cls: CLS_NONE, targetId: 0 });
  });
  return out;
}

module.exports = { assignHuntTargets, CLS_LEGACY, CLS_NPC, CLS_NONE };
