"use strict";

const MS_PER_MIN = 60000;
const MILLI = 1000;

function newYield(stage, now) {
  return { stage, milli: 0, rateMs: 0, minedMs: 0, lastAt: Number.isFinite(now) ? now : null, sent: new Set() };
}

function compositionOf(fleet, minerIds, ships, groupOf, boostMining) {
  const counts = new Map();
  const add = (id) => {
    const s = ships.get(id);
    if (!s) return;
    const group = typeof s.profileId === "string" ? groupOf(s.profileId) : null;
    const key = typeof group === "string" && group !== "" ? group : null;
    counts.set(key, (counts.get(key) || 0) + 1);
  };
  for (const id of fleet.bargeIds) if (minerIds.has(id)) add(id);
  if (boostMining === true && fleet.boostId !== null) add(fleet.boostId);
  return [...counts].map(([hullGroup, count]) => ({ hullGroup, count }));
}

function accrue(acc, rate, now, maxStepMs) {
  const dt = acc.lastAt === null ? 0 : Math.min(Math.max(now - acc.lastAt, 0), maxStepMs);
  acc.lastAt = now;
  if (!(rate > 0) || dt <= 0) return acc;
  acc.rateMs += rate * dt;
  acc.milli = Math.floor(acc.rateMs / MS_PER_MIN);
  acc.minedMs += dt;
  return acc;
}

function flushRecord(fleet, stage, now, secClass) {
  const acc = fleet.yield;
  if (!acc || acc.sent.has(stage)) return null;
  const m3 = Math.floor(acc.milli / MILLI);
  if (m3 <= 0) return null;
  const org = fleet.org || null;
  const corporationId = org && Number.isSafeInteger(org.corporationId) ? org.corporationId : 0;
  return { key: `mfy:${fleet.systemId}:${fleet.createdAt}:${fleet.fleetId}:${stage}`, systemId: fleet.systemId,
    fleetId: fleet.fleetId, stage, corporationId,
    orgId: org && Number.isSafeInteger(org.orgId) ? org.orgId : null,
    factionId: org && Number.isSafeInteger(org.factionId) ? org.factionId : null,
    secClass: typeof secClass === "string" ? secClass : null, m3, minedMs: acc.minedMs, endedAt: now };
}

module.exports = { newYield, compositionOf, accrue, flushRecord };
