"use strict";

const S = require("./schema");

const T = S.TABLE_NAME;
const LIVE_SQL = `state IN ('${S.ANCHORING}','${S.ONLINE}')`;
const REFINERY_ROLE = "refinery";
const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const invalid = (detail) => ({ ok: false, reason: "INVALID_INPUT", detail });
const TX_REQUIRED = Object.freeze({ ok: false, reason: "TX_REQUIRED" });
const txMissing = (db) => !db || typeof db.prepare !== "function";
const numOrNull = (v) => (v === null || v === undefined ? null : Number(v));

const cache = new WeakMap();
function stmt(db, sql) {
  let byText = cache.get(db);
  if (!byText) {
    byText = new Map();
    cache.set(db, byText);
  }
  let s = byText.get(sql);
  if (!s) {
    s = db.prepare(sql);
    byText.set(sql, s);
  }
  return s;
}

function toRow(r) {
  return Object.freeze({
    civilId: r.civil_id,
    factionId: Number(r.owner_faction_id),
    seq: Number(r.seq),
    corporationId: Number(r.owner_corporation_id),
    systemId: Number(r.system_id),
    band: r.band,
    role: r.role,
    family: r.structure_family,
    typeId: Number(r.type_id),
    state: r.state,
    stateUntilAt: numOrNull(r.state_until_at),
    lostReason: r.lost_reason === null || r.lost_reason === undefined ? null : r.lost_reason,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    version: Number(r.version),
  });
}

const COLUMNS = "civil_id, owner_faction_id, seq, owner_corporation_id, system_id, band, role, structure_family, "
  + "type_id, state, state_until_at, lost_reason, created_at, updated_at, version";

function emptyCounts() {
  return Object.fromEntries(S.BANDS.map((b) => [b, { online: 0, anchoring: 0 }]));
}

function addCount(counts, band, state, n) {
  if (!counts[band]) counts[band] = { online: 0, anchoring: 0 };
  if (state === S.ONLINE) counts[band].online += n;
  else if (state === S.ANCHORING) counts[band].anchoring += n;
}

function readPassState(db, opts) {
  if (txMissing(db)) return TX_REQUIRED;
  const limit = opts && opts.limit;
  const lostSince = opts && opts.lostSince;
  if (!Number.isSafeInteger(limit) || limit < 1) return invalid("limit");
  if (!Number.isSafeInteger(lostSince)) return invalid("lostSince");
  const rows = stmt(db, `SELECT ${COLUMNS} FROM ${T} WHERE ${LIVE_SQL} ORDER BY civil_id LIMIT ?`).all(limit);
  const lost = stmt(db, `SELECT system_id, MAX(updated_at) AS at FROM ${T} WHERE state = '${S.DESTROYED}' `
    + "AND updated_at >= ? GROUP BY system_id ORDER BY system_id LIMIT ?").all(lostSince, limit);
  return { ok: true, live: rows.map(toRow), lostAt: new Map(lost.map((r) => [Number(r.system_id), Number(r.at)])) };
}

function maxSeq(db, factionId) {
  if (txMissing(db)) return TX_REQUIRED;
  if (!isId(factionId)) return invalid("factionId");
  const r = stmt(db, `SELECT MAX(seq) AS seq FROM ${T} WHERE owner_faction_id = ?`).get(factionId);
  return { ok: true, seq: r && r.seq !== null && r.seq !== undefined ? Number(r.seq) : 0 };
}

function countFactionBands(db, factionId) {
  if (txMissing(db)) return TX_REQUIRED;
  if (!isId(factionId)) return invalid("factionId");
  const counts = emptyCounts();
  for (const r of stmt(db, `SELECT band, state, COUNT(*) AS n FROM ${T} WHERE owner_faction_id = ? AND ${LIVE_SQL} `
    + "GROUP BY band, state").all(factionId)) {
    addCount(counts, r.band, r.state, Number(r.n));
  }
  return { ok: true, counts };
}

function countLiveInSystem(db, systemId) {
  if (txMissing(db)) return TX_REQUIRED;
  if (!isId(systemId)) return invalid("systemId");
  const r = stmt(db, `SELECT COUNT(*) AS n FROM ${T} WHERE system_id = ? AND ${LIVE_SQL}`).get(systemId);
  return { ok: true, count: Number(r.n) };
}

function lastDestroyedInSystem(db, systemId) {
  if (txMissing(db)) return TX_REQUIRED;
  if (!isId(systemId)) return invalid("systemId");
  const r = stmt(db, `SELECT MAX(updated_at) AS at FROM ${T} WHERE system_id = ? AND state = '${S.DESTROYED}'`)
    .get(systemId);
  return { ok: true, at: r && r.at !== null && r.at !== undefined ? Number(r.at) : null };
}

function countLiveTotal(db) {
  if (txMissing(db)) return TX_REQUIRED;
  const r = stmt(db, `SELECT COUNT(*) AS n FROM ${T} WHERE ${LIVE_SQL}`).get();
  return { ok: true, count: Number(r.n) };
}

function countForUpkeep(db, factionId) {
  if (txMissing(db)) return TX_REQUIRED;
  if (!isId(factionId)) return invalid("factionId");
  let online = 0;
  let anchoring = 0;
  let refineries = 0;
  for (const r of stmt(db, `SELECT state, role, COUNT(*) AS n FROM ${T} WHERE owner_faction_id = ? AND ${LIVE_SQL} `
    + "GROUP BY state, role").all(factionId)) {
    const n = Number(r.n);
    if (r.state === S.ONLINE) {
      online += n;
      if (r.role === REFINERY_ROLE) refineries += n;
    } else if (r.state === S.ANCHORING) anchoring += n;
  }
  return { ok: true, online, anchoring, refineries };
}

function insert(db, rec) {
  if (txMissing(db)) return TX_REQUIRED;
  if (!rec || !isId(rec.factionId) || !Number.isSafeInteger(rec.seq) || rec.seq < 1) return invalid("factionId/seq");
  if (!isId(rec.corporationId) || !isId(rec.systemId) || !isId(rec.typeId)) return invalid("corporation/system/type");
  if (!S.BANDS.includes(rec.band) || !S.ROLES.includes(rec.role) || !S.FAMILIES.includes(rec.family)) {
    return invalid("band/role/family");
  }
  if (!S.LIVE_STATES.includes(rec.state) || !isTime(rec.now)) return invalid("state/now");
  const until = rec.state === S.ANCHORING ? rec.stateUntilAt : null;
  if (rec.state === S.ANCHORING && !isTime(until)) return invalid("stateUntilAt");
  const civilId = S.civilIdOf(rec.factionId, rec.seq);
  stmt(db, `INSERT INTO ${T} (civil_id, owner_faction_id, seq, owner_corporation_id, system_id, band, role, `
    + "structure_family, type_id, name, state, state_until_at, lost_reason, evejs_item_id, rigs_fitted_at, "
    + "created_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL, NULL, ?, ?, 1)")
    .run(civilId, rec.factionId, rec.seq, rec.corporationId, rec.systemId, rec.band, rec.role, rec.family,
      rec.typeId, rec.state, until, rec.now, rec.now);
  return { ok: true, civilId };
}

function transitionOnline(db, civilId, version, now) {
  if (txMissing(db)) return TX_REQUIRED;
  if (typeof civilId !== "string" || civilId === "" || !Number.isSafeInteger(version) || !isTime(now)) {
    return invalid("civilId/version/now");
  }
  const info = stmt(db, `UPDATE ${T} SET state = '${S.ONLINE}', state_until_at = NULL, updated_at = ?, `
    + `version = version + 1 WHERE civil_id = ? AND version = ? AND state = '${S.ANCHORING}' `
    + "AND state_until_at <= ?").run(now, civilId, version, now);
  return { ok: true, changed: Number(info.changes) === 1 };
}

function transitionLost(db, civilId, version, reason, now) {
  if (txMissing(db)) return TX_REQUIRED;
  if (typeof civilId !== "string" || civilId === "" || !Number.isSafeInteger(version) || !isTime(now)) {
    return invalid("civilId/version/now");
  }
  if (!S.LOST_REASONS.includes(reason)) return invalid("reason");
  const info = stmt(db, `UPDATE ${T} SET state = '${S.DESTROYED}', state_until_at = NULL, lost_reason = ?, `
    + `updated_at = ?, version = version + 1 WHERE civil_id = ? AND version = ? AND ${LIVE_SQL}`)
    .run(reason, now, civilId, version);
  return { ok: true, changed: Number(info.changes) === 1 };
}

function listForView(db, limit) {
  if (txMissing(db)) return TX_REQUIRED;
  if (!Number.isSafeInteger(limit) || limit < 1) return invalid("limit");
  const rows = stmt(db, `SELECT ${COLUMNS} FROM ${T} WHERE ${LIVE_SQL} ORDER BY owner_faction_id, seq LIMIT ?`)
    .all(limit);
  return { ok: true, rows: rows.map(toRow) };
}

module.exports = { readPassState, maxSeq, countFactionBands, countLiveInSystem, lastDestroyedInSystem,
  countLiveTotal, countForUpkeep, insert, transitionOnline, transitionLost, listForView, emptyCounts, addCount };
