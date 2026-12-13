"use strict";

const { ROLES } = require("../roles/data/fits");
const { emptyState } = require("./planner");

const isPositiveInt = (value) => Number.isSafeInteger(value) && value > 0;

function readMembers(members) {
  if (!Array.isArray(members) || members.length === 0) return null;
  const out = new Map();
  for (const member of members) {
    if (!member || !isPositiveInt(member.entityId) || !ROLES.includes(member.role)) return null;
    if (member.fitId !== undefined && member.fitId !== null && typeof member.fitId !== "string") return null;
    if (member.hold !== undefined && typeof member.hold !== "boolean") return null;
    if (out.has(member.entityId)) return null;
    out.set(member.entityId, Object.freeze({ role: member.role, fitId: member.fitId || null, hold: member.hold === true }));
  }
  return out;
}

function readEnemyIds(enemyIds) {
  if (enemyIds === undefined) return new Set();
  if (!Array.isArray(enemyIds) || !enemyIds.every(isPositiveInt)) return null;
  return new Set(enemyIds);
}

function keepFor(map, ids) {
  const out = new Map();
  for (const [entityId, targetId] of map) if (ids.has(entityId)) out.set(entityId, targetId);
  return out;
}

/**
 * In-memory fleet registry. State lives only for the server process.
 * @param {{enabled:boolean, limits:{maxFleets:number, maxMembersPerFleet:number}}} options
 */
function createRegistry(options) {
  const enabled = options.enabled !== false;
  const limits = options.limits;
  const fleets = new Map();
  const owner = new Map();
  const counters = { fleetsRegistered: 0, fleetsReleased: 0, registerRefused: {} };
  let seq = 0;

  const refuse = (reason) => {
    counters.registerRefused[reason] = (counters.registerRefused[reason] || 0) + 1;
    return { ok: false, reason };
  };

  const takenByOther = (key, members) => {
    for (const entityId of members.keys()) {
      const other = owner.get(entityId);
      if (other !== undefined && other !== key) return true;
    }
    return false;
  };

  const replaceMembers = (fleet, members, enemyIds) => {
    for (const entityId of fleet.members.keys()) owner.delete(entityId);
    fleet.members = members;
    fleet.enemyIds = enemyIds;
    for (const entityId of members.keys()) owner.set(entityId, fleet.key);
    const ids = new Set(members.keys());
    const state = fleet.state;
    fleet.state = {
      primaryId: enemyIds.has(state.primaryId) ? state.primaryId : 0,
      anchorId: ids.has(state.anchorId) ? state.anchorId : 0,
      tackleHold: keepFor(state.tackleHold, ids),
      logiTarget: keepFor(state.logiTarget, ids),
      attack: keepFor(state.attack, ids),
      follow: keepFor(state.follow, ids),
    };
  };

  function register(spec) {
    if (!enabled) return refuse("DISABLED");
    if (!spec || typeof spec !== "object") return refuse("BAD_INPUT");
    const { key, client, systemId } = spec;
    if (typeof key !== "string" || key === "" || typeof client !== "string" || client === "" || !isPositiveInt(systemId)) {
      return refuse("BAD_INPUT");
    }
    if (Array.isArray(spec.members) && spec.members.length > limits.maxMembersPerFleet) return refuse("LIMIT_MEMBERS");
    const members = readMembers(spec.members);
    const enemyIds = readEnemyIds(spec.enemyIds);
    if (!members || !enemyIds || takenByOther(key, members)) return refuse("BAD_INPUT");
    const existing = fleets.get(key);
    if (existing) {
      existing.client = client;
      existing.systemId = systemId;
      replaceMembers(existing, members, enemyIds);
      return { ok: true, key, alreadyRegistered: true };
    }
    if (fleets.size >= limits.maxFleets) return refuse("LIMIT_FLEETS");
    seq += 1;
    const fleet = { key, client, systemId, members: new Map(), enemyIds: new Set(), state: emptyState(), seq };
    fleets.set(key, fleet);
    replaceMembers(fleet, members, enemyIds);
    counters.fleetsRegistered += 1;
    return { ok: true, key, alreadyRegistered: false };
  }

  function update(key, patch) {
    const fleet = fleets.get(key);
    if (!fleet) return { ok: false, reason: "NOT_FOUND" };
    if (!patch || typeof patch !== "object") return { ok: false, reason: "BAD_INPUT" };
    if (Array.isArray(patch.members) && patch.members.length > limits.maxMembersPerFleet) {
      return { ok: false, reason: "LIMIT_MEMBERS" };
    }
    const members = patch.members === undefined ? fleet.members : readMembers(patch.members);
    const enemyIds = patch.enemyIds === undefined ? fleet.enemyIds : readEnemyIds(patch.enemyIds);
    if (!members || !enemyIds || takenByOther(key, members)) return { ok: false, reason: "BAD_INPUT" };
    replaceMembers(fleet, members, enemyIds);
    return { ok: true };
  }

  function release(key) {
    const fleet = fleets.get(key);
    if (!fleet) return { ok: true, released: false };
    for (const entityId of fleet.members.keys()) owner.delete(entityId);
    fleets.delete(key);
    counters.fleetsReleased += 1;
    return { ok: true, released: true };
  }

  function list() {
    return Object.freeze([...fleets.values()].sort((a, b) => a.seq - b.seq).map((fleet) => Object.freeze({
      key: fleet.key,
      client: fleet.client,
      systemId: fleet.systemId,
      seq: fleet.seq,
      members: Object.freeze([...fleet.members.entries()].map(([entityId, member]) => Object.freeze({ entityId, ...member }))),
      enemyIds: Object.freeze([...fleet.enemyIds].sort((a, b) => a - b)),
    })));
  }

  function stateOf(key) {
    const fleet = fleets.get(key);
    return fleet ? fleet.state : null;
  }

  function saveState(key, state) {
    const fleet = fleets.get(key);
    if (!fleet || !state || typeof state !== "object") return false;
    fleet.state = state;
    return true;
  }

  function roleOf(entityId) {
    const key = owner.get(entityId);
    if (key === undefined) return { ok: false, reason: "NOT_MANAGED" };
    return { ok: true, key, role: fleets.get(key).members.get(entityId).role };
  }

  function stats() {
    return Object.freeze({
      fleets: fleets.size,
      fleetsRegistered: counters.fleetsRegistered,
      fleetsReleased: counters.fleetsReleased,
      registerRefused: Object.freeze({ ...counters.registerRefused }),
    });
  }

  return Object.freeze({ register, update, release, list, stateOf, saveState, roleOf, stats });
}

module.exports = { createRegistry };
