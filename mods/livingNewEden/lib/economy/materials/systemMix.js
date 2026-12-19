"use strict";

const PERMILLE = 1000;

const isObject = (v) => v !== null && typeof v === "object";
const isId = (v) => Number.isSafeInteger(v) && v > 0;

function bandShares(band) {
  const shares = new Map();
  for (const ore of Array.isArray(band.ores) ? band.ores : []) {
    if (ore && isId(ore.typeId) && Number.isSafeInteger(ore.sharePermille) && ore.sharePermille >= 0) {
      shares.set(ore.typeId, ore.sharePermille);
    }
  }
  return shares;
}

function systemMixOf(view, secClass, opts) {
  const o = isObject(opts) ? opts : {};
  const band = isObject(o.oreBands) ? o.oreBands[secClass] : null;
  const unlisted = o.unlistedSharePermille;
  if (!isObject(o.oreYield) || !isObject(band)
    || !Number.isSafeInteger(unlisted) || unlisted < 0 || unlisted > PERMILLE) {
    return { ok: false, reason: "INVALID_INPUT" };
  }
  if (!isObject(view) || view.pending === true || view.unknown === true || !Array.isArray(view.ores)) {
    return { ok: false, reason: "NO_VIEW" };
  }
  const includeAnomalies = o.includeAnomalies === true;
  const shares = bandShares(band);
  const picked = [];
  const seen = new Set();
  for (const ore of view.ores) {
    if (!ore || ore.distance !== 0 || !isId(ore.baseTypeId) || seen.has(ore.baseTypeId)) continue;
    if (ore.source === "anomaly" && !includeAnomalies) continue;
    const row = o.oreYield[String(ore.baseTypeId)];
    if (!isObject(row) || !isObject(row.mineralsPerMillionM3)) continue;
    const weight = shares.has(ore.baseTypeId) ? shares.get(ore.baseTypeId) : unlisted;
    if (weight <= 0) continue;
    seen.add(ore.baseTypeId);
    picked.push({ baseTypeId: ore.baseTypeId, weight: BigInt(weight), minerals: row.mineralsPerMillionM3 });
  }
  if (picked.length === 0) return { ok: false, reason: "NO_ORES" };
  picked.sort((a, b) => a.baseTypeId - b.baseTypeId);
  let total = 0n;
  const sums = new Map();
  for (const p of picked) {
    total += p.weight;
    for (const [key, value] of Object.entries(p.minerals)) {
      if (!Number.isSafeInteger(value) || value < 0) continue;
      sums.set(key, (sums.get(key) || 0n) + p.weight * BigInt(value));
    }
  }
  const mineralsPerMillionM3 = {};
  for (const key of [...sums.keys()].sort()) mineralsPerMillionM3[key] = Number(sums.get(key) / total);
  return { ok: true, source: "SYSTEM", mineralsPerMillionM3, ores: picked.map((p) => p.baseTypeId) };
}

module.exports = { systemMixOf };
