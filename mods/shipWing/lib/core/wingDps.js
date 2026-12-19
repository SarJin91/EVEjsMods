"use strict";

const { FLYING_STATES } = require("./states");
const { zeroDps, sumDps } = require("./dpsMath");

const DPS_REFUSAL = Object.freeze(["DISABLED", "NO_HOST", "NO_CHARACTER"]);
const WING_DPS_COUNTER_NAMES = Object.freeze([
  "dps.rpc", "dps.ships", "dps.cache.hit", "dps.cache.miss", "dps.cache.expired", "dps.partial",
  ...DPS_REFUSAL.map((reason) => `dps.refused.${reason}`), "dps.error",
]);

function toInt(value, fallback = 0) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) ? n : fallback;
}

function posInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function emptyDrones(max = 0) {
  return { ...zeroDps(), n: 0, max };
}

function createWingDps(input) {
  const access = input.access;
  const listWing = input.listWing;
  const droneModeOf = typeof input.droneModeOf === "function" ? input.droneModeOf : () => null;
  const outDrones = typeof input.outDrones === "function" ? input.outDrones : () => [];
  const configOf = typeof input.config === "function" ? input.config : () => input.config || {};
  const clock = input.clock;
  const counters = Object.fromEntries(WING_DPS_COUNTER_NAMES.map((name) => [name, 0]));
  const cache = new Map();
  const recent = new Map();

  function count(name) {
    if (Object.prototype.hasOwnProperty.call(counters, name)) counters[name] += 1;
  }

  function refuse(reason) {
    count(`dps.refused.${reason}`);
    return { ok: false, reason };
  }

  function remember(map, key, entry, maxEntries) {
    map.delete(key);
    map.set(key, entry);
    while (map.size > maxEntries) map.delete(map.keys().next().value);
  }

  function cached(shipItemId, key, nowMs, ttlMs) {
    if (key === null || ttlMs <= 0) return null;
    const entry = cache.get(shipItemId);
    if (!entry || entry.key !== key) {
      count("dps.cache.miss");
      return null;
    }
    if (nowMs - entry.atMs >= ttlMs) {
      count("dps.cache.expired");
      return null;
    }
    count("dps.cache.hit");
    cache.delete(shipItemId);
    cache.set(shipItemId, entry);
    return entry.value;
  }

  function compute(charId, shipItemId, systemId, outIds) {
    const weapons = access.weaponDps(charId, shipItemId, systemId);
    const drones = access.droneDps(charId, shipItemId, outIds, systemId);
    if (!weapons || weapons.ok !== true || !drones || drones.ok !== true) {
      count("dps.error");
      return null;
    }
    return {
      weapons: sumDps(weapons.weapons.map((w) => w.dps)),
      drones: { ...sumDps([drones.dps]), n: drones.n, max: drones.max },
      counted: weapons.weapons.length,
      skipped: weapons.skipped,
      noAmmo: weapons.weapons.filter((w) => w.noAmmo === true).length,
    };
  }

  function rowOf(ship, value, pending) {
    const dronesOff = droneModeOf(ship) === "off";
    return {
      shipItemId: toInt(ship.shipItemId, 0), name: String(ship.name || ""), typeName: String(ship.typeName || ""),
      state: String(ship.state || ""),
      weapons: value ? { ...value.weapons } : zeroDps(),
      drones: value ? { ...value.drones } : emptyDrones(),
      dronesOff, noAmmo: value ? value.noAmmo : 0, skipped: value ? value.skipped : 0, pending,
    };
  }

  function totals(ships) {
    const sumOf = (rows) => sumDps(rows.flatMap((r) => (r.dronesOff ? [r.weapons] : [r.weapons, r.drones])));
    return { space: sumOf(ships.filter((r) => FLYING_STATES.includes(r.state))), all: sumOf(ships) };
  }

  function evaluate(charId, view, config) {
    const systemId = toInt(view.systemId, 0);
    const budgetMs = Math.max(0, toInt(config.dpsBudgetMs, 0));
    const ttlMs = Math.max(0, toInt(config.dpsCacheTtlMs, 0));
    const maxEntries = Math.max(1, toInt(config.dpsCacheMaxEntries, 1));
    const startMs = clock.now();
    const ships = [];
    let pending = 0;
    let overBudget = false;
    for (const ship of Array.isArray(view.ships) ? view.ships : []) {
      if (!ship || !posInt(toInt(ship.shipItemId, 0))) continue;
      count("dps.ships");
      const shipItemId = toInt(ship.shipItemId, 0);
      const outIds = outDrones(shipItemId);
      const key = access.cacheKey(charId, shipItemId, systemId, outIds);
      let value = cached(shipItemId, key, clock.now(), ttlMs);
      if (!value && !overBudget) {
        value = compute(charId, shipItemId, systemId, outIds);
        if (value && key !== null && ttlMs > 0) {
          remember(cache, shipItemId, { key, atMs: clock.now(), value }, maxEntries);
        }
        overBudget = clock.now() - startMs >= budgetMs;
      }
      const isPending = !value && overBudget;
      if (isPending) pending += 1;
      ships.push(rowOf(ship, value, isPending));
    }
    if (pending > 0) count("dps.partial");
    return { ok: true, ships, pending, total: totals(ships) };
  }

  function dpsOf(charId) {
    count("dps.rpc");
    const config = configOf() || {};
    if (config.dpsPanelEnabled !== true) return refuse("DISABLED");
    const character = toInt(charId, 0);
    if (!posInt(character)) return refuse("NO_CHARACTER");
    try {
      const nowMs = clock.now();
      const minIntervalMs = Math.max(0, toInt(config.dpsMinIntervalMs, 0));
      const last = recent.get(character);
      if (last && minIntervalMs > 0 && nowMs - last.atMs < minIntervalMs) return last.result;
      const view = listWing(character);
      if (!view || !posInt(toInt(view.systemId, 0))) return refuse("NO_HOST");
      const result = evaluate(character, view, config);
      if (result.pending === 0) {
        remember(recent, character, { atMs: nowMs, result }, Math.max(1, toInt(config.dpsCacheMaxEntries, 1)));
      } else {
        recent.delete(character);
      }
      return result;
    } catch (_err) {
      count("dps.error");
      return { ok: false, reason: "ERROR" };
    }
  }

  function clear() {
    cache.clear();
    recent.clear();
  }

  function stats() {
    const fromAccess = access && typeof access.stats === "function" ? access.stats() : null;
    return { counters: { ...counters, ...(fromAccess && fromAccess.counters ? fromAccess.counters : {}) },
      cached: cache.size };
  }

  return Object.freeze({ dpsOf, stats, clear });
}

module.exports = { DPS_REFUSAL, WING_DPS_COUNTER_NAMES, createWingDps };
