"use strict";

const { defineTable, updateWithVersion, toBind, stateListSql } = require("../../persistence/repository");
const S = require("./schema");

const TX_REQUIRED = Object.freeze({ ok: false, reason: "TX_REQUIRED" });
const DEPOTS = defineTable({ name: S.DEPOTS_TABLE, idColumn: "depot_id",
  columns: ["unit_price_isk", "state", "close_reason", "stock_units", "reserved_units", "sold_units_total",
    "sold_isk_total", "updated_at"] });
const SALES = defineTable({ name: S.SALES_TABLE, idColumn: "sale_id",
  columns: ["state", "fail_reason", "delivery_plan", "delivered_units", "attempts", "next_step_at", "updated_at"] });
const SALE_ID_RE = /^[A-Za-z0-9:_-]+$/;

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isKey = (v) => typeof v === "string" && v !== "";
const isSaleId = (v) => typeof v === "string" && v.length <= S.MAX_SALE_ID_LENGTH && SALE_ID_RE.test(v);
const isReason = (v) => v === null || (typeof v === "string" && v !== "" && v.length <= S.MAX_REASON_LENGTH);
const invalid = (detail) => ({ ok: false, reason: "FUEL_DEPOT_INVALID_INPUT", detail });
const txMissing = (tx) => !tx || tx.inTransaction !== true;
const addTotal = (total, n) => Math.min(Number.MAX_SAFE_INTEGER, total + n);
const numOrNull = (v) => (v === null ? null : Number(v));

function toDepot(row) {
  return Object.freeze({
    depotId: Number(row.depot_id), kind: row.kind, anchorKind: row.anchor_kind, anchorId: Number(row.anchor_id),
    systemId: Number(row.system_id), ownerCharacterId: numOrNull(row.owner_character_id),
    factionId: numOrNull(row.faction_id), unitPriceIsk: Number(row.unit_price_isk), state: row.state,
    closeReason: row.close_reason, stockUnits: numOrNull(row.stock_units), reservedUnits: Number(row.reserved_units),
    soldUnitsTotal: Number(row.sold_units_total), soldIskTotal: Number(row.sold_isk_total),
    openedAt: Number(row.opened_at), updatedAt: Number(row.updated_at), version: Number(row.version),
  });
}

function decodePlan(text) {
  if (text === null) return null;
  try {
    const plan = JSON.parse(text);
    return Array.isArray(plan) ? Object.freeze(plan.map((l) => Object.freeze({ ...l }))) : null;
  } catch {
    return null;
  }
}

function toSale(row) {
  return Object.freeze({
    saleId: row.sale_id, depotId: Number(row.depot_id), buyerKind: row.buyer_kind, buyerId: Number(row.buyer_id),
    buyerShipId: numOrNull(row.buyer_ship_id), typeId: Number(row.type_id), units: Number(row.units),
    unitPriceIsk: Number(row.unit_price_isk), iskTotal: Number(row.isk_total), state: row.state,
    failReason: row.fail_reason, deliveryPlan: decodePlan(row.delivery_plan),
    deliveredUnits: row.delivered_units === undefined ? null : numOrNull(row.delivered_units),
    attempts: Number(row.attempts),
    nextStepAt: Number(row.next_step_at), createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
    version: Number(row.version),
  });
}

function createFuelDepotsRepository(deps) {
  const journal = deps && deps.journal;
  if (!journal || typeof journal.applyOnce !== "function") throw new TypeError("fuelDepotsRepository: journal");
  const limitsOf = typeof (deps && deps.limits) === "function" ? deps.limits : () => (deps && deps.limits) || {};
  const cache = new WeakMap();

  function stmts(db) {
    let s = cache.get(db);
    if (s) return s;
    const D = S.DEPOTS_TABLE;
    const T = S.SALES_TABLE;
    s = {
      depotById: db.prepare(`SELECT * FROM ${D} WHERE depot_id = ?`),
      openByAnchor: db.prepare(`SELECT * FROM ${D} WHERE anchor_kind = ? AND anchor_id = ? AND state <> 'CLOSED'`),
      lastByAnchor: db.prepare(`SELECT * FROM ${D} WHERE anchor_kind = ? AND anchor_id = ?
        ORDER BY depot_id DESC LIMIT 1`),
      nextDepotId: db.prepare(`SELECT COALESCE(MAX(depot_id), 0) + 1 AS id FROM ${D}`),
      ownerOpen: db.prepare(`SELECT COUNT(*) AS n FROM ${D} WHERE owner_character_id = ? AND state <> 'CLOSED'`),
      worldOpen: db.prepare(`SELECT COUNT(*) AS n FROM ${D} WHERE state <> 'CLOSED'`),
      insertDepot: db.prepare(`INSERT INTO ${D} (depot_id, kind, anchor_kind, anchor_id, system_id, owner_character_id,
        faction_id, unit_price_isk, state, close_reason, stock_units, reserved_units, sold_units_total, sold_isk_total,
        opened_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '${S.OPEN}', NULL, ?, 0, 0, 0, ?, ?, 1)`),
      byOwner: db.prepare(`SELECT * FROM ${D} WHERE owner_character_id = ? AND state <> 'CLOSED'
        ORDER BY depot_id LIMIT ?`),
      allOpen: db.prepare(`SELECT * FROM ${D} WHERE state = '${S.OPEN}' ORDER BY depot_id LIMIT ?`),
      bySystem: new Map(),
      openInRoute: db.prepare(`SELECT d.*, j.key AS route_index FROM json_each(?) j
        JOIN ${D} d ON d.system_id = j.value WHERE d.state = '${S.OPEN}'
        AND (j.key > ? OR (j.key = ? AND d.depot_id > ?)) ORDER BY j.key, d.depot_id LIMIT ?`),
      saleById: db.prepare(`SELECT * FROM ${T} WHERE sale_id = ?`),
      insertSale: db.prepare(`INSERT INTO ${T} (sale_id, depot_id, buyer_kind, buyer_id, buyer_ship_id, type_id, units,
        unit_price_isk, isk_total, state, fail_reason, delivery_plan, attempts, next_step_at, created_at, updated_at,
        version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '${S.RESERVED}', NULL, NULL, 0, ?, ?, ?, 1)`),
      byDepotState: db.prepare(`SELECT * FROM ${T} WHERE depot_id = ? AND state = ? ORDER BY sale_id LIMIT ?`),
      openDueAfter: db.prepare(`SELECT * FROM ${T} WHERE state NOT IN ('DONE','CANCELLED') AND next_step_at <= ?
        AND sale_id > ? ORDER BY sale_id LIMIT ?`),
      recentDone: db.prepare(`SELECT * FROM ${T} WHERE depot_id = ? AND state = '${S.DONE}'
        ORDER BY updated_at DESC LIMIT ?`),
      due: db.prepare(`SELECT * FROM ${T} WHERE state NOT IN ('DONE','CANCELLED') AND next_step_at <= ?
        ORDER BY next_step_at LIMIT ?`),
      prune: db.prepare(`DELETE FROM ${T} WHERE sale_id IN (SELECT sale_id FROM ${T}
        WHERE state IN ('DONE','CANCELLED') AND updated_at < ? ORDER BY updated_at LIMIT ?)`),
      liveAfter: db.prepare(`SELECT * FROM ${D} WHERE state IN ('${S.OPEN}','${S.PAUSED}') AND depot_id > ?
        ORDER BY depot_id LIMIT ?`),
      closedBefore: db.prepare(`SELECT * FROM ${T} WHERE state IN ('DONE','CANCELLED') AND updated_at < ?
        ORDER BY updated_at, sale_id LIMIT ?`),
      deleteClosed: db.prepare(`DELETE FROM ${T} WHERE sale_id = ? AND state IN ('DONE','CANCELLED')`),
      inRangeStates: db.prepare(`SELECT * FROM ${T} WHERE sale_id >= ? AND sale_id < ?
        AND state IN (SELECT value FROM json_each(?)) ORDER BY sale_id LIMIT ?`),
      npcSpentGalaxy: db.prepare(`SELECT COALESCE(SUM(isk_total), 0) AS isk FROM ${T}
        WHERE ${S.NPC_DAY_INDEX_WHERE} AND created_at >= ? AND state <> '${S.CANCELLED}'`),
      npcSpentOwner: db.prepare(`SELECT COALESCE(SUM(s.isk_total), 0) AS isk FROM ${D} d
        JOIN ${T} s ON s.depot_id = d.depot_id WHERE d.owner_character_id = ? AND s.buyer_kind <> 'player'
        AND s.created_at >= ? AND s.state <> '${S.CANCELLED}'`),
    };
    cache.set(db, s);
    return s;
  }

  function bySystemStmt(db, states) {
    const s = stmts(db);
    const list = stateListSql(states, S.DEPOT_STATES);
    let stmt = s.bySystem.get(list);
    if (!stmt) {
      stmt = db.prepare(`SELECT * FROM ${S.DEPOTS_TABLE} WHERE system_id = ? AND state IN ${list}
        ORDER BY depot_id LIMIT ?`);
      s.bySystem.set(list, stmt);
    }
    return stmt;
  }

  const unwrap = (r) => (r.reason === "APPLY_REFUSED" && r.refusal ? r.refusal : r);

  function readDepot(db, depotId) {
    const row = stmts(db).depotById.get(toBind(depotId));
    return row ? toDepot(row) : null;
  }

  function readSale(db, saleId) {
    const row = stmts(db).saleById.get(saleId);
    return row ? toSale(row) : null;
  }

  function validOpenSpec(s0) {
    if (!S.KINDS.includes(s0.kind) || !S.ANCHOR_KINDS.includes(s0.anchorKind) || !isId(s0.anchorId)
      || !isId(s0.systemId) || !isId(s0.unitPriceIsk) || !isTime(s0.at)) return false;
    if (s0.kind === S.KIND_PLAYER) {
      return isId(s0.ownerCharacterId) && s0.factionId === undefined && s0.stockUnits === undefined;
    }
    return isId(s0.factionId) && s0.ownerCharacterId === undefined && isCount(s0.stockUnits);
  }

  function openDepotInTx(tx, spec, key) {
    if (txMissing(tx)) return TX_REQUIRED;
    const s0 = spec || {};
    if (!validOpenSpec(s0) || !isKey(key)) return invalid("open");
    const player = s0.kind === S.KIND_PLAYER;
    const limits = limitsOf();
    const payload = { kind: s0.kind, anchorKind: s0.anchorKind, anchorId: s0.anchorId, systemId: s0.systemId,
      ownerCharacterId: player ? s0.ownerCharacterId : null, factionId: player ? null : s0.factionId,
      unitPriceIsk: s0.unitPriceIsk, stockUnits: player ? null : s0.stockUnits };
    const r = journal.applyOnce(tx, { key, aggregate: { type: S.DEPOT_AGGREGATE, id: `${s0.anchorKind}:${s0.anchorId}` },
      eventType: S.EVENT_OPENED, payload }, (db) => {
      const st = stmts(db);
      const prior = st.openByAnchor.get(s0.anchorKind, toBind(s0.anchorId));
      if (prior) return { ok: false, reason: "DEPOT_EXISTS", depotId: Number(prior.depot_id) };
      if (player && isCount(limits.maxDepotsPerCharacter)
        && Number(st.ownerOpen.get(toBind(s0.ownerCharacterId)).n) >= limits.maxDepotsPerCharacter) {
        return { ok: false, reason: "DEPOT_LIMIT", limit: limits.maxDepotsPerCharacter };
      }
      if (isCount(limits.maxOpenDepots) && Number(st.worldOpen.get().n) >= limits.maxOpenDepots) {
        return { ok: false, reason: "WORLD_LIMIT", limit: limits.maxOpenDepots };
      }
      const depotId = Number(st.nextDepotId.get().id);
      st.insertDepot.run(toBind(depotId), s0.kind, s0.anchorKind, toBind(s0.anchorId), toBind(s0.systemId),
        toBind(payload.ownerCharacterId), toBind(payload.factionId), toBind(s0.unitPriceIsk),
        toBind(payload.stockUnits), toBind(s0.at), toBind(s0.at));
      return { ok: true, depotId };
    });
    if (!r.ok) return unwrap(r);
    if (r.duplicate === true) {
      const row = stmts(tx).lastByAnchor.get(s0.anchorKind, toBind(s0.anchorId));
      return { ok: true, duplicate: true, depot: row ? toDepot(row) : null };
    }
    return { ok: true, duplicate: false, depot: readDepot(tx, r.value.depotId) };
  }

  function changeDepot(tx, c, key, eventType, payload, patchOf) {
    const prior = readDepot(tx, c.depotId);
    if (!prior) return { ok: false, reason: "DEPOT_NOT_FOUND", depotId: c.depotId };
    const r = journal.applyOnce(tx, { key, aggregate: { type: S.DEPOT_AGGREGATE,
      id: `${prior.anchorKind}:${prior.anchorId}` }, eventType, payload }, (db) => {
      const row = readDepot(db, c.depotId);
      if (row.version !== c.expectedVersion) {
        return { ok: false, reason: "VERSION_CONFLICT", expectedVersion: c.expectedVersion, actualVersion: row.version };
      }
      const patch = patchOf(row);
      if (!patch.ok) return patch;
      return updateWithVersion(db, DEPOTS, c.depotId, row.version, { ...patch.patch,
        updated_at: Math.max(row.updatedAt, c.at) });
    });
    if (!r.ok) return unwrap(r);
    return { ok: true, duplicate: r.duplicate === true, depot: readDepot(tx, c.depotId) };
  }

  function setPriceInTx(tx, spec) {
    if (txMissing(tx)) return TX_REQUIRED;
    const c = spec || {};
    if (!isId(c.depotId) || !isId(c.expectedVersion) || !isId(c.unitPriceIsk) || !isTime(c.at)) return invalid("price");
    return changeDepot(tx, c, S.priceKey(c.depotId, c.expectedVersion), S.EVENT_PRICE,
      { depotId: c.depotId, version: c.expectedVersion, unitPriceIsk: c.unitPriceIsk }, (row) => (row.state === S.CLOSED
        ? { ok: false, reason: "DEPOT_CLOSED", depotId: row.depotId }
        : { ok: true, patch: { unit_price_isk: c.unitPriceIsk } }));
  }

  function setStateInTx(tx, spec) {
    if (txMissing(tx)) return TX_REQUIRED;
    const c = spec || {};
    const reason = c.reason === undefined ? null : c.reason;
    if (!isId(c.depotId) || !isId(c.expectedVersion) || !S.DEPOT_STATES.includes(c.to) || !isReason(reason)
      || !isTime(c.at)) return invalid("state");
    return changeDepot(tx, c, S.stateKey(c.depotId, c.expectedVersion), S.EVENT_STATE,
      { depotId: c.depotId, version: c.expectedVersion, to: c.to, reason }, (row) => {
        if (row.state === S.CLOSED) return { ok: false, reason: "DEPOT_CLOSED", depotId: row.depotId };
        if (!S.DEPOT_TRANSITIONS[row.state].includes(c.to)) {
          return { ok: false, reason: "TRANSITION_INVALID", from: row.state, to: c.to };
        }
        return { ok: true, patch: { state: c.to, close_reason: c.to === S.CLOSED ? reason : null } };
      });
  }

  function getDepotInTx(tx, depotId) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(depotId)) return invalid("depotId");
    return { ok: true, depot: readDepot(tx, depotId) };
  }

  function getOpenByAnchorInTx(tx, anchorKind, anchorId) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!S.ANCHOR_KINDS.includes(anchorKind) || !isId(anchorId)) return invalid("anchor");
    const row = stmts(tx).openByAnchor.get(anchorKind, toBind(anchorId));
    return { ok: true, depot: row ? toDepot(row) : null };
  }

  function listBySystemInTx(tx, systemId, opts) {
    if (txMissing(tx)) return TX_REQUIRED;
    const o = opts || {};
    const states = o.states === undefined ? [S.OPEN] : o.states;
    if (!isId(systemId) || !isId(o.limit) || !Array.isArray(states) || states.length === 0
      || !states.every((st) => S.DEPOT_STATES.includes(st))) return invalid("listBySystem");
    const rows = bySystemStmt(tx, states).all(toBind(systemId), toBind(o.limit + 1));
    return { ok: true, depots: rows.slice(0, o.limit).map(toDepot), truncated: rows.length > o.limit };
  }

  function listOpenInTx(tx, opts) {
    if (txMissing(tx)) return TX_REQUIRED;
    const o = opts || {};
    if (!isId(o.limit)) return invalid("listOpen");
    const rows = stmts(tx).allOpen.all(toBind(o.limit + 1));
    return { ok: true, depots: rows.slice(0, o.limit).map(toDepot), truncated: rows.length > o.limit };
  }

  function listOpenInSystemsInTx(tx, systemIds, opts) {
    if (txMissing(tx)) return TX_REQUIRED;
    const o = opts || {};
    const after = o.after === undefined ? { index: 0, depotId: 0 } : o.after;
    if (!Array.isArray(systemIds) || systemIds.length === 0 || !systemIds.every(isId) || !isId(o.limit)
      || !after || !Number.isSafeInteger(after.index) || after.index < 0
      || !Number.isSafeInteger(after.depotId) || after.depotId < 0) {
      return invalid("listOpenInSystems");
    }
    const rows = stmts(tx).openInRoute.all(JSON.stringify(systemIds), toBind(after.index), toBind(after.index),
      toBind(after.depotId), toBind(o.limit + 1));
    const page = rows.slice(0, o.limit);
    return { ok: true, depots: page.map(toDepot), routeIndexes: page.map((row) => Number(row.route_index)),
      truncated: rows.length > o.limit };
  }

  function listByOwnerInTx(tx, characterId, opts) {
    if (txMissing(tx)) return TX_REQUIRED;
    const o = opts || {};
    if (!isId(characterId) || !isId(o.limit)) return invalid("listByOwner");
    const rows = stmts(tx).byOwner.all(toBind(characterId), toBind(o.limit + 1));
    return { ok: true, depots: rows.slice(0, o.limit).map(toDepot), truncated: rows.length > o.limit };
  }

  function listRecentDoneByDepotInTx(tx, depotId, limit) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(depotId) || !isId(limit)) return invalid("recentDone");
    return { ok: true, sales: stmts(tx).recentDone.all(toBind(depotId), toBind(limit)).map(toSale) };
  }

  function listSalesByDepotStateInTx(tx, depotId, state, limit) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isId(depotId) || !S.SALE_STATES.includes(state) || !isId(limit)) return invalid("salesByDepot");
    const rows = stmts(tx).byDepotState.all(toBind(depotId), state, toBind(limit + 1));
    return { ok: true, sales: rows.slice(0, limit).map(toSale), truncated: rows.length > limit };
  }

  function listOpenDueSalesAfterInTx(tx, at, afterSaleId, limit) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isTime(at) || (afterSaleId !== "" && !isSaleId(afterSaleId)) || !isId(limit)) return invalid("openDueAfter");
    const rows = stmts(tx).openDueAfter.all(toBind(at), afterSaleId, toBind(limit + 1));
    return { ok: true, sales: rows.slice(0, limit).map(toSale), truncated: rows.length > limit };
  }

  function listSalesByPrefixInTx(tx, prefix, states, limit) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (typeof prefix !== "string" || !prefix.endsWith(":") || !isSaleId(`${prefix}0`) || !Array.isArray(states)
      || states.length === 0 || !states.every((st) => S.SALE_STATES.includes(st)) || !isId(limit)) {
      return invalid("salesByPrefix");
    }
    const upper = `${prefix.slice(0, -1)};`;
    const rows = stmts(tx).inRangeStates.all(prefix, upper, JSON.stringify(states), toBind(limit + 1));
    return { ok: true, sales: rows.slice(0, limit).map(toSale), truncated: rows.length > limit };
  }

  function getSaleInTx(tx, saleId) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isSaleId(saleId)) return invalid("saleId");
    return { ok: true, sale: readSale(tx, saleId) };
  }

  function validSale(s0) {
    return isSaleId(s0.saleId) && isId(s0.depotId) && S.BUYER_KINDS.includes(s0.buyerKind) && isId(s0.buyerId)
      && (s0.buyerShipId === undefined || s0.buyerShipId === null || isId(s0.buyerShipId)) && isId(s0.typeId)
      && isId(s0.units) && isId(s0.unitPriceIsk) && Number.isSafeInteger(s0.units * s0.unitPriceIsk)
      && isTime(s0.at) && (s0.nextStepAt === undefined || isTime(s0.nextStepAt));
  }

  function insertSaleInTx(tx, sale, key) {
    if (txMissing(tx)) return TX_REQUIRED;
    const s0 = sale || {};
    if (!validSale(s0) || !isKey(key)) return invalid("sale");
    const existing = readSale(tx, s0.saleId);
    if (existing) return { ok: true, duplicate: true, sale: existing };
    const depot = readDepot(tx, s0.depotId);
    if (!depot) return { ok: false, reason: "DEPOT_NOT_FOUND", depotId: s0.depotId };
    const iskTotal = s0.units * s0.unitPriceIsk;
    const payload = { saleId: s0.saleId, depotId: s0.depotId, from: null, to: S.RESERVED, units: s0.units,
      isk: iskTotal, buyerKind: s0.buyerKind, kind: depot.kind };
    const r = journal.applyOnce(tx, { key, aggregate: { type: S.SALE_AGGREGATE, id: s0.saleId },
      eventType: S.EVENT_SALE, payload }, (db) => {
      const d = readDepot(db, s0.depotId);
      if (d.state !== S.OPEN) return { ok: false, reason: "DEPOT_NOT_OPEN", state: d.state };
      if (d.unitPriceIsk !== s0.unitPriceIsk) {
        return { ok: false, reason: "QUOTE_STALE", unitPriceIsk: d.unitPriceIsk };
      }
      const faction = d.kind === S.KIND_FACTION;
      if (faction && d.stockUnits < s0.units) {
        return { ok: false, reason: "STOCK_SHORT", need: s0.units, have: d.stockUnits };
      }
      const u = updateWithVersion(db, DEPOTS, d.depotId, d.version, faction
        ? { stock_units: d.stockUnits - s0.units, updated_at: Math.max(d.updatedAt, s0.at) }
        : { reserved_units: addTotal(d.reservedUnits, s0.units), updated_at: Math.max(d.updatedAt, s0.at) });
      if (!u.ok) return u;
      const shipId = s0.buyerShipId === undefined ? null : s0.buyerShipId;
      stmts(db).insertSale.run(s0.saleId, toBind(s0.depotId), s0.buyerKind, toBind(s0.buyerId), toBind(shipId),
        toBind(s0.typeId), toBind(s0.units), toBind(s0.unitPriceIsk), toBind(iskTotal),
        toBind(s0.nextStepAt === undefined ? s0.at : s0.nextStepAt), toBind(s0.at), toBind(s0.at));
      return { ok: true };
    });
    if (!r.ok) return unwrap(r);
    return { ok: true, duplicate: r.duplicate === true, sale: readSale(tx, s0.saleId) };
  }

  function encodePlan(plan) {
    if (plan === null) return { ok: true, text: null };
    const max = limitsOf().maxDepotLines;
    if (!Array.isArray(plan) || plan.length === 0 || (isCount(max) && plan.length > max)) return invalid("deliveryPlan");
    const lines = [];
    for (const line of plan) {
      if (!line || !isId(line.stackItemId) || !isId(line.units)
        || (line.flagId !== undefined && !S.PLAN_FLAGS.includes(line.flagId))) return invalid("deliveryPlan line");
      lines.push(line.flagId === undefined ? { stackItemId: line.stackItemId, units: line.units }
        : { stackItemId: line.stackItemId, units: line.units, flagId: line.flagId });
    }
    return { ok: true, text: JSON.stringify(lines) };
  }

  function salePatch(patch) {
    const p = patch || {};
    const out = {};
    if (p.attempts !== undefined) {
      if (!isCount(p.attempts)) return invalid("attempts");
      out.attempts = p.attempts;
    }
    if (p.nextStepAt !== undefined) {
      if (!isTime(p.nextStepAt)) return invalid("nextStepAt");
      out.next_step_at = p.nextStepAt;
    }
    if (p.failReason !== undefined) {
      if (!isReason(p.failReason)) return invalid("failReason");
      out.fail_reason = p.failReason;
    }
    if (p.deliveryPlan !== undefined) {
      const plan = encodePlan(p.deliveryPlan);
      if (!plan.ok) return plan;
      out.delivery_plan = plan.text;
    }
    if (p.deliveredUnits !== undefined) {
      if (p.deliveredUnits !== null && !isCount(p.deliveredUnits)) return invalid("deliveredUnits");
      out.delivered_units = p.deliveredUnits;
    }
    return { ok: true, patch: out };
  }

  function depotEffect(depot, sale, to) {
    const faction = depot.kind === S.KIND_FACTION;
    if (to === S.DONE) {
      const units = sale.deliveredUnits === null ? sale.units : Math.min(sale.units, sale.deliveredUnits);
      return { sold_units_total: addTotal(depot.soldUnitsTotal, units),
        sold_isk_total: addTotal(depot.soldIskTotal, units * sale.unitPriceIsk) };
    }
    if (to === S.DELIVERED && !faction) return { reserved_units: Math.max(0, depot.reservedUnits - sale.units) };
    if (to === S.CANCELLED) {
      return faction ? { stock_units: addTotal(depot.stockUnits, sale.units) }
        : { reserved_units: Math.max(0, depot.reservedUnits - sale.units) };
    }
    return null;
  }

  function transitionSaleInTx(tx, change, key) {
    if (txMissing(tx)) return TX_REQUIRED;
    const c = change || {};
    if (!isSaleId(c.saleId) || !isId(c.expectedVersion) || !S.SALE_STATES.includes(c.from)
      || !S.SALE_STATES.includes(c.to) || !isTime(c.at) || !isKey(key)) return invalid("transition");
    if (!S.SALE_TRANSITIONS[c.from].includes(c.to)) {
      return { ok: false, reason: "TRANSITION_INVALID", from: c.from, to: c.to };
    }
    const sp = salePatch(c.patch);
    if (!sp.ok) return sp;
    const prior = readSale(tx, c.saleId);
    if (!prior) return { ok: false, reason: "SALE_NOT_FOUND", saleId: c.saleId };
    const depot = readDepot(tx, prior.depotId);
    if (!depot) return { ok: false, reason: "DEPOT_NOT_FOUND", depotId: prior.depotId };
    const payload = { saleId: c.saleId, depotId: prior.depotId, version: c.expectedVersion, from: c.from, to: c.to,
      units: prior.units, isk: prior.iskTotal, buyerKind: prior.buyerKind, kind: depot.kind, patch: sp.patch };
    const r = journal.applyOnce(tx, { key, aggregate: { type: S.SALE_AGGREGATE, id: c.saleId },
      eventType: S.EVENT_SALE, payload }, (db) => {
      const sale = readSale(db, c.saleId);
      if (sale.state !== c.from || sale.version !== c.expectedVersion) {
        return { ok: false, reason: "VERSION_CONFLICT", state: sale.state, expectedVersion: c.expectedVersion,
          actualVersion: sale.version };
      }
      const u = updateWithVersion(db, SALES, c.saleId, sale.version, { ...sp.patch, state: c.to,
        updated_at: Math.max(sale.updatedAt, c.at) });
      if (!u.ok) return u;
      if (c.from === c.to) return { ok: true };
      const d = readDepot(db, sale.depotId);
      const effect = depotEffect(d, sale, c.to);
      if (!effect) return { ok: true };
      return updateWithVersion(db, DEPOTS, d.depotId, d.version, { ...effect, updated_at: Math.max(d.updatedAt, c.at) });
    });
    if (!r.ok) return unwrap(r);
    return { ok: true, duplicate: r.duplicate === true, sale: readSale(tx, c.saleId) };
  }

  function listDueSalesInTx(tx, at, limit) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isTime(at) || !isId(limit)) return invalid("due");
    const rows = stmts(tx).due.all(toBind(at), toBind(limit + 1));
    return { ok: true, sales: rows.slice(0, limit).map(toSale), truncated: rows.length > limit };
  }

  function pruneClosedSalesInTx(tx, before, limit) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isTime(before) || !isId(limit)) return invalid("prune");
    const info = stmts(tx).prune.run(toBind(before), toBind(limit));
    return { ok: true, deleted: Number(info.changes) };
  }

  function listLiveDepotsAfterInTx(tx, afterDepotId, limit) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isCount(afterDepotId) || !isId(limit)) return invalid("liveAfter");
    const rows = stmts(tx).liveAfter.all(toBind(afterDepotId), toBind(limit + 1));
    return { ok: true, depots: rows.slice(0, limit).map(toDepot), truncated: rows.length > limit };
  }

  function listClosedSalesBeforeInTx(tx, before, limit) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isTime(before) || !isId(limit)) return invalid("closedBefore");
    return { ok: true, sales: stmts(tx).closedBefore.all(toBind(before), toBind(limit)).map(toSale) };
  }

  function deleteClosedSalesInTx(tx, saleIds) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!Array.isArray(saleIds) || !saleIds.every(isSaleId)) return invalid("deleteClosed");
    const st = stmts(tx);
    let deleted = 0;
    for (const saleId of saleIds) deleted += Number(st.deleteClosed.run(saleId).changes);
    return { ok: true, deleted };
  }

  function purgeSaleJournalInTx(tx, saleId, limit) {
    if (txMissing(tx)) return TX_REQUIRED;
    if (!isSaleId(saleId) || !isId(limit)) return invalid("purgeSaleJournal");
    const range = S.saleKeyRange(saleId);
    const scan = journal.scanKeyRange(tx, range.fromKey, range.toKey, limit);
    if (!scan || scan.ok !== true) return scan || invalid("purgeSaleJournal");
    const p = journal.purgeTerminal(tx, { ...range, journalIds: scan.rows.map((row) => row.journalId) });
    if (!p || p.ok !== true) return p || invalid("purgeSaleJournal");
    return { ok: true, deleted: p.deleted, more: scan.rows.length >= limit };
  }

  function npcSpentSinceInTx(tx, spec) {
    if (txMissing(tx)) return TX_REQUIRED;
    const s0 = spec || {};
    if (!isTime(s0.since) || !isId(s0.ownerCharacterId)) return invalid("npcSpent");
    const s = stmts(tx);
    const galaxy = Number(s.npcSpentGalaxy.get(toBind(s0.since)).isk);
    const owner = Number(s.npcSpentOwner.get(toBind(s0.ownerCharacterId), toBind(s0.since)).isk);
    return { ok: true, galaxyIsk: galaxy, ownerIsk: owner };
  }

  return Object.freeze({ npcSpentSinceInTx, openDepotInTx, setPriceInTx, setStateInTx, getDepotInTx,
    getOpenByAnchorInTx,
    listBySystemInTx, listOpenInTx, listOpenInSystemsInTx, listByOwnerInTx, listRecentDoneByDepotInTx, listSalesByDepotStateInTx,
    listOpenDueSalesAfterInTx, listSalesByPrefixInTx, getSaleInTx, insertSaleInTx, transitionSaleInTx, listDueSalesInTx,
    pruneClosedSalesInTx, listLiveDepotsAfterInTx, listClosedSalesBeforeInTx, deleteClosedSalesInTx,
    purgeSaleJournalInTx });
}

module.exports = { createFuelDepotsRepository, toDepot, toSale };
