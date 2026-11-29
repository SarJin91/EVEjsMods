"use strict";

function isId(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function splitHostiles(hostiles) {
  const npcAttackerOf = new Map();
  const npcIds = new Set();
  const npcHostiles = [];
  if (!Array.isArray(hostiles)) return { npcAttackerOf, npcIds, npcHostiles };
  for (const h of hostiles) {
    if (!h || !isId(h.entityId)) continue;
    if (isId(h.attackingId)) {
      if (!npcAttackerOf.has(h.attackingId)) npcAttackerOf.set(h.attackingId, h.entityId);
      npcIds.add(h.entityId);
    } else npcHostiles.push(h.entityId);
  }
  return { npcAttackerOf, npcIds, npcHostiles };
}

module.exports = { splitHostiles };
