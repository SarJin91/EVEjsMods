"use strict";

const { deterministicUnit } = require("../util/rng");
const { shortagePremiumOf, premiumPriceOf } = require("../strategy/data/shortageProfile");
const { HULLS } = require("../economy/data/industryCatalog");
const { VOLUME_UNITS_PER_M3, MINERAL_VOLUME } = require("../economy/data/cargoVolumes");
const { createTradeRunRepository } = require("./tradeRunRepository");
const RS = require("./tradeRunSchema");

const { RUN_OPEN_STATE, RUN_KILLED_REASON, runIdOf, buyKeyOf, buyTreasuryKeyOf, sellKeyOf, sellTreasuryKeyOf,
  refundKeyOf } = RS;

const PERMILLE = 1000;
const MILLI = 1000;
const ITEM_KIND = "mineral";
const STATION_ONLINE = "ONLINE";
const TREASURY_READY = "ready";
const STATUS_RANK = Object.freeze({ CRITICAL: 0, SHORT: 1 });
const SAVEPOINT_ABORT = Symbol("free-trade-run-savepoint-abort");
const CARGO_UNITS_PER_PILOT = Math.floor((HULLS.industrial.cargoMedianM3 * VOLUME_UNITS_PER_M3) / MINERAL_VOLUME);

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const refuse = (reason) => ({ ok: false, reason });
const cmpText = (a, b) => (a < b ? -1 : (a > b ? 1 : 0));

function call(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function validParams(p) {
  return Boolean(p) && isCount(p.maxJumps) && isCount(p.marginPermille) && isCount(p.premiumMaxPermille)
    && isId(p.cargoUnitsPerPilot) && isCount(p.surplusDays) && p.prices && typeof p.prices === "object";
}

function sellableOf(row, station, surplusDays) {
  const keep = (isCount(row.usePerDay) ? row.usePerDay : 0) * surplusDays;
  const spare = (isCount(row.stock) ? row.stock : 0) - keep;
  return Math.max(0, Math.min(spare, isCount(station.stock) ? station.stock : 0));
}

function inReach(stations, maxJumps) {
  return (Array.isArray(stations) ? stations : []).filter((s) => s && typeof s.stationId === "string"
    && isId(s.systemId) && isCount(s.jumps) && s.jumps <= maxJumps);
}

function bestSource(row, maxJumps, surplusDays) {
  let best = null;
  for (const s of inReach(row.stations, maxJumps)) {
    const sellable = sellableOf(row, s, surplusDays);
    if (sellable < 1) continue;
    if (best === null || sellable > best.sellable || (sellable === best.sellable
      && cmpText(s.stationId, best.station.stationId) < 0)) {
      best = { station: s, sellable };
    }
  }
  return best;
}

function nearestDest(row, maxJumps) {
  const list = inReach(row.stations, maxJumps)
    .sort((a, b) => a.jumps - b.jumps || cmpText(a.stationId, b.stationId));
  return list.length > 0 ? list[0] : null;
}

function riskWeightOf(routeRisk, from, to) {
  const r = typeof routeRisk === "function" ? call(() => routeRisk(from, to), null) : null;
  const risk = r && r.ok === true && isCount(r.riskPermille) ? Math.min(PERMILLE, r.riskPermille) : PERMILLE / 2;
  return PERMILLE - risk + 1;
}

function pickWeightedCandidate(cands, rng) {
  let sum = 0;
  for (const c of cands) sum += c.weight;
  let r = rng.nextInt(1, sum);
  for (const c of cands) {
    if (r <= c.weight) return c;
    r -= c.weight;
  }
  return cands[cands.length - 1];
}

/**
 * Picks a mineral run for a hauling venture: buy at a surplus faction station, sell to a short faction station.
 * Stations come attached to the profile rows (`stations: [{stationId, systemId, jumps, secClass, stock?}]`).
 * @returns {{ok:true, run:object}|{ok:false, reason:string}}
 */
function planRun({ corp, venture, shortages, surpluses, routeRisk, params, rng } = {}) {
  if (!corp || !venture || !isId(corp.corp_id) || !isId(venture.crew) || typeof venture.venture_id !== "string"
    || !validParams(params) || !rng || !Array.isArray(shortages) || !Array.isArray(surpluses)) {
    return refuse("RUN_INVALID_INPUT");
  }
  const p = params;
  const isk = isCount(corp.isk) ? corp.isk : 0;
  const statuses = new Map();
  for (const r of shortages) if (r && isId(r.factionId)) statuses.set(`${r.factionId}|${r.itemKey}`, r.status);
  const cands = [];
  let reason = "NO_PAIR";
  for (const buyer of shortages) {
    if (!buyer || !isId(buyer.factionId) || !Object.prototype.hasOwnProperty.call(STATUS_RANK, buyer.status)) continue;
    const ref = p.prices[buyer.itemKey];
    if (!isId(ref)) continue;
    const premium = shortagePremiumOf(new Map([[buyer.itemKey, buyer.status]]), buyer.itemKey, p.premiumMaxPermille);
    if (premium < p.marginPermille || premium < 1) {
      reason = "MARGIN";
      continue;
    }
    const dest = nearestDest(buyer, p.maxJumps);
    if (dest === null) continue;
    for (const seller of surpluses) {
      if (!seller || seller.itemKey !== buyer.itemKey || !isId(seller.factionId)
        || seller.factionId === buyer.factionId) continue;
      if (statuses.has(`${seller.factionId}|${seller.itemKey}`)) continue;
      const src = bestSource(seller, p.maxJumps, p.surplusDays);
      if (src === null) continue;
      cands.push({ buyer, seller, dest, src, ref, premium, rank: STATUS_RANK[buyer.status], weight: 0 });
    }
  }
  if (cands.length === 0) return refuse(reason);
  const top = Math.min(...cands.map((c) => c.rank));
  const best = cands.filter((c) => c.rank === top).sort((a, b) => a.buyer.factionId - b.buyer.factionId
    || a.seller.factionId - b.seller.factionId || cmpText(a.buyer.itemKey, b.buyer.itemKey)
    || cmpText(a.src.station.stationId, b.src.station.stationId));
  for (const c of best) c.weight = riskWeightOf(routeRisk, c.src.station.systemId, c.dest.systemId);
  const c = pickWeightedCandidate(best, rng);
  const capacity = venture.crew * p.cargoUnitsPerPilot;
  const affordable = Math.floor((isk * MILLI) / c.ref);
  const quantity = Math.min(capacity, affordable, c.src.sellable);
  const buyIsk = Math.floor((quantity * c.ref) / MILLI);
  if (quantity < 1 || buyIsk < 1) return refuse("NO_FUNDS");
  const sellUnit = premiumPriceOf(c.ref, c.premium, null);
  const sellIskQuote = Math.floor((quantity * sellUnit) / MILLI);
  if (!Number.isSafeInteger(sellIskQuote) || sellIskQuote <= buyIsk) return refuse("MARGIN");
  return { ok: true, run: Object.freeze({ runId: runIdOf(venture.venture_id), ventureId: venture.venture_id,
    corpId: corp.corp_id, itemKind: ITEM_KIND, itemKey: c.buyer.itemKey, quantity,
    buyStationId: c.src.station.stationId, buyFactionId: c.seller.factionId, buySystemId: c.src.station.systemId,
    sellStationId: c.dest.stationId, sellFactionId: c.buyer.factionId, sellSystemId: c.dest.systemId,
    sellJumps: c.dest.jumps, sellSecClass: c.dest.secClass || null,
    sellNpcStationId: isId(c.dest.npcStationId) ? c.dest.npcStationId : null, buyIsk, sellIskQuote,
    premiumPermille: c.premium, status: c.buyer.status }) };
}

/** HAUL venture row re-aimed at the buyer station of the run, same work steps. */
function retargetVenture(row, run, V) {
  const travelSteps = Math.ceil(run.sellJumps / V.jumpsPerStep);
  return Object.freeze({ ...row, state: travelSteps > 0 ? "TRAVEL" : "WORKING",
    system_id: travelSteps > 0 ? row.home_system_id : run.sellSystemId, target_system_id: run.sellSystemId,
    target_station_id: run.sellNpcStationId, sec_band: run.sellSecClass || row.sec_band, jumps: run.sellJumps,
    travel_steps: travelSteps, steps_total: 2 * travelSteps + row.work_steps });
}

/** Loss of a run's venture from the route risk; null = no usable risk, the caller keeps the band roll. */
function runLossOf(run, risk, scalePermille) {
  if (!run || !risk || risk.ok !== true || !isCount(risk.riskPermille) || !isCount(scalePermille)) return null;
  const chance = Math.min(PERMILLE * PERMILLE, risk.riskPermille * scalePermille) / (PERMILLE * PERMILLE);
  return deterministicUnit(run.runId, "loss") < chance;
}

function createTradeRunBook(deps) {
  const repository = deps.repository || createTradeRunRepository();
  const savepoints = new WeakMap();

  function inSavepoint(tx, fn) {
    let run = savepoints.get(tx);
    if (!run) {
      run = tx.transaction((body, holder) => {
        const r = body();
        if (!r || r.ok !== true) {
          holder.refusal = r || refuse("RUN_FAILED");
          throw SAVEPOINT_ABORT;
        }
        return r;
      });
      savepoints.set(tx, run);
    }
    const holder = { refusal: null };
    try {
      return run(fn, holder);
    } catch (err) {
      if (err === SAVEPOINT_ABORT && tx.inTransaction === true) return holder.refusal;
      throw err;
    }
  }

  function stationsRepo() {
    const st = typeof deps.getStations === "function" ? call(deps.getStations, null) : null;
    if (!st || !st.repository || call(() => st.getMode(), "off") !== "ready") return null;
    return st.repository;
  }

  function treasuryNow() {
    const t = typeof deps.getTreasury === "function" ? call(deps.getTreasury, null) : null;
    return t && typeof t.settleMarketInTx === "function" && typeof t.readMarketAccountInDb === "function" ? t : null;
  }

  function accountOf(tx, treasury, factionId, at) {
    const a = call(() => treasury.readMarketAccountInDb(tx, factionId, at), null);
    return a && a.ok === true && a.mode === TREASURY_READY ? a : null;
  }

  function stockChecked(r, key) {
    if (!r || r.ok !== true) return { ...(r || refuse("STOCK_FAILED")), stage: key };
    if (r.duplicate) return { ok: false, reason: "NESTED_KEY_REUSED", detail: key };
    return { ok: true };
  }

  function settle(tx, treasury, spec, key) {
    const r = treasury.settleMarketInTx(tx, spec, key);
    if (!r || r.ok !== true) return { ...(r || refuse("TREASURY_SETTLE_FAILED")), stage: key };
    if (r.duplicate) return { ok: false, reason: "NESTED_KEY_REUSED", detail: key };
    return { ok: true };
  }

  function buyInTx(tx, run, at) {
    if (!tx || tx.inTransaction !== true) return refuse("TX_REQUIRED");
    const repo = stationsRepo();
    if (!repo) return refuse("STATIONS_OFF");
    const treasury = treasuryNow();
    if (!treasury) return refuse("TREASURY_OFF");
    const acct = accountOf(tx, treasury, run.buyFactionId, at);
    if (!acct || acct.seeded !== true) return refuse("SELLER_NO_TREASURY");
    const seen = repository.getByVentureInTx(tx, run.ventureId);
    if (!seen.ok) return seen;
    if (seen.run) return { ok: true, duplicate: true, run: seen.run };
    return inSavepoint(tx, () => {
      const ins = repository.insertInTx(tx, run, at);
      if (!ins.ok) return ins;
      const key = buyKeyOf(run.ventureId);
      const out = stockChecked(repo.applyStockChange(tx, { stationId: run.buyStationId, key, reason: RS.BUY_REASON,
        deltas: [{ itemKind: ITEM_KIND, itemKey: run.itemKey, delta: -run.quantity }], at }), key);
      if (!out.ok) return out;
      const paid = settle(tx, treasury, { factionId: run.buyFactionId, salesIsk: run.buyIsk, buysIsk: 0, at },
        buyTreasuryKeyOf(run.ventureId));
      if (!paid.ok) return paid;
      return { ok: true, duplicate: false };
    });
  }

  function onlineOf(repo, tx, stationId, factionId) {
    const g = repo.getStation(tx, stationId);
    const s = g && g.ok === true ? g.record : null;
    return s && s.ownerFactionId === factionId && s.state === STATION_ONLINE ? s : null;
  }

  function refundStationOf(repo, tx, run) {
    const home = onlineOf(repo, tx, run.buyStationId, run.buyFactionId);
    if (home) return home;
    const list = repo.listStationsOfFaction(tx, run.buyFactionId, { states: [STATION_ONLINE] });
    const records = list && list.ok === true ? list.records : [];
    if (records.length === 0) return null;
    const sell = call(() => repo.getStation(tx, run.sellStationId), null);
    const from = sell && sell.ok === true && sell.record ? sell.record.systemId : null;
    const dist = from !== null && typeof deps.distancesFrom === "function" ? call(() => deps.distancesFrom(from), null)
      : null;
    const jumps = (s) => (dist instanceof Map && dist.has(s.systemId) ? dist.get(s.systemId) : Number.MAX_SAFE_INTEGER);
    return [...records].sort((a, b) => jumps(a) - jumps(b) || cmpText(a.stationId, b.stationId))[0];
  }

  function refundInTx(tx, repo, run, at, why) {
    const target = deps.refundToSource === false ? null : refundStationOf(repo, tx, run);
    const moved = target ? inSavepoint(tx, () => {
      const key = refundKeyOf(run.ventureId);
      const back = stockChecked(repo.applyStockChange(tx, { stationId: target.stationId, key,
        reason: RS.REFUND_REASON, deltas: [{ itemKind: ITEM_KIND, itemKey: run.itemKey, delta: run.quantity }], at }),
      key);
      if (!back.ok) return back;
      const t = repository.transitionInTx(tx, { run, to: "REFUNDED", at, endReason: why });
      return t.ok ? { ok: true } : t;
    }) : refuse("NO_REFUND_STATION");
    if (moved.ok) {
      return { ok: true, duplicate: false, state: "REFUNDED", dropped: false, lostIsk: run.buyIsk,
        refundStationId: target.stationId };
    }
    const t = repository.transitionInTx(tx, { run, to: "REFUNDED", at, endReason: `${why}_DROPPED` });
    if (!t.ok) return t;
    return { ok: true, duplicate: false, state: "REFUNDED", dropped: true, lostIsk: run.buyIsk, refundStationId: null };
  }

  function sellInTx(tx, run, at) {
    if (!tx || tx.inTransaction !== true) return refuse("TX_REQUIRED");
    if (!run) return refuse("RUN_NOT_FOUND");
    if (run.state !== RUN_OPEN_STATE) return { ok: true, duplicate: true, state: run.state };
    const repo = stationsRepo();
    if (!repo) return { ok: false, reason: "STATIONS_NOT_READY", retry: true };
    const treasury = treasuryNow();
    const dest = onlineOf(repo, tx, run.sellStationId, run.sellFactionId);
    if (!dest) return refundInTx(tx, repo, run, at, "STATION_LOST");
    const acct = treasury ? accountOf(tx, treasury, run.sellFactionId, at) : null;
    if (!acct || acct.seeded !== true || !(acct.balanceIsk >= run.sellIskQuote)) {
      return refundInTx(tx, repo, run, at, "NO_FUNDS");
    }
    const sold = inSavepoint(tx, () => {
      const key = sellKeyOf(run.ventureId);
      const inn = stockChecked(repo.applyStockChange(tx, { stationId: run.sellStationId, key, reason: RS.SELL_REASON,
        deltas: [{ itemKind: ITEM_KIND, itemKey: run.itemKey, delta: run.quantity }], at }), key);
      if (!inn.ok) return inn;
      if (run.sellIskQuote > 0) {
        const paid = settle(tx, treasury, { factionId: run.sellFactionId, salesIsk: 0, buysIsk: run.sellIskQuote, at },
          sellTreasuryKeyOf(run.ventureId));
        if (!paid.ok) return paid;
      }
      const t = repository.transitionInTx(tx, { run, to: "DELIVERED", at, endReason: "DELIVERED" });
      return t.ok ? { ok: true } : t;
    });
    if (!sold.ok) return refundInTx(tx, repo, run, at, "SELL_REFUSED");
    return { ok: true, duplicate: false, state: "DELIVERED", earnedIsk: run.sellIskQuote };
  }

  /** Sends the goods of a run whose venture ended without a delivery back to the selling faction. */
  function returnInTx(tx, run, at, why) {
    if (!tx || tx.inTransaction !== true) return refuse("TX_REQUIRED");
    if (!run) return refuse("RUN_NOT_FOUND");
    if (run.state !== RUN_OPEN_STATE) return { ok: true, duplicate: true, state: run.state };
    const repo = stationsRepo();
    if (!repo) return { ok: false, reason: "STATIONS_NOT_READY", retry: true };
    return refundInTx(tx, repo, run, at, why);
  }

  function loseInTx(tx, run, at, endReason = "LOST") {
    if (!tx || tx.inTransaction !== true) return refuse("TX_REQUIRED");
    if (!run) return refuse("RUN_NOT_FOUND");
    if (run.state !== RUN_OPEN_STATE) return { ok: true, duplicate: true, state: run.state };
    const t = repository.transitionInTx(tx, { run, to: "LOST", at, endReason });
    if (!t.ok) return t;
    return { ok: true, duplicate: false, state: "LOST", lostIsk: run.buyIsk };
  }

  /** Marks a run destroyed in space; the venture's next step books the loss for the corp. */
  function killInTx(tx, run, at) {
    return loseInTx(tx, run, at, RUN_KILLED_REASON);
  }

  return Object.freeze({ buyInTx, sellInTx, returnInTx, loseInTx, killInTx, repository,
    getByVentureInTx: (tx, ventureId) => repository.getByVentureInTx(tx, ventureId),
    countOpenInTx: (tx) => repository.countOpenInTx(tx),
    listOrphansInTx: (tx, opts) => repository.listOrphansInTx(tx, opts) });
}

module.exports = { planRun, retargetVenture, runLossOf, createTradeRunBook, CARGO_UNITS_PER_PILOT };
