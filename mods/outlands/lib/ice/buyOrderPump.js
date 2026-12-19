"use strict";

const { planRegion, cleanupCandidates, planCleanup } = require("./buyOrders");
const { ICE_PRODUCTS, ICE_PRODUCT_TYPE_IDS, pricedProducts } = require("./products");

const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60000;
const LOG_TAG = "ice buy orders";

function messageOf(err) {
  return String((err && err.message) || err);
}

function buildPairs(products, regions) {
  const pairs = [];
  for (const product of products) {
    for (const regionID of regions) pairs.push({ product, regionID });
  }
  return pairs;
}

function emptyCounters() {
  return { placed: 0, held: 0, skipped: 0, failed: 0, cancelled: 0, retry: false };
}

function startIceBuyOrders(deps) {
  const { market, settings, logger } = deps;
  const mode = settings.iceBuyOrdersEnabled === true ? "maintain" : "cleanup";
  const off = (reason) => ({ ok: false, reason, mode, stop() {}, stats: () => ({}), runPass: async () => {} });
  if (!market || !Array.isArray(deps.stations)) return off("SEAM_UNAVAILABLE");
  const clock = deps.timers || { setTimeout, clearTimeout };
  const priced = new Map((mode === "maintain" ? pricedProducts(settings) : [])
    .map((product) => [product.typeID, product]));
  const products = ICE_PRODUCTS.map((product) => priced.get(product.typeID) || product);
  const stationsByRegion = new Map();
  const ownerByStation = new Map();
  for (const station of deps.stations) {
    if (!stationsByRegion.has(station.regionID)) stationsByRegion.set(station.regionID, []);
    stationsByRegion.get(station.regionID).push(station);
    ownerByStation.set(station.stationID, station.corporationID);
  }
  const regions = [...stationsByRegion.keys()].sort((left, right) => left - right);
  const pairs = buildPairs(products, regions);
  const stationOwnerOf = (stationID) => (ownerByStation.has(stationID) ? ownerByStation.get(stationID) : null);
  const budget = settings.iceBuyOrdersMaxPlacePerPass;
  const passMs = settings.iceBuyOrdersPassSeconds * MS_PER_SECOND;
  const refreshMs = settings.iceBuyOrdersRefreshMinutes * MS_PER_MINUTE;
  const skipLogged = new Set();
  const state = { cursor: 0, running: false, stopped: false, done: false, handle: null, sweeps: 0,
    sweep: emptyCounters(), totalCancelled: 0, checked: new Set(), pairPlaced: 0 };

  function schedule(delayMs) {
    if (state.stopped || state.done) return;
    state.handle = clock.setTimeout(() => {
      state.handle = null;
      runPass().catch((err) => logger.logError(`${LOG_TAG}: pass failed - ${messageOf(err)}`));
    }, delayMs);
    if (state.handle && typeof state.handle.unref === "function") state.handle.unref();
  }

  function logSkip(pair, detail) {
    const key = `${pair.product.typeID}:${pair.regionID}`;
    if (skipLogged.has(key)) return;
    skipLogged.add(key);
    logger.log(`${LOG_TAG}: ${pair.product.name} skipped in region ${pair.regionID} - seeded sell ${detail} `
      + `at or below bid ${pair.product.price}`);
  }

  async function maintainPair(pair, room) {
    const got = await market.getBook(pair.regionID, pair.product.typeID);
    if (!got.ok) {
      state.sweep.failed += 1;
      return { used: 0, done: got.reason === "MARKET_REJECTED" };
    }
    const plan = planRegion({ typeID: pair.product.typeID, price: pair.product.price,
      refillBelow: settings.iceBuyOrderRefillBelow, quantity: settings.iceBuyOrderQuantity,
      rangeValue: deps.rangeValue, stations: stationsByRegion.get(pair.regionID), book: got.book });
    if (!plan.ok) {
      state.sweep.skipped += 1;
      if (plan.reason === "SEEDED_SELL_BELOW_BID") logSkip(pair, plan.detail);
      return { used: 0, done: true };
    }
    const placedEarlier = state.pairPlaced;
    let used = 0;
    for (const params of plan.place) {
      if (used >= room) return { used, done: false };
      used += 1;
      const placed = await market.placeBuyOrder(params);
      if (placed.ok) {
        state.sweep.placed += 1;
        state.pairPlaced += 1;
        continue;
      }
      state.sweep.failed += 1;
      if (placed.reason === "MARKET_REJECTED") continue;
      if (placed.unknown) {
        logger.log(`${LOG_TAG}: ${pair.product.name} at station ${params.station_id} outcome unknown - ${placed.detail}`);
      }
      return { used: room, done: false };
    }
    state.sweep.held += Math.max(0, plan.held - placedEarlier);
    return { used, done: true };
  }

  function unavailable(result) {
    state.sweep.failed += 1;
    if (result.reason === "MARKET_REJECTED") return false;
    state.sweep.retry = true;
    return true;
  }

  async function cleanupPair(pair, room) {
    const got = await market.getBook(pair.regionID, pair.product.typeID);
    if (!got.ok) return { used: 0, done: !unavailable(got) };
    const candidates = cleanupCandidates(got.book.buys, stationOwnerOf, pair.product.typeID)
      .filter((orderID) => !state.checked.has(orderID));
    let used = 0;
    for (const orderID of candidates) {
      if (used >= room) return { used, done: false };
      used += 1;
      const read = await market.getOrder(orderID);
      if (!read.ok) {
        if (unavailable(read)) return { used: room, done: false };
        state.checked.add(orderID);
        continue;
      }
      state.checked.add(orderID);
      const plan = planCleanup({ orders: [read.order], stationOwnerOf, typeIDs: ICE_PRODUCT_TYPE_IDS });
      for (const cancelID of plan.cancel) {
        const cancelled = await market.cancelOrder(cancelID);
        if (cancelled.ok) state.sweep.cancelled += 1;
        else unavailable(cancelled);
      }
    }
    return { used, done: true };
  }

  function finishSweep() {
    const counters = state.sweep;
    state.sweeps += 1;
    state.cursor = 0;
    state.sweep = emptyCounters();
    state.checked = new Set();
    state.pairPlaced = 0;
    if (mode === "maintain") {
      logger.log(`${LOG_TAG}: sweep placed=${counters.placed} held=${counters.held} skipped=${counters.skipped} `
        + `failed=${counters.failed} cancelled=${counters.cancelled}`);
      return refreshMs;
    }
    state.totalCancelled += counters.cancelled;
    if (counters.cancelled === 0 && !counters.retry) {
      state.done = true;
      logger.log(`${LOG_TAG}: cleanup done cancelled=${state.totalCancelled}`);
      return null;
    }
    return passMs;
  }

  async function runPass() {
    if (state.running || state.stopped || state.done) return;
    state.running = true;
    let delayMs = passMs;
    try {
      let room = budget;
      while (state.cursor < pairs.length && room > 0) {
        const pair = pairs[state.cursor];
        const work = priced.has(pair.product.typeID) ? maintainPair : cleanupPair;
        const outcome = await work(pair, room);
        room -= outcome.used;
        if (!outcome.done) break;
        state.cursor += 1;
        state.checked = new Set();
        state.pairPlaced = 0;
        if (state.stopped) return;
      }
      if (state.cursor >= pairs.length) delayMs = finishSweep();
    } catch (err) {
      logger.logError(`${LOG_TAG}: pass failed - ${messageOf(err)}`);
    } finally {
      state.running = false;
    }
    if (delayMs !== null) schedule(delayMs);
  }

  function stop() {
    if (state.stopped) return;
    state.stopped = true;
    if (state.handle !== null) clock.clearTimeout(state.handle);
    state.handle = null;
  }

  schedule(0);
  return {
    ok: true,
    reason: null,
    mode,
    types: mode === "maintain" ? priced.size : products.length,
    stations: deps.stations.length,
    stop,
    runPass,
    stats: () => ({ cursor: state.cursor, pairs: pairs.length, sweeps: state.sweeps, done: state.done,
      sweep: { ...state.sweep }, totalCancelled: state.totalCancelled }),
  };
}

module.exports = { startIceBuyOrders };
