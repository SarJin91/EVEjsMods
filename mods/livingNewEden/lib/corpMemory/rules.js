"use strict";

const { TIER } = require("./schema");

const finite = (v) => typeof v === "number" && Number.isFinite(v);

function decayedHeat(heat, heatAt, now, halfLifeMs) {
  if (!finite(heat) || heat <= 0 || !finite(heatAt) || !finite(now) || !finite(halfLifeMs) || halfLifeMs <= 0) {
    return 0;
  }
  const elapsed = Math.max(0, now - heatAt);
  return heat * Math.pow(2, -elapsed / halfLifeMs);
}

function tierOf(heat, s) {
  if (!finite(heat)) return TIER.NONE;
  if (heat >= s.tierVendetta) return TIER.VENDETTA;
  if (heat >= s.tierHostile) return TIER.HOSTILE;
  if (heat >= s.tierWary) return TIER.WARY;
  return TIER.NONE;
}

function heatNow(row, now, s) {
  return row ? decayedHeat(row.heat, row.heatAt, now, s.halfLifeMs) : 0;
}

function planKill(row, kill, now, s) {
  const victimId = Number.isSafeInteger(kill.victimId) && kill.victimId > 0 ? kill.victimId : 0;
  if (row && victimId > 0 && row.lastVictimId === victimId && row.lastKillAt === kill.atMs) {
    return { duplicate: true };
  }
  const heatBefore = heatNow(row, now, s);
  const heat = Math.min(s.heatMax, heatBefore + s.heatPerKill);
  const kills = row ? Math.min(Number.MAX_SAFE_INTEGER, row.kills + 1) : 1;
  const factionId = Number.isSafeInteger(kill.victimFactionId) && kill.victimFactionId > 0 ? kill.victimFactionId : 0;
  const next = Object.freeze({
    ownerId: kill.ownerId,
    characterId: kill.characterId,
    ownerKind: kill.ownerKind,
    factionId,
    heat,
    heatAt: now,
    kills,
    firstKillAt: row ? row.firstKillAt : kill.atMs,
    lastKillAt: kill.atMs,
    lastVictimId: victimId,
    lastSystemId: kill.systemId,
    lastKind: kill.kind,
    version: (row ? row.version : 0) + 1,
  });
  return { duplicate: false, row: next, isNew: !row, tierFrom: tierOf(heatBefore, s), tierTo: tierOf(heat, s),
    heatBefore };
}

function coldestKey(rowsOfCharacter, now, s, exceptOwnerId) {
  let best = null;
  let bestHeat = Infinity;
  for (const row of rowsOfCharacter) {
    if (!row || row.ownerId === exceptOwnerId) continue;
    const h = heatNow(row, now, s);
    if (best === null || h < bestHeat || (h === bestHeat && (row.lastKillAt < best.lastKillAt
      || (row.lastKillAt === best.lastKillAt && row.ownerId < best.ownerId)))) {
      best = row;
      bestHeat = h;
    }
  }
  return best ? { ownerId: best.ownerId, characterId: best.characterId } : null;
}

function isForgotten(row, now, s) {
  return heatNow(row, now, s) < s.forgetBelow;
}

module.exports = { decayedHeat, tierOf, planKill, coldestKey, isForgotten, heatNow };
