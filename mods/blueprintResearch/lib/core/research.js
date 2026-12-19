"use strict";

const STATE = Object.freeze({ UNKNOWN: "UNKNOWN", OPEN: "OPEN", READY: "READY", LOCKED: "LOCKED",
  CLAIMED: "CLAIMED" });

function isClaimed(row) {
  return Boolean(row) && row.claimedAtMs !== null && row.claimedAtMs !== undefined;
}

function count(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function flatTarget(entry, cfg) {
  return cfg.pointsToBpo * (entry && entry.isShip ? cfg.shipPointsMultiplier : 1);
}

function targetPoints(entry, cfg) {
  let target = ownTarget(entry, cfg);
  for (const base of (entry && entry.bases) || []) target = Math.max(target, ownTarget(base, cfg));
  return target;
}

function ownTarget(entry, cfg) {
  const value = Number(entry && entry.value);
  if (cfg.pointsScaleEnabled !== true || !Number.isFinite(value) || value <= 0) return flatTarget(entry, cfg);
  const step = Math.max(1, count(cfg.pointsScaleStep));
  const scaled = cfg.pointsToBpo * Math.pow(value / cfg.pointsScaleReferenceValue, cfg.pointsScaleExponent);
  const rounded = Math.round(scaled / step) * step;
  if (!Number.isFinite(rounded)) return flatTarget(entry, cfg);
  return Math.max(1, Math.min(cfg.pointsScaleMax, Math.max(cfg.pointsScaleMin, rounded)));
}

function minTargetPoints(cfg) {
  return cfg.pointsScaleEnabled === true ? Math.max(1, Math.min(cfg.pointsScaleMin, cfg.pointsToBpo))
    : cfg.pointsToBpo;
}

function stateOf(row, points, target) {
  if (!row) return STATE.UNKNOWN;
  if (isClaimed(row)) return STATE.CLAIMED;
  return points >= target ? STATE.READY : STATE.OPEN;
}

function isStarter(entry) {
  return Boolean(entry) && entry.starter === true;
}

function statusOf(row, entry, cfg) {
  const target = targetPoints(entry, cfg);
  if (isStarter(entry)) {
    return { state: STATE.READY, points: target, target, percent: 100, bpcDropped: 0, bpcLeft: 0, bpoDropped: 0 };
  }
  const points = row ? count(row.points) : 0;
  const bpcDropped = row ? count(row.bpcDropped) : 0;
  return {
    state: stateOf(row, points, target),
    points,
    target,
    percent: Math.min(100, Math.floor((points * 100) / target)),
    bpcDropped,
    bpcLeft: Math.max(0, cfg.bpcLimitPerType - bpcDropped),
    bpoDropped: row ? count(row.bpoDropped) : 0,
  };
}

function pointsGain(row, entry, _cfg, amount) {
  if (!Number.isSafeInteger(amount) || amount <= 0) return { ok: false, reason: "BAD_AMOUNT" };
  if (isStarter(entry)) return { ok: false, reason: "STARTER" };
  if (isClaimed(row)) return { ok: false, reason: STATE.CLAIMED };
  return { ok: true, add: amount };
}

function dropEligibility(row, entry, cfg, locked = false) {
  if (isStarter(entry) || isClaimed(row)) return { bpc: false, bpo: false };
  return {
    bpc: !(entry && entry.reaction === true) && (row ? count(row.bpcDropped) : 0) < cfg.bpcLimitPerType,
    bpo: locked !== true && (row ? count(row.bpoDropped) : 0) < cfg.bpoDropLimitPerType,
  };
}

function claimCheck(row, entry, cfg) {
  if (!entry) return { ok: false, reason: "NOT_DISCOVERABLE" };
  if (isStarter(entry)) return { ok: true };
  if (isClaimed(row)) return { ok: false, reason: "ALREADY_CLAIMED" };
  const target = targetPoints(entry, cfg);
  const points = row ? count(row.points) : 0;
  if (points < target) return { ok: false, reason: "NOT_READY", points, target };
  return { ok: true };
}

function bpcRunsFor(entry, cfg) {
  return Math.min(entry.isShip ? cfg.bpcRunsShip : cfg.bpcRuns, entry.maxRuns || 1);
}

function analysisGain(row, entry, cfg, quantity, noPointsStock) {
  const threshold = targetPoints(entry, cfg);
  if (isStarter(entry)) {
    return { gain: 0, noPointsUsed: 0, pointsBefore: threshold, pointsAfter: threshold, state: STATE.READY };
  }
  const before = row ? count(row.points) : 0;
  const state = stateOf(row, before, threshold);
  if (state === STATE.CLAIMED || state === STATE.READY) {
    return { gain: 0, noPointsUsed: 0, pointsBefore: before, pointsAfter: before, state };
  }
  const units = count(quantity);
  const noPointsUsed = Math.min(units, count(noPointsStock));
  const raw = count(cfg.analysisPoints) * (units - noPointsUsed);
  const gain = Math.floor(raw / analysisPortion(entry, cfg));
  const tooFew = raw > 0 && gain === 0 && noPointsUsed === 0;
  return { gain, noPointsUsed, pointsBefore: before, pointsAfter: Math.min(threshold, before + gain), state, tooFew };
}

function analysisPortion(entry, cfg) {
  if (cfg.analysisPointsPerRun !== true) return 1;
  return Math.max(1, count(entry && entry.outputPerRun));
}

module.exports = { STATE, isClaimed, isStarter, targetPoints, minTargetPoints, statusOf, pointsGain, dropEligibility, claimCheck, bpcRunsFor, analysisGain };
