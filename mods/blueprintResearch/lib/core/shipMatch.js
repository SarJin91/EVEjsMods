"use strict";

const { NO_HULLS } = require("./hullGraphics");

function keepLowest(index, key, typeId) {
  const known = index.get(key);
  if (known === undefined || typeId < known) index.set(key, typeId);
}

function buildShipMatch(entries, graphicOf, hulls = NO_HULLS) {
  const byGraphic = new Map();
  const byHull = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || entry.isShip !== true) continue;
    const read = graphicOf(entry.productTypeId);
    if (!read || read.ok !== true) return { ok: false, reason: (read && read.reason) || "GRAPHIC_READ_FAILED" };
    if (read.published !== true || !(read.graphicId > 0)) continue;
    keepLowest(byGraphic, read.graphicId, entry.productTypeId);
    const hull = hulls.get(read.graphicId);
    if (hull !== undefined) keepLowest(byHull, hull, entry.productTypeId);
  }
  const shipOf = (graphicId) => byGraphic.get(graphicId) || byHull.get(hulls.get(graphicId)) || 0;
  return Object.freeze({ ok: true, size: byGraphic.size, hullCount: byHull.size, shipOf });
}

module.exports = { buildShipMatch };
