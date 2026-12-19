"use strict";

const { deterministicUnit } = require("../../util/rng");

const PERMILLE = 1000;
const MILLI = 1000;

function bargeShares(input) {
  const i = input && typeof input === "object" ? input : {};
  const groups = Array.isArray(i.bargeGroups) ? i.bargeGroups.filter((g) => g && Number.isSafeInteger(g.entityId)) : [];
  const fleetRate = Number.isFinite(i.fleetRate) ? i.fleetRate : 0;
  const boostSolo = Number.isFinite(i.boostSolo) && i.boostSolo > 0 ? i.boostSolo : 0;
  const pool = Math.max(0, fleetRate - boostSolo);
  const solos = groups.map((g) => {
    if (typeof g.group !== "string" || typeof i.soloOf !== "function") return 0;
    const solo = Number(i.soloOf(g.group));
    return Number.isFinite(solo) && solo > 0 ? solo : 0;
  });
  const sumSolo = solos.reduce((sum, s) => sum + s, 0);
  const out = new Map();
  groups.forEach((g, k) => out.set(g.entityId, sumSolo > 0 ? Math.floor(pool * solos[k] / sumSolo) : 0));
  return out;
}

function pickOreType(table, band, entityId, seedAt, cycle) {
  const list = table && typeof band === "string" && Object.prototype.hasOwnProperty.call(table, band)
    ? table[band] : null;
  if (!Array.isArray(list) || list.length === 0) return null;
  const total = list.reduce((sum, e) => sum + e.weight, 0);
  if (!(total > 0)) return null;
  let x = deterministicUnit(entityId, seedAt, cycle, "wreckOreType") * total;
  for (const e of list) {
    if (x < e.weight) return e.typeId;
    x -= e.weight;
  }
  return list[list.length - 1].typeId;
}

function systemOreTable(table, band, systemMix) {
  if (!systemMix || systemMix.ok !== true || !Array.isArray(systemMix.ores) || !table || typeof band !== "string") {
    return table;
  }
  const ores = new Set(systemMix.ores);
  const byType = new Map();
  const bands = [band, ...Object.keys(table).sort()];
  for (const b of bands) {
    const list = Object.prototype.hasOwnProperty.call(table, b) && Array.isArray(table[b]) ? table[b] : [];
    for (const e of list) if (e && ores.has(e.typeId) && !byType.has(e.typeId)) byType.set(e.typeId, e);
  }
  if (byType.size === 0) return table;
  return { [band]: [...byType.values()].sort((a, b) => a.typeId - b.typeId) };
}

function rollCarry(permille, entityId, seedAt, cycle) {
  return deterministicUnit(entityId, seedAt, cycle, "wreckOreRoll") * PERMILLE < permille;
}

function newBargeOre(cycle, typeId, carry) {
  return { cycle, typeId, carry: carry === true, rateMs: 0, milli: 0, minedMs: 0, lastAt: null, sentM3: 0, off: false,
    pendingClear: false, clearTypeId: null };
}

function syncGrant(ore, W, budgetLeft) {
  const want = Math.min(Math.floor(ore.milli / MILLI), W.maxM3);
  const step = want - ore.sentM3;
  if (step <= 0 || (step < W.syncStepM3 && want < W.maxM3)) return { grant: 0, want, cut: false };
  const left = Number.isFinite(budgetLeft) && budgetLeft > 0 ? Math.floor(budgetLeft) : 0;
  const grant = Math.min(step, left);
  return { grant, want, cut: grant < step };
}

module.exports = { bargeShares, pickOreType, systemOreTable, rollCarry, newBargeOre, syncGrant };
