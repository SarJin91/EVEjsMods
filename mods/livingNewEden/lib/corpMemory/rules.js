"use strict";

const { TIER, FAVOR_TIER } = require("./schema");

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

function favorTierOf(favor, s) {
  if (!finite(favor)) return FAVOR_TIER.NONE;
  if (favor >= s.favorTierHonored) return FAVOR_TIER.HONORED;
  if (favor >= s.favorTierTrusted) return FAVOR_TIER.TRUSTED;
  if (favor >= s.favorTierGrateful) return FAVOR_TIER.GRATEFUL;
  return FAVOR_TIER.NONE;
}

function heatNow(row, now, s) {
  return row ? decayedHeat(row.heat, row.heatAt, now, s.halfLifeMs) : 0;
}

function favorNow(row, now, s) {
  return row ? decayedHeat(row.favor, row.favorAt, now, s.favorHalfLifeMs) : 0;
}

function warmthOf(row, now, s) {
  return Math.max(heatNow(row, now, s), favorNow(row, now, s));
}

const inc = (n) => Math.min(Number.MAX_SAFE_INTEGER, n + 1);

function blankOf(ev, now) {
  return { ownerId: ev.ownerId, characterId: ev.characterId, heat: 0, heatAt: now, kills: 0, thefts: 0, helps: 0,
    firstAt: ev.atMs, lastKillAt: 0, lastVictimId: 0, lastTheftAt: 0, lastTheftKey: "", favor: 0, favorAt: 0,
    lastHelpAt: 0, lastHelpKey: "", version: 0 };
}

function planKill(row, kill, now, s) {
  const victimId = Number.isSafeInteger(kill.victimId) && kill.victimId > 0 ? kill.victimId : 0;
  if (row && victimId > 0 && row.lastVictimId === victimId && row.lastKillAt === kill.atMs) {
    return { duplicate: true };
  }
  const base = row || blankOf(kill, now);
  const heatBefore = heatNow(row, now, s);
  const heat = Math.min(s.heatMax, heatBefore + s.heatPerKill);
  const factionId = Number.isSafeInteger(kill.victimFactionId) && kill.victimFactionId > 0 ? kill.victimFactionId : 0;
  const favorBefore = favorNow(row, now, s);
  const eroded = favorBefore > 0 && s.favorLossOnKillPermille > 0;
  const favor = eroded ? favorBefore * (1000 - s.favorLossOnKillPermille) / 1000 : base.favor;
  const next = Object.freeze({
    ...base,
    ownerKind: kill.ownerKind,
    factionId,
    heat,
    heatAt: now,
    kills: row ? inc(row.kills) : 1,
    lastKillAt: kill.atMs,
    lastVictimId: victimId,
    favor,
    favorAt: eroded ? now : base.favorAt,
    lastSystemId: kill.systemId,
    lastKind: kill.kind,
    version: base.version + 1,
  });
  return { duplicate: false, row: next, isNew: !row, tierFrom: tierOf(heatBefore, s), tierTo: tierOf(heat, s),
    heatBefore, favorEroded: eroded, favorFrom: favorTierOf(favorBefore, s), favorTo: favorTierOf(eroded ? favor
      : favorBefore, s) };
}

function planOffense(row, ev, now, s) {
  if (row && row.lastTheftKey === ev.key) return { duplicate: true };
  const base = row || blankOf(ev, now);
  const heatBefore = heatNow(row, now, s);
  const heat = Math.min(s.heatMax, heatBefore + s.heatPerTheft);
  const factionId = Number.isSafeInteger(ev.factionId) && ev.factionId > 0 ? ev.factionId
    : (row ? row.factionId : 0);
  const next = Object.freeze({
    ...base,
    ownerKind: ev.ownerKind,
    factionId,
    heat,
    heatAt: now,
    thefts: inc(base.thefts),
    lastTheftAt: ev.atMs,
    lastTheftKey: ev.key,
    lastSystemId: ev.systemId,
    lastKind: ev.kind,
    version: base.version + 1,
  });
  return { duplicate: false, row: next, isNew: !row, tierFrom: tierOf(heatBefore, s), tierTo: tierOf(heat, s),
    heatBefore };
}

function helpAmountOf(kind, s) {
  if (kind === "defense") return s.favorPerDefense;
  if (kind === "job") return s.favorPerJob;
  return 0;
}

function planHelp(row, ev, now, s) {
  if (row && row.lastHelpKey === ev.key) return { duplicate: true };
  const amount = helpAmountOf(ev.kind, s);
  if (!(amount > 0)) return { duplicate: false, kindOff: true };
  const base = row || { ...blankOf(ev, now), ownerKind: "faction", factionId: ev.ownerId };
  const favorBefore = favorNow(row, now, s);
  const favor = Math.min(s.favorMax, favorBefore + amount);
  const next = Object.freeze({
    ...base,
    favor,
    favorAt: now,
    helps: inc(base.helps),
    lastHelpAt: ev.atMs,
    lastHelpKey: ev.key,
    lastSystemId: ev.systemId,
    lastKind: ev.kind,
    version: base.version + 1,
  });
  return { duplicate: false, kindOff: false, row: next, isNew: !row, favorFrom: favorTierOf(favorBefore, s),
    favorTo: favorTierOf(favor, s), favorBefore };
}

function lastActivityAt(row) {
  return Math.max(row.lastKillAt || 0, row.lastTheftAt || 0, row.lastHelpAt || 0);
}

function coldestKey(rowsOfCharacter, now, s, exceptOwnerId) {
  let best = null;
  let bestWarmth = Infinity;
  for (const row of rowsOfCharacter) {
    if (!row || row.ownerId === exceptOwnerId) continue;
    const w = warmthOf(row, now, s);
    if (best === null || w < bestWarmth || (w === bestWarmth && (lastActivityAt(row) < lastActivityAt(best)
      || (lastActivityAt(row) === lastActivityAt(best) && row.ownerId < best.ownerId)))) {
      best = row;
      bestWarmth = w;
    }
  }
  return best ? { ownerId: best.ownerId, characterId: best.characterId } : null;
}

function isForgotten(row, now, s) {
  return heatNow(row, now, s) < s.forgetBelow && favorNow(row, now, s) < s.forgetBelow;
}

module.exports = { decayedHeat, tierOf, favorTierOf, planKill, planOffense, planHelp, coldestKey, isForgotten,
  heatNow, favorNow, warmthOf };
