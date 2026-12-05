"use strict";

const { normalizeRow, rowKey, mergeInto } = require("./ledgerRepository");

function createLedgerBuffer({ maxRows } = {}) {
  if (!Number.isSafeInteger(maxRows) || maxRows < 1) throw new TypeError("createLedgerBuffer: maxRows");
  let rows = new Map();
  let dropped = 0;

  function add(row) {
    const key = rowKey(row);
    const seen = rows.get(key);
    if (seen) {
      mergeInto(seen, row);
      return true;
    }
    if (rows.size >= maxRows) {
      dropped += 1;
      return false;
    }
    rows.set(key, { ...row });
    return true;
  }

  function note(row) {
    const n = normalizeRow(row);
    if (!n.ok) return false;
    return add(n.row);
  }

  function drain() {
    const out = [...rows.values()];
    rows = new Map();
    return out;
  }

  function putBack(list) {
    if (!Array.isArray(list)) return;
    for (const row of list) note(row);
  }

  return Object.freeze({ note, drain, putBack, size: () => rows.size, dropped: () => dropped });
}

module.exports = { createLedgerBuffer };
