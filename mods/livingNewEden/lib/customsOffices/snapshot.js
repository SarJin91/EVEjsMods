"use strict";

const { resolveSystemOwner, OWNER_SOURCE } = require("./policy");

const LOWSEC = "lowsec";

function lowsecIdsOf(graph) {
  if (typeof graph.getSystemsBySecClass === "function") return graph.getSystemsBySecClass(LOWSEC) || [];
  if (graph.systemsBySecClass instanceof Map) return graph.systemsBySecClass.get(LOWSEC) || [];
  return [];
}

function buildSnapshot(input) {
  const { rows, graph, factionById, cfg } = input || {};
  const owners = new Map();
  const counts = { worldRow: 0, ownSpace: 0, skipped: 0 };
  if (!graph || typeof graph.getSystem !== "function") {
    return { ok: true, owners, counts };
  }
  const rowById = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row && Number.isSafeInteger(row.systemId) && row.systemId > 0) rowById.set(row.systemId, row);
  }
  const ids = new Set(rowById.keys());
  if (cfg && cfg.lowsecOwnSpace === true) {
    for (const id of lowsecIdsOf(graph)) ids.add(Number(id));
  }
  for (const systemId of [...ids].sort((a, b) => a - b)) {
    const res = resolveSystemOwner({
      systemId,
      vertex: graph.getSystem(systemId),
      row: rowById.get(systemId) || null,
      factionById,
      cfg,
    });
    if (!res.owner) {
      counts.skipped += 1;
      continue;
    }
    owners.set(systemId, res.owner);
    if (res.owner.source === OWNER_SOURCE.WORLD_ROW) counts.worldRow += 1;
    else counts.ownSpace += 1;
  }
  return { ok: true, owners, counts };
}

module.exports = { buildSnapshot };
