"use strict";

const { positiveInt, isGeneratedBlueprint, entryOf } = require("./catalog");

function idsOf(list) {
  return Array.isArray(list) ? list.map(positiveInt).filter((id) => id > 0) : [];
}

function normalizeStarterIds(configIds, mailbox, { external, maxTypes }) {
  const all = [...idsOf(configIds)];
  if (external === true && mailbox instanceof Map) {
    for (const source of [...mailbox.keys()].map(String).sort()) all.push(...idsOf(mailbox.get(source)));
  }
  const unique = [...new Set(all)];
  const limit = Math.max(0, positiveInt(maxTypes));
  return { ids: unique.slice(0, limit), overflow: unique.slice(limit) };
}

function starterKeyOf(ids) {
  return [...idsOf(ids)].sort((a, b) => a - b).join(",");
}

function indexRows(rows) {
  const byBlueprint = new Map();
  const byProduct = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row) continue;
    const blueprintTypeId = positiveInt(row.blueprintTypeId);
    const productTypeId = positiveInt(row.productTypeId);
    if (blueprintTypeId === 0 || productTypeId === 0) continue;
    if (!byBlueprint.has(blueprintTypeId)) byBlueprint.set(blueprintTypeId, row);
    const list = byProduct.get(productTypeId) || [];
    list.push(row);
    byProduct.set(productTypeId, list);
  }
  return { byBlueprint, byProduct };
}

function productRow(candidates, cfg) {
  if (!candidates || candidates.length === 0) return null;
  return candidates.find((row) => !isGeneratedBlueprint(positiveInt(row.blueprintTypeId), cfg)) || candidates[0];
}

function buildStarterIndex(rows, ids, cfg) {
  const source = indexRows(rows);
  const byProduct = new Map();
  const byBlueprint = new Map();
  const entries = [];
  const missing = [];
  for (const id of idsOf(ids)) {
    const row = source.byBlueprint.get(id) || productRow(source.byProduct.get(id), cfg);
    if (!row) {
      missing.push(id);
      continue;
    }
    const productTypeId = positiveInt(row.productTypeId);
    if (byProduct.has(productTypeId)) continue;
    const entry = entryOf(row, { starter: true });
    byProduct.set(productTypeId, entry);
    byBlueprint.set(entry.blueprintTypeId, entry);
    entries.push(entry);
  }
  return { byProduct, byBlueprint, entries, missing };
}

module.exports = { normalizeStarterIds, starterKeyOf, buildStarterIndex };
