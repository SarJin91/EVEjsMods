"use strict";

const { ECON_HULL_CLASSES, GOAL_NAMES } = require("./schema");

const COLS = "corp_id, name, ticker, focus, state, home_id, region_id, profile, ceo_pilot_id, members, seq, founded_at, "
  + "next_at, low_since, ended_at, version, ops_system_id, ops_state, ops_since, ops_progress, isk, isk_earned, "
  + "isk_spent, ore_hs, ore_ls, ore_ns, minerals, hulls, alliance_id, isk_to_alliance, goal, goal_since, ins_until, "
  + "ins_premiums, ins_payouts, broke_reviews, end_reason";
const VALUES = "?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, "
  + "?, ?, ?, ?, ?";

const cache = new WeakMap();

function stmts(tx) {
  let s = cache.get(tx);
  if (s) return s;
  s = {
    all: tx.prepare(`SELECT ${COLS} FROM world_npc_corps ORDER BY corp_id`),
    upsert: tx.prepare(`INSERT INTO world_npc_corps (${COLS}) VALUES (${VALUES}) ON CONFLICT(corp_id) DO UPDATE SET `
      + "name = excluded.name, ticker = excluded.ticker, focus = excluded.focus, state = excluded.state, "
      + "home_id = excluded.home_id, region_id = excluded.region_id, profile = excluded.profile, "
      + "ceo_pilot_id = excluded.ceo_pilot_id, members = excluded.members, seq = excluded.seq, "
      + "founded_at = excluded.founded_at, next_at = excluded.next_at, low_since = excluded.low_since, "
      + "ended_at = excluded.ended_at, version = excluded.version, ops_system_id = excluded.ops_system_id, "
      + "ops_state = excluded.ops_state, ops_since = excluded.ops_since, ops_progress = excluded.ops_progress, "
      + "isk = excluded.isk, isk_earned = excluded.isk_earned, isk_spent = excluded.isk_spent, "
      + "ore_hs = excluded.ore_hs, ore_ls = excluded.ore_ls, ore_ns = excluded.ore_ns, minerals = excluded.minerals, "
      + "hulls = excluded.hulls, alliance_id = excluded.alliance_id, isk_to_alliance = excluded.isk_to_alliance, "
      + "goal = excluded.goal, goal_since = excluded.goal_since, ins_until = excluded.ins_until, "
      + "ins_premiums = excluded.ins_premiums, ins_payouts = excluded.ins_payouts, "
      + "broke_reviews = excluded.broke_reviews, end_reason = excluded.end_reason"),
    deleteDissolved: tx.prepare("DELETE FROM world_npc_corps WHERE corp_id = ? AND state = 2 AND ended_at < ?"),
  };
  cache.set(tx, s);
  return s;
}

const int = (v) => Math.floor(Number(v) || 0);
const goalCode = (v) => (int(v) >= 1 && int(v) <= GOAL_NAMES.length ? int(v) : 1);

function hullsOf(text) {
  const parts = typeof text === "string" ? text.split(",") : [];
  const out = new Array(ECON_HULL_CLASSES).fill(0);
  if (parts.length !== ECON_HULL_CLASSES) return out;
  for (let k = 0; k < ECON_HULL_CLASSES; k += 1) out[k] = Math.max(0, int(parts[k]));
  return out;
}

function hullsText(list) {
  const out = new Array(ECON_HULL_CLASSES).fill(0);
  if (Array.isArray(list) && list.length === ECON_HULL_CLASSES) {
    for (let k = 0; k < ECON_HULL_CLASSES; k += 1) out[k] = Math.max(0, int(list[k]));
  }
  return out.join(",");
}

function rowOf(r) {
  return { corpId: int(r.corp_id), name: String(r.name), ticker: String(r.ticker), focus: int(r.focus),
    state: int(r.state), homeId: int(r.home_id), regionId: int(r.region_id), profile: int(r.profile),
    ceoPilotId: int(r.ceo_pilot_id), members: int(r.members), seq: int(r.seq), foundedAt: int(r.founded_at),
    nextAt: int(r.next_at), lowSince: int(r.low_since), endedAt: int(r.ended_at), version: int(r.version),
    opsSystemId: int(r.ops_system_id), opsState: int(r.ops_state), opsSince: int(r.ops_since),
    opsProgress: int(r.ops_progress), isk: int(r.isk), iskEarned: int(r.isk_earned), iskSpent: int(r.isk_spent),
    oreHs: int(r.ore_hs), oreLs: int(r.ore_ls), oreNs: int(r.ore_ns), minerals: int(r.minerals),
    hulls: hullsOf(r.hulls), allianceId: int(r.alliance_id), iskToAlliance: int(r.isk_to_alliance),
    goal: int(r.goal), goalSince: int(r.goal_since), insUntil: int(r.ins_until), insPremiums: int(r.ins_premiums),
    insPayouts: int(r.ins_payouts), brokeReviews: int(r.broke_reviews), endReason: int(r.end_reason) };
}

const paramsOf = (c) => [int(c.corpId), String(c.name), String(c.ticker), int(c.focus), int(c.state), int(c.homeId),
  int(c.regionId), int(c.profile), int(c.ceoPilotId), int(c.members), int(c.seq), int(c.foundedAt), int(c.nextAt),
  int(c.lowSince), int(c.endedAt), int(c.version), int(c.opsSystemId), int(c.opsState), int(c.opsSince),
  int(c.opsProgress), int(c.isk), int(c.iskEarned), int(c.iskSpent), int(c.oreHs), int(c.oreLs), int(c.oreNs),
  int(c.minerals), hullsText(c.hulls), int(c.allianceId), int(c.iskToAlliance), goalCode(c.goal), int(c.goalSince),
  int(c.insUntil), int(c.insPremiums), int(c.insPayouts), int(c.brokeReviews), int(c.endReason)];

function loadAllCorps(tx) {
  return stmts(tx).all.all().map(rowOf);
}

function upsertCorpsInTx(tx, rows) {
  const s = stmts(tx).upsert;
  let n = 0;
  for (const c of rows) n += s.run(...paramsOf(c)).changes;
  return n;
}

function deleteDissolvedBeforeInTx(tx, beforeAt, corpIds) {
  const s = stmts(tx).deleteDissolved;
  let n = 0;
  for (const id of corpIds) n += s.run(int(id), int(beforeAt)).changes;
  return n;
}

const bankruptCache = new WeakMap();

function listBankruptInTx(tx, endReason, limit) {
  let s = bankruptCache.get(tx);
  if (!s) {
    s = { count: tx.prepare("SELECT count(*) AS n FROM world_npc_corps WHERE end_reason = ?"),
      recent: tx.prepare("SELECT corp_id, name, region_id, ended_at FROM world_npc_corps WHERE end_reason = ? "
        + "ORDER BY ended_at DESC, corp_id DESC LIMIT ?") };
    bankruptCache.set(tx, s);
  }
  const count = int(s.count.get(int(endReason)).n);
  const recent = s.recent.all(int(endReason), Math.max(1, int(limit))).map((r) => Object.freeze({
    corpId: int(r.corp_id), name: String(r.name), regionId: int(r.region_id), endedAt: int(r.ended_at) }));
  return { count, recent };
}

module.exports = { loadAllCorps, upsertCorpsInTx, deleteDissolvedBeforeInTx, listBankruptInTx };
