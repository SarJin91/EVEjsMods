"use strict";

const { STATE, REASON } = require("./schema");

const PERMILLE = 1000;

function eligibility(alliance, cfg, now) {
  if (!alliance || alliance.state !== "ACTIVE") return { ok: false, reason: "inactive" };
  if (alliance.factionId > 0) return { ok: false, reason: "bound" };
  if (alliance.pilots < cfg.minPilots) return { ok: false, reason: "pilots" };
  if (alliance.corps < cfg.minCorps) return { ok: false, reason: "corps" };
  if (alliance.isk < cfg.minIsk) return { ok: false, reason: "isk" };
  if (now - alliance.foundedAt < cfg.minAgeMs) return { ok: false, reason: "age" };
  return { ok: true };
}

function candidates(alliances, cfg, now, boundAllianceIds) {
  return (alliances || []).filter((a) => !boundAllianceIds.has(a.allianceId) && eligibility(a, cfg, now).ok)
    .sort((p, q) => q.pilots - p.pilots || p.allianceId - q.allianceId);
}

function isLow(alliance, cfg) {
  return alliance.pilots * PERMILLE < cfg.minPilots * cfg.dropPilotsPermille;
}

function lowSince(binding, alliance, cfg, now) {
  if (!alliance || alliance.state !== "ACTIVE") return binding.lowSince;
  if (!isLow(alliance, cfg)) return 0;
  return binding.lowSince > 0 ? binding.lowSince : now;
}

function deactivationReason(binding, alliance, cfg, now) {
  if (!alliance) return REASON.MISSING;
  if (alliance.state !== "ACTIVE") return REASON.DISSOLVED;
  if (binding.lowSince > 0 && now - binding.lowSince >= cfg.lowForMs) return REASON.LOW;
  return REASON.NONE;
}

function activationGate(bindings, cfg, now) {
  let active = 0;
  let last = 0;
  for (const b of bindings) {
    if (b.state === STATE.ACTIVE || b.state === STATE.DEACTIVATING) active += 1;
    if (b.activatedAt > last) last = b.activatedAt;
  }
  if (active >= cfg.maxActive) return { ok: false, reason: "maxActive" };
  if (last > 0 && now - last < cfg.minGapMs) return { ok: false, reason: "gap" };
  return { ok: true };
}

function pickSlot(bindings, cfg, now) {
  let fresh = null;
  let retired = null;
  for (const b of bindings) {
    if (b.state === STATE.FREE) {
      const better = fresh === null || b.stateSince < fresh.stateSince
        || (b.stateSince === fresh.stateSince && b.factionId < fresh.factionId);
      if (better) fresh = b;
    } else if (b.state === STATE.RETIRED && now - b.stateSince >= cfg.slotCooldownMs) {
      const better = retired === null || b.stateSince < retired.stateSince
        || (b.stateSince === retired.stateSince && b.factionId < retired.factionId);
      if (better) retired = b;
    }
  }
  if (fresh !== null && fresh.stateSince === 0) return fresh;
  if (retired === null) return fresh;
  if (fresh === null) return retired;
  return fresh.stateSince <= retired.stateSince ? fresh : retired;
}

function pickHome(homeCandidates, excluded) {
  const skip = excluded instanceof Set ? excluded : new Set();
  return (homeCandidates || []).filter((c) => c && Number.isSafeInteger(c.systemId) && c.systemId > 0
    && !skip.has(c.systemId))
    .sort((p, q) => (q.holding === true) - (p.holding === true) || p.jumps - q.jumps || p.systemId - q.systemId);
}

function refundSplit(balance, sweptIsk, allianceActive) {
  const b = Math.max(0, Math.floor(balance) || 0);
  const refund = allianceActive ? Math.min(b, Math.max(0, Math.floor(sweptIsk) || 0)) : 0;
  return { refund, forfeit: b - refund };
}

module.exports = { eligibility, candidates, isLow, lowSince, deactivationReason, activationGate, pickSlot, pickHome,
  refundSplit };
