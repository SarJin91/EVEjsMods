"use strict";

const { isStarter } = require("../core/research");
const { lockOf: lockOfEntry } = require("../core/gating");
const { blockersText } = require("../core/codexView");

const OPEN_LOCK = Object.freeze({ locked: false, blockers: Object.freeze([]) });

function createGateCounters() {
  return { checks: 0, locked: 0, errors: 0 };
}

function isFailure(value) {
  return value !== null && typeof value === "object" && value.ok === false;
}

function createGateService(deps) {
  const { store, catalog, cfg } = deps;
  const gate = typeof deps.gate === "function" ? deps.gate : () => null;
  const counters = deps.counters || createGateCounters();

  function current() {
    if (cfg.gatingEnabled !== true) return null;
    const built = gate();
    return built && typeof built.prerequisitesOf === "function" ? built : null;
  }

  function prerequisitesOf(built, entry) {
    if (!entry || isStarter(entry)) return [];
    return built.prerequisitesOf(entry.productTypeId);
  }

  function wantedOf(built, list) {
    const wanted = new Set();
    if (built !== null) {
      for (const entry of list) {
        for (const prereq of prerequisitesOf(built, entry)) wanted.add(prereq.typeId);
      }
    }
    return wanted;
  }

  function prerequisiteIds(entries) {
    return [...wantedOf(current(), Array.isArray(entries) ? entries.filter(Boolean) : [])];
  }

  function needOf(parentTypeId, childTypeId) {
    const built = current();
    if (built === null) return 0;
    const prereq = built.prerequisitesOf(parentTypeId).find((item) => item.typeId === childTypeId);
    return prereq ? prereq.need : 0;
  }

  function readProgress(characterId, wanted, known) {
    if (known instanceof Map) return known;
    try {
      return store.getProgressMany(characterId, [...wanted]);
    } catch (_err) {
      return { ok: false };
    }
  }

  function lockMany(characterId, entries, known = null) {
    const list = Array.isArray(entries) ? entries.filter(Boolean) : [];
    const byType = new Map();
    const built = current();
    const wanted = wantedOf(built, list);
    if (wanted.size === 0) {
      for (const entry of list) byType.set(entry.productTypeId, OPEN_LOCK);
      return { ok: true, byType };
    }
    const progress = readProgress(characterId, wanted, known);
    if (isFailure(progress) || !(progress instanceof Map)) {
      counters.errors += 1;
      return { ok: false, reason: "STORE_READ_FAILED" };
    }
    for (const entry of list) {
      const lock = lockOfEntry(entry, prerequisitesOf(built, entry), progress, catalog, cfg);
      counters.checks += 1;
      if (lock.locked) counters.locked += 1;
      byType.set(entry.productTypeId, lock);
    }
    return { ok: true, byType };
  }

  function lockOf(characterId, entry) {
    const many = lockMany(characterId, [entry]);
    if (!many.ok) return many;
    const lock = (entry && many.byType.get(entry.productTypeId)) || OPEN_LOCK;
    return { ok: true, locked: lock.locked, blockers: lock.blockers };
  }

  return Object.freeze({ active: () => current() !== null, lockOf, lockMany, prerequisiteIds, needOf, blockersText,
    counters });
}

module.exports = { OPEN_LOCK, createGateCounters, createGateService, blockersText };
