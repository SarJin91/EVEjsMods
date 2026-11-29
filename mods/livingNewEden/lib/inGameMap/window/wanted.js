"use strict";

const W = require("./wire");
const { iskText } = require("../../jobBoard/readModel");
const { LEN } = require("../../jobBoard/wire");

const LEVELS = 6;
const MS_PER_S = 1000;

function jumpsFrom(index, gi, maxJumps) {
  const out = new Map();
  if (!Number.isSafeInteger(gi) || gi < 0 || gi >= index.adj.length) return out;
  const ids = index.s.systems.id;
  const seen = new Set([gi]);
  out.set(ids[gi], 0);
  let frontier = [gi];
  for (let d = 1; d <= maxJumps && frontier.length > 0; d += 1) {
    const next = [];
    for (const at of frontier) {
      for (const nb of index.adj[at]) {
        if (seen.has(nb)) continue;
        seen.add(nb);
        out.set(ids[nb], d);
        next.push(nb);
      }
    }
    frontier = next;
  }
  return out;
}

const positiveOr = (v, fallback) => (Number.isSafeInteger(v) && v > 0 ? v : fallback);

function wantedRowWire(row) {
  if (!row || typeof row !== "object" || typeof row.nick !== "string" || row.nick === "") return null;
  if (!Number.isSafeInteger(row.level) || row.level < 1 || row.level > LEVELS) return null;
  const seen = row.seen && typeof row.seen === "object" && typeof row.seen.name === "string" ? row.seen : null;
  return {
    nick: W.asciiName(row.nick, LEN.nick),
    lv: row.level,
    rw: W.asciiName(iskText(row.rewardIsk), LEN.wantedReward),
    sm: row.smuggler === true,
    seen: seen ? W.asciiName(seen.name, LEN.seen) : "",
    kind: seen ? W.asciiName(seen.kind, LEN.wantedKind) : "",
    ts: seen && Number.isFinite(row.seenAt) ? Math.floor(row.seenAt / MS_PER_S) : -1,
    j: seen && Number.isSafeInteger(row.jumps) && row.jumps >= 0 ? row.jumps : -1,
    sid: seen ? positiveOr(row.systemId, -1) : -1,
    rid: seen ? positiveOr(row.regionId, -1) : -1,
    cid: positiveOr(row.characterId, -1),
  };
}

const countOf = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);

function wantedAnswer(facadeOk, known, at, ui) {
  const summary = facadeOk.summary && typeof facadeOk.summary === "object" ? facadeOk.summary : {};
  const byLevel = Array.isArray(summary.byLevel) ? summary.byLevel : [];
  const s = [countOf(summary.total)];
  for (let i = 0; i < LEVELS; i += 1) s.push(countOf(byLevel[i]));
  const rows = (list) => (Array.isArray(list) ? list : []).map(wantedRowWire).filter((r) => r !== null);
  const n = rows(facadeOk.near);
  const t = rows(facadeOk.top);
  const m = countOf(facadeOk.more);
  const k = W.keyOf(["w1", JSON.stringify([s, n, t, m])]);
  const out = { v: W.WIRE_VERSION, ok: true, k, at, ui: { ...ui } };
  if (known !== k) Object.assign(out, { s, n, t, m });
  return out;
}

module.exports = { jumpsFrom, wantedRowWire, wantedAnswer };
