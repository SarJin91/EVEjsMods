"use strict";

const { fmix32 } = require("../../util/rng");

const SLOT_BOOST = "BOOST";
const SLOT_ESCORT = "ESCORT";

const isId = (x) => Number.isSafeInteger(x) && x > 0;

function tieRank(orgId, salt) {
  return fmix32((orgId ^ salt) >>> 0);
}

function beats(orgId, n, winId, winN, salt) {
  if (winId === null || n > winN) return true;
  if (n < winN) return false;
  const a = tieRank(orgId, salt);
  const b = tieRank(winId, salt);
  return a < b || (a === b && orgId < winId);
}

function pickFleetOrg(input) {
  const candidates = input && Array.isArray(input.candidates) ? input.candidates : [];
  const tiers = input && Array.isArray(input.tiers) ? input.tiers : [];
  const minMembers = input && Number.isSafeInteger(input.minMembers) && input.minMembers > 0 ? input.minMembers : 1;
  const salt = input && Number.isSafeInteger(input.salt) ? input.salt >>> 0 : 0;
  const known = candidates.filter((c) => c && c.org && isId(c.org.orgId) && typeof c.org.origin === "string");
  if (known.length === 0) return { ok: false, reason: "NO_CANDIDATES", best: 0 };
  let best = 0;
  let passed = false;
  for (const tier of tiers) {
    const allowed = new Set(Array.isArray(tier) ? tier : []);
    const counts = new Map();
    for (const c of known) if (allowed.has(c.org.origin)) counts.set(c.org.orgId, (counts.get(c.org.orgId) || 0) + 1);
    if (counts.size === 0) continue;
    passed = true;
    let winId = null;
    let winN = 0;
    for (const [orgId, n] of counts) {
      if (beats(orgId, n, winId, winN, salt)) {
        winId = orgId;
        winN = n;
      }
    }
    if (winN > best) best = winN;
    if (winN >= minMembers) {
      const members = known.filter((c) => c.org.orgId === winId);
      return { ok: true, org: members[0].org, members, considered: known.length };
    }
  }
  return passed ? { ok: false, reason: "TOO_FEW", best } : { ok: false, reason: "NO_ORG", best: 0 };
}

function planCrew(input) {
  const members = input && Array.isArray(input.members) ? input.members : [];
  const crew = input && Array.isArray(input.crew) ? input.crew : [];
  const bargesMin = input && Number.isSafeInteger(input.bargesMin) && input.bargesMin > 0 ? input.bargesMin : 0;
  const escortMin = input && Number.isSafeInteger(input.escortMin) && input.escortMin > 0 ? input.escortMin : 0;
  const boosts = [];
  const barges = [];
  const escorts = [];
  members.forEach((m, i) => {
    if (m.slot === SLOT_BOOST) boosts.push(i);
    else if (m.slot === SLOT_ESCORT) escorts.push(i);
    else barges.push(i);
  });
  const need = Math.min(boosts.length, 1) + bargesMin + escortMin;
  if (crew.length < need) return { ok: false, reason: "CREW_SHORT", need, have: crew.length };
  const order = [...boosts.slice(0, 1), ...barges.slice(0, bargesMin), ...escorts.slice(0, escortMin),
    ...barges.slice(bargesMin), ...escorts.slice(escortMin), ...boosts.slice(1)];
  const given = new Map();
  for (let k = 0; k < order.length && k < crew.length; k += 1) given.set(order[k], crew[k]);
  const kept = [];
  members.forEach((m, i) => {
    if (given.has(i)) kept.push({ hull: m.hull, slot: m.slot, crew: given.get(i) });
  });
  return { ok: true, members: kept, trimmed: members.length - kept.length };
}

module.exports = { pickFleetOrg, planCrew };
