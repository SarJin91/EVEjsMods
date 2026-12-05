"use strict";

const MS_PER_SECOND = 1000;
const LEVEL_COUNT = 6;
const BLUR = Object.freeze({ SYSTEM: "system", CONSTELLATION: "constellation", REGION: "region" });

const byWantedId = (a, b) => (a.wantedId < b.wantedId ? -1 : a.wantedId > b.wantedId ? 1 : 0);

function safe(fn) {
  try {
    return fn();
  } catch (_err) {
    return null;
  }
}

const textOrNull = (v) => (typeof v === "string" && v !== "" ? v : null);

function traceOf(t, now, levels, graph) {
  const data = levels ? levels[t.level] : null;
  if (!data || !Number.isSafeInteger(t.traceSystemId) || !Number.isFinite(t.traceAt)) return null;
  if (!Number.isFinite(data.traceDelayMs) || now < t.traceAt + data.traceDelayMs) return null;
  const sys = graph && typeof graph.getSystem === "function" ? safe(() => graph.getSystem(t.traceSystemId)) : null;
  let name = null;
  if (sys && data.traceBlur === BLUR.SYSTEM) name = textOrNull(sys.name);
  else if (sys && data.traceBlur === BLUR.CONSTELLATION && typeof graph.getConstellationName === "function") {
    name = textOrNull(safe(() => graph.getConstellationName(sys.constellationId)));
  } else if (sys && data.traceBlur === BLUR.REGION && typeof graph.getRegionName === "function") {
    name = textOrNull(safe(() => graph.getRegionName(sys.regionId)));
  }
  return { systemId: t.traceSystemId, at: t.traceAt, blur: data.traceBlur, sys,
    seen: name === null ? null : { kind: data.traceBlur, name } };
}

const regionOf = (sys) => (sys && Number.isSafeInteger(sys.regionId) ? sys.regionId : null);

function rowOf(t, o, jumps) {
  const nick = textOrNull(safe(() => o.nickOf(t)));
  if (nick === null) return null;
  const tr = traceOf(t, o.now, o.levels, o.graph);
  const seen = tr ? tr.seen : null;
  return { wantedId: t.wantedId, nick, level: t.level, rewardIsk: t.rewardIsk, smuggler: t.smuggler === 1,
    characterId: t.characterId,
    seen, ageS: seen ? Math.max(0, Math.floor((o.now - tr.at) / MS_PER_SECOND)) : null,
    jumps: seen && tr.blur === BLUR.SYSTEM && Number.isSafeInteger(jumps) ? jumps : null,
    ...(seen ? { systemId: tr.systemId, seenAt: tr.at, regionId: regionOf(tr.sys) } : {}) };
}

const byReward = (a, b) => b.rewardIsk - a.rewardIsk || byWantedId(a, b);

function hashOf(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  return h;
}

function areaOf(tr, graph, areaMax, seed) {
  const list = tr.sys && graph && typeof graph.getSystemsInConstellation === "function"
    ? safe(() => graph.getSystemsInConstellation(tr.sys.constellationId)) : null;
  const ids = [...new Set((Array.isArray(list) ? list : []).filter((id) => Number.isSafeInteger(id)))]
    .sort((a, b) => a - b);
  const size = Math.min(ids.length, Math.max(0, Math.floor(areaMax) || 0));
  const at = ids.indexOf(tr.systemId);
  if (size === 0 || at < 0) return null;
  const lo = Math.max(0, at - size + 1);
  const hi = Math.min(at, ids.length - size);
  const start = lo + (hashOf(`${seed}:${tr.at}`) % (hi - lo + 1));
  return ids.slice(start, start + size);
}

function sightingsOf(rows, o) {
  const out = [];
  const list = Array.isArray(rows) ? rows.slice().sort(byReward) : [];
  for (const t of list) {
    if (textOrNull(safe(() => o.nickOf(t))) === null) continue;
    const tr = traceOf(t, o.now, o.levels, o.graph);
    if (!tr) continue;
    const regionId = regionOf(tr.sys);
    if (tr.blur === BLUR.SYSTEM) out.push({ blur: tr.blur, systemIds: [tr.systemId], regionId });
    else if (tr.blur === BLUR.CONSTELLATION) {
      const area = areaOf(tr, o.graph, o.areaMax, t.wantedId);
      if (area) out.push({ blur: tr.blur, systemIds: area, regionId });
    } else if (tr.blur === BLUR.REGION) out.push({ blur: tr.blur, systemIds: [], regionId });
  }
  return out;
}

function rankBoard(rows, o) {
  const byLevel = new Array(LEVEL_COUNT).fill(0);
  const list = Array.isArray(rows) ? rows : [];
  for (const t of list) if (t.level >= 1 && t.level <= LEVEL_COUNT) byLevel[t.level - 1] += 1;
  const ordered = list.slice().sort(byReward);
  const ranked = [];
  const keep = Math.max(0, o.keep);
  for (const t of ordered) {
    if (ranked.length >= keep) break;
    const r = rowOf(t, o, null);
    if (r) ranked.push(r);
  }
  return { summary: { total: list.length, byLevel }, ranked };
}

function nearOf(candidates, o) {
  if (!(o.distances instanceof Map) || o.nearRows <= 0) return [];
  const found = [];
  for (const t of Array.isArray(candidates) ? candidates : []) {
    const tr = traceOf(t, o.now, o.levels, o.graph);
    if (!tr || tr.seen === null) continue;
    const jumps = o.distances.get(tr.systemId);
    if (!Number.isSafeInteger(jumps) || jumps > o.nearJumps) continue;
    found.push({ t, jumps });
  }
  found.sort((a, b) => a.jumps - b.jumps || byReward(a.t, b.t));
  const out = [];
  for (const f of found) {
    if (out.length >= o.nearRows) break;
    const r = rowOf(f.t, o, f.jumps);
    if (r) out.push(r);
  }
  return out;
}

const strip = ({ wantedId: _w, ...rest }) => rest;

function compose(board, near, topRows, keepWantedId) {
  const shown = new Set(near.map((r) => r.wantedId));
  const top = board.ranked.filter((r) => !shown.has(r.wantedId)).slice(0, Math.max(0, topRows));
  const out = keepWantedId === true ? (r) => ({ ...r }) : strip;
  return { summary: { total: board.summary.total, byLevel: board.summary.byLevel.slice() }, near: near.map(out),
    top: top.map(out), more: Math.max(0, board.summary.total - near.length - top.length) };
}

function buildBoardRows(rows, o) {
  const board = rankBoard(rows, { ...o, keep: o.topRows + o.nearRows });
  return compose(board, nearOf(rows, o), o.topRows);
}

module.exports = { BLUR, traceOf, rankBoard, nearOf, compose, buildBoardRows, sightingsOf };
