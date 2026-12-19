"use strict";

const MAX_TRACKED_CHARACTERS = 4096;

function positiveInt(value) {
  const n = typeof value === "bigint" ? Number(value) : value;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function characterOf(session) {
  return positiveInt(session && (session.characterID || session.charid));
}

function createRateLimit(intervalMs) {
  const last = new Map();
  return function admit(characterID, at) {
    if (!(intervalMs > 0)) return { ok: true };
    const previous = last.get(characterID);
    if (previous !== undefined && at - previous < intervalMs) {
      return { ok: false, retryMs: intervalMs - (at - previous) };
    }
    last.delete(characterID);
    last.set(characterID, at);
    if (last.size > MAX_TRACKED_CHARACTERS) last.delete(last.keys().next().value);
    return { ok: true };
  };
}

module.exports = { MAX_TRACKED_CHARACTERS, characterOf, createRateLimit };
