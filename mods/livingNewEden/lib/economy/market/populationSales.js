"use strict";

const S = require("./schema");
const flows = require("./flowRepository");
const catalog = require("../prices/catalog");
const buys = require("./mineralBuys");

const PERMILLE = 1000;
const ONLINE = Object.freeze(["ONLINE"]);
const SALE_REASON = "POPULATION_SALE";
const BUY_REASON = "POPULATION_MINERAL_BUY";
const NO_PATCHES = new Map();
const BUY_STAT_NAMES = Object.freeze(["bought", "boughtIsk", "buyRefused"]);
const BUY_STAT_METRICS = Object.freeze({ bought: "market.pop.bought", boughtIsk: "market.pop.boughtIsk",
  buyRefused: "market.pop.buyRefused" });
const ROWS_PER_CREDIT = 3;
const ROWS_PER_STATION = 2;
const STAT_NAMES = Object.freeze(["sold", "short", "imported", "taxIsk", "salesIsk", "refused"]);
const STAT_METRICS = Object.freeze({ sold: "market.pop.sold", short: "market.pop.short", imported: "market.pop.imported",
  taxIsk: "market.pop.taxIsk", salesIsk: "market.pop.salesIsk", refused: "market.pop.refused" });

const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isId = (v) => Number.isSafeInteger(v) && v > 0;
const refusalOf = (r) => (r && r.reason === "APPLY_REFUSED" && r.refusal ? r.refusal : r);

function call(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function hullGroupOf(className) {
  const group = catalog.classToHullGroup(className);
  return typeof group === "string" ? group : null;
}

function stockGroupOf(group) {
  return group !== null && catalog.HULL_GROUPS.includes(group) ? group : null;
}

function validSale(s) {
  return s && isId(s.units) && isId(s.unitIsk) && s.units * s.unitIsk <= S.MAX_ISK && isCount(s.regionId)
    && isCount(s.factionId) && typeof s.group === "string" && s.group.length >= 1
    && `hull:${s.group}`.length <= S.MAX_COMMODITY_LENGTH;
}

function bestStation(list, group, taken) {
  let best = null;
  let bestLeft = 0;
  for (const st of list) {
    const have = st.stock.get(group) || 0;
    const left = have - (taken.get(`${st.stationId}|${group}`) || 0);
    if (left > bestLeft || (left === bestLeft && left > 0 && best !== null && st.stationId < best.stationId)) {
      best = st;
      bestLeft = left;
    }
  }
  return best === null ? null : { station: best, left: bestLeft };
}

/**
 * Plans one flush worth of population hull sales; no I/O beyond the ctx callbacks.
 * @returns {{applied:number, rows:number, stock:Array, credits:Array, flows:Array, stats:object}}
 */
function planSales(pending, ctx) {
  const taxPermille = ctx.taxPermille;
  const credits = new Map();
  const stock = new Map();
  const taken = new Map();
  const flowMap = new Map();
  const stationCache = new Map();
  const stats = { sold: 0, short: 0, imported: 0, taxIsk: 0, salesIsk: 0 };
  let rows = 1;
  let applied = 0;
  const stationsOf = (f, regionId) => {
    const k = `${f}|${regionId}`;
    if (!stationCache.has(k)) {
      const got = call(() => ctx.stationsOf(f, regionId), null);
      stationCache.set(k, Array.isArray(got) ? got : []);
    }
    return stationCache.get(k);
  };
  for (const sale of pending) {
    if (!validSale(sale)) {
      applied += 1;
      continue;
    }
    const seller = sale.factionId > 0 && call(() => ctx.hasTreasury(sale.factionId), false) === true
      ? sale.factionId : 0;
    const stockGroup = stockGroupOf(sale.group);
    const pick = seller > 0 && stockGroup !== null ? bestStation(stationsOf(seller, sale.regionId), stockGroup, taken)
      : null;
    const sold = pick !== null ? Math.min(sale.units, pick.left) : 0;
    const soldIsk = sold * sale.unitIsk;
    const tax = Math.floor((soldIsk * taxPermille) / PERMILLE);
    const credit = soldIsk - tax;
    const flowKey = `${sale.regionId}|${seller}|hull:${sale.group}`;
    const stationKey = sold > 0 ? pick.station.stationId : null;
    const deltaKey = sold > 0 ? `${stationKey}|${stockGroup}` : null;
    const newSeller = credit > 0 && !credits.has(seller);
    let cost = flowMap.has(flowKey) ? 0 : 1;
    if (newSeller) cost += ROWS_PER_CREDIT;
    if (sold > 0 && !stock.has(stationKey)) cost += ROWS_PER_STATION;
    if (sold > 0 && !taken.has(deltaKey)) cost += 1;
    if (rows + cost > ctx.rowBudget) break;
    if (newSeller && credits.size >= ctx.maxSellers) break;
    rows += cost;
    applied += 1;
    if (credit > 0) credits.set(seller, (credits.get(seller) || 0) + credit);
    if (sold > 0) {
      taken.set(deltaKey, (taken.get(deltaKey) || 0) + sold);
      if (!stock.has(stationKey)) stock.set(stationKey, new Map());
      const deltas = stock.get(stationKey);
      deltas.set(stockGroup, (deltas.get(stockGroup) || 0) + sold);
    }
    const short = sale.units - sold;
    const importIsk = short * sale.unitIsk;
    let flow = flowMap.get(flowKey);
    if (!flow) {
      flow = { regionId: sale.regionId, factionId: seller, commodity: `hull:${sale.group}`, soldUnits: 0, soldIsk: 0,
        taxIsk: 0, shortUnits: 0, importIsk: 0 };
      flowMap.set(flowKey, flow);
    }
    flow.soldUnits += sold;
    flow.soldIsk += soldIsk;
    flow.taxIsk += tax;
    flow.shortUnits += short;
    flow.importIsk += importIsk;
    stats.sold += sold;
    stats.short += short;
    stats.imported += importIsk;
    stats.taxIsk += tax;
    stats.salesIsk += credit;
  }
  if (applied === 0) rows = 0;
  return {
    applied,
    rows,
    stock: [...stock].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([stationId, deltas]) => ({
      stationId, deltas: [...deltas].map(([group, n]) => ({ itemKind: "hull", itemKey: `group:${group}`, delta: -n })),
    })),
    credits: [...credits].sort((a, b) => a[0] - b[0]).map(([factionId, isk]) => ({ factionId, isk })),
    flows: [...flowMap.values()],
    stats,
  };
}

function createPopulationSalesWriter(deps) {
  const M = deps.settings;
  const telemetry = deps.telemetry || null;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
  const regionOf = typeof deps.regionOf === "function" ? deps.regionOf : () => -1;
  const B = M.mineralBuys && M.mineralBuys.enabled === true ? M.mineralBuys : null;
  const totals = Object.fromEntries([...STAT_NAMES, ...(B !== null ? BUY_STAT_NAMES : [])].map((n) => [n, 0]));
  let stopped = false;
  let staged = null;
  let prunedDay = -1;

  const getter = (fn) => (typeof fn === "function" ? call(fn, null) : null);
  const treasury = () => {
    const t = getter(deps.getTreasury);
    return t && typeof t.creditMarketSalesInTx === "function" ? t : null;
  };
  const stationRepo = () => {
    const st = getter(deps.getStations);
    return st && st.repository && typeof st.repository.applyStockChange === "function" ? st.repository : null;
  };
  const changesOf = (tx) => Number(tx.prepare("SELECT total_changes()").pluck().get());
  const mixOf = typeof deps.getMaterials === "function" ? (_regionId, systemId) => {
    const m = getter(deps.getMaterials);
    return m && typeof m.mixForSystem === "function" ? m.mixForSystem(systemId) : null;
  } : null;

  function metric(kind, name, v) {
    if (!telemetry || typeof telemetry[kind] !== "function") return;
    call(() => telemetry[kind](name, v), null);
  }

  function active() {
    if (stopped) return false;
    const t = treasury();
    return t !== null && call(() => t.getMode(), "off") === "run";
  }

  function stationsReader(tx, repo) {
    const byFaction = new Map();
    const listOf = (factionId) => {
      if (!byFaction.has(factionId)) {
        const listed = repo.listStationsOfFaction(tx, factionId, { states: ONLINE });
        const byRegion = new Map();
        for (const rec of listed && listed.ok === true ? listed.records : []) {
          const region = call(() => regionOf(rec.systemId), -1);
          if (!byRegion.has(region)) byRegion.set(region, []);
          const ids = byRegion.get(region);
          if (ids.length < M.maxStationsScanned) ids.push(rec.stationId);
        }
        byFaction.set(factionId, byRegion);
      }
      return byFaction.get(factionId);
    };
    return (factionId, regionId) => {
      if (repo === null) return [];
      const ids = listOf(factionId).get(regionId) || [];
      if (ids.length === 0) return [];
      const got = repo.getStocks(tx, ids);
      if (!got || got.ok !== true) return [];
      return ids.map((stationId) => {
        const stock = new Map();
        const minerals = new Map();
        let mineralTotal = 0;
        const entry = got.byStation.get(stationId);
        for (const it of entry ? entry.items : []) {
          if (typeof it.itemKey !== "string") continue;
          if (it.itemKind === "hull" && it.itemKey.startsWith("group:")) {
            stock.set(it.itemKey.slice("group:".length), it.quantity);
          } else if (it.itemKind === catalog.STOCK_KIND.MINERAL) {
            minerals.set(it.itemKey, it.quantity);
            mineralTotal += it.quantity;
          }
        }
        const items = !entry ? 0 : entry.truncated === true ? Infinity : entry.items.length;
        return { stationId, stock, minerals, mineralTotal, items };
      });
    };
  }

  function accountReader(tx, t, now) {
    const cache = new Map();
    const market = B !== null && typeof t.readMarketAccountInDb === "function";
    return (factionId) => {
      if (!cache.has(factionId)) {
        cache.set(factionId, market ? t.readMarketAccountInDb(tx, factionId, now) : t.readMercAccountInDb(tx, factionId));
      }
      return cache.get(factionId);
    };
  }

  function writeTreasury(tx, t, seq, now, credits, debits) {
    const byFaction = new Map(credits.map((c) => [c.factionId, { salesIsk: c.isk, buysIsk: 0 }]));
    for (const d of debits) {
      const e = byFaction.get(d.factionId) || { salesIsk: 0, buysIsk: 0 };
      e.buysIsk += d.isk;
      byFaction.set(d.factionId, e);
    }
    for (const [factionId, e] of [...byFaction].sort((a, b) => a[0] - b[0])) {
      const key = S.treasuryKey(seq, factionId);
      const r = e.buysIsk > 0
        ? t.settleMarketInTx(tx, { factionId, salesIsk: e.salesIsk, buysIsk: e.buysIsk, at: now }, key)
        : t.creditMarketSalesInTx(tx, { factionId, isk: e.salesIsk, at: now }, key);
      if (!r || r.ok !== true) {
        const why = refusalOf(r) || {};
        return { ok: false, reason: why.reason || "CREDIT_REFUSED", detail: `faction ${factionId}` };
      }
    }
    return { ok: true };
  }

  function applyStock(tx, repo, changes, keyOf, reason, now) {
    for (const change of changes) {
      const r = repo.applyStockChange(tx, { stationId: change.stationId, key: keyOf(change.stationId),
        reason, at: now, deltas: change.deltas });
      if (!r || r.ok !== true) {
        const why = refusalOf(r) || {};
        return { ok: false, reason: why.reason || "STOCK_REFUSED", detail: `station ${change.stationId}` };
      }
    }
    return { ok: true };
  }

  function writeInTx(tx, batch, now, rowBudget, offers) {
    staged = null;
    if (!active()) return { ok: false, reason: "MARKET_INACTIVE" };
    if (!tx || tx.inTransaction !== true) return { ok: false, reason: "TX_REQUIRED" };
    if (!Array.isArray(batch) || !isCount(now) || !isCount(rowBudget)
      || (offers !== undefined && !Array.isArray(offers))) {
      return { ok: false, reason: "MARKET_INVALID_INPUT", detail: "batch/now/rowBudget/offers" };
    }
    const buyOffers = B !== null && Array.isArray(offers) ? offers : [];
    if (batch.length === 0 && buyOffers.length === 0) return { ok: true, applied: 0, rows: 0, patches: NO_PATCHES };
    const t = treasury();
    const repo = stationRepo();
    const before = changesOf(tx);
    const seqRead = flows.readSeqInTx(tx);
    if (!seqRead.ok) return seqRead;
    const seq = seqRead.seq + 1;
    const accountOf = accountReader(tx, t, now);
    const stationsOf = stationsReader(tx, repo);
    const plan = batch.length === 0 ? { applied: 0, rows: 0, stock: [], credits: [], flows: [], stats: {} }
      : planSales(batch.slice(0, M.maxSalesPerFlush), {
        taxPermille: M.salesTaxPermille, maxSellers: M.maxSellersPerFlush, rowBudget,
        hasTreasury: (f) => {
          const acc = accountOf(f);
          return Boolean(acc) && acc.ok === true && acc.mode === "ready" && acc.seeded === true;
        },
        stationsOf,
      });
    const seqRows = plan.applied > 0 ? 0 : 1;
    const bought = buyOffers.length === 0 || repo === null ? null : buys.planBuys(buyOffers, {
      settings: B, rowBudget: rowBudget - plan.rows - seqRows, settled: plan.credits.map((c) => c.factionId),
      budgetOf: (f) => buys.budgetOf(accountOf(f), B), stationsOf,
      maxStockQuantity: repo.limits.maxStockQuantity, maxStockItems: repo.limits.maxStockItemsPerStation,
      ...(mixOf !== null ? { mixOf } : {}) });
    const boughtAny = bought !== null && bought.patches.size > 0;
    if (plan.applied === 0 && !boughtAny) {
      if (bought !== null) staged = { applied: 0, stats: {}, buyStats: bought.stats, day: prunedDay };
      return { ok: true, applied: 0, rows: 0, patches: NO_PATCHES };
    }
    const sold = applyStock(tx, repo, plan.stock, (id) => S.stockKey(seq, id), SALE_REASON, now);
    if (!sold.ok) return sold;
    if (boughtAny) {
      const stocked = applyStock(tx, repo, bought.stock, (id) => S.buyStockKey(seq, id), BUY_REASON, now);
      if (!stocked.ok) return stocked;
    }
    const paid = writeTreasury(tx, t, seq, now, plan.credits, boughtAny ? bought.debits : []);
    if (!paid.ok) return paid;
    const day = S.dayOf(now);
    const flowRows = boughtAny ? [...plan.flows, ...bought.flows] : plan.flows;
    const added = flows.addFlowsInTx(tx, flowRows.map((f) => ({ ...f, day })), now);
    if (!added.ok) return added;
    const wrote = flows.writeSeqInTx(tx, seq, now);
    if (!wrote.ok) return wrote;
    let pruneDone = false;
    const used = changesOf(tx) - before;
    const left = Math.min(M.pruneBatch, rowBudget - used);
    if (day !== prunedDay && left >= 1 && day >= M.flowDays) {
      const p = flows.pruneInTx(tx, day - M.flowDays, left);
      if (!p.ok) return p;
      pruneDone = p.deleted < left;
    }
    staged = { applied: plan.applied, stats: plan.stats, day: pruneDone ? day : prunedDay,
      ...(bought !== null ? { buyStats: bought.stats } : {}) };
    return { ok: true, applied: plan.applied, rows: changesOf(tx) - before,
      patches: boughtAny ? bought.patches : NO_PATCHES };
  }

  function committed(applied) {
    const s = staged;
    staged = null;
    if (s === null || s.applied !== applied) return;
    prunedDay = s.day;
    for (const name of STAT_NAMES) {
      const n = s.stats[name] || 0;
      if (n > 0) {
        totals[name] += n;
        metric("count", STAT_METRICS[name], n);
      }
    }
    for (const name of s.buyStats ? BUY_STAT_NAMES : []) {
      const n = s.buyStats[name] || 0;
      if (n > 0) {
        totals[name] += n;
        metric("count", BUY_STAT_METRICS[name], n);
      }
    }
  }

  function noteRefused() {
    totals.refused += 1;
    metric("count", STAT_METRICS.refused, 1);
  }

  function status() {
    return Object.freeze({ active: active(), ...totals });
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    logger.log("market: population sales writer stopped");
  }

  return Object.freeze({ writeInTx, committed, noteRefused, status, stop });
}

module.exports = { createPopulationSalesWriter, planSales, hullGroupOf, STAT_NAMES, SALE_REASON, BUY_REASON };
