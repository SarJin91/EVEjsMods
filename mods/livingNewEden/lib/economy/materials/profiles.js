"use strict";

const { MINERALS } = require("../data/mineralYield");
const { STATUS, STATUS_RANK, buildProfile, historyDaysOf } = require("./shortage");

const MAX_DETAIL = 120;
const TYPE_PREFIX = "type:";
const NO_ORES = "NO_ORES";
const PROFILE_STATES = Object.freeze({ PENDING: "pending", READY: "ready", FAILED: "failed", STOPPED: "stopped" });

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isLimit = (v) => Number.isSafeInteger(v) && v >= 1;
const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL);

function mineralName(itemKey) {
  if (typeof itemKey !== "string" || !itemKey.startsWith(TYPE_PREFIX)) return itemKey;
  const name = MINERALS[itemKey.slice(TYPE_PREFIX.length)];
  return typeof name === "string" ? name : itemKey;
}

function call(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function factionProfile(factionId, systemIds, input, today, deps) {
  const mixes = [];
  let mixPending = 0;
  let noOres = 0;
  for (const systemId of systemIds) {
    const mix = call(() => deps.mixOf(systemId), null);
    if (mix && mix.ok === true && mix.mineralsPerMillionM3) {
      mixes.push({ systemId, mineralsPerMillionM3: mix.mineralsPerMillionM3 });
    } else if (mix && mix.reason === NO_ORES) noOres += 1;
    else mixPending += 1;
  }
  if (systemIds.length > 0 && mixes.length === 0 && mixPending > 0) {
    return Object.freeze({ ok: false, reason: "MIX_PENDING", factionId, systems: systemIds.length });
  }
  const { windowDays, minHistoryDays } = deps.params;
  const historyDays = historyDaysOf(today, input.firstDay, windowDays);
  const historyPending = historyDays < Math.min(isLimit(minHistoryDays) ? minHistoryDays : 1, windowDays);
  const built = buildProfile({ controlledMixes: mixes, flows: input.flows, stock: input.stock, historyDays,
    mixComplete: mixPending === 0, historyPending, params: deps.params });
  if (!built.ok) return Object.freeze({ ok: false, reason: built.reason, factionId });
  const items = Object.freeze(built.items.map((row) => Object.freeze({ ...row, name: mineralName(row.itemKey) })));
  return Object.freeze({ ok: true, factionId, historyDays, historyPending, systems: built.systems, mixPending,
    noOres, items });
}

function compareShortage(a, b) {
  return STATUS_RANK[a.status] - STATUS_RANK[b.status]
    || (a.coverPermille === null ? 1 : 0) - (b.coverPermille === null ? 1 : 0)
    || (a.coverPermille || 0) - (b.coverPermille || 0)
    || a.factionId - b.factionId
    || (a.itemKey < b.itemKey ? -1 : a.itemKey > b.itemKey ? 1 : 0);
}

function compareSurplus(a, b) {
  return b.stock - a.stock || a.factionId - b.factionId
    || (a.itemKey < b.itemKey ? -1 : a.itemKey > b.itemKey ? 1 : 0);
}

function createProfiles(deps) {
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
  let state = PROFILE_STATES.PENDING;
  let snapshot = null;
  let seq = 0;
  let lastError = null;
  let refreshes = 0;
  let failures = 0;

  function fail(reason) {
    failures += 1;
    lastError = reason;
    if (snapshot === null) state = PROFILE_STATES.FAILED;
    logger.log(`materials: profile refresh failed - ${reason}`);
    return { ok: false, reason };
  }

  function refresh(now) {
    if (state === PROFILE_STATES.STOPPED) return { ok: false, reason: "MATERIALS_STOPPED" };
    let controlled;
    let inputs;
    try {
      controlled = deps.listControlled(deps.params.maxSystemsPerFaction);
      if (!controlled || controlled.ok !== true || !(controlled.byFaction instanceof Map)) {
        return fail(String((controlled && controlled.reason) || "WORLD_READ_FAILED"));
      }
      inputs = deps.readInputs(now, [...controlled.byFaction.keys()]);
    } catch (err) {
      return fail(`PROFILE_READ_THREW ${messageOf(err)}`);
    }
    if (!inputs || inputs.ok !== true || !(inputs.factions instanceof Map)) {
      return fail(String((inputs && inputs.reason) || "LEDGER_READ_FAILED"));
    }
    const byFaction = new Map();
    const shortages = [];
    const surpluses = [];
    for (const factionId of [...inputs.factions.keys()].sort((a, b) => a - b)) {
      const systemIds = controlled.byFaction.get(factionId) || [];
      const p = factionProfile(factionId, systemIds, inputs.factions.get(factionId), inputs.today, deps);
      byFaction.set(factionId, p);
      if (!p.ok) continue;
      for (const row of p.items) {
        const flat = Object.freeze({ factionId, itemKey: row.itemKey, name: row.name, status: row.status,
          coverPermille: row.coverPermille, usePerDay: row.usePerDay, stock: row.stock });
        if (row.status === STATUS.CRITICAL || row.status === STATUS.SHORT) shortages.push(flat);
        else if (row.status === STATUS.SURPLUS) surpluses.push(flat);
      }
    }
    shortages.sort(compareShortage);
    surpluses.sort(compareSurplus);
    seq += 1;
    refreshes += 1;
    lastError = null;
    state = PROFILE_STATES.READY;
    snapshot = Object.freeze({ refreshedAt: now, truncated: inputs.truncated === true || controlled.truncated === true,
      byFaction, shortages: Object.freeze(shortages), surpluses: Object.freeze(surpluses) });
    return { ok: true, factions: byFaction.size, shortages: shortages.length, surpluses: surpluses.length };
  }

  function profileOf(factionId) {
    if (state === PROFILE_STATES.STOPPED) return { ok: false, reason: "MATERIALS_STOPPED" };
    if (!isId(factionId)) return { ok: false, reason: "INVALID_INPUT" };
    if (snapshot === null) return { ok: false, reason: "PROFILE_PENDING" };
    const p = snapshot.byFaction.get(factionId);
    if (!p) return { ok: false, reason: "FACTION_NOT_PROFILED" };
    return p.ok ? { ...p, refreshedAt: snapshot.refreshedAt } : p;
  }

  function listOf(name, opts) {
    if (state === PROFILE_STATES.STOPPED) return { ok: false, reason: "MATERIALS_STOPPED" };
    const limit = opts && opts.limit !== undefined ? opts.limit : null;
    if (limit !== null && !isLimit(limit)) return { ok: false, reason: "INVALID_INPUT" };
    if (snapshot === null) return { ok: false, reason: "PROFILE_PENDING" };
    const all = snapshot[name];
    return { ok: true, refreshedAt: snapshot.refreshedAt, total: all.length,
      rows: limit === null ? all : all.slice(0, limit) };
  }

  function listFactions() {
    return snapshot === null ? [] : [...snapshot.byFaction.values()];
  }

  function getStatus() {
    return Object.freeze({ state, seq, refreshes, failures, lastError,
      refreshedAt: snapshot ? snapshot.refreshedAt : null, truncated: snapshot ? snapshot.truncated : false,
      factions: snapshot ? snapshot.byFaction.size : 0, shortages: snapshot ? snapshot.shortages.length : 0,
      surpluses: snapshot ? snapshot.surpluses.length : 0 });
  }

  return Object.freeze({
    refresh,
    profileOf,
    listShortages: (opts) => listOf("shortages", opts),
    listSurpluses: (opts) => listOf("surpluses", opts),
    listFactions,
    getSeq: () => seq,
    getStatus,
    stop() { state = PROFILE_STATES.STOPPED; },
  });
}

module.exports = { createProfiles, mineralName, PROFILE_STATES };
