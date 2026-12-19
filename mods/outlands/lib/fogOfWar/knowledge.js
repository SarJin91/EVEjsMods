"use strict";

const SYSTEM_COLUMN = 1;

function positiveInt(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function createKnowledge(deps) {
  const readVisitRows = deps && typeof deps.readVisitRows === "function" ? deps.readVisitRows : null;

  function knownSystems(characterID, currentSystemID) {
    const character = positiveInt(characterID);
    if (character === 0) return { ok: false, reason: "NO_CHARACTER" };
    if (readVisitRows === null) return { ok: false, reason: "READ_FAILED" };
    let rows;
    try {
      rows = readVisitRows(character);
    } catch (_err) {
      return { ok: false, reason: "READ_FAILED" };
    }
    if (!Array.isArray(rows)) return { ok: false, reason: "BAD_ROWS" };
    const known = new Set();
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      const system = positiveInt(row[SYSTEM_COLUMN]);
      if (system > 0) known.add(system);
    }
    const current = positiveInt(currentSystemID);
    if (current > 0) known.add(current);
    return { ok: true, known };
  }

  return Object.freeze({ knownSystems });
}

module.exports = { createKnowledge, positiveInt };
