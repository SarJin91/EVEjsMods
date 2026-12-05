"use strict";

const { ALLIANCE_SLOT_IDS } = require("../../util/allianceSlots");
const S = require("./schema");

const T = S.BINDINGS_TABLE;
const AGGREGATE_TYPE = "alliance_faction";
const EVENT_TYPE = "ALLIANCE_FACTION_CHANGE";
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const invalid = (detail) => ({ ok: false, reason: "INVALID_INPUT", detail });

const FIELDS = Object.freeze([
  ["gen", "gen", (v) => isTime(v)],
  ["state", "state", (v) => Number.isSafeInteger(v) && v >= S.STATE.FREE && v <= S.STATE.RETIRED],
  ["allianceId", "alliance_id", isTime],
  ["homeSystemId", "home_system_id", isTime],
  ["regionId", "region_id", isTime],
  ["reason", "reason", (v) => Number.isSafeInteger(v) && v >= S.REASON.NONE && v <= S.REASON.MISSING],
  ["activatedAt", "activated_at", isTime],
  ["stateSince", "state_since", isTime],
  ["lowSince", "low_since", isTime],
  ["sweptIsk", "swept_isk", (v) => isTime(v) && v <= S.ISK_MAX],
  ["refundIsk", "refund_isk", (v) => isTime(v) && v <= S.ISK_MAX],
  ["refundState", "refund_state", (v) => Number.isSafeInteger(v) && v >= S.REFUND.NONE && v <= S.REFUND.DONE],
]);

function toBinding(row) {
  const out = { factionId: Number(row.faction_id) };
  for (const [prop, col] of FIELDS) out[prop] = Number(row[col]);
  out.version = Number(row.version);
  return Object.freeze(out);
}

function createBindingRepository({ journal }) {
  if (!journal || typeof journal.applyOnce !== "function") return null;

  function ensureSlotsInTx(tx) {
    let inserted = 0;
    for (const slot of ALLIANCE_SLOT_IDS) {
      const r = journal.applyOnce(tx, { key: S.KEY.slot(slot), aggregate: { type: AGGREGATE_TYPE, id: slot },
        eventType: EVENT_TYPE, payload: { factionId: slot, state: S.STATE.FREE } }, (inner) => {
        const info = inner.prepare(`INSERT OR IGNORE INTO ${T} (faction_id, gen, state, version)
          VALUES (?, 0, ${S.STATE.FREE}, 1)`).run(slot);
        return { ok: true, inserted: Number(info.changes) };
      });
      if (!r.ok) return r;
      if (!r.duplicate && r.value && r.value.inserted === 1) inserted += 1;
    }
    return { ok: true, inserted };
  }

  function listInTx(tx) {
    const rows = tx.prepare(`SELECT * FROM ${T} ORDER BY faction_id`).all();
    return { ok: true, bindings: rows.map(toBinding) };
  }

  function getInTx(tx, factionId) {
    const row = tx.prepare(`SELECT * FROM ${T} WHERE faction_id = ?`).get(factionId);
    return { ok: true, binding: row ? toBinding(row) : null };
  }

  function applyInTx(tx, change, key) {
    if (!change || typeof change !== "object") return invalid("change");
    if (!Number.isSafeInteger(change.factionId) || !Number.isSafeInteger(change.expectedVersion)) {
      return invalid("factionId/expectedVersion");
    }
    if (typeof key !== "string" || key === "") return invalid("key");
    const patch = change.patch && typeof change.patch === "object" ? change.patch : {};
    const sets = [];
    const params = [];
    for (const [prop, col, ok] of FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(patch, prop)) continue;
      if (!ok(patch[prop])) return invalid(prop);
      sets.push(`${col} = ?`);
      params.push(patch[prop]);
    }
    if (sets.length === 0) return invalid("patch");
    const r = journal.applyOnce(tx, { key, aggregate: { type: AGGREGATE_TYPE, id: change.factionId },
      eventType: EVENT_TYPE, payload: { factionId: change.factionId, patch } }, (inner) => {
      const info = inner.prepare(`UPDATE ${T} SET ${sets.join(", ")}, version = version + 1
        WHERE faction_id = ? AND version = ?`).run(...params, change.factionId, change.expectedVersion);
      if (Number(info.changes) !== 1) return { ok: false, reason: "VERSION_CONFLICT" };
      return { ok: true };
    });
    if (!r.ok) return r.reason === "APPLY_REFUSED" && r.refusal ? r.refusal : r;
    return { ok: true, duplicate: r.duplicate === true, binding: getInTx(tx, change.factionId).binding };
  }

  return Object.freeze({ ensureSlotsInTx, listInTx, getInTx, applyInTx });
}

module.exports = { createBindingRepository, toBinding, AGGREGATE_TYPE, EVENT_TYPE };
