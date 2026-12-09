"use strict";

const catalog = require("./catalog");
const model = require("./model");
const repository = require("./repository");
const { readSupplyInTx, readDemand, readWar } = require("./signals");
const { DAY_MS } = require("./schema");
const { createAbortSentinel } = require("../../persistence/store");

const newsFeed = require("./newsFeed");

const COUNTER_NAMES = Object.freeze(["rowsWritten", "regions", "truncatedReads", "signalFailed", "passFailed",
  "pruned", "snapshotFull", "budgetCut", "rowCut", "newsFacts", "newsCooldown", "newsCut", "newsPruned"]);

const PASS_ABORT = createAbortSentinel("prices.pass");
const ROWS_PER_COMMODITY = 2;
const ROWS_PER_REGION = catalog.COMMODITIES.length * ROWS_PER_COMMODITY;

const keyOf = (regionId, commodity) => `${regionId}|${commodity}`;

function readonlyMap(map) {
  return Object.freeze({
    get: (k) => map.get(k),
    has: (k) => map.has(k),
    get size() {
      return map.size;
    },
    keys: () => map.keys(),
    values: () => map.values(),
    entries: () => map.entries(),
    forEach: (fn) => map.forEach((v, k) => fn(v, k)),
    [Symbol.iterator]: () => map.entries(),
  });
}

function meansOf(supply) {
  const means = new Map();
  const n = supply.stationRegions.size;
  if (n === 0) return means;
  for (const stock of supply.byRegion.values()) {
    for (const [c, qty] of stock) means.set(c, (means.get(c) || 0) + qty);
  }
  for (const [c, sum] of means) means.set(c, sum / n);
  return means;
}

function pickRegions(regions, cursor, limit) {
  if (regions.length === 0) return [];
  let start = regions.findIndex((r) => r > cursor);
  if (start < 0) start = 0;
  const out = [];
  for (let i = 0; i < Math.min(limit, regions.length); i += 1) out.push(regions[(start + i) % regions.length]);
  return out;
}

function bootCursor(regions, bucket) {
  const n = regions.length;
  if (n === 0) return -1;
  const start = bucket % n;
  return regions[(start + n - 1) % n];
}

function createPricesService(deps) {
  const { store, settings: S, clock, telemetry } = deps;
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => performance.now();
  const getLoss = typeof deps.getLossReplacement === "function" ? deps.getLossReplacement : () => null;
  const getStations = typeof deps.getStationRepository === "function" ? deps.getStationRepository : () => null;
  const getGraph = typeof deps.getGraph === "function" ? deps.getGraph : () => null;
  const txRows = store.limits && Number.isSafeInteger(store.limits.maxRowsPerTransaction)
    && store.limits.maxRowsPerTransaction > 0 ? store.limits.maxRowsPerTransaction : ROWS_PER_REGION + S.pruneBatch;
  const counters = Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]));
  let state = "on";
  let stopReason = null;
  let snapshot = new Map();
  let view = readonlyMap(snapshot);
  let truncated = false;
  let cursor = -1;
  let passes = 0;
  let truncatedReads = 0;
  let lastPassAt = null;
  let lastPassMs = null;
  let lastReadMs = null;

  const bump = (name, n = 1) => {
    if (!Object.prototype.hasOwnProperty.call(counters, name) || n === 0) return;
    counters[name] += n;
    if (!telemetry || typeof telemetry.count !== "function") return;
    try {
      telemetry.count(`prices.${name}`, n);
    } catch (_err) {
    }
  };

  function observe(name, ms) {
    if (!telemetry || typeof telemetry.observe !== "function") return;
    try {
      telemetry.observe(name, ms);
    } catch (_err) {
    }
  }

  function load(rows, wasTruncated) {
    const next = new Map();
    for (const r of rows) next.set(keyOf(r.regionId, r.commodity), r.indexPermille);
    snapshot = next;
    view = readonlyMap(snapshot);
    truncated = wasTruncated === true;
  }

  function publish(writes) {
    if (writes.length === 0) return;
    const next = new Map(snapshot);
    for (const w of writes) {
      const key = keyOf(w.row.regionId, w.row.commodity);
      if (!next.has(key) && next.size >= S.maxIndexRows) {
        truncated = true;
        bump("snapshotFull", 1);
        continue;
      }
      next.set(key, w.row.indexPermille);
    }
    snapshot = next;
    view = readonlyMap(snapshot);
  }

  function snapshotRegions() {
    const out = new Set();
    for (const key of snapshot.keys()) out.add(Number(key.slice(0, key.indexOf("|"))));
    return out;
  }

  function regionsOf(supply, demand, war) {
    const all = new Set([...supply.stationRegions, ...supply.byRegion.keys(), ...demand.byRegion.keys(),
      ...war.byRegion.keys(), ...snapshotRegions()]);
    return [...all].filter((r) => Number.isSafeInteger(r) && r > 0).sort((a, b) => a - b);
  }

  function writePlanInTx(db, plan, at, candidates) {
    let rows = 0;
    for (const w of plan) {
      const r = repository.upsertIndexInTx(db, w.row, at);
      if (!r.ok) throw PASS_ABORT;
      rows += 1;
      if (w.move) {
        const d = repository.upsertDayInTx(db, w.move, at);
        if (!d.ok) throw PASS_ABORT;
        rows += 1;
        if (candidates) {
          const c = newsFeed.candidateOf(w.move, d.open, d.close, S.newsThresholdPermille);
          if (c) candidates.push(c);
        }
      }
    }
    return rows;
  }

  function writeNewsInTx(db, candidates, day, at, budget) {
    const maxFacts = Math.max(0, Math.min(S.newsMaxPerPass, budget));
    if (candidates.length === 0) return { inserted: 0, cooldown: 0, cut: 0 };
    const r = newsFeed.writeFactsInTx(db, candidates, { day, at, cooldownDays: S.newsCooldownDays, maxFacts });
    if (!r.ok) throw PASS_ABORT;
    return { inserted: r.inserted, cooldown: r.cooldown, cut: r.cut };
  }

  function finish(t0, at, result) {
    const ms = Math.max(0, nowMs() - t0);
    observe("prices.passMs", ms);
    passes += 1;
    lastPassAt = at;
    lastPassMs = ms;
    return result;
  }

  function runPass() {
    if (state !== "on") return { ok: false, reason: "PRICES_STOPPED" };
    const t0 = nowMs();
    const at = clock.now();
    if (!Number.isSafeInteger(at) || at < 0) return { ok: false, reason: "PRICES_PASS_FAILED", detail: "clock" };
    const bucket = Math.floor(at / S.passMs);
    const day = Math.floor(at / DAY_MS);
    const loss = getLoss();
    const demand = readDemand(loss, S);
    const war = demand.ok ? readWar(loss, S) : demand;
    if (!demand.ok || !war.ok) {
      bump("signalFailed", 1);
      return finish(t0, at, { ok: false, reason: "PRICES_SIGNAL_FAILED", detail: (demand.ok ? war : demand).detail });
    }
    const stationRepository = getStations();
    let graph = null;
    try {
      graph = getGraph();
    } catch (_err) {
      graph = null;
    }
    const tx = store.transaction("prices.pass", (db) => {
      const supply = readSupplyInTx(db, { stationRepository, graph }, S);
      if (!supply.ok) return supply;
      const t1 = nowMs();
      const means = meansOf(supply);
      const regions = regionsOf(supply, demand, war);
      const from = cursor < 0 ? bootCursor(regions, bucket) : cursor;
      const picked = pickRegions(regions, from, S.maxRegionsPerPass);
      const done = [];
      const writes = [];
      const candidates = S.newsEnabled ? [] : null;
      let rows = 0;
      let cut = null;
      for (const regionId of picked) {
        if (done.length > 0 && nowMs() - t1 >= S.maxPassMs) {
          cut = "budgetCut";
          break;
        }
        if (done.length > 0 && rows + ROWS_PER_REGION > txRows) {
          cut = "rowCut";
          break;
        }
        const ex = repository.listRegionInTx(db, regionId, catalog.COMMODITIES.length);
        if (!ex.ok) throw PASS_ABORT;
        const plan = model.planRegion({ regionId, bucket, day,
          existing: new Map(ex.rows.map((r) => [r.commodity, r])), stock: supply.byRegion.get(regionId) || null,
          hasStations: supply.stationRegions.has(regionId), means,
          demandLost: demand.byRegion.get(regionId) || null, lostIsk: war.byRegion.get(regionId) || 0 }, catalog, S);
        rows += writePlanInTx(db, plan, at, candidates);
        writes.push(...plan);
        done.push(regionId);
      }
      const news = candidates ? writeNewsInTx(db, candidates, day, at, txRows - rows) : null;
      const used = rows + (news ? news.inserted : 0);
      let pruned = 0;
      const pruneLimit = Math.min(S.pruneBatch, txRows - used);
      if (pruneLimit > 0 && nowMs() - t1 < S.maxPassMs) {
        const p = repository.pruneDaysInTx(db, day - S.historyDays, pruneLimit);
        if (!p.ok) throw PASS_ABORT;
        pruned = p.deleted;
      }
      if (news) {
        news.pruned = 0;
        const newsPruneLimit = Math.min(S.pruneBatch - pruned, txRows - used - pruned);
        if (newsPruneLimit > 0 && nowMs() - t1 < S.maxPassMs) {
          const p = repository.pruneNewsInTx(db, day - Math.max(S.historyDays, S.newsCooldownDays), newsPruneLimit);
          if (!p.ok) throw PASS_ABORT;
          news.pruned = p.deleted;
        }
      }
      const reads = [supply, demand, war].filter((s) => s.truncated === true).length;
      return { ok: true, done, writes, rows, pruned, reads, cut, news, readMs: Math.max(0, t1 - t0) };
    });
    if (!tx || tx.ok !== true || !tx.value || tx.value.ok !== true) {
      const signal = Boolean(tx && tx.ok === true && tx.value);
      bump(signal ? "signalFailed" : "passFailed", 1);
      const detail = signal ? tx.value.detail : String((tx && tx.reason) || "tx");
      return finish(t0, at, { ok: false, reason: signal ? "PRICES_SIGNAL_FAILED" : "PRICES_PASS_FAILED", detail });
    }
    const v = tx.value;
    publish(v.writes);
    if (v.done.length > 0) cursor = v.done[v.done.length - 1];
    truncatedReads += v.reads;
    lastReadMs = v.readMs;
    observe("prices.readMs", v.readMs);
    if (v.cut) bump(v.cut, 1);
    bump("rowsWritten", v.rows);
    bump("regions", v.done.length);
    bump("truncatedReads", v.reads);
    bump("pruned", v.pruned);
    if (v.news) {
      bump("newsFacts", v.news.inserted);
      bump("newsCooldown", v.news.cooldown);
      bump("newsCut", v.news.cut);
      bump("newsPruned", v.news.pruned);
    }
    return finish(t0, at, { ok: true, bucket, regions: v.done, rows: v.rows, pruned: v.pruned, cut: v.cut,
      ...(v.news ? { news: v.news } : {}) });
  }

  function indexOf(regionId, commodity) {
    if (state !== "on" || !Number.isSafeInteger(regionId) || regionId < 0 || !catalog.isCommodity(commodity)) {
      return model.BASE_PERMILLE;
    }
    const v = snapshot.get(keyOf(regionId, commodity));
    return v === undefined ? model.BASE_PERMILLE : v;
  }

  function getStatus() {
    return Object.freeze({ state, ...(stopReason ? { reason: stopReason } : {}), lastPassAt, lastPassMs, lastReadMs,
      regionsCursor: cursor < 0 ? null : cursor, rows: snapshot.size, passes, truncatedReads, truncated,
      counters: Object.freeze({ ...counters }) });
  }

  function stop(reason) {
    if (state !== "on") return;
    state = "stopped";
    stopReason = String(reason || "stopped");
  }

  return Object.freeze({ runPass, load, indexOf, snapshot: () => view, getStatus, stop, bump, observe,
    getPasses: () => passes, isOn: () => state === "on" });
}

module.exports = { createPricesService, COUNTER_NAMES, pickRegions, bootCursor, meansOf };
