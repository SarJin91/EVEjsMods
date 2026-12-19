"use strict";

const { createRng, deriveSeed } = require("../util/rng");
const { planRun, retargetVenture, runLossOf } = require("./tradeRuns");
const { RUN_ARCHETYPES, RUN_OPEN_STATE, RUN_KILLED_REASON } = require("./tradeRunSchema");

const STATION_ONLINE = "ONLINE";
const ITEM_KIND = "mineral";
const HAUL = "HAUL";
const VENTURE_DONE = "DONE";
const VENTURE_LOST = "LOST";
const SHORT_STATUSES = Object.freeze(["CRITICAL", "SHORT"]);

const TYPE_KEY = /^type:(\d+)$/;

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const cmpText = (a, b) => (a < b ? -1 : (a > b ? 1 : 0));

function typeIdOf(itemKey) {
  const m = typeof itemKey === "string" ? TYPE_KEY.exec(itemKey) : null;
  const id = m ? Number(m[1]) : null;
  return isId(id) ? id : null;
}

function call(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

/**
 * Per-pass glue between free corp hauling ventures and mineral trade runs.
 * `settings`: materials.runs plus premiumMaxPermille, surplusDays, maxStations, cargoUnitsPerPilot, prices,
 * maxBfsSystems and memoMax.
 */
function createTradeRunPass(deps) {
  const R = deps.settings;
  const book = deps.book;
  let reachGraph = null;
  const reachMemo = new Map();
  const live = new Map();
  const liveBySystem = new Map();

  function forgetLive(runId) {
    const e = live.get(runId);
    if (!e) return;
    live.delete(runId);
    for (const id of e.systems) {
      const set = liveBySystem.get(id);
      if (!set) continue;
      set.delete(runId);
      if (set.size === 0) liveBySystem.delete(id);
    }
  }

  function noteLive(run, corpRow, ventureRow, graph, at) {
    if (R.liveEnabled !== true || !graph || typeof graph.findRoute !== "function" || !isId(R.maxOpen)) return;
    const typeId = typeIdOf(run.itemKey);
    const found = typeId === null ? null
      : call(() => graph.findRoute(run.buySystemId, run.sellSystemId, { wormholes: false }), null);
    const systems = found && found.ok === true && Array.isArray(found.route) ? [...new Set(found.route.filter(isId))]
      : [];
    if (systems.length === 0) return;
    while (live.size >= R.maxOpen) forgetLive(live.keys().next().value);
    const span = Math.max(1, ventureRow.travel_steps) * deps.ventures.stepMs;
    live.set(run.runId, Object.freeze({ runId: run.runId, ventureId: run.ventureId, corpId: run.corpId,
      corpName: typeof corpRow.name === "string" ? corpRow.name : null, typeId, quantity: run.quantity,
      systems: Object.freeze(systems), startAt: at, span }));
    for (const id of systems) {
      if (!liveBySystem.has(id)) liveBySystem.set(id, new Set());
      liveBySystem.get(id).add(run.runId);
    }
  }

  function runsIn(systemId, at) {
    const set = liveBySystem.get(systemId);
    if (!set || !Number.isFinite(at)) return [];
    const out = [];
    for (const runId of [...set]) {
      const e = live.get(runId);
      if (!e) continue;
      if (at >= e.startAt + e.span) {
        forgetLive(runId);
        continue;
      }
      const i = e.systems.indexOf(systemId);
      const n = e.systems.length;
      const from = e.startAt + Math.floor((e.span * i) / n);
      const until = e.startAt + Math.floor((e.span * (i + 1)) / n);
      if (at < from || at >= until) continue;
      out.push(Object.freeze({ runId: e.runId, ventureId: e.ventureId, corpId: e.corpId, corpName: e.corpName,
        typeId: e.typeId, quantity: e.quantity, until }));
    }
    return out;
  }

  function distancesOf(graph, home) {
    if (!graph || typeof deps.bfs !== "function" || typeof graph.getNeighbors !== "function") return null;
    if (reachGraph !== graph) {
      reachGraph = graph;
      reachMemo.clear();
    }
    if (reachMemo.has(home)) return reachMemo.get(home);
    const found = call(() => deps.bfs([home], (id) => graph.getNeighbors(id),
      { maxJumps: R.maxJumps, maxSystems: R.maxBfsSystems }), null);
    if (!(found instanceof Map)) return null;
    if (reachMemo.size >= R.memoMax) reachMemo.clear();
    reachMemo.set(home, found);
    return found;
  }

  function begin(tx, { now, graph, tally, logs }) {
    let starts = 0;
    let open = null;
    let market;
    const factionStations = new Map();
    const stockMemo = new Map();
    const stationSystem = new Map();
    const stations = call(() => deps.getStations(), null);
    const repo = stations && stations.repository && call(() => stations.getMode(), "off") === "ready"
      ? stations.repository : null;
    const hubs = typeof deps.getHubs === "function" ? call(() => deps.getHubs(), null) : null;
    const routeRisk = hubs && typeof hubs.routeRisk === "function"
      ? (from, to) => call(() => hubs.routeRisk(from, to), null) : null;

    function marketOf() {
      if (market !== undefined) return market;
      const m = typeof deps.getMaterials === "function" ? call(() => deps.getMaterials(), null) : null;
      const sh = m && typeof m.listShortages === "function" ? call(() => m.listShortages(), null) : null;
      const su = m && typeof m.listSurpluses === "function" ? call(() => m.listSurpluses(), null) : null;
      market = sh && sh.ok === true && su && su.ok === true && Array.isArray(sh.rows) && Array.isArray(su.rows)
        ? { shortages: sh.rows.filter((r) => r && SHORT_STATUSES.includes(r.status)), surpluses: su.rows } : null;
      return market;
    }

    function onlineOf(factionId) {
      if (factionStations.has(factionId)) return factionStations.get(factionId);
      const l = repo.listStationsOfFaction(tx, factionId, { states: [STATION_ONLINE] });
      const list = l && l.ok === true ? l.records : [];
      for (const s of list) stationSystem.set(s.stationId, s.systemId);
      factionStations.set(factionId, list);
      return list;
    }

    function near(factionId, dist) {
      return onlineOf(factionId).filter((s) => dist.has(s.systemId))
        .sort((a, b) => dist.get(a.systemId) - dist.get(b.systemId) || cmpText(a.stationId, b.stationId))
        .slice(0, R.maxStations)
        .map((s) => {
          const sys = graph ? call(() => graph.getSystem(s.systemId), null) : null;
          return { stationId: s.stationId, systemId: s.systemId, jumps: dist.get(s.systemId),
            secClass: sys && typeof sys.secClass === "string" ? sys.secClass : null,
            npcStationId: isId(s.npcStationId) ? s.npcStationId : null };
        });
    }

    function stockOf(stationId, itemKey) {
      const k = `${stationId}|${itemKey}`;
      if (stockMemo.has(k)) return stockMemo.get(k);
      const g = repo.getStock(tx, stationId);
      const it = g && g.ok === true ? g.items.find((x) => x.itemKind === ITEM_KIND && x.itemKey === itemKey) : null;
      const n = it ? it.quantity : 0;
      stockMemo.set(k, n);
      return n;
    }

    function openCount() {
      if (open === null) {
        const c = book.countOpenInTx(tx);
        if (!c.ok) throw new Error(`trade runs count: ${c.reason}`);
        open = c.count;
      }
      return open;
    }

    function inputsOf(home) {
      const mk = marketOf();
      if (!mk || !repo) return null;
      const dist = distancesOf(graph, home);
      if (!dist) return null;
      const sellKeys = new Set(mk.surpluses.map((r) => r.itemKey));
      const buyKeys = new Set(mk.shortages.map((r) => r.itemKey));
      const shortages = mk.shortages.filter((r) => sellKeys.has(r.itemKey) && isId(R.prices[r.itemKey]))
        .map((r) => ({ ...r, stations: near(r.factionId, dist) })).filter((r) => r.stations.length > 0);
      if (shortages.length === 0) return null;
      const surpluses = mk.surpluses.filter((r) => buyKeys.has(r.itemKey))
        .map((r) => ({ ...r, stations: near(r.factionId, dist)
          .map((s) => ({ ...s, stock: stockOf(s.stationId, r.itemKey) })) }))
        .filter((r) => r.stations.length > 0);
      return surpluses.length === 0 ? null : { shortages, surpluses };
    }

    function start(corpRow, corpValues, ventureRow) {
      if (R.startEnabled !== true || ventureRow.kind !== HAUL || !RUN_ARCHETYPES.includes(corpRow.archetype)) {
        return null;
      }
      if (starts >= R.maxStartsPerPass) {
        tally("tradeRunSkipPassBudget");
        return null;
      }
      if (openCount() >= R.maxOpen) {
        tally("tradeRunSkipFull");
        return null;
      }
      const inputs = inputsOf(corpRow.home_system_id);
      if (!inputs) {
        tally("tradeRunSkipNoPair");
        return null;
      }
      const p = planRun({ corp: { ...corpRow, ...corpValues }, venture: ventureRow, shortages: inputs.shortages,
        surpluses: inputs.surpluses, routeRisk, params: R,
        rng: createRng(deriveSeed(corpRow.seed, "fctrade", ventureRow.seq)) });
      if (!p.ok) {
        tally("tradeRunSkipNoPair");
        return null;
      }
      const b = book.buyInTx(tx, p.run, now);
      if (!b.ok || b.duplicate) {
        tally("tradeRunSkipRefused");
        return null;
      }
      starts += 1;
      open += 1;
      stockMemo.delete(`${p.run.buyStationId}|${p.run.itemKey}`);
      tally("tradeRunStarted");
      logs.push(lineOf(p.run, "BOUGHT"));
      const row = retargetVenture(ventureRow, p.run, deps.ventures);
      noteLive(p.run, corpRow, row, graph, now);
      return { row, buyIsk: p.run.buyIsk };
    }

    const runMemo = new Map();

    function storedRunOf(venture) {
      if (!venture || venture.kind !== HAUL) return null;
      if (runMemo.has(venture.venture_id)) return runMemo.get(venture.venture_id);
      const g = book.getByVentureInTx(tx, venture.venture_id);
      if (!g.ok) throw new Error(`trade run ${venture.venture_id}: ${g.reason}`);
      runMemo.set(venture.venture_id, g.run || null);
      return g.run || null;
    }

    function runOf(venture) {
      if (!venture || venture.kind !== HAUL || openCount() === 0) return null;
      const run = storedRunOf(venture);
      return run && run.state === RUN_OPEN_STATE ? run : null;
    }

    function killedRunOf(venture) {
      const run = storedRunOf(venture);
      return run && run.state === "LOST" && run.endReason === RUN_KILLED_REASON ? run : null;
    }

    function killedOf(venture) {
      return killedRunOf(venture) !== null;
    }

    function systemOf(stationId) {
      if (stationSystem.has(stationId)) return stationSystem.get(stationId);
      const g = repo ? repo.getStation(tx, stationId) : null;
      const id = g && g.ok === true && g.record ? g.record.systemId : null;
      stationSystem.set(stationId, id);
      return id;
    }

    function lossOf(venture) {
      const run = runOf(venture);
      if (!run || !routeRisk) return null;
      const from = systemOf(run.buyStationId);
      const to = systemOf(run.sellStationId);
      if (!isId(from) || !isId(to)) return null;
      return runLossOf(run, routeRisk(from, to), R.lossRiskScalePermille);
    }

    function closed(run, r) {
      if (r.state === "DELIVERED") tally("tradeRunDelivered");
      else if (r.state === "LOST") tally("tradeRunLost");
      else if (r.dropped === true) tally("tradeRunDropped");
      else tally("tradeRunRefunded");
      forgetLive(run.runId);
      runMemo.delete(run.ventureId);
      logs.push(lineOf(run, r.dropped === true ? "DROPPED" : r.state));
    }

    function close(venture, endState) {
      const run = runOf(venture);
      if (!run) {
        const killed = killedRunOf(venture);
        if (!killed) return null;
        closed(killed, { state: "LOST" });
        return { state: "LOST", earnedIsk: 0, lostIsk: killed.buyIsk, buyIsk: killed.buyIsk };
      }
      const r = endState === "DONE" ? book.sellInTx(tx, run, now) : book.loseInTx(tx, run, now);
      if (r.ok && r.duplicate) {
        tally("tradeRunCloseFailed");
        return null;
      }
      if (!r.ok) {
        tally(r.retry === true ? "tradeRunDeferred" : "tradeRunCloseFailed");
        forgetLive(run.runId);
        logs.push(lineOf(run, "DEFERRED"));
        return { state: RUN_OPEN_STATE, deferred: true, earnedIsk: 0, lostIsk: 0, buyIsk: run.buyIsk };
      }
      open -= 1;
      closed(run, r);
      return { state: r.state, earnedIsk: r.earnedIsk || 0, lostIsk: r.lostIsk || 0, buyIsk: run.buyIsk };
    }

    function sweepOne(run, ventureState) {
      const corp = deps.corps.getInTx(tx, run.corpId);
      if (!corp.ok) throw new Error(`trade run corp ${run.corpId}: ${corp.reason}`);
      if (!corp.row) {
        const back = ventureState === VENTURE_LOST ? book.loseInTx(tx, run, now)
          : book.returnInTx(tx, run, now, "CORP_GONE");
        if (!back.ok || back.duplicate) {
          if (back.retry !== true) tally("tradeRunCloseFailed");
          return false;
        }
        tally("tradeRunSweptNoCorp");
        closed(run, back);
        return true;
      }
      const r = ventureState === VENTURE_LOST ? book.loseInTx(tx, run, now)
        : (ventureState === VENTURE_DONE ? book.sellInTx(tx, run, now)
          : book.returnInTx(tx, run, now, "VENTURE_CLOSED"));
      if (!r.ok || r.duplicate) {
        if (r.retry !== true) tally("tradeRunCloseFailed");
        return false;
      }
      const earned = r.earnedIsk || 0;
      const settled = deps.corps.settleTradeRunInTx(tx, { corpId: run.corpId, isk: earned,
        earned: Math.max(0, earned - run.buyIsk), lost: r.lostIsk || 0, at: now });
      if (!settled.ok) tally("tradeRunCloseFailed");
      tally("tradeRunSwept");
      closed(run, r);
      return true;
    }

    function sweep() {
      if (!deps.corps || !isId(R.sweepPerPass)) return 0;
      const l = book.listOrphansInTx(tx, { limit: R.sweepPerPass });
      if (!l.ok) throw new Error(`trade run sweep: ${l.reason}`);
      let n = 0;
      for (const o of l.rows) {
        if (o.ventureState !== VENTURE_LOST && !repo) continue;
        if (sweepOne(o.run, o.ventureState)) n += 1;
      }
      return n;
    }

    const swept = sweep();

    return Object.freeze({ start, lossOf, killedOf, close, swept });
  }

  return Object.freeze({ begin, runsIn, forget: forgetLive });
}

function lineOf(run, state) {
  return `trade run ${run.runId} ${run.itemKey} x${run.quantity} ${run.buyFactionId}->${run.sellFactionId} ${state}`;
}

module.exports = { createTradeRunPass };
