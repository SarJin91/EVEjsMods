"use strict";

const { toBind } = require("../persistence/repository");
const S = require("./schema");
const { decodeSpec, encodeSpec } = require("./policy");

const TX_REQUIRED = Object.freeze({ ok: false, reason: "TX_REQUIRED" });
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isFleetId = (v) => typeof v === "string" && v.length >= 1 && v.length <= S.MAX_FLEET_ID_LENGTH;
const invalid = (detail) => ({ ok: false, reason: "INVALID_INPUT", detail });
const txMissing = (tx) => !tx || tx.inTransaction !== true;

function toPost(row) {
  return Object.freeze({
    postId: Number(row.post_id), anchorKind: row.anchor_kind, anchorRef: Number(row.anchor_ref),
    factionId: Number(row.faction_id), systemId: Number(row.system_id), fleetId: row.fleet_id, state: row.state,
    spec: decodeSpec(row.spec_json), refillAfter: row.refill_after === null ? null : Number(row.refill_after),
    createdAt: Number(row.created_at), updatedAt: Number(row.updated_at), version: Number(row.version),
  });
}

function validPost(p) {
  return Boolean(p) && isId(p.postId) && isId(p.version) && S.STATES.includes(p.state);
}

function createGuardPostsRepository(deps) {
  const journal = deps && deps.journal;
  if (!journal || typeof journal.applyOnce !== "function") throw new TypeError("guardPostsRepository: journal");
  const cache = new WeakMap();

  function stmts(db) {
    let s = cache.get(db);
    if (s) return s;
    const T = S.POSTS_TABLE;
    s = {
      byId: db.prepare(`SELECT * FROM ${T} WHERE post_id = ?`),
      byAnchor: db.prepare(`SELECT * FROM ${T} WHERE anchor_kind = ? AND anchor_ref = ? AND state <> '${S.CLOSED}'`),
      insert: db.prepare(`INSERT INTO ${T} (anchor_kind, anchor_ref, faction_id, system_id, fleet_id, state, spec_json,
        refill_after, created_at, updated_at, version) VALUES (?, ?, ?, ?, NULL, '${S.FORMING}', ?, NULL, ?, ?, 1)`),
      move: db.prepare(`UPDATE ${T} SET state = ?, fleet_id = ?, refill_after = ?, updated_at = ?,
        version = version + 1 WHERE post_id = ? AND version = ? AND state = ?`),
      listOpen: db.prepare(`SELECT * FROM ${T} WHERE state <> '${S.CLOSED}' AND post_id > ? ORDER BY post_id
        LIMIT ?`),
      listFaction: db.prepare(`SELECT * FROM ${T} WHERE faction_id = ? AND state <> '${S.CLOSED}' AND post_id > ?
        ORDER BY post_id LIMIT ?`),
      posted: db.prepare(`SELECT fleet_id, faction_id FROM ${T} WHERE state <> '${S.CLOSED}'
        AND fleet_id IS NOT NULL ORDER BY post_id`),
      guarded: db.prepare(`SELECT * FROM ${T} WHERE system_id = ? AND state IN ('${S.HELD}', '${S.UNDERSTRENGTH}')
        AND fleet_id IS NOT NULL ORDER BY post_id LIMIT ?`),
    };
    cache.set(db, s);
    return s;
  }

  const unwrap = (result) => (result.reason === "APPLY_REFUSED" ? result.refusal : result);

  function reread(tx, postId) {
    const row = stmts(tx).byId.get(toBind(postId));
    return row ? toPost(row) : null;
  }

  function getById(tx, postId) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(postId)) return invalid("postId");
    return { ok: true, post: reread(tx, postId) };
  }

  function getOpenByAnchor(tx, anchorKind, anchorRef) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!S.ANCHOR_KINDS.includes(anchorKind) || !isId(anchorRef)) return invalid("anchor");
    const row = stmts(tx).byAnchor.get(anchorKind, toBind(anchorRef));
    return { ok: true, post: row ? toPost(row) : null };
  }

  function insertForming(tx, spec) {
    if (txMissing(tx)) return TX_REQUIRED;
    const s0 = spec || {};
    if (!S.ANCHOR_KINDS.includes(s0.anchorKind) || !isId(s0.anchorRef) || !isId(s0.factionId)
      || !isId(s0.systemId) || !isTime(s0.at)) return invalid("spec");
    const text = encodeSpec(s0.spec);
    if (text === null) return invalid("spec_json");
    const s = stmts(tx);
    const prior = s.byAnchor.get(s0.anchorKind, toBind(s0.anchorRef));
    if (prior) return { ok: true, duplicate: true, post: toPost(prior) };
    const info = s.insert.run(s0.anchorKind, toBind(s0.anchorRef), toBind(s0.factionId), toBind(s0.systemId), text,
      toBind(s0.at), toBind(s0.at));
    return { ok: true, duplicate: false, post: reread(tx, Number(info.lastInsertRowid)) };
  }

  function transition(tx, change) {
    if (txMissing(tx)) return TX_REQUIRED;
    const c = change || {};
    const p = c.post;
    if (!validPost(p) || !isTime(c.at)) return invalid("transition");
    if (!S.TRANSITIONS[p.state].includes(c.to)) return { ok: false, reason: "TRANSITION_INVALID", from: p.state,
      to: c.to };
    const fleetId = c.fleetId === null ? null : c.fleetId;
    if (fleetId !== null && !isFleetId(fleetId)) return invalid("fleetId");
    const refillAfter = c.refillAfter === null || c.refillAfter === undefined ? null : c.refillAfter;
    if (refillAfter !== null && !isTime(refillAfter)) return invalid("refillAfter");
    const payload = { postId: p.postId, from: p.state, to: c.to, fleetId, refillAfter };
    const r = journal.applyOnce(tx, { key: S.stateKey(p.postId, p.version), aggregate: { type: S.AGGREGATE,
      id: String(p.postId) }, eventType: S.EVENT_STATE, payload }, (db) => {
      const st = stmts(db);
      if (st.move.run(c.to, fleetId, refillAfter === null ? null : toBind(refillAfter), toBind(c.at),
        toBind(p.postId), toBind(p.version), p.state).changes === 1) return { ok: true };
      const row = st.byId.get(toBind(p.postId));
      return row ? { ok: false, reason: "VERSION_CONFLICT", actual: row.state, actualVersion: Number(row.version) }
        : { ok: false, reason: "ROW_NOT_FOUND", postId: p.postId };
    });
    if (!r.ok) return unwrap(r);
    return { ok: true, duplicate: r.duplicate === true, post: reread(tx, p.postId) };
  }

  function listOpen(tx, opts) {
    if (txMissing(tx)) return TX_REQUIRED;
    const o = opts || {};
    if (!isCount(o.afterId) || !isId(o.limit)) return invalid("list");
    const rows = stmts(tx).listOpen.all(toBind(o.afterId), toBind(o.limit + 1));
    return { ok: true, posts: rows.slice(0, o.limit).map(toPost), truncated: rows.length > o.limit };
  }

  function listOpenForFaction(tx, factionId, opts) {
    if (txMissing(tx)) return TX_REQUIRED;
    const o = opts || {};
    if (!isId(factionId) || !isCount(o.afterId) || !isId(o.limit)) return invalid("faction");
    const rows = stmts(tx).listFaction.all(toBind(factionId), toBind(o.afterId), toBind(o.limit + 1));
    return { ok: true, posts: rows.slice(0, o.limit).map(toPost), truncated: rows.length > o.limit };
  }

  function listPostedFleets(tx) {
    if (txMissing(tx)) return TX_REQUIRED;
    return { ok: true, entries: stmts(tx).posted.all().map((r) => ({ fleetId: r.fleet_id,
      factionId: Number(r.faction_id) })) };
  }

  function listGuardedInSystem(tx, systemId, limit) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(systemId) || !isId(limit)) return invalid("system");
    const rows = stmts(tx).guarded.all(toBind(systemId), toBind(limit));
    return { ok: true, posts: rows.map(toPost).filter((p) => p.spec !== null) };
  }

  return Object.freeze({ getById, getOpenByAnchor, insertForming, transition, listOpen, listOpenForFaction,
    listPostedFleets, listGuardedInSystem });
}

module.exports = { createGuardPostsRepository, toPost };
