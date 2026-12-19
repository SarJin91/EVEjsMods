"use strict";

const { STATION_FREE } = require("../market/policy");

const MEDICAL_CLONE_NOTICE = "Outlands: a medical clone can only be set in a player structure or at a pirate faction "
  + "station.";
const CLONE_BAY_NOTICE = "Outlands: a medical clone in a structure needs an online clone bay.";
const REASON_EMPIRE_STATION = "EMPIRE_STATION";
const REASON_NO_CLONE_BAY = "NO_CLONE_BAY";
const NOTICE_BY_REASON = Object.freeze({ [REASON_EMPIRE_STATION]: MEDICAL_CLONE_NOTICE,
  [REASON_NO_CLONE_BAY]: CLONE_BAY_NOTICE });
const INVALID_CANDIDATE = 5;

function messageOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function say(logger, level, message) {
  try {
    if (logger && typeof logger[level] === "function") logger[level](message);
  } catch (_ignored) {
  }
}

function characterOf(session) {
  return Number(session && (session.characterID || session.charid)) || 0;
}

function createClonePolicy(stationKind, structures) {
  const reasonOf = (stationID) => {
    if (structures) {
      const record = structures.lookup(stationID);
      if (record) return structures.cloneBayOnline(record) ? null : REASON_NO_CLONE_BAY;
    }
    return stationKind(stationID) === STATION_FREE ? null : REASON_EMPIRE_STATION;
  };
  return Object.freeze({ allows: (stationID) => reasonOf(stationID) === null, reasonOf });
}

function makeSetHomeGuard(original, deps) {
  const { policy, refuse, logger } = deps;
  return function outlandsMedicalCloneGuard(args, session) {
    let stationID;
    let reason;
    try {
      stationID = Number(args && args[0]) || 0;
      reason = stationID > 0 ? policy.reasonOf(stationID) : null;
    } catch (err) {
      say(logger, "logError", `medical clone: check failed, change passed to EveJS - ${messageOf(err)}`);
      return original.apply(this, arguments);
    }
    if (reason === null) return original.apply(this, arguments);
    say(logger, "debug", `medical clone: refused station=${stationID} char=${characterOf(session)} reason=${reason}`);
    return refuse(NOTICE_BY_REASON[reason] || MEDICAL_CLONE_NOTICE);
  };
}

function stateEntriesOf(candidate) {
  if (!candidate || candidate.type !== "objectex2" || !Array.isArray(candidate.header)) return null;
  const state = candidate.header[1];
  if (!state || state.type !== "dict" || !Array.isArray(state.entries)) return null;
  return state.entries;
}

function entryIndex(entries, key) {
  return entries.findIndex((entry) => Array.isArray(entry) && entry[0] === key);
}

function markCandidate(candidate, policy) {
  const entries = stateEntriesOf(candidate);
  if (!entries) return candidate;
  const idAt = entryIndex(entries, "id");
  const errorsAt = entryIndex(entries, "errors");
  if (idAt < 0 || errorsAt < 0) return candidate;
  const stationID = Number(entries[idAt][1]) || 0;
  const errors = entries[errorsAt][1];
  if (!errors || errors.type !== "list" || !Array.isArray(errors.items)) return candidate;
  if (stationID <= 0 || policy.allows(stationID) || errors.items.includes(INVALID_CANDIDATE)) return candidate;
  const nextEntries = entries.slice();
  nextEntries[errorsAt] = ["errors", { ...errors, items: [...errors.items, INVALID_CANDIDATE] }];
  const nextHeader = candidate.header.slice();
  nextHeader[1] = { ...candidate.header[1], entries: nextEntries };
  return { ...candidate, header: nextHeader };
}

function markCandidates(payload, policy) {
  if (!Array.isArray(payload)) return payload;
  const marked = payload.map((candidate) => markCandidate(candidate, policy));
  return marked.every((candidate, index) => candidate === payload[index]) ? payload : marked;
}

function makeCandidatesFilter(original, deps) {
  const { policy, logger } = deps;
  return function outlandsMedicalCloneCandidates() {
    const payload = original.apply(this, arguments);
    try {
      return markCandidates(payload, policy);
    } catch (err) {
      say(logger, "logError", `medical clone: candidates passed unchanged - ${messageOf(err)}`);
      return payload;
    }
  };
}

module.exports = { MEDICAL_CLONE_NOTICE, CLONE_BAY_NOTICE, INVALID_CANDIDATE, createClonePolicy, makeSetHomeGuard, markCandidates,
  makeCandidatesFilter };
