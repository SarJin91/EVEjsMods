"use strict";

const { ALLIANCE_STATE, RELATION } = require("./schema");

const COLS = "alliance_id, name, ticker, state, executor_corp_id, profile, corps, pilots, seq, founded_at, next_at, "
  + "low_since, ended_at, rel_changed_at, isk, isk_received, isk_spent, version, faction_id, faction_gen, escrow_isk, "
  + "escrow_hulls, escrow_seq, refund_gen, escrow_minerals";
const VALUES = "?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?";
const ESCROW_HULLS_EMPTY = "0,0,0,0,0";
const REL_COLS = "a, b, state, since, version";

const cache = new WeakMap();

function stmts(tx) {
  let s = cache.get(tx);
  if (s) return s;
  s = {
    all: tx.prepare(`SELECT ${COLS} FROM world_npc_alliances ORDER BY alliance_id`),
    allRelations: tx.prepare(`SELECT ${REL_COLS} FROM world_npc_alliance_relations ORDER BY a, b`),
    upsert: tx.prepare(`INSERT INTO world_npc_alliances (${COLS}) VALUES (${VALUES}) ON CONFLICT(alliance_id) DO UPDATE SET `
      + "name = excluded.name, ticker = excluded.ticker, state = excluded.state, "
      + "executor_corp_id = excluded.executor_corp_id, profile = excluded.profile, corps = excluded.corps, "
      + "pilots = excluded.pilots, seq = excluded.seq, founded_at = excluded.founded_at, next_at = excluded.next_at, "
      + "low_since = excluded.low_since, ended_at = excluded.ended_at, rel_changed_at = excluded.rel_changed_at, "
      + "isk = excluded.isk, isk_received = excluded.isk_received, isk_spent = excluded.isk_spent, "
      + "version = excluded.version, faction_id = excluded.faction_id, faction_gen = excluded.faction_gen, "
      + "escrow_isk = excluded.escrow_isk, escrow_hulls = excluded.escrow_hulls, escrow_seq = excluded.escrow_seq, "
      + "refund_gen = excluded.refund_gen, escrow_minerals = excluded.escrow_minerals"),
    upsertRelation: tx.prepare(`INSERT INTO world_npc_alliance_relations (${REL_COLS}) VALUES (?, ?, ?, ?, ?) `
      + "ON CONFLICT(a, b) DO UPDATE SET state = excluded.state, since = excluded.since, version = excluded.version"),
    deleteRelation: tx.prepare("DELETE FROM world_npc_alliance_relations WHERE a = ? AND b = ?"),
    deleteDissolved: tx.prepare("DELETE FROM world_npc_alliances WHERE alliance_id = ? AND state = ? AND ended_at < ?"),
  };
  cache.set(tx, s);
  return s;
}

const int = (v) => Math.floor(Number(v) || 0);
const hullsText = (v) => (typeof v === "string" && v !== "" ? v : ESCROW_HULLS_EMPTY);

function rowOf(r) {
  return { allianceId: int(r.alliance_id), name: String(r.name), ticker: String(r.ticker), state: int(r.state),
    executorCorpId: int(r.executor_corp_id), profile: int(r.profile), corps: int(r.corps), pilots: int(r.pilots),
    seq: int(r.seq), foundedAt: int(r.founded_at), nextAt: int(r.next_at), lowSince: int(r.low_since),
    endedAt: int(r.ended_at), relChangedAt: int(r.rel_changed_at), isk: int(r.isk), iskReceived: int(r.isk_received),
    iskSpent: int(r.isk_spent), version: int(r.version), factionId: int(r.faction_id), factionGen: int(r.faction_gen),
    escrowIsk: int(r.escrow_isk), escrowHulls: hullsText(r.escrow_hulls), escrowSeq: int(r.escrow_seq),
    refundGen: int(r.refund_gen), escrowMinerals: int(r.escrow_minerals) };
}

const relationOf = (r) => ({ a: int(r.a), b: int(r.b), state: int(r.state), since: int(r.since),
  version: int(r.version) });

const paramsOf = (x) => [int(x.allianceId), String(x.name), String(x.ticker), int(x.state), int(x.executorCorpId),
  int(x.profile), int(x.corps), int(x.pilots), int(x.seq), int(x.foundedAt), int(x.nextAt), int(x.lowSince),
  int(x.endedAt), int(x.relChangedAt), int(x.isk), int(x.iskReceived), int(x.iskSpent), int(x.version),
  int(x.factionId), int(x.factionGen), int(x.escrowIsk), hullsText(x.escrowHulls), int(x.escrowSeq),
  int(x.refundGen), int(x.escrowMinerals)];

function loadAllInTx(tx) {
  const s = stmts(tx);
  return { alliances: s.all.all().map(rowOf), relations: s.allRelations.all().map(relationOf) };
}

function upsertAlliancesInTx(tx, rows) {
  const s = stmts(tx).upsert;
  let n = 0;
  for (const x of rows) n += s.run(...paramsOf(x)).changes;
  return n;
}

function writeRelationsInTx(tx, ops) {
  const s = stmts(tx);
  let n = 0;
  for (const op of ops) {
    const state = int(op.state);
    if (state === RELATION.NAP || state === RELATION.WAR) {
      n += s.upsertRelation.run(int(op.a), int(op.b), state, int(op.since), int(op.version)).changes;
    } else {
      n += s.deleteRelation.run(int(op.a), int(op.b)).changes;
    }
  }
  return n;
}

function deleteDissolvedBeforeInTx(tx, beforeAt, allianceIds) {
  const s = stmts(tx).deleteDissolved;
  let n = 0;
  for (const id of allianceIds) n += s.run(int(id), ALLIANCE_STATE.DISSOLVED, int(beforeAt)).changes;
  return n;
}

module.exports = { loadAllInTx, upsertAlliancesInTx, writeRelationsInTx, deleteDissolvedBeforeInTx };
