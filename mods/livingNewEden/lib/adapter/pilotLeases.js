"use strict";

const ENTITY_MARK = "lneFitPilot";
const SPAWN_FAILED = "SPAWN_FAILED";

let book = null;

const isObj = (v) => v !== null && typeof v === "object";

function setPilotBook(next) {
  book = isObj(next) && typeof next.bind === "function" && typeof next.release === "function" ? next : null;
}

function leaseIdOf(raw) {
  return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
}

function callBook(leaseId, fn) {
  if (book === null || !Number.isSafeInteger(leaseId) || leaseId <= 0) return;
  try {
    fn(book);
  } catch (_err) {
  }
}

function bindLease(leaseId, entityId, systemId) {
  if (leaseId === 0) {
    if (book === null || typeof book.markFitted !== "function") return;
    try {
      book.markFitted(entityId, systemId);
    } catch (_err) {
    }
    return;
  }
  callBook(leaseId, (b) => b.bind(leaseId, entityId));
}

function releaseLease(leaseId) {
  callBook(leaseId, (b) => b.release(leaseId, SPAWN_FAILED));
}

function releaseFrom(pilots, start = 0) {
  if (!Array.isArray(pilots)) return;
  for (let i = start; i < pilots.length; i += 1) if (isObj(pilots[i])) releaseLease(pilots[i].leaseId);
}

/**
 * @param {number|null} leaseId null = the ship gets no mark, 0 = a fitted ship without a character
 * @param {object} [metadata] entity metadata already set by the caller
 * @returns {object} spawn options to spread
 */
function markOptions(leaseId, metadata) {
  if (leaseIdOf(leaseId) === null) return {};
  return { runtimeEntityMetadata: { ...(isObj(metadata) ? metadata : {}), [ENTITY_MARK]: { leaseId } } };
}

module.exports = { ENTITY_MARK, setPilotBook, leaseIdOf, bindLease, releaseLease, releaseFrom, markOptions };
