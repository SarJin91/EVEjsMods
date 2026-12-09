"use strict";

const { FACTION_KINDS } = require("./schema");

const isPositiveId = (v) => Number.isSafeInteger(v) && v > 0;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const shipCountOf = (fleet) => (fleet && Number.isSafeInteger(fleet.shipCount) ? fleet.shipCount : 0);

function parseSortieKinds(text) {
  if (typeof text !== "string") return null;
  const parts = text.split(",").map((p) => p.trim());
  if (parts.some((p) => !FACTION_KINDS.includes(p)) || new Set(parts).size !== parts.length) return null;
  return Object.freeze(parts);
}

function orderSortieCandidates(candidates) {
  const list = Array.isArray(candidates) ? candidates.filter((c) => c && c.fleet
    && typeof c.fleet.fleetId === "string" && isCount(c.jumps)) : [];
  return list.sort((a, b) => a.jumps - b.jumps
    || (a.fleet.fleetId < b.fleet.fleetId ? -1 : a.fleet.fleetId > b.fleet.fleetId ? 1 : 0));
}

function planSortie(input) {
  const i = input || {};
  const maxShips = isCount(i.maxShips) ? i.maxShips : 0;
  const scaleCap = Number.isSafeInteger(i.scaleCap) && i.scaleCap > 0 ? i.scaleCap : maxShips;
  const keep = isCount(i.keepShipsMin) ? i.keepShipsMin : 0;
  const musterMs = isCount(i.musterMs) ? i.musterMs : 0;
  const jumpMs = isCount(i.jumpMs) ? i.jumpMs : 0;
  const now = isCount(i.now) ? i.now : 0;
  let tooSmall = false;
  for (const c of orderSortieCandidates(i.candidates)) {
    if (c.fleet.factionId !== i.controllerFactionId || !isPositiveId(c.fleet.currentSystemId)) continue;
    const maxMembers = Math.min(maxShips, scaleCap, shipCountOf(c.fleet) - keep);
    if (maxMembers < 1) {
      tooSmall = true;
      continue;
    }
    return { ok: true, fleetId: c.fleet.fleetId, maxMembers, originSystemId: c.fleet.currentSystemId,
      arriveAt: now + musterMs + (c.jumps * jumpMs), jumps: c.jumps };
  }
  return { ok: false, reason: tooSmall ? "TOO_SMALL" : "NO_SOURCE" };
}

function retargetOnArrival(input) {
  const i = input || {};
  const plan = i.plan || {};
  const now = isCount(i.now) ? i.now : 0;
  if (!isCount(plan.arriveAt) || now < plan.arriveAt) return { action: "wait" };
  const graceMs = isCount(i.graceMs) ? i.graceMs : 0;
  const held = (reason) => (now < plan.arriveAt + graceMs ? { action: "wait" } : { action: "expire", reason });
  const sys = i.playerSystemId;
  if (!isPositiveId(sys)) return held("NOT_IN_SPACE");
  const classes = Array.isArray(i.secClasses) ? i.secClasses : [];
  if (!classes.includes(i.playerSecClass)) return held("SEC_CLASS");
  if (sys === plan.systemId) return { action: "spawn", systemId: sys };
  if (!isCount(i.jumpsFromTarget) || i.jumpsFromTarget > i.retargetMaxJumps) return held("OUT_OF_RANGE");
  if (!isCount(i.jumpsFromOrigin) || i.jumpsFromOrigin > i.maxJumps) return held("OUT_OF_RANGE");
  return { action: "spawn", systemId: sys };
}

module.exports = { planSortie, retargetOnArrival, parseSortieKinds, orderSortieCandidates };
