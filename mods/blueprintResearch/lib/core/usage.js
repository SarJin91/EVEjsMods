"use strict";

const { isStarter, targetPoints } = require("./research");

const KIND = Object.freeze({ OFFENSIVE: "OFFENSIVE", UTILITY: "UTILITY", LOCAL: "LOCAL" });
const CAP = Object.freeze({ CLAIMED: "CLAIMED", READY: "READY", TYPE_DAY: "TYPE_DAY",
  CHARACTER_DAY: "CHARACTER_DAY", MAX_PERCENT: "MAX_PERCENT" });
const DAY_MS = 86400000;

function count(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function cyclesSince(lastStartedAtMs, startedAtMs, durationMs, minCycleMs) {
  const last = Number(lastStartedAtMs);
  const started = Number(startedAtMs);
  if (!Number.isFinite(last) || !Number.isFinite(started) || started <= last) return 0;
  const cycleMs = Math.max(Number(minCycleMs) || 1, Number(durationMs) || 0);
  return Math.max(1, Math.round((started - last) / cycleMs));
}

function usageAward({ row, entry, cfg, want, dayType, dayCharacter }) {
  const asked = count(want);
  if (isStarter(entry)) return { add: 0, capped: CAP.READY };
  if (row && row.claimedAtMs !== null && row.claimedAtMs !== undefined) return { add: 0, capped: CAP.CLAIMED };
  const target = targetPoints(entry, cfg);
  const points = row ? count(row.points) : 0;
  if (points >= target) return { add: 0, capped: CAP.READY };
  const limits = [
    [CAP.TYPE_DAY, cfg.usageDailyPointsPerType - count(dayType)],
    [CAP.CHARACTER_DAY, cfg.usageDailyPointsPerCharacter - count(dayCharacter)],
    [CAP.MAX_PERCENT, Math.floor((target * cfg.usageMaxPercent) / 100) - (row ? count(row.pointsUsage) : 0)],
    [CAP.READY, target - points],
  ];
  let add = asked;
  let capped = null;
  for (const [reason, room] of limits) {
    if (room >= add) continue;
    add = Math.max(0, room);
    if (capped === null) capped = reason;
  }
  return { add, capped };
}

function dayKeyOf(nowMs) {
  return Math.floor(Number(nowMs) / DAY_MS);
}

module.exports = { KIND, CAP, DAY_MS, cyclesSince, usageAward, dayKeyOf };
