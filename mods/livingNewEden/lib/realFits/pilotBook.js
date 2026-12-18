"use strict";

const { deriveSeed } = require("../util/rng");

const SEED_STREAM = "realFitsPilotBook";
const POOL_OWNER_KIND = "faction";
const STATES = Object.freeze({ RESERVED: "RESERVED", BOUND: "BOUND" });
const RELEASE_REASONS = Object.freeze(["KILLED", "GONE", "SPAWN_FAILED", "EXPIRED"]);
const COUNTER_NAMES = Object.freeze(["reserved", "bound", "released", "expired", "noneFree", "noPool", "conflict",
  "sweepUnavailable", "fittedLimit"]);
const REFUSAL_COUNTERS = Object.freeze({ NO_POOL: "noPool", NONE_FREE: "noneFree", LIMIT: "noneFree",
  CONFLICT: "conflict" });
const NAME_MIN = 3;
const NAME_MAX = 37;
const EMPTY = Object.freeze([]);

const isObj = (v) => v !== null && typeof v === "object";
const positiveId = (v) => (Number.isSafeInteger(v) && v > 0 ? v : null);

function safely(fn) {
  try {
    return fn();
  } catch (_err) {
    return null;
  }
}

function cleanName(raw) {
  if (typeof raw !== "string") return null;
  const name = raw.trim();
  return name.length >= NAME_MIN && name.length <= NAME_MAX && !/[<>]/.test(name) ? name : null;
}

/**
 * Leases of faction characters to fitted NPC ships. The whole state lives in memory.
 *
 * @param {{candidates:()=>{ok:boolean, version:number, candidates:object[]}, describe:(characterId:number)=>object|null,
 *   shownIn:(characterId:number)=>number|null, clock:{now():number}, telemetry?:{count:Function, gauge:Function},
 *   limits:{enabled:boolean, maxLeases:number, maxProbe:number, cooldownMs:number, reserveTtlMs:number}}} deps
 */
function createPilotBook(deps) {
  const { candidates, describe, shownIn, limits, clock } = deps;
  const telemetry = isObj(deps.telemetry) ? deps.telemetry : null;
  const counters = Object.fromEntries(COUNTER_NAMES.map((name) => [name, 0]));
  const byLease = new Map();
  const byCharacter = new Map();
  const byEntity = new Map();
  const fitted = new Map();
  const cooldownUntil = new Map();
  const identities = new Map();
  const standIns = new Map();
  let known = new Map();
  let pools = new Map();
  let poolVersion = null;
  let lastLeaseId = 0;
  let sweepCursor = 0;
  let fittedCursor = 0;
  let degraded = false;
  let cleanSinceRefusal = 0;

  function bump(name) {
    counters[name] += 1;
    if (telemetry !== null) safely(() => telemetry.count(`realFits.pilots.${name}`, 1));
  }

  function publishLeases() {
    if (telemetry !== null) safely(() => telemetry.gauge("realFits.pilots.leases", byLease.size));
  }

  function refuse(reason) {
    if (Object.prototype.hasOwnProperty.call(REFUSAL_COUNTERS, reason)) bump(REFUSAL_COUNTERS[reason]);
    return { ok: false, reason };
  }

  function refreshPool() {
    const read = safely(candidates);
    if (!isObj(read) || read.ok !== true || !Array.isArray(read.candidates) || read.version === poolVersion) return;
    const nextKnown = new Map();
    const nextPools = new Map();
    for (const c of read.candidates) {
      if (!isObj(c) || positiveId(c.characterId) === null) continue;
      nextKnown.set(c.characterId, c);
      if (c.ownerKind !== POOL_OWNER_KIND || positiveId(c.ownerId) === null) continue;
      if (!nextPools.has(c.ownerId)) nextPools.set(c.ownerId, []);
      nextPools.get(c.ownerId).push(c);
    }
    for (const pool of nextPools.values()) pool.sort((a, b) => a.characterId - b.characterId);
    known = nextKnown;
    pools = nextPools;
    identities.clear();
    standIns.clear();
    poolVersion = read.version;
  }

  function identityOf(characterId, candidate) {
    if (identities.has(characterId)) return identities.get(characterId);
    const c = isObj(candidate) ? candidate : {};
    let name = cleanName(c.name);
    let corporationId = positiveId(c.corporationId);
    let allianceId = positiveId(c.allianceId);
    let read = null;
    if (name === null || corporationId === null) {
      const d = safely(() => describe(characterId));
      if (isObj(d)) {
        read = d;
        name = name === null ? cleanName(d.name) : name;
        corporationId = corporationId === null ? positiveId(d.corporationId) : corporationId;
        allianceId = allianceId === null ? positiveId(d.allianceId) : allianceId;
      }
    }
    const identity = name !== null && corporationId !== null
      ? Object.freeze({ name, corporationId, allianceId }) : null;
    if (identity !== null || read !== null) identities.set(characterId, identity);
    return identity;
  }

  function isAvailable(characterId, systemId, at) {
    if (byCharacter.has(characterId) || cooldownUntil.get(characterId) > at) return false;
    const shown = safely(() => shownIn(characterId));
    return positiveId(shown) === null || shown === systemId;
  }

  function open(characterId, identity, factionId, systemId, at) {
    lastLeaseId += 1;
    const lease = Object.freeze({ leaseId: lastLeaseId, characterId, factionId, corporationId: identity.corporationId,
      allianceId: identity.allianceId, name: identity.name, state: STATES.RESERVED, entityId: null, systemId, atMs: at });
    byLease.set(lease.leaseId, lease);
    byCharacter.set(characterId, lease.leaseId);
    bump("reserved");
    publishLeases();
    return { ok: true, lease };
  }

  function reserve(q) {
    if (limits.enabled !== true) return refuse("DISABLED");
    if (!isObj(q) || positiveId(q.factionId) === null || positiveId(q.systemId) === null) {
      return refuse("INVALID_INPUT");
    }
    if (byLease.size >= limits.maxLeases) return refuse("LIMIT");
    const at = clock.now();
    const wanted = positiveId(q.characterId);
    if (wanted !== null) {
      const identity = isAvailable(wanted, q.systemId, at) ? identityOf(wanted, known.get(wanted)) : null;
      return identity === null ? refuse("CONFLICT") : open(wanted, identity, q.factionId, q.systemId, at);
    }
    const pool = pools.get(q.factionId) || EMPTY;
    if (pool.length === 0) return refuse("NO_POOL");
    const start = deriveSeed(Number.isInteger(q.worldSeed) ? q.worldSeed : 0, SEED_STREAM, String(q.seedKey))
      % pool.length;
    const probes = Math.min(limits.maxProbe, pool.length);
    for (let i = 0; i < probes; i += 1) {
      const c = pool[(start + i) % pool.length];
      if (!isAvailable(c.characterId, q.systemId, at)) continue;
      const identity = identityOf(c.characterId, c);
      if (identity !== null) return open(c.characterId, identity, q.factionId, q.systemId, at);
    }
    return refuse("NONE_FREE");
  }

  function standIn(factionId) {
    if (limits.enabled !== true || positiveId(factionId) === null) return null;
    if (standIns.has(factionId)) return standIns.get(factionId);
    const pool = pools.get(factionId) || EMPTY;
    const probes = Math.min(limits.maxProbe, pool.length);
    for (let i = 0; i < probes; i += 1) {
      const identity = identityOf(pool[i].characterId, pool[i]);
      if (identity === null) continue;
      const pick = Object.freeze({ characterId: pool[i].characterId, corporationId: identity.corporationId,
        allianceId: identity.allianceId });
      standIns.set(factionId, pick);
      return pick;
    }
    return null;
  }

  function release(leaseId, why) {
    if (!RELEASE_REASONS.includes(why)) return { ok: false, reason: "INVALID_INPUT" };
    const lease = byLease.get(leaseId);
    if (!lease) return { ok: false, reason: "NO_LEASE" };
    byLease.delete(leaseId);
    byCharacter.delete(lease.characterId);
    if (lease.entityId !== null) byEntity.delete(lease.entityId);
    if (why === "KILLED" && limits.cooldownMs > 0) {
      cooldownUntil.set(lease.characterId, clock.now() + limits.cooldownMs);
    }
    bump("released");
    if (why === "EXPIRED") bump("expired");
    publishLeases();
    return { ok: true };
  }

  function bind(leaseId, entityId) {
    const lease = byLease.get(leaseId);
    if (!lease) return { ok: false, reason: "NO_LEASE" };
    if (positiveId(entityId) === null) return { ok: false, reason: "INVALID_INPUT" };
    if (lease.state === STATES.BOUND) {
      return lease.entityId === entityId ? { ok: true } : { ok: false, reason: "ALREADY_BOUND" };
    }
    if (byEntity.has(entityId)) release(byEntity.get(entityId), "GONE");
    byLease.set(leaseId, Object.freeze({ ...lease, state: STATES.BOUND, entityId }));
    byEntity.set(entityId, leaseId);
    bump("bound");
    return { ok: true };
  }

  function markFitted(entityId, systemId) {
    if (limits.enabled !== true) return { ok: false, reason: "DISABLED" };
    if (positiveId(entityId) === null || positiveId(systemId) === null) return { ok: false, reason: "INVALID_INPUT" };
    if (fitted.has(entityId)) {
      fitted.set(entityId, systemId);
      return { ok: true };
    }
    if (!(fitted.size < limits.maxFittedEntities)) {
      bump("fittedLimit");
      return { ok: false, reason: "LIMIT" };
    }
    fitted.set(entityId, systemId);
    return { ok: true };
  }

  function unmarkFitted(entityId) {
    return fitted.delete(positiveId(Number(entityId)));
  }

  function isFitted(entity) {
    if (!isObj(entity)) return false;
    const entityId = positiveId(Number(entity.itemID));
    return entityId !== null && fitted.has(entityId);
  }

  function nextFittedSlice(limit) {
    const slice = [];
    for (const entry of fitted) {
      if (slice.length >= limit) break;
      if (entry[0] > fittedCursor) slice.push(entry);
    }
    for (const entry of fitted) {
      if (slice.length >= limit) break;
      if (entry[0] <= fittedCursor) slice.push(entry);
    }
    fittedCursor = slice.length > 0 ? slice[slice.length - 1][0] : 0;
    return slice;
  }

  function ofEntity(entity) {
    if (!isObj(entity)) return null;
    const entityId = positiveId(Number(entity.itemID));
    const marked = isObj(entity.lneFitPilot) ? byLease.get(entity.lneFitPilot.leaseId) : undefined;
    if (marked && (marked.entityId === null || marked.entityId === entityId)) return marked;
    return entityId !== null && byEntity.has(entityId) ? byLease.get(byEntity.get(entityId)) : null;
  }

  function isFlying(characterId) {
    return byCharacter.has(characterId) ? byLease.get(byCharacter.get(characterId)).systemId : null;
  }

  function boundIn(systemId) {
    const out = [];
    for (const lease of byLease.values()) {
      if (lease.state === STATES.BOUND && lease.systemId === systemId) out.push(lease.characterId);
    }
    return out;
  }

  function nextSlice(limit) {
    const all = [...byLease.values()];
    const after = all.filter((lease) => lease.leaseId > sweepCursor);
    const slice = [...after, ...all.slice(0, all.length - after.length)].slice(0, limit);
    sweepCursor = slice.length > 0 ? slice[slice.length - 1].leaseId : 0;
    return slice;
  }

  function sweep(classify, limit) {
    refreshPool();
    const at = clock.now();
    for (const [characterId, until] of cooldownUntil) if (until <= at) cooldownUntil.delete(characterId);
    const entitiesBySystem = new Map();
    let released = 0;
    const slice = nextSlice(limit);
    for (const lease of slice) {
      if (lease.state === STATES.RESERVED) {
        if (at - lease.atMs >= limits.reserveTtlMs && release(lease.leaseId, "EXPIRED").ok) released += 1;
        continue;
      }
      if (!entitiesBySystem.has(lease.systemId)) entitiesBySystem.set(lease.systemId, []);
      entitiesBySystem.get(lease.systemId).push(lease.entityId);
    }
    for (const [entityId, systemId] of nextFittedSlice(limit)) {
      if (!entitiesBySystem.has(systemId)) entitiesBySystem.set(systemId, []);
      entitiesBySystem.get(systemId).push(entityId);
    }
    let unavailable = 0;
    for (const [systemId, entityIds] of entitiesBySystem) {
      const r = safely(() => classify(systemId, entityIds));
      if (!isObj(r) || r.ok !== true || !Array.isArray(r.gone)) {
        unavailable += 1;
        bump("sweepUnavailable");
        continue;
      }
      for (const entityId of r.gone) {
        if (byEntity.has(entityId) && release(byEntity.get(entityId), "GONE").ok) released += 1;
        fitted.delete(entityId);
      }
    }
    if (unavailable > 0) {
      degraded = true;
      cleanSinceRefusal = 0;
    } else if (degraded) {
      cleanSinceRefusal += slice.length;
      if (cleanSinceRefusal >= byLease.size) degraded = false;
    }
    publishLeases();
    return { released };
  }

  function getStatus() {
    let bound = 0;
    for (const lease of byLease.values()) if (lease.state === STATES.BOUND) bound += 1;
    return { state: degraded ? "degraded" : "ok", leases: byLease.size, bound,
      reserved: byLease.size - bound, fitted: fitted.size, cooling: cooldownUntil.size, poolVersion,
      pools: Object.fromEntries([...pools].map(([factionId, pool]) => [factionId, pool.length])),
      counters: { ...counters } };
  }

  return Object.freeze({ reserve, bind, release, ofEntity, markFitted, unmarkFitted, isFitted, isFlying, boundIn,
    standIn, sweep, getStatus });
}

module.exports = { createPilotBook, COUNTER_NAMES, STATES, RELEASE_REASONS };
