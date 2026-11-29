"use strict";

const { OWNER_PREFIXES } = require("./schema");

const CHAR_MARK = ":char:";

function positiveId(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function allianceKeyOf(row) {
  return `${OWNER_PREFIXES[row.owner_kind]}:${row.owner_id}:alliance`;
}

const textOrNull = (v) => (typeof v === "string" && v !== "" ? v : null);

function buildImportRows(linkedRows, characterNameOf) {
  const nameOf = typeof characterNameOf === "function" ? characterNameOf : () => null;
  const rows = (Array.isArray(linkedRows) ? linkedRows : []).filter((row) => row
    && Object.prototype.hasOwnProperty.call(OWNER_PREFIXES, row.owner_kind) && positiveId(row.evejs_id) > 0
    && typeof row.identity_key === "string" && row.identity_key !== "");
  const allianceKeys = new Set(rows.filter((row) => row.kind === "alliance").map((row) => row.identity_key));
  const alliances = [];
  const corporations = [];
  const characters = [];
  for (const row of rows) {
    const base = { identityKey: row.identity_key, ownerKind: row.owner_kind, ownerId: positiveId(row.owner_id),
      name: textOrNull(row.name), ticker: textOrNull(row.ticker), evejsId: positiveId(row.evejs_id) };
    const allianceKey = allianceKeyOf(row);
    const withAlliance = allianceKeys.has(allianceKey) ? { allianceKey } : {};
    if (row.kind === "alliance") {
      alliances.push(Object.freeze(base));
    } else if (row.kind === "corporation") {
      corporations.push(Object.freeze({ ...base, ...withAlliance }));
    } else if (row.kind === "character") {
      const at = row.identity_key.lastIndexOf(CHAR_MARK);
      const corpKey = at > 0 ? { corpKey: row.identity_key.slice(0, at) } : {};
      const name = textOrNull(nameOf(base.evejsId)) || base.name;
      characters.push(Object.freeze({ ...base, name, ...corpKey, ...withAlliance }));
    }
  }
  return { alliances: Object.freeze(alliances), corporations: Object.freeze(corporations),
    characters: Object.freeze(characters) };
}

module.exports = { buildImportRows };
