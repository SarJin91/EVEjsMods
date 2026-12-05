"use strict";

const { toBind } = require("../persistence/repository");
const { PHASE, PHASES, isCondition } = require("./contest");

const TX_REQUIRED = Object.freeze({ ok: false, reason: "TX_REQUIRED" });

const cache = new WeakMap();

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const txMissing = (tx) => !tx || tx.inTransaction !== true;
const num = (v) => (v === null || v === undefined ? null : Number(v));
const bindOrNull = (v) => (v === null || v === undefined ? null : toBind(v));

function stmts(db) {
  let s = cache.get(db);
  if (s) return s;
  s = {
    list: db.prepare("SELECT * FROM customs_office_state ORDER BY office_id"),
    upsert: db.prepare(`INSERT INTO customs_office_state (office_id, planet_id, system_id, owner_corporation_id,
      owner_faction_id, phase, phase_started_at, phase_ends_at, last_damage_at, held_condition_json, cycle, version,
      updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(office_id) DO UPDATE SET planet_id = excluded.planet_id, system_id = excluded.system_id,
      owner_corporation_id = excluded.owner_corporation_id, owner_faction_id = excluded.owner_faction_id,
      phase = excluded.phase, phase_started_at = excluded.phase_started_at, phase_ends_at = excluded.phase_ends_at,
      last_damage_at = excluded.last_damage_at, held_condition_json = excluded.held_condition_json,
      cycle = excluded.cycle, version = excluded.version, updated_at = excluded.updated_at
      WHERE customs_office_state.version < excluded.version`),
    remove: db.prepare("DELETE FROM customs_office_state WHERE office_id = ?"),
  };
  cache.set(db, s);
  return s;
}

function parseHeld(text) {
  if (text === null || text === undefined) return null;
  let parsed;
  try {
    parsed = JSON.parse(String(text));
  } catch (_err) {
    return undefined;
  }
  if (!isCondition(parsed)) return undefined;
  return Object.freeze({ shieldCharge: parsed.shieldCharge, armorDamage: parsed.armorDamage, damage: parsed.damage });
}

function toOfficeState(r) {
  const state = {
    officeId: num(r.office_id),
    planetId: num(r.planet_id),
    systemId: num(r.system_id),
    ownerCorporationId: num(r.owner_corporation_id),
    ownerFactionId: num(r.owner_faction_id),
    phase: r.phase,
    phaseStartedAt: num(r.phase_started_at),
    phaseEndsAt: num(r.phase_ends_at),
    lastDamageAt: num(r.last_damage_at),
    heldCondition: parseHeld(r.held_condition_json),
    cycle: num(r.cycle),
    version: num(r.version),
  };
  if (!isId(state.officeId) || !isId(state.planetId) || !isId(state.systemId) || !isId(state.ownerCorporationId)
    || !isId(state.ownerFactionId) || !PHASES.includes(state.phase) || !isTime(state.phaseStartedAt)
    || !isId(state.cycle) || !isId(state.version) || state.heldCondition === undefined) {
    return null;
  }
  if (state.phase === PHASE.REINFORCED && (!isTime(state.phaseEndsAt) || state.heldCondition === null)) return null;
  return Object.freeze(state);
}

function upsertParams(st, now) {
  return [st.officeId, st.planetId, st.systemId, st.ownerCorporationId, st.ownerFactionId].map(toBind)
    .concat([st.phase, toBind(st.phaseStartedAt), bindOrNull(st.phaseEndsAt), bindOrNull(st.lastDamageAt),
      st.heldCondition ? JSON.stringify(st.heldCondition) : null, toBind(st.cycle), toBind(st.version), toBind(now)]);
}

function createContestStore() {
  const states = new Map();
  const queue = new Set();
  const floors = new Map();
  let live = 0;

  const isLive = (st) => !!st && st.phase !== PHASE.LOST;

  function put(officeId, next) {
    const prev = states.get(officeId) || null;
    const floor = Math.max(floors.get(officeId) || 0, prev ? prev.version : 0);
    let stored = null;
    if (next) {
      stored = next.version > floor ? next : Object.freeze({ ...next, version: floor + 1 });
      states.set(officeId, stored);
      floors.set(officeId, stored.version);
    } else {
      if (!prev) return null;
      states.delete(officeId);
      floors.set(officeId, floor);
    }
    live += (isLive(stored) ? 1 : 0) - (isLive(prev) ? 1 : 0);
    queue.add(officeId);
    return stored;
  }

  function loadInTx(tx) {
    if (txMissing(tx)) return TX_REQUIRED;
    states.clear();
    queue.clear();
    floors.clear();
    live = 0;
    let skipped = 0;
    for (const r of stmts(tx).list.all()) {
      const st = toOfficeState(r);
      if (!st) {
        const id = num(r.office_id);
        skipped += 1;
        if (isId(id)) queue.add(id);
        continue;
      }
      states.set(st.officeId, st);
      floors.set(st.officeId, st.version);
      if (isLive(st)) live += 1;
    }
    return { ok: true, loaded: states.size, live, skipped };
  }

  function flushInTx(tx, now, maxRows) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isTime(now)) return { ok: false, reason: "CONTEST_INVALID_INPUT", detail: "now" };
    const limit = isId(maxRows) ? maxRows : queue.size;
    const s = stmts(tx);
    const ids = [];
    let upserted = 0;
    let deleted = 0;
    for (const id of queue) {
      if (ids.length >= limit) break;
      const st = states.get(id);
      if (st) {
        s.upsert.run(...upsertParams(st, now));
        upserted += 1;
      } else {
        s.remove.run(toBind(id));
        deleted += 1;
      }
      ids.push(id);
    }
    return { ok: true, ids, upserted, deleted, remaining: queue.size - ids.length };
  }

  function markFlushed(ids) {
    if (!Array.isArray(ids)) return;
    for (const id of ids) {
      queue.delete(id);
      if (!states.has(id)) floors.delete(id);
    }
  }

  return Object.freeze({
    get: (officeId) => states.get(officeId) || null,
    put,
    values: () => states.values(),
    tracked: () => live,
    size: () => states.size,
    pending: () => queue.size,
    loadInTx,
    flushInTx,
    markFlushed,
  });
}

module.exports = { createContestStore, toOfficeState };
