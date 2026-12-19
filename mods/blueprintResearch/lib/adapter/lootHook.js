"use strict";

const WRAPPED = Symbol.for("blueprintResearch.loot");
const SYMBOL = "rollNpcLootEntries";

function wrapLoot(exportsObject, onRoll, onError) {
  if (!exportsObject || typeof exportsObject[SYMBOL] !== "function") return { ok: false, reason: "SYMBOL_MISSING" };
  const original = exportsObject[SYMBOL];
  if (original[WRAPPED] === true) return { ok: false, reason: "ALREADY_WRAPPED" };
  const wrapper = function blueprintResearchLootRoll(lootTable, options) {
    const entries = original.apply(this, arguments);
    if (!Array.isArray(entries)) return entries;
    try {
      onRoll(entries, lootTable, options);
    } catch (err) {
      try {
        if (typeof onError === "function") onError(err);
      } catch (_err) {
      }
    }
    return entries;
  };
  for (const symbol of Object.getOwnPropertySymbols(original)) {
    if (symbol !== WRAPPED) wrapper[symbol] = original[symbol];
  }
  wrapper[WRAPPED] = true;
  exportsObject[SYMBOL] = wrapper;
  return { ok: true };
}

module.exports = { WRAPPED, wrapLoot };
