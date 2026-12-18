"use strict";

const { KIND_APPLY } = require("../persistence/journal");
const { planSystemControl } = require("../world/controlPlan");
const { FACTION_AGGREGATE } = require("./schema");
const { trimKey } = require("./territoryTrimService");

const RESTORE_EVENT = "STRATEGY_TRIM_RESTORE";
const SYSTEM_EVENT = "STRATEGY_TRIM_RESTORE_SYSTEM";
const DONE_EVENT = "STRATEGY_TRIM_RESTORE_DONE";
const WORLD_REASON = "TRIM_RESTORE";
const ABANDON_EVENT = "OCCUPATION_ABANDON";
const AGGREGATE_ID = "trim-restore";
const SCAN_FROM = "strategy:trim:v1:";
const SCAN_TO = "strategy:trim:v1;";
const ABANDON_KEY_RE = /^strategy:trim:v1:(\d+):(\d+)$/;
const STABLE = "STABLE";
const SKIP = "TRIM_RESTORE_SKIP";
const ROWS_PER_SYSTEM = 6;
const FIXED_ROWS = 4;
const MAX_REASON_LENGTH = 120;
const COUNTER_NAMES = Object.freeze(["passes", "restored", "skipped", "refused", "duplicate"]);

const restoreKey = (f, systemId) => `strategy:trim:v1:restore:${f}:${systemId}`;
const pageKey = (page) => `strategy:trim:v1:restore:page:${page}`;
const DONE_KEY = "strategy:trim:v1:restore:done";

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_REASON_LENGTH);

function call(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

/** Systems restored per transaction so that one pass stays under the row limit. */
function systemsPerPass(maxRows) {
  return Math.max(0, Math.floor((maxRows - FIXED_ROWS) / ROWS_PER_SYSTEM));
}

function abandonOf(row) {
  if (!row || row.kind !== KIND_APPLY || row.eventType !== ABANDON_EVENT) return null;
  const m = ABANDON_KEY_RE.exec(row.key);
  if (!m) return null;
  const factionId = Number(m[1]);
  const systemId = Number(m[2]);
  return isId(factionId) && isId(systemId) && trimKey(factionId, systemId) === row.key ? { factionId, systemId } : null;
}

function createTerritoryRestoreService(deps) {
  const { store, journal, config, galaxy, scheduler, persistence } = deps;
  const S = config.strategy;
  const W = config.world;
  const maxRows = Math.min(S.trimRestoreMaxRows, config.persistence.maxRowsPerTransaction);
  const perPass = systemsPerPass(maxRows);
  const readLimit = Math.min(S.trimRestoreReadPerPass, config.persistence.maxRowsPerTransaction);
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
  const counters = Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]));
  const byFaction = new Map();
  let lastRefusal = null;
  let done = false;
  let stopped = false;

  function log(line) {
    call(() => logger.log(line), null);
  }

  const worldRepository = () => (deps.world && deps.world.repository ? deps.world.repository : null);

  function graphNow() {
    const g = deps.graph;
    const r = g && typeof g.getGraph === "function" ? call(() => g.getGraph(), null) : null;
    return r && r.ok === true && r.graph && typeof r.graph.getSystem === "function" ? r.graph : null;
  }

  function galaxyReady() {
    if (!galaxy || galaxy.active !== true || typeof galaxy.ownerOf !== "function") return false;
    if (typeof galaxy.checkWorld !== "function") return false;
    const checked = call(() => galaxy.checkWorld(persistence), null);
    return Boolean(checked && checked.ok === true);
  }

  function restoreInTx(db, repo, graph, f, systemId) {
    if (call(() => galaxy.ownerOf(systemId), null) !== f) return { ok: false, reason: SKIP, detail: "owner" };
    const got = repo.getSystem(db, systemId, { includeInfluence: false });
    if (!got || !got.ok) return got || { ok: false, reason: "WORLD_READ_FAILED" };
    const s = got.system;
    if (!s) return { ok: false, reason: SKIP, detail: "no_row" };
    if (s.controllerFactionId !== null || s.occupationState !== STABLE || s.occupierFactionId !== null
      || s.capturedAt !== null || s.previousControllerFactionId !== f
      || (s.homeFactionId !== null && s.homeFactionId !== f)) {
      return { ok: false, reason: SKIP, detail: "taken" };
    }
    const vertex = call(() => graph.getSystem(systemId), null);
    if (!vertex) return { ok: false, reason: SKIP, detail: "no_vertex" };
    const { change } = planSystemControl(vertex, null, null, { controllerInfluence: W.seedControllerInfluence,
      sdeFactionInfluence: W.seedSdeFactionInfluence, galaxyOwnerOf: galaxy.ownerOf });
    if (change.state.controllerFactionId !== f) return { ok: false, reason: SKIP, detail: "plan" };
    const w = repo.applyChange(db, { systemId, expectedVersion: s.version, reason: WORLD_REASON,
      state: { controllerFactionId: f, previousControllerFactionId: null }, influence: change.influence },
    `${restoreKey(f, systemId)}:w`);
    if (!w.ok) return w;
    const h = repo.setHomeInTx(db, systemId, f);
    if (!h.ok) return h;
    return { ok: true, restored: !w.duplicate };
  }

  function restoreSystem(db, repo, graph, cand, out) {
    const { factionId: f, systemId } = cand;
    const res = journal.applyOnce(db, { key: restoreKey(f, systemId),
      aggregate: { type: FACTION_AGGREGATE, id: String(f) }, eventType: SYSTEM_EVENT,
      payload: { factionId: f, systemId } }, (tx) => restoreInTx(tx, repo, graph, f, systemId));
    if (res.ok && res.duplicate) {
      out.duplicate += 1;
      return;
    }
    if (res.ok) {
      out.restored += 1;
      out.systemIds.push(systemId);
      out.byFaction.set(f, (out.byFaction.get(f) || 0) + 1);
      return;
    }
    const refusal = res.reason === "APPLY_REFUSED" ? res.refusal : res;
    const reason = String((refusal && refusal.reason) || "REFUSED");
    if (reason === SKIP) {
      out.skipped += 1;
      return;
    }
    out.refused += 1;
    out.lastRefusal = `${systemId}:${reason}`;
  }

  function writeDone(db, out) {
    const r = journal.applyOnce(db, { key: DONE_KEY, aggregate: { type: FACTION_AGGREGATE, id: AGGREGATE_ID },
      eventType: DONE_EVENT, payload: {} }, () => ({ ok: true }));
    if (!r.ok) return r;
    out.done = true;
    return { ok: true };
  }

  function runPage(db, p, at) {
    const out = { restored: 0, skipped: 0, refused: 0, duplicate: 0, systemIds: [], byFaction: new Map(),
      lastRefusal: null, done: false };
    const repo = worldRepository();
    const graph = graphNow();
    if (!repo || typeof repo.setHomeInTx !== "function" || !graph) {
      return { ok: false, reason: "TRIM_RESTORE_UNAVAILABLE" };
    }
    const scan = journal.scanKeyRange(db, p.after === "" ? SCAN_FROM : p.after, SCAN_TO, readLimit,
      { after: p.after !== "" });
    if (!scan || !scan.ok) return scan || { ok: false, reason: "JOURNAL_SCAN_FAILED" };
    let cursor = p.after;
    let budget = perPass;
    let cut = false;
    for (const row of scan.rows) {
      const cand = abandonOf(row);
      if (cand !== null) {
        if (budget === 0) {
          cut = true;
          break;
        }
        budget -= 1;
        restoreSystem(db, repo, graph, cand, out);
      }
      cursor = row.key;
    }
    const more = cut || scan.rows.length >= readLimit;
    if (more) {
      const e = scheduler.enqueue(RESTORE_EVENT, AGGREGATE_ID, at, { page: p.page + 1, after: cursor },
        pageKey(p.page + 1), { tx: db, chained: true });
      if (!e || e.ok !== true) return { ok: false, reason: (e && e.reason) || "ENQUEUE_FAILED" };
    } else {
      const d = writeDone(db, out);
      if (!d.ok) return d;
    }
    return { ok: true, ...out };
  }

  function requestReproject(systemIds) {
    const sov = typeof deps.getSovProjection === "function" ? call(deps.getSovProjection, null) : null;
    if (!sov || typeof sov.requestReproject !== "function") return;
    for (const systemId of systemIds) call(() => sov.requestReproject(systemId, WORLD_REASON), null);
  }

  function onCommitted(out, page) {
    if (!out) return;
    counters.passes += 1;
    for (const name of ["restored", "skipped", "refused", "duplicate"]) counters[name] += out[name];
    for (const [f, n] of out.byFaction) byFaction.set(f, (byFaction.get(f) || 0) + n);
    if (out.lastRefusal) lastRefusal = out.lastRefusal;
    requestReproject(out.systemIds);
    if (out.restored + out.refused > 0) {
      log(`strategy: trim restore page=${page} restored=${out.restored} skipped=${out.skipped} `
        + `refused=${out.refused} duplicate=${out.duplicate}`);
    }
    if (out.done) {
      done = true;
      const parts = [...byFaction].sort((a, b) => a[0] - b[0]).map(([f, n]) => `${f}:${n}`);
      log(`strategy: trim restore done restored=${counters.restored} (${parts.join(",") || "none"}) `
        + `skipped=${counters.skipped} refused=${counters.refused}`
        + `${lastRefusal ? ` lastRefusal=${lastRefusal}` : ""}`);
    }
  }

  function validPayload(p) {
    return Boolean(p && typeof p === "object" && Number.isSafeInteger(p.page) && p.page >= 0
      && typeof p.after === "string" && Object.keys(p).sort().join() === "after,page"
      && (p.after === "" || (p.after > SCAN_FROM && p.after < SCAN_TO)));
  }

  function handler(ev, hctx) {
    try {
      const p = ev && ev.payload;
      if (!validPayload(p)) return { ok: false, reason: "TRIM_RESTORE_PAYLOAD_INVALID", permanent: true };
      if (stopped) return { ok: false, reason: "STRATEGY_STOPPED" };
      if (S.trimRestoreEnabled !== true || perPass === 0 || !galaxyReady()) {
        return { ok: true, outcome: "SKIPPED" };
      }
      const at = hctx && Number.isSafeInteger(hctx.now) ? hctx.now : ev.dueAt;
      return { ok: true, outcome: "DONE",
        effect: (tx) => runPage(tx, p, at),
        onCommitted: (out) => onCommitted(out, p.page) };
    } catch (err) {
      return { ok: false, reason: `TRIM_RESTORE_FAILED: ${messageOf(err)}` };
    }
  }

  function bootstrap(now) {
    try {
      if (S.trimRestoreEnabled !== true || !galaxyReady()) return { ok: true, enqueued: false, reason: "off" };
      if (perPass === 0) return { ok: false, reason: "TRIM_RESTORE_ROWS_TOO_SMALL", detail: `maxRows=${maxRows}` };
      const read = store.transaction("strategy.trimRestore.check", (db) => {
        const marker = journal.findByKey(db, DONE_KEY);
        if (!marker.ok) return marker;
        if (marker.found) return { ok: true, pending: false };
        const any = journal.scanKeyRange(db, SCAN_FROM, SCAN_TO, 1);
        if (!any.ok) return any;
        return { ok: true, pending: any.rows.length > 0 };
      });
      const v = read.ok ? read.value : read;
      if (!v || !v.ok) return { ok: false, reason: (v && v.reason) || "TX_FAILED" };
      if (!v.pending) return { ok: true, enqueued: false, reason: "nothing" };
      const e = scheduler.enqueue(RESTORE_EVENT, AGGREGATE_ID, now, { page: 0, after: "" }, pageKey(0));
      if (!e || e.ok !== true) {
        return { ok: false, reason: (e && e.reason) || "ENQUEUE_FAILED",
          ...(e && (e.detail || e.code) ? { detail: String(e.detail || e.code) } : {}) };
      }
      return { ok: true, enqueued: e.duplicate !== true };
    } catch (err) {
      return { ok: false, reason: `TRIM_RESTORE_BOOTSTRAP_FAILED: ${messageOf(err)}` };
    }
  }

  function getStatus() {
    return Object.freeze({ state: stopped ? "stopped" : (S.trimRestoreEnabled === true ? "on" : "off"), done,
      perPass, counters: Object.freeze({ ...counters }), lastRefusal });
  }

  return Object.freeze({
    handler,
    bootstrap,
    getStatus,
    stop() {
      stopped = true;
    },
  });
}

module.exports = { createTerritoryRestoreService, systemsPerPass, RESTORE_EVENT, restoreKey, pageKey, DONE_KEY,
  ROWS_PER_SYSTEM, FIXED_ROWS };
