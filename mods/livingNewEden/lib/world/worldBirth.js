"use strict";

const { mapTablesEmptyInTx } = require("./galaxyWorld");

const BIRTH_KEY = "world:birth:v1";
const BIRTH_EVENT = "WORLD_BIRTH";
const BIRTH_AGGREGATE = Object.freeze({ type: "world_seed", id: "birth" });

/**
 * Reads the birth record of this world.
 * @returns {{ok:true, found:boolean, fresh?:boolean, bornAt?:number}|{ok:false, reason:string}}
 */
function readWorldBirth(tx, journal) {
  const found = journal.findByKey(tx, BIRTH_KEY);
  if (!found.ok) return { ok: false, reason: String(found.reason) };
  if (!found.found) return { ok: true, found: false };
  const payload = found.entry.payload || {};
  return { ok: true, found: true, fresh: payload.fresh === true, bornAt: Number(found.entry.createdAt) };
}

function recordInTx(tx, journal) {
  const seen = readWorldBirth(tx, journal);
  if (!seen.ok) return seen;
  if (seen.found) return { ok: true, fresh: seen.fresh, bornAt: seen.bornAt, recorded: false };
  const fresh = mapTablesEmptyInTx(tx);
  const applied = journal.applyOnce(tx, { key: BIRTH_KEY, aggregate: BIRTH_AGGREGATE, eventType: BIRTH_EVENT,
    payload: { fresh } }, () => ({ ok: true }));
  if (!applied.ok) return { ok: false, reason: String(applied.reason) };
  const stored = readWorldBirth(tx, journal);
  if (!stored.ok) return stored;
  if (!stored.found) return { ok: false, reason: "WORLD_BIRTH_NOT_STORED" };
  return { ok: true, fresh, bornAt: stored.bornAt, recorded: true };
}

/**
 * Records once whether this world was empty when the mod first saw it.
 * @param {{store:object, journal:object}} deps
 * @returns {{ok:true, fresh:boolean, bornAt:number, recorded:boolean}|{ok:false, reason:string, detail?:string}}
 */
function recordWorldBirth({ store, journal }) {
  let r;
  try {
    r = store.transaction("world.birth", (tx) => recordInTx(tx, journal));
  } catch (err) {
    return { ok: false, reason: "WORLD_BIRTH_FAILED", detail: String(err && err.message ? err.message : err) };
  }
  const value = r && r.ok ? r.value : r;
  if (!value || value.ok !== true) {
    const reason = value && value.reason ? String(value.reason) : "WORLD_BIRTH_FAILED";
    return { ok: false, reason, ...(value && value.detail ? { detail: String(value.detail) } : {}) };
  }
  return value;
}

module.exports = { recordWorldBirth, readWorldBirth, BIRTH_KEY };
