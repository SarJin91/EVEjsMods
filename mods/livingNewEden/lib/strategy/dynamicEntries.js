"use strict";

const { isAllianceSlot } = require("../util/allianceSlots");

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isIdOrNull = (v) => v === null || isId(v);

function frozenBinding(b) {
  if (b === null || typeof b !== "object") return null;
  if (!isId(b.allianceId) || !Number.isSafeInteger(b.gen) || b.gen < 0 || !isId(b.homeSystemId)
    || !isId(b.regionId) || !isIdOrNull(b.corporationId)) return null;
  const evejsAllianceId = b.evejsAllianceId === undefined ? null : b.evejsAllianceId;
  if (!isIdOrNull(evejsAllianceId) || (b.corporationId === null) !== (evejsAllianceId === null)) return null;
  const name = typeof b.name === "string" ? b.name : null;
  return Object.freeze({ allianceId: b.allianceId, gen: b.gen, homeSystemId: b.homeSystemId, regionId: b.regionId,
    corporationId: b.corporationId, evejsAllianceId, name });
}

/**
 * @typedef {{ allianceId: number, gen: number, homeSystemId: number, regionId: number,
 *   corporationId: number|null, evejsAllianceId: number|null, name: string|null }} SlotBinding
 */
function createSlotBindings() {
  let current = new Map();
  let version = 0;
  return Object.freeze({
    version: () => version,
    bindingOf: (factionId) => current.get(Number(factionId)) || null,
    replace: (bindings) => {
      if (!(bindings instanceof Map)) return { ok: false, reason: "BINDINGS_INVALID", detail: "map" };
      const next = new Map();
      for (const [factionId, b] of bindings) {
        if (!isAllianceSlot(factionId)) return { ok: false, reason: "BINDINGS_INVALID", detail: String(factionId) };
        const frozen = frozenBinding(b);
        if (frozen === null) return { ok: false, reason: "BINDINGS_INVALID", detail: String(factionId) };
        next.set(Number(factionId), frozen);
      }
      current = next;
      version += 1;
      return { ok: true, version, count: next.size };
    },
  });
}

function withDynamicEntries(registry, bindings) {
  const cache = new Map();
  let cachedVersion = bindings.version();
  const boundEntry = (factionId, base) => {
    const v = bindings.version();
    if (v !== cachedVersion) {
      cache.clear();
      cachedVersion = v;
    }
    const b = bindings.bindingOf(factionId);
    if (b === null) return base;
    const hit = cache.get(factionId);
    if (hit) return hit;
    const entry = Object.freeze({ ...base, hqSystemId: b.homeSystemId, homeRegionIds: Object.freeze([b.regionId]),
      ownerCorporationId: b.corporationId });
    cache.set(factionId, entry);
    return entry;
  };
  return Object.freeze({
    ...registry,
    getFaction: (factionId) => {
      const base = registry.getFaction(factionId);
      if (base === null || !isAllianceSlot(factionId)) return base;
      return boundEntry(Number(factionId), base);
    },
    corporationFor: (factionId, role) => {
      if (!isAllianceSlot(factionId)) return registry.corporationFor(factionId, role);
      const b = bindings.bindingOf(factionId);
      return b ? b.corporationId : null;
    },
  });
}

module.exports = { createSlotBindings, withDynamicEntries };
