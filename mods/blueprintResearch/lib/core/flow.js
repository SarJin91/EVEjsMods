"use strict";

const { isStarter, targetPoints } = require("./research");

const MIN_AMOUNT = 1e-6;
const CAP = Object.freeze({ CLAIMED: "CLAIMED", READY: "READY", TYPE_DAY: "TYPE_DAY",
  CHARACTER_DAY: "CHARACTER_DAY", MAX_PERCENT: "MAX_PERCENT" });

function count(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function isClaimed(row) {
  return Boolean(row) && row.claimedAtMs !== null && row.claimedAtMs !== undefined;
}

function rootAmount(grant, catalog, cfg) {
  const entry = catalog.byProduct(grant.productTypeId);
  if (!entry || isStarter(entry)) return 0;
  const room = targetPoints(entry, cfg) - count(grant.pointsBefore);
  return Math.max(0, Math.min(count(grant.add), room));
}

function planFlow(grants, graph, catalog, cfg) {
  const totals = new Map();
  const factor = Number(cfg.flowFactor) || 0;
  const maxDepth = count(cfg.flowMaxDepth);
  const maxNodes = count(cfg.flowMaxNodesPerGrant);
  for (const grant of Array.isArray(grants) ? grants : []) {
    const root = count(grant && grant.productTypeId);
    if (root === 0) continue;
    const amount = rootAmount(grant, catalog, cfg);
    if (amount <= 0) continue;
    const visited = new Set([root]);
    const queue = [{ typeId: root, amount, depth: 0 }];
    let nodes = 0;
    let full = false;
    for (let head = 0; head < queue.length && !full; head += 1) {
      const current = queue[head];
      if (current.depth >= maxDepth) continue;
      for (const child of graph.componentsOf(current.typeId)) {
        if (visited.has(child.typeId)) continue;
        if (nodes >= maxNodes) {
          full = true;
          break;
        }
        const share = current.amount * factor * child.share;
        if (share < MIN_AMOUNT) continue;
        visited.add(child.typeId);
        nodes += 1;
        if (child.researchable) totals.set(child.typeId, (totals.get(child.typeId) || 0) + share);
        queue.push({ typeId: child.typeId, amount: share, depth: current.depth + 1 });
      }
    }
  }
  const out = new Map();
  for (const [typeId, total] of totals) {
    const whole = Math.floor(total + MIN_AMOUNT);
    if (whole > 0) out.set(typeId, whole);
  }
  return out;
}

function flowAward({ row, entry, cfg, want, dayType, dayCharacter }) {
  const asked = count(want);
  if (!entry || isStarter(entry)) return { add: 0, capped: CAP.READY };
  if (isClaimed(row)) return { add: 0, capped: CAP.CLAIMED };
  const target = targetPoints(entry, cfg);
  const points = row ? count(row.points) : 0;
  const limits = [
    [CAP.TYPE_DAY, cfg.flowDailyPointsPerType - count(dayType)],
    [CAP.CHARACTER_DAY, cfg.flowDailyPointsPerCharacter - count(dayCharacter)],
    [CAP.MAX_PERCENT, Math.floor((target * cfg.flowMaxPercent) / 100) - (row ? count(row.pointsFlow) : 0)],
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

function planClaimBonus(entry, graph, catalog, progressByType, cfg) {
  const percent = count(cfg.claimComponentPercent);
  if (!entry || isStarter(entry) || percent === 0 || !graph) return [];
  const out = [];
  for (const child of graph.componentsOf(entry.productTypeId)) {
    if (!child.researchable) continue;
    const component = catalog.byProduct(child.typeId);
    if (!component || isStarter(component) || component.productTypeId === entry.productTypeId) continue;
    const row = progressByType instanceof Map ? progressByType.get(component.productTypeId) || null : null;
    if (isClaimed(row)) continue;
    const target = targetPoints(component, cfg);
    const add = Math.min(Math.ceil((percent * target) / 100), target - (row ? count(row.points) : 0));
    if (add <= 0) continue;
    out.push({ productTypeId: component.productTypeId, blueprintTypeId: component.blueprintTypeId, add });
  }
  return out;
}

module.exports = { CAP, MIN_AMOUNT, planFlow, flowAward, planClaimBonus };
