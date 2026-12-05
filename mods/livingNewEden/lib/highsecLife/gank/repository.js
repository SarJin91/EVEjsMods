"use strict";

const { toBind } = require("../../persistence/repository");
const { GANGS_TABLE, EVENTS_TABLE, VICTIM_CLASS_NAMES, EVENT_OUTCOMES, EVENT_MODES, MAX_NAME_LENGTH,
  MAX_KEY_LENGTH, LIVE_TABLE, LIVE_STATE, LIVE_OUTCOMES, LIVE_VICTIM_KINDS, MAX_END_REASON_LENGTH,
  MAX_CORP_SLOT } = require("./schema");

const G = GANGS_TABLE;
const E = EVENTS_TABLE;
const L = LIVE_TABLE;
const GANG_STATES = Object.freeze(["ACTIVE", "RETIRED"]);
const PATCH_KEYS = Object.freeze(["sec_milli", "sec_at", "standing_milli", "ganks", "kills", "state", "retired_at",
  "updated_at"]);

const TX_REQUIRED = Object.freeze({ ok: false, reason: "TX_REQUIRED" });
const txMissing = (tx) => !tx || tx.inTransaction !== true;
const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isInt = (v) => Number.isSafeInteger(v);
const isText = (v, max) => typeof v === "string" && v.length >= 1 && v.length <= max;
const invalid = (detail) => ({ ok: false, reason: "GANK_INVALID_INPUT", detail });
const num = (v) => (v === null || v === undefined ? null : Number(v));
const bind = (v) => (v === null || v === undefined ? null : toBind(v));

function toGang(row) {
  if (!row) return null;
  return Object.freeze({
    gang_id: num(row.gang_id),
    name: row.name,
    base_system_id: num(row.base_system_id),
    empire_faction_id: num(row.empire_faction_id),
    sec_milli: num(row.sec_milli),
    sec_at: num(row.sec_at),
    standing_milli: num(row.standing_milli),
    ganks: num(row.ganks),
    kills: num(row.kills),
    state: row.state,
    created_at: num(row.created_at),
    updated_at: num(row.updated_at),
    retired_at: num(row.retired_at),
    version: num(row.version),
    corp_slot: num(row.corp_slot),
  });
}

function toLive(row) {
  if (!row) return null;
  return Object.freeze({
    gank_key: row.gank_key,
    system_id: num(row.system_id),
    bucket: num(row.bucket),
    at: num(row.at),
    gang_id: num(row.gang_id),
    victim_kind: row.victim_kind,
    victim_pilot_id: num(row.victim_pilot_id),
    victim_identity_key: num(row.victim_identity_key),
    victim_character_id: num(row.victim_character_id),
    victim_type_id: num(row.victim_type_id),
    victim_class: row.victim_class,
    escorts: num(row.escorts),
    gankers: num(row.gankers),
    value_isk: num(row.value_isk),
    state: row.state,
    outcome: row.outcome === undefined ? null : row.outcome,
    end_reason: row.end_reason === undefined ? null : row.end_reason,
    opened_at: num(row.opened_at),
    deadline_at: num(row.deadline_at),
    ended_at: num(row.ended_at),
    version: num(row.version),
  });
}

function checkLiveRow(r) {
  if (!r || typeof r !== "object") return "row";
  if (!isText(r.gank_key, MAX_KEY_LENGTH)) return "gank_key";
  for (const k of ["system_id", "gang_id", "victim_type_id", "gankers"]) if (!isId(r[k])) return k;
  for (const k of ["bucket", "at", "escorts", "value_isk", "opened_at", "deadline_at"]) {
    if (!isTime(r[k])) return k;
  }
  if (r.deadline_at < r.opened_at) return "deadline_at";
  if (!LIVE_VICTIM_KINDS.includes(r.victim_kind)) return "victim_kind";
  if (r.victim_kind === "PILOT") {
    if (!isId(r.victim_pilot_id)) return "victim_pilot_id";
    if (!isTime(r.victim_identity_key)) return "victim_identity_key";
    if (!(r.victim_character_id === null || r.victim_character_id === undefined)) return "victim_character_id";
  } else {
    if (!isId(r.victim_character_id)) return "victim_character_id";
    if (!(r.victim_pilot_id === null || r.victim_pilot_id === undefined)) return "victim_pilot_id";
    if (!(r.victim_identity_key === null || r.victim_identity_key === undefined)) return "victim_identity_key";
  }
  if (!VICTIM_CLASS_NAMES.includes(r.victim_class)) return "victim_class";
  return null;
}

function checkGangRow(r) {
  if (!r || typeof r !== "object") return "row";
  if (!isId(r.gang_id)) return "gang_id";
  if (!isText(r.name, MAX_NAME_LENGTH)) return "name";
  if (!isId(r.base_system_id)) return "base_system_id";
  if (!isId(r.empire_faction_id)) return "empire_faction_id";
  if (!isInt(r.sec_milli)) return "sec_milli";
  if (!isTime(r.sec_at)) return "sec_at";
  if (!isInt(r.standing_milli)) return "standing_milli";
  if (!isTime(r.ganks)) return "ganks";
  if (!isTime(r.kills)) return "kills";
  if (!GANG_STATES.includes(r.state)) return "state";
  if (!isTime(r.created_at)) return "created_at";
  if (!isTime(r.updated_at)) return "updated_at";
  if (!(r.retired_at === null || r.retired_at === undefined || isTime(r.retired_at))) return "retired_at";
  return null;
}

function checkEventRow(r) {
  if (!r || typeof r !== "object") return "row";
  if (!isText(r.gank_key, MAX_KEY_LENGTH)) return "gank_key";
  for (const k of ["system_id", "gang_id", "victim_pilot_id", "victim_type_id", "gankers", "effective_ehp"]) {
    if (!isId(r[k])) return k;
  }
  for (const k of ["bucket", "at", "victim_identity_key", "escorts", "value_isk", "damage"]) {
    if (!isTime(r[k])) return k;
  }
  if (!VICTIM_CLASS_NAMES.includes(r.victim_class)) return "victim_class";
  if (!EVENT_OUTCOMES.includes(r.outcome)) return "outcome";
  if (!EVENT_MODES.includes(r.mode)) return "mode";
  if (!(r.field_id === null || r.field_id === undefined || isText(r.field_id, MAX_KEY_LENGTH))) return "field_id";
  return null;
}

function createGankRepository() {
  const perDb = new WeakMap();
  function stmts(db) {
    let s = perDb.get(db);
    if (s) return s;
    s = {
      activeIn: db.prepare(`SELECT * FROM ${G} WHERE state = 'ACTIVE' AND base_system_id = ? ORDER BY gang_id
        LIMIT ?`),
      countActive: db.prepare(`SELECT count(*) AS n FROM ${G} WHERE state = 'ACTIVE'`),
      maxId: db.prepare(`SELECT max(m) AS m FROM (SELECT max(gang_id) AS m FROM ${G}
        UNION ALL SELECT max(gang_id) AS m FROM ${E})`),
      byId: db.prepare(`SELECT * FROM ${G} WHERE gang_id = ?`),
      insertGang: db.prepare(`INSERT INTO ${G} (gang_id, name, base_system_id, empire_faction_id, sec_milli, sec_at,
        standing_milli, ganks, kills, state, created_at, updated_at, retired_at, version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`),
      updateGang: db.prepare(`UPDATE ${G} SET sec_milli = ?, sec_at = ?, standing_milli = ?, ganks = ?, kills = ?,
        state = ?, retired_at = ?, updated_at = ?, version = version + 1
        WHERE gang_id = ? AND version = ? AND state = 'ACTIVE'`),
      insertEvent: db.prepare(`INSERT INTO ${E} (gank_key, system_id, bucket, at, gang_id, victim_pilot_id,
        victim_identity_key, victim_type_id, victim_class, escorts, gankers, value_isk, damage, effective_ehp,
        outcome, mode, field_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
      eventByKey: db.prepare(`SELECT gank_key FROM ${E} WHERE gank_key = ?`),
      pruneEvents: db.prepare(`DELETE FROM ${E} WHERE gank_key IN (SELECT gank_key FROM ${E} WHERE at < ?
        ORDER BY at, gank_key LIMIT ?)`),
      pruneGangs: db.prepare(`DELETE FROM ${G} WHERE gang_id IN (SELECT gang_id FROM ${G} WHERE state = 'RETIRED'
        AND retired_at < ? ORDER BY retired_at, gang_id LIMIT ?)`),
    };
    perDb.set(db, s);
    return s;
  }

  function listActiveIn(tx, systemId, limit) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(systemId)) return invalid("systemId");
    if (!isId(limit)) return invalid("limit");
    return { ok: true, gangs: stmts(tx).activeIn.all(toBind(systemId), toBind(limit)).map(toGang) };
  }

  function countActive(tx) {
    if (txMissing(tx)) return TX_REQUIRED;
    return { ok: true, count: num(stmts(tx).countActive.get().n) };
  }

  function nextGangIdInTx(tx) {
    if (txMissing(tx)) return TX_REQUIRED;
    const row = stmts(tx).maxId.get();
    return { ok: true, gangId: (row && row.m !== null && row.m !== undefined ? num(row.m) : 0) + 1 };
  }

  function getGang(tx, gangId) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(gangId)) return invalid("gangId");
    return { ok: true, gang: toGang(stmts(tx).byId.get(toBind(gangId))) };
  }

  function insertGangInTx(tx, row) {
    if (txMissing(tx)) return TX_REQUIRED;
    const bad = checkGangRow(row);
    if (bad) return invalid(bad);
    stmts(tx).insertGang.run(toBind(row.gang_id), row.name, toBind(row.base_system_id), toBind(row.empire_faction_id),
      toBind(row.sec_milli), toBind(row.sec_at), toBind(row.standing_milli), toBind(row.ganks), toBind(row.kills),
      row.state, toBind(row.created_at), toBind(row.updated_at), bind(row.retired_at));
    return { ok: true, gangId: row.gang_id };
  }

  function updateGangInTx(tx, gangId, expectedVersion, patch) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(gangId)) return invalid("gangId");
    if (!isId(expectedVersion)) return invalid("expectedVersion");
    if (!patch || typeof patch !== "object") return invalid("patch");
    for (const k of PATCH_KEYS) {
      if (k === "retired_at") {
        if (!(patch[k] === null || isTime(patch[k]))) return invalid(k);
      } else if (k === "state") {
        if (!GANG_STATES.includes(patch[k])) return invalid(k);
      } else if (!isInt(patch[k])) {
        return invalid(k);
      }
    }
    const info = stmts(tx).updateGang.run(toBind(patch.sec_milli), toBind(patch.sec_at), toBind(patch.standing_milli),
      toBind(patch.ganks), toBind(patch.kills), patch.state, bind(patch.retired_at), toBind(patch.updated_at),
      toBind(gangId), toBind(expectedVersion));
    if (Number(info.changes) !== 1) return { ok: false, reason: "STALE_GANG" };
    return { ok: true };
  }

  function insertEventInTx(tx, row) {
    if (txMissing(tx)) return TX_REQUIRED;
    const bad = checkEventRow(row);
    if (bad) return invalid(bad);
    const s = stmts(tx);
    if (s.eventByKey.get(row.gank_key)) return { ok: false, reason: "GANK_EVENT_EXISTS" };
    s.insertEvent.run(row.gank_key, toBind(row.system_id), toBind(row.bucket), toBind(row.at), toBind(row.gang_id),
      toBind(row.victim_pilot_id), toBind(row.victim_identity_key), toBind(row.victim_type_id), row.victim_class,
      toBind(row.escorts), toBind(row.gankers), toBind(row.value_isk), toBind(row.damage), toBind(row.effective_ehp),
      row.outcome, row.mode, row.field_id === undefined ? null : row.field_id);
    return { ok: true };
  }

  function pruneInTx(tx, olderThan, maxRows) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isInt(olderThan)) return invalid("olderThan");
    if (!isId(maxRows)) return invalid("maxRows");
    const s = stmts(tx);
    const events = Number(s.pruneEvents.run(toBind(olderThan), toBind(maxRows)).changes);
    const gangs = Number(s.pruneGangs.run(toBind(olderThan), toBind(maxRows)).changes);
    return { ok: true, events, gangs };
  }

  const livePerDb = new WeakMap();
  function liveStmts(db) {
    let s = livePerDb.get(db);
    if (s) return s;
    s = {
      insert: db.prepare(`INSERT INTO ${L} (gank_key, system_id, bucket, at, gang_id, victim_kind, victim_pilot_id,
        victim_identity_key, victim_character_id, victim_type_id, victim_class, escorts, gankers, value_isk, state,
        outcome, end_reason, opened_at, deadline_at, ended_at, version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', NULL, NULL, ?, ?, NULL, 1)`),
      byKey: db.prepare(`SELECT * FROM ${L} WHERE gank_key = ?`),
      settle: db.prepare(`UPDATE ${L} SET state = 'SETTLED', outcome = ?, end_reason = ?, ended_at = ?,
        version = version + 1 WHERE gank_key = ? AND version = ? AND state = 'OPEN'`),
      abort: db.prepare(`UPDATE ${L} SET state = 'ABORTED', end_reason = ?, ended_at = ?, version = version + 1
        WHERE gank_key = ? AND version = ? AND state = 'OPEN'`),
      listOpen: db.prepare(`SELECT * FROM ${L} WHERE state = 'OPEN' AND opened_at < ?
        ORDER BY opened_at, gank_key LIMIT ?`),
      playerSince: db.prepare(`SELECT gank_key FROM ${L} WHERE victim_character_id = ? AND opened_at >= ? LIMIT 1`),
      prune: db.prepare(`DELETE FROM ${L} WHERE gank_key IN (SELECT gank_key FROM ${L}
        WHERE state IN ('SETTLED','ABORTED') AND opened_at < ? ORDER BY opened_at, gank_key LIMIT ?)`),
      addKill: db.prepare(`UPDATE ${G} SET kills = kills + 1, updated_at = ?, version = version + 1
        WHERE gang_id = ? AND version = ?`),
      usedSlots: db.prepare(`SELECT corp_slot FROM ${G} WHERE state = 'ACTIVE' AND corp_slot IS NOT NULL`),
      assignSlot: db.prepare(`UPDATE ${G} SET corp_slot = ?, name = ?, updated_at = ?, version = version + 1
        WHERE gang_id = ? AND version = ? AND state = 'ACTIVE' AND corp_slot IS NULL`),
      unslotted: db.prepare(`SELECT * FROM ${G} WHERE state = 'ACTIVE' AND corp_slot IS NULL ORDER BY gang_id
        LIMIT ?`),
      slotted: db.prepare(`SELECT DISTINCT corp_slot FROM ${G} WHERE state = 'ACTIVE' AND corp_slot IS NOT NULL
        ORDER BY corp_slot LIMIT ?`),
    };
    livePerDb.set(db, s);
    return s;
  }

  function insertLiveInTx(tx, row) {
    if (txMissing(tx)) return TX_REQUIRED;
    const bad = checkLiveRow(row);
    if (bad) return invalid(bad);
    const s = liveStmts(tx);
    if (s.byKey.get(row.gank_key)) return { ok: false, reason: "LIVE_EXISTS" };
    s.insert.run(row.gank_key, toBind(row.system_id), toBind(row.bucket), toBind(row.at), toBind(row.gang_id),
      row.victim_kind, bind(row.victim_pilot_id), bind(row.victim_identity_key), bind(row.victim_character_id),
      toBind(row.victim_type_id), row.victim_class, toBind(row.escorts), toBind(row.gankers), toBind(row.value_isk),
      toBind(row.opened_at), toBind(row.deadline_at));
    return { ok: true };
  }

  function readLiveInTx(tx, key) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isText(key, MAX_KEY_LENGTH)) return invalid("key");
    return { ok: true, row: toLive(liveStmts(tx).byKey.get(key)) };
  }

  function endLive(tx, key, run) {
    const s = liveStmts(tx);
    const info = run(s);
    if (Number(info.changes) === 1) return { ok: true };
    const row = s.byKey.get(key);
    return { ok: false, reason: row && row.state !== LIVE_STATE.OPEN ? "NOT_OPEN" : "STALE_LIVE" };
  }

  function settleLiveInTx(tx, key, expectedVersion, end) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isText(key, MAX_KEY_LENGTH)) return invalid("key");
    if (!isId(expectedVersion)) return invalid("expectedVersion");
    if (!end || !LIVE_OUTCOMES.includes(end.outcome)) return invalid("outcome");
    if (!isText(end.endReason, MAX_END_REASON_LENGTH)) return invalid("endReason");
    if (!isTime(end.endedAt)) return invalid("endedAt");
    return endLive(tx, key, (s) => s.settle.run(end.outcome, end.endReason, toBind(end.endedAt),
      key, toBind(expectedVersion)));
  }

  function abortLiveInTx(tx, key, expectedVersion, end) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isText(key, MAX_KEY_LENGTH)) return invalid("key");
    if (!isId(expectedVersion)) return invalid("expectedVersion");
    if (!end || !isText(end.endReason, MAX_END_REASON_LENGTH)) return invalid("endReason");
    if (!isTime(end.endedAt)) return invalid("endedAt");
    return endLive(tx, key, (s) => s.abort.run(end.endReason, toBind(end.endedAt), key,
      toBind(expectedVersion)));
  }

  function listOpenLiveInTx(tx, opts) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!opts || !isInt(opts.openedBefore)) return invalid("openedBefore");
    if (!isId(opts.limit)) return invalid("limit");
    return { ok: true, rows: liveStmts(tx).listOpen.all(toBind(opts.openedBefore), toBind(opts.limit)).map(toLive) };
  }

  function playerOnCooldownInTx(tx, characterId, sinceMs) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(characterId)) return invalid("characterId");
    if (!isInt(sinceMs)) return invalid("sinceMs");
    return { ok: true, onCooldown: Boolean(liveStmts(tx).playerSince.get(toBind(characterId), toBind(sinceMs))) };
  }

  function addGangKillInTx(tx, gangId, expectedVersion, now) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(gangId)) return invalid("gangId");
    if (!isId(expectedVersion)) return invalid("expectedVersion");
    if (!isTime(now)) return invalid("now");
    const info = liveStmts(tx).addKill.run(toBind(now), toBind(gangId), toBind(expectedVersion));
    return Number(info.changes) === 1 ? { ok: true } : { ok: false, reason: "STALE_GANG" };
  }

  function pruneLiveInTx(tx, olderThan, maxRows) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isInt(olderThan)) return invalid("olderThan");
    if (!isId(maxRows)) return invalid("maxRows");
    return { ok: true, rows: Number(liveStmts(tx).prune.run(toBind(olderThan), toBind(maxRows)).changes) };
  }

  function assignCorpSlotInTx(tx, gangId, expectedVersion, opts) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(gangId)) return invalid("gangId");
    if (!isId(expectedVersion)) return invalid("expectedVersion");
    if (!opts || !isId(opts.slots) || opts.slots > MAX_CORP_SLOT) return invalid("slots");
    if (typeof opts.nameOf !== "function") return invalid("nameOf");
    if (!isTime(opts.now)) return invalid("now");
    const s = liveStmts(tx);
    const used = new Set(s.usedSlots.all().map((r) => num(r.corp_slot)));
    let slot = 0;
    for (let i = 1; i <= opts.slots; i += 1) {
      if (!used.has(i)) {
        slot = i;
        break;
      }
    }
    if (slot === 0) return { ok: false, reason: "NO_FREE_SLOT" };
    const name = opts.nameOf(slot);
    if (!isText(name, MAX_NAME_LENGTH)) return invalid("name");
    const info = s.assignSlot.run(toBind(slot), name, toBind(opts.now), toBind(gangId), toBind(expectedVersion));
    if (Number(info.changes) !== 1) return { ok: false, reason: "STALE_GANG" };
    return { ok: true, slot, name };
  }

  function listUnslottedInTx(tx, limit) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(limit)) return invalid("limit");
    return { ok: true, gangs: liveStmts(tx).unslotted.all(toBind(limit)).map(toGang) };
  }

  function listActiveSlotsInTx(tx, limit) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(limit)) return invalid("limit");
    return { ok: true, slots: liveStmts(tx).slotted.all(toBind(limit)).map((r) => num(r.corp_slot)) };
  }

  return Object.freeze({ listActiveIn, countActive, nextGangIdInTx, getGang, insertGangInTx, updateGangInTx,
    insertEventInTx, pruneInTx, insertLiveInTx, readLiveInTx, settleLiveInTx, abortLiveInTx, listOpenLiveInTx,
    playerOnCooldownInTx, addGangKillInTx, pruneLiveInTx, assignCorpSlotInTx, listUnslottedInTx,
    listActiveSlotsInTx });
}

module.exports = { GANG_STATES, createGankRepository };
