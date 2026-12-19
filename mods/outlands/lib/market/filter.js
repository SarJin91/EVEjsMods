"use strict";

const { STATION_FREE, STATION_RESTRICTED } = require("./policy");

function keepRows(rows, blocked) {
  if (!Array.isArray(rows) || rows.length === 0) return { rows, removed: 0 };
  const kept = rows.filter((row) => !blocked(row));
  const removed = rows.length - kept.length;
  return { rows: removed === 0 ? rows : kept, removed };
}

function filterBook(book, policy) {
  if (!book || typeof book !== "object") return { result: book, removed: 0 };
  const blocked = (row) => policy.isRowBlocked(row);
  const sells = keepRows(book.sells, blocked);
  const buys = keepRows(book.buys, blocked);
  const removed = sells.removed + buys.removed;
  if (removed === 0) return { result: book, removed: 0 };
  const copy = { ...book };
  if (sells.removed > 0) copy.sells = sells.rows;
  if (buys.removed > 0) copy.buys = buys.rows;
  return { result: copy, removed };
}

function scopeIsRestricted(policy, scope, scopeId) {
  if (scope === "station") return policy.stationKind(scopeId) === STATION_RESTRICTED;
  if (scope === "system") return !policy.systemHasFree(scopeId);
  if (scope === "region") return !policy.regionHasFree(scopeId);
  return false;
}

function bestAskIsFree(policy, row) {
  const stationID = Number(row.best_ask_station_id);
  return Number.isSafeInteger(stationID) && stationID > 0 && policy.stationKind(stationID) === STATION_FREE;
}

function filterSummary(rows, policy, scope, scopeId) {
  if (!Array.isArray(rows) || rows.length === 0 || !scopeIsRestricted(policy, scope, scopeId)) {
    return { result: rows, removed: 0 };
  }
  const blocked = (row) => Boolean(row && typeof row === "object" && !policy.isTypeAllowed(row.type_id)
    && (scope === "station" || !bestAskIsFree(policy, row)));
  const kept = keepRows(rows, blocked);
  return { result: kept.rows, removed: kept.removed };
}

module.exports = { filterBook, filterSummary };
