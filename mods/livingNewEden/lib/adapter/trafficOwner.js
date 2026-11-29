"use strict";

const MAX_DETAIL = 120;

const OWNER_PATHS = Object.freeze({
  character: "services/character/characterState",
  corporation: "services/corporation/corporationState",
});
const OWNER_FUNCTIONS = Object.freeze({
  character: Object.freeze(["peekCharacterRecord"]),
  corporation: Object.freeze(["getCorporationRecord"]),
});

function messageOf(err) {
  return String((err && err.message) || err).slice(0, MAX_DETAIL);
}

function isPositiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function usableModule(mod, key) {
  return Boolean(mod) && OWNER_FUNCTIONS[key].every((name) => typeof mod[name] === "function");
}

function isCharacterFrom(characterState, ownerId) {
  if (!isPositiveInt(ownerId)) return { ok: false, reason: "INVALID_INPUT" };
  if (!usableModule(characterState, "character")) return { ok: false, reason: "SEAM_UNAVAILABLE" };
  try {
    const record = characterState.peekCharacterRecord(ownerId);
    return { ok: true, character: Boolean(record) && typeof record === "object" };
  } catch (err) {
    return { ok: false, reason: "READ_FAILED", detail: messageOf(err) };
  }
}

function ownerVerdictFrom(characterState, corporationState, ownerId) {
  const who = isCharacterFrom(characterState, ownerId);
  if (!who.ok) return who;
  if (who.character) return { ok: true, usable: false, reason: "OWNER_IS_CHARACTER" };
  if (!usableModule(corporationState, "corporation")) return { ok: false, reason: "SEAM_UNAVAILABLE" };
  try {
    const record = corporationState.getCorporationRecord(ownerId);
    return record && typeof record === "object" ? { ok: true, usable: true, reason: "OK" }
      : { ok: true, usable: false, reason: "NO_CORPORATION" };
  } catch (err) {
    return { ok: false, reason: "READ_FAILED", detail: messageOf(err) };
  }
}

module.exports = { OWNER_PATHS, OWNER_FUNCTIONS, isCharacterFrom, ownerVerdictFrom };
