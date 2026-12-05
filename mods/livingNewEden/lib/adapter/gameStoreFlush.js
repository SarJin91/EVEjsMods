"use strict";

const { afterValue } = require("./maybeAsync");

// flushTableDurable falls back to flushTableSync inside the vendor when the persistence worker is off.
function flushTable(store, table) {
  return typeof store.flushTableDurable === "function" ? store.flushTableDurable(table) : store.flushTableSync(table);
}

function flushTableThen(store, table, onResult, onError) {
  let raw;
  try {
    raw = flushTable(store, table);
  } catch (err) {
    return onError(err);
  }
  return afterValue(raw, onResult, onError);
}

const SAVE_CALL_REFUSED = "GAMESTORE_SAVE_CALL_REFUSED";

// In the world, wallet and scheduler processes the store refuses sync saves and writes every change in its group save.
function isSaveCallRefused(err) {
  return Boolean(err) && typeof err === "object" && err.code === SAVE_CALL_REFUSED;
}

module.exports = { flushTable, flushTableThen, isSaveCallRefused, SAVE_CALL_REFUSED };
