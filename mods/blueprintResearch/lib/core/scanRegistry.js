"use strict";

const SWEEP_EVERY = 256;
const SWEEP_SIZE = 256;

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function keyOf(characterId, shipId) {
  return `${characterId}:${shipId}`;
}

function createScanRegistry(deps) {
  const now = deps && typeof deps.now === "function" ? deps.now : () => Date.now();
  const ttlMs = deps && positiveInt(deps.ttlMs) ? deps.ttlMs : 1;
  const maxEntries = deps && positiveInt(deps.maxEntries) ? deps.maxEntries : 1;
  const entries = new Map();
  let calls = 0;

  function sweep(atMs) {
    let seen = 0;
    for (const [key, entry] of entries) {
      if (seen >= SWEEP_SIZE) break;
      seen += 1;
      if (entry.expiresAtMs <= atMs) entries.delete(key);
    }
  }

  function live(key, atMs) {
    const entry = entries.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs <= atMs) {
      entries.delete(key);
      return null;
    }
    return entry;
  }

  function record(characterId, shipId, reveal) {
    const atMs = now();
    const key = keyOf(characterId, shipId);
    let entry = live(key, atMs);
    const hullTypeId = reveal && positiveInt(reveal.hullTypeId) ? reveal.hullTypeId : 0;
    if (entry) {
      entries.delete(key);
      if (!entry.hullTypeId && hullTypeId) entry.hullTypeId = hullTypeId;
    } else {
      entry = { characterId, shipId, hullTypeId, revealed: new Set(), firstAtMs: atMs, expiresAtMs: atMs };
    }
    const newTypeIds = [];
    const candidates = [hullTypeId, ...(reveal && Array.isArray(reveal.typeIds) ? reveal.typeIds : [])];
    for (const typeId of candidates) {
      if (!positiveInt(typeId) || entry.revealed.has(typeId)) continue;
      entry.revealed.add(typeId);
      newTypeIds.push(typeId);
    }
    entry.expiresAtMs = atMs + ttlMs;
    entries.set(key, entry);
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
    calls += 1;
    if (calls % SWEEP_EVERY === 0) sweep(atMs);
    return { entry, newTypeIds };
  }

  function get(characterId, shipId) {
    return live(keyOf(characterId, shipId), now());
  }

  function remove(characterId, shipId) {
    return entries.delete(keyOf(characterId, shipId));
  }

  function listFor(characterId, limit) {
    const atMs = now();
    const max = positiveInt(limit) ? limit : 0;
    const found = [];
    for (const entry of entries.values()) {
      if (entry.characterId === characterId && entry.expiresAtMs > atMs) found.push(entry);
    }
    return found.reverse().slice(0, max).map((entry) => ({
      shipId: entry.shipId,
      hullTypeId: entry.hullTypeId,
      typeIds: [...entry.revealed],
      atMs: entry.expiresAtMs - ttlMs,
    }));
  }

  return Object.freeze({ record, get, remove, listFor, size: () => entries.size });
}

module.exports = { createScanRegistry };
