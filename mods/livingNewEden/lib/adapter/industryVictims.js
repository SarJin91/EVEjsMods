"use strict";

const ships = new Map();
let marked = 0;
let forgotten = 0;
let evicted = 0;

const IDENTITY_COUNTERS = Object.freeze(["industryIdentityApplied", "industryIdentityIgnored",
  "industryIdentityFailed"]);
const identity = Object.fromEntries(IDENTITY_COUNTERS.map((name) => [name, 0]));

const isPositiveInt = (v) => Number.isSafeInteger(v) && v > 0;

const toPositiveInt = (v) => {
  const n = Math.trunc(Number(v));
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};

function markIndustryShips(entityIds, o) {
  if (!Array.isArray(entityIds) || !o || typeof o !== "object") return { ok: false, reason: "INVALID_INPUT" };
  const cap = o.cap;
  if (!isPositiveInt(cap) || !entityIds.every(isPositiveInt)) return { ok: false, reason: "INVALID_INPUT" };
  let markedNow = 0;
  let evictedNow = 0;
  for (const id of entityIds) {
    ships.delete(id);
    ships.set(id, true);
    markedNow += 1;
    while (ships.size > cap) {
      const oldest = ships.keys().next().value;
      ships.delete(oldest);
      evictedNow += 1;
    }
  }
  marked += markedNow;
  evicted += evictedNow;
  return { ok: true, marked: markedNow, evicted: evictedNow };
}

function forgetIndustryShips(entityIds) {
  let n = 0;
  if (Array.isArray(entityIds)) {
    for (const raw of entityIds) {
      const id = toPositiveInt(raw);
      if (id && ships.delete(id)) n += 1;
    }
  }
  forgotten += n;
  return { ok: true, forgotten: n };
}

function isIndustryVictim(entity) {
  if (!entity || typeof entity !== "object") return false;
  const id = toPositiveInt(entity.itemID);
  return id > 0 && ships.has(id);
}

function countIdentity(name) {
  if (Object.prototype.hasOwnProperty.call(identity, name)) identity[name] += 1;
}

function industryVictimsStatus() {
  return { size: ships.size, marked, forgotten, evicted, ...identity };
}

function resetIndustryVictimsForTests() {
  ships.clear();
  marked = 0;
  forgotten = 0;
  evicted = 0;
  for (const name of IDENTITY_COUNTERS) identity[name] = 0;
}

module.exports = { markIndustryShips, forgetIndustryShips, isIndustryVictim, countIdentity, industryVictimsStatus,
  resetIndustryVictimsForTests, IDENTITY_COUNTERS };
