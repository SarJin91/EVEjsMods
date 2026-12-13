"use strict";

const { toBind } = require("../persistence/repository");
const S = require("./schema");

const TX_REQUIRED = Object.freeze({ ok: false, reason: "TX_REQUIRED" });
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isText = (v, max) => typeof v === "string" && v.length >= 1 && v.length <= max;
const isVec = (p) => p !== null && typeof p === "object" && [p.x, p.y, p.z].every(Number.isFinite);
const invalid = (detail) => ({ ok: false, reason: "INVALID_INPUT", detail });
const txMissing = (tx) => !tx || tx.inTransaction !== true;
const ACTIVE_SQL = `(${S.ACTIVE_STATES.map((s) => `'${s}'`).join(",")})`;
const STANDING_SQL = `(${S.STANDING_STATES.map((s) => `'${s}'`).join(",")})`;

function toTower(row) {
  return Object.freeze({
    towerId: row.id, requestKey: row.request_key, factionId: row.faction_id, ownerCorpId: row.owner_corp_id,
    systemId: row.system_id, anchorKind: row.anchor_kind, anchorId: row.anchor_id,
    position: Object.freeze({ x: row.pos_x, y: row.pos_y, z: row.pos_z }), towerTypeId: row.tower_type_id,
    size: row.size, elite: row.elite === 1, itemId: row.item_id, state: row.state,
    reinforcedUntil: row.reinforced_until, suppliedUntil: row.supplied_until, costIsk: row.cost_isk,
    endReason: row.end_reason, endedAt: row.ended_at, lootKey: row.loot_key, createdAt: row.created_at,
    updatedAt: row.updated_at, version: row.version,
  });
}

function toModule(row) {
  return Object.freeze({ towerId: row.tower_id, slot: row.slot, typeId: row.type_id, itemId: row.item_id,
    ammoTypeId: row.ammo_type_id });
}

function validTower(t) {
  return Boolean(t) && isId(t.towerId) && isId(t.version) && S.STATES.includes(t.state);
}

function createFactionPosRepository(deps) {
  const journal = deps && deps.journal;
  if (!journal || typeof journal.applyOnce !== "function") throw new TypeError("factionPosRepository: journal");
  const cache = new WeakMap();

  function stmts(db) {
    let s = cache.get(db);
    if (s) return s;
    const T = S.TOWERS_TABLE;
    const M = S.MODULES_TABLE;
    s = {
      byId: db.prepare(`SELECT * FROM ${T} WHERE id = ?`),
      byRequest: db.prepare(`SELECT * FROM ${T} WHERE request_key = ?`),
      insert: db.prepare(`INSERT INTO ${T} (request_key, faction_id, owner_corp_id, system_id, anchor_kind, anchor_id,
        pos_x, pos_y, pos_z, tower_type_id, size, elite, item_id, state, reinforced_until, supplied_until, cost_isk,
        end_reason, ended_at, loot_key, created_at, updated_at, version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '${S.PENDING_DEPLOY}', NULL, NULL, ?, NULL, NULL, NULL, ?, ?,
        1)`),
      upsertModule: db.prepare(`INSERT INTO ${M} (tower_id, slot, type_id, item_id, ammo_type_id)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT (tower_id, slot) DO UPDATE SET item_id = excluded.item_id`),
      modules: db.prepare(`SELECT * FROM ${M} WHERE tower_id = ? ORDER BY slot`),
      activate: db.prepare(`UPDATE ${T} SET state = '${S.ONLINE}', item_id = ?, updated_at = ?,
        version = version + 1 WHERE id = ? AND version = ? AND state = '${S.PENDING_DEPLOY}'`),
      move: db.prepare(`UPDATE ${T} SET state = ?, reinforced_until = ?, updated_at = ?, version = version + 1
        WHERE id = ? AND version = ? AND state = ?`),
      finish: db.prepare(`UPDATE ${T} SET state = ?, end_reason = ?, ended_at = ?, updated_at = ?,
        version = version + 1 WHERE id = ? AND version = ? AND state = ?`),
      countWorld: db.prepare(`SELECT count(*) AS n FROM ${T} WHERE state IN ${ACTIVE_SQL}`),
      countFaction: db.prepare(`SELECT count(*) AS n FROM ${T} WHERE faction_id = ? AND state IN ${ACTIVE_SQL}`),
      countSystem: db.prepare(`SELECT count(*) AS n FROM ${T} WHERE system_id = ? AND state IN ${ACTIVE_SQL}`),
      cooldown: db.prepare(`SELECT until_ms FROM ${S.COOLDOWNS_TABLE} WHERE system_id = ?`),
      anchors: db.prepare(`SELECT anchor_kind, anchor_id FROM ${T} WHERE system_id = ? AND state IN ${ACTIVE_SQL}
        ORDER BY id`),
      listStanding: db.prepare(`SELECT * FROM ${T} WHERE state IN ${STANDING_SQL} AND id > ? ORDER BY id LIMIT ?`),
      listPending: db.prepare(`SELECT * FROM ${T} WHERE state = '${S.PENDING_DEPLOY}' AND created_at <= ?
        AND id > ? ORDER BY id LIMIT ?`),
    };
    cache.set(db, s);
    return s;
  }

  const unwrap = (result) => (result.reason === "APPLY_REFUSED" ? result.refusal : result);

  function reread(tx, towerId) {
    const row = stmts(tx).byId.get(toBind(towerId));
    return row ? toTower(row) : null;
  }

  function getById(tx, towerId) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(towerId)) return invalid("towerId");
    return { ok: true, tower: reread(tx, towerId) };
  }

  function getByRequestKey(tx, requestKey) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isText(requestKey, S.MAX_REQUEST_KEY_LENGTH)) return invalid("requestKey");
    const row = stmts(tx).byRequest.get(requestKey);
    return { ok: true, tower: row ? toTower(row) : null };
  }

  function listModules(tx, towerId) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(towerId)) return invalid("towerId");
    return { ok: true, modules: stmts(tx).modules.all(toBind(towerId)).map(toModule) };
  }

  function countActive(tx, opts) {
    if (txMissing(tx)) return TX_REQUIRED;
    const o = opts || {};
    if (!isId(o.factionId) || !isId(o.systemId)) return invalid("count");
    const s = stmts(tx);
    return { ok: true, counts: { world: Number(s.countWorld.get().n),
      faction: Number(s.countFaction.get(toBind(o.factionId)).n),
      system: Number(s.countSystem.get(toBind(o.systemId)).n) } };
  }

  function cooldownUntil(tx, systemId) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(systemId)) return invalid("systemId");
    const row = stmts(tx).cooldown.get(toBind(systemId));
    return { ok: true, untilMs: row ? row.until_ms : null };
  }

  function listActiveAnchors(tx, systemId) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(systemId)) return invalid("systemId");
    return { ok: true, anchors: stmts(tx).anchors.all(toBind(systemId)).map((r) => Object.freeze({
      anchorKind: r.anchor_kind, anchorId: Number(r.anchor_id) })) };
  }

  function validPending(spec) {
    return Boolean(spec) && isText(spec.requestKey, S.MAX_REQUEST_KEY_LENGTH) && isId(spec.factionId)
      && isId(spec.ownerCorpId) && isId(spec.systemId) && S.ANCHOR_KINDS.includes(spec.anchorKind)
      && isId(spec.anchorId) && isVec(spec.position) && isId(spec.towerTypeId) && S.SIZES.includes(spec.size)
      && typeof spec.elite === "boolean" && isCount(spec.costIsk) && isTime(spec.at);
  }

  function validModules(list) {
    return Array.isArray(list) && list.length > 0 && list.every((m) => m && isCount(m.slot) && isId(m.typeId)
      && (m.ammoTypeId === null || isId(m.ammoTypeId)) && isId(m.itemId))
      && new Set(list.map((m) => m.slot)).size === list.length;
  }

  function insertPending(tx, spec) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!validPending(spec)) return invalid("spec");
    const s = stmts(tx);
    const prior = s.byRequest.get(spec.requestKey);
    if (prior) return { ok: true, duplicate: true, tower: toTower(prior) };
    const info = s.insert.run(spec.requestKey, toBind(spec.factionId), toBind(spec.ownerCorpId),
      toBind(spec.systemId), spec.anchorKind, toBind(spec.anchorId), spec.position.x, spec.position.y,
      spec.position.z, toBind(spec.towerTypeId), spec.size, toBind(spec.elite ? 1 : 0), toBind(spec.costIsk),
      toBind(spec.at), toBind(spec.at));
    const towerId = Number(info.lastInsertRowid);
    return { ok: true, duplicate: false, tower: reread(tx, towerId) };
  }

  function versioned(tx, tower, key, eventType, payload, write) {
    const r = journal.applyOnce(tx, { key, aggregate: { type: S.AGGREGATE, id: String(tower.towerId) }, eventType,
      payload }, (db) => {
      const out = write(stmts(db), db);
      if (out && out.ok === false) return out;
      return { ok: true };
    });
    if (!r.ok) return unwrap(r);
    return { ok: true, duplicate: r.duplicate === true, tower: reread(tx, tower.towerId) };
  }

  const conflict = (s, towerId) => {
    const row = s.byId.get(toBind(towerId));
    return row ? { ok: false, reason: "VERSION_CONFLICT", actual: row.state, actualVersion: row.version }
      : { ok: false, reason: "ROW_NOT_FOUND", towerId };
  };

  function activate(tx, change) {
    if (txMissing(tx)) return TX_REQUIRED;
    const c = change || {};
    const t = c.tower;
    if (!validTower(t) || t.state !== S.PENDING_DEPLOY || !isId(c.itemId) || !isTime(c.at)
      || !validModules(c.modules)) return invalid("activate");
    const payload = { towerId: t.towerId, from: t.state, to: S.ONLINE, itemId: c.itemId,
      modules: c.modules.map((m) => ({ slot: m.slot, itemId: m.itemId })) };
    return versioned(tx, t, S.stateKey(t.towerId, t.version), S.EVENT_STATE, payload, (s) => {
      if (s.activate.run(toBind(c.itemId), toBind(c.at), toBind(t.towerId), toBind(t.version)).changes !== 1) {
        return conflict(s, t.towerId);
      }
      for (const m of c.modules) {
        s.upsertModule.run(toBind(t.towerId), toBind(m.slot), toBind(m.typeId), toBind(m.itemId),
          m.ammoTypeId === null ? null : toBind(m.ammoTypeId));
      }
      return { ok: true };
    });
  }

  function transition(tx, change) {
    if (txMissing(tx)) return TX_REQUIRED;
    const c = change || {};
    const t = c.tower;
    if (!validTower(t) || !isTime(c.at)) return invalid("transition");
    const edges = S.TRANSITIONS[t.state];
    if (!edges.includes(c.to) || S.END_STATES.includes(c.to) || c.to === S.ONLINE && t.state === S.PENDING_DEPLOY) {
      return { ok: false, reason: "TRANSITION_INVALID", from: t.state, to: c.to };
    }
    const until = c.to === S.REINFORCED ? c.reinforcedUntil : null;
    if (c.to === S.REINFORCED && !isTime(until)) return invalid("reinforcedUntil");
    const payload = { towerId: t.towerId, from: t.state, to: c.to, reinforcedUntil: until };
    return versioned(tx, t, S.stateKey(t.towerId, t.version), S.EVENT_STATE, payload, (s) => (
      s.move.run(c.to, until === null ? null : toBind(until), toBind(c.at), toBind(t.towerId), toBind(t.version),
        t.state).changes === 1 ? { ok: true } : conflict(s, t.towerId)));
  }

  function end(tx, change, settle) {
    if (txMissing(tx)) return TX_REQUIRED;
    const c = change || {};
    const t = c.tower;
    if (!validTower(t) || !isTime(c.at) || !S.END_REASONS.includes(c.reason)) return invalid("end");
    if (settle !== undefined && typeof settle !== "function") return invalid("settle");
    if (!S.TRANSITIONS[t.state].includes(c.to) || !S.END_STATES.includes(c.to)) {
      return { ok: false, reason: "TRANSITION_INVALID", from: t.state, to: c.to };
    }
    const payload = { towerId: t.towerId, from: t.state, to: c.to, reason: c.reason };
    return versioned(tx, t, S.endKey(t.towerId), S.EVENT_END, payload, (s, db) => {
      if (s.finish.run(c.to, c.reason, toBind(c.at), toBind(c.at), toBind(t.towerId), toBind(t.version),
        t.state).changes !== 1) return conflict(s, t.towerId);
      return settle === undefined ? { ok: true } : settle(db);
    });
  }

  function listStanding(tx, opts) {
    if (txMissing(tx)) return TX_REQUIRED;
    const o = opts || {};
    if (!isCount(o.afterId) || !isId(o.limit)) return invalid("list");
    const rows = stmts(tx).listStanding.all(toBind(o.afterId), toBind(o.limit + 1));
    return { ok: true, towers: rows.slice(0, o.limit).map(toTower), truncated: rows.length > o.limit };
  }

  function listPendingBefore(tx, opts) {
    if (txMissing(tx)) return TX_REQUIRED;
    const o = opts || {};
    if (!isTime(o.createdBefore) || !isCount(o.afterId) || !isId(o.limit)) return invalid("pending");
    const rows = stmts(tx).listPending.all(toBind(o.createdBefore), toBind(o.afterId), toBind(o.limit + 1));
    return { ok: true, towers: rows.slice(0, o.limit).map(toTower), truncated: rows.length > o.limit };
  }

  return Object.freeze({ getById, getByRequestKey, listModules, countActive, cooldownUntil, listActiveAnchors,
    insertPending, activate, transition, end, listStanding, listPendingBefore });
}

module.exports = { createFactionPosRepository, toTower };
