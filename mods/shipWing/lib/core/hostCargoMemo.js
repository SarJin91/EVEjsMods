"use strict";

function createHostCargoMemo(opts = {}) {
  const ttl = Number(opts.ttlMs);
  const ttlMs = Number.isFinite(ttl) && ttl > 0 ? ttl : 0;
  const entries = new Map();
  let reads = 0;
  let hits = 0;

  function fresh(entry, owner, nowMs) {
    if (!entry || entry.owner !== owner) return false;
    if (entry.atMs === nowMs) return true;
    return ttlMs > 0 && nowMs >= entry.atMs && nowMs - entry.atMs < ttlMs;
  }

  function peek(ownerCharacterId, hostShipId, nowMs) {
    const entry = entries.get(Number(hostShipId));
    if (!fresh(entry, Number(ownerCharacterId), Number(nowMs))) return null;
    hits += 1;
    return entry.room;
  }

  function remember(ownerCharacterId, hostShipId, nowMs, room) {
    const at = Number(nowMs);
    for (const [id, entry] of entries) {
      if (entry.atMs !== at && !(ttlMs > 0 && at - entry.atMs < ttlMs)) entries.delete(id);
    }
    entries.set(Number(hostShipId), { owner: Number(ownerCharacterId), atMs: at, room });
    reads += 1;
    return room;
  }

  function forget(hostShipId) {
    entries.delete(Number(hostShipId));
  }

  return {
    peek,
    remember,
    forget,
    size: () => entries.size,
    stats: () => ({ reads, hits }),
  };
}

module.exports = { createHostCargoMemo };
