"use strict";

const { planMarket } = require("./marketPlan");

const STATE = Object.freeze({
  STARTING: "STARTING",
  SWEEP: "SWEEP",
  RUNNING: "RUNNING",
  CLEANUP: "CLEANUP",
  OFF: "OFF",
  STOPPED: "STOPPED",
});

const CANCELLED_STATES = Object.freeze(["", "cancelled"]);

function defaultSetTimer(fn, ms) {
  const handle = setTimeout(fn, ms);
  if (handle && typeof handle.unref === "function") handle.unref();
  return handle;
}

function defaultClearTimer(handle) {
  clearTimeout(handle);
}

function regionTypePairs(targets) {
  const pairs = new Map();
  for (const target of targets) {
    const key = `${target.regionID}:${target.typeID}`;
    if (!pairs.has(key)) pairs.set(key, { regionID: target.regionID, typeID: target.typeID });
  }
  return [...pairs.values()].sort((left, right) => left.regionID - right.regionID || left.typeID - right.typeID);
}

function startMarket(deps) {
  const { vendor, cfg } = deps;
  const market = cfg.market;
  const cleanupOnly = deps.cleanupOnly === true;
  const targets = cleanupOnly ? [] : [...(Array.isArray(deps.targets) ? deps.targets : [])];
  const issuer = deps.issuerCorporationID;
  const log = deps.log;
  const logError = deps.logError || log;
  const onPass = typeof deps.onPass === "function" ? deps.onPass : null;
  const setTimer = deps.setTimer || defaultSetTimer;
  const clearTimer = deps.clearTimer || defaultClearTimer;
  const intervalMs = market.passSeconds * 1000;
  const scanPairs = regionTypePairs(targets);

  let state = STATE.STARTING;
  let inFlight = false;
  let stopped = false;
  let timer = null;
  let sourceVerified = false;
  let failedPasses = 0;
  const foreign = new Set();
  const noted = new Set();
  const stats = { placed: 0, cancelled: 0, deferred: 0, passes: 0, lastError: null };

  function noteOnce(key, line) {
    if (noted.has(key)) return;
    noted.add(key);
    logError(line);
  }

  function finished() {
    return stopped || state === STATE.OFF || state === STATE.STOPPED;
  }

  function arm(delayMs = intervalMs) {
    if (finished()) return;
    try {
      timer = setTimer(() => {
        timer = null;
        runPass().catch(() => {}).then(() => arm());
      }, delayMs);
    } catch (error) {
      logError(`market: timer failed - market mode stopped (${error && error.message})`);
    }
  }

  function stop() {
    stopped = true;
    if (timer !== null) {
      try {
        clearTimer(timer);
      } catch (_error) {
        timer = null;
      }
      timer = null;
    }
  }

  async function readRows(sweeping) {
    const byID = new Map();
    const owned = new Set();
    const strays = new Map();
    if (sweeping) {
      const listed = await vendor.listOwnerOpenSeedSells(issuer);
      if (!listed.ok) return listed;
      for (const row of listed.rows) {
        byID.set(row.orderID, row);
        owned.add(row.orderID);
      }
    }
    for (const pair of scanPairs) {
      const listed = await vendor.listOpenSeedSells(pair.regionID, pair.typeID);
      if (!listed.ok) return listed;
      for (const row of listed.rows) {
        if (sweeping && !owned.has(row.orderID)) strays.set(row.orderID, row);
        else byID.set(row.orderID, row);
      }
    }
    const kept = (row) => !foreign.has(row.orderID);
    return { ok: true, rows: [...byID.values()].filter(kept), strays: [...strays.values()].filter(kept) };
  }

  function isOurs(order) {
    return Boolean(order) && order.ownerID === issuer && order.isCorp === true && order.source === "seed";
  }

  function isStray(order) {
    return Boolean(order) && order.ownerID !== issuer && order.isCorp === true && order.source === "seed";
  }

  async function verifySource(orderID, report) {
    const read = await vendor.readOrder(orderID);
    if (!read.ok || !read.order) return true;
    if (read.order.source === "seed") {
      sourceVerified = true;
      return true;
    }
    const cancelled = await vendor.cancel(orderID);
    if (cancelled.ok) report.placed -= 1;
    state = STATE.OFF;
    stop();
    const left = cancelled.ok ? ""
      : ` - order ${orderID} could not be cancelled (${cancelled.detail || cancelled.reason}) and stays open`;
    stats.lastError = `the market daemon stored the order as ${read.order.source || "unknown"}${left}`;
    logError(`market mode off: ${stats.lastError}`);
    return false;
  }

  async function place(action, report) {
    const where = `${action.stationID}/${action.typeID}`;
    const result = await vendor.placeSell({ ownerID: issuer, stationID: action.stationID, typeID: action.typeID,
      price: action.price, quantity: action.quantity });
    if (result.ok) {
      report.placed += 1;
      if (!sourceVerified && !(await verifySource(result.orderID, report))) return "off";
      return "done";
    }
    stats.lastError = `place ${where}: ${result.detail || result.reason}`;
    if (result.reason === "unavailable") return "unavailable";
    if (result.reason === "rejected") {
      noteOnce(`place:${result.detail}`, `market: order at ${where} rejected - ${result.detail}`);
    } else {
      noteOnce(`unknown:${result.detail}`, `market: order at ${where} outcome unknown - ${result.detail || result.reason}; `
        + "a duplicate is cancelled by a later pass");
    }
    return "done";
  }

  async function cancel(action, report) {
    const read = await vendor.readOrder(action.orderID);
    if (!read.ok) {
      if (read.reason === "missing") {
        report.closed += 1;
        return "done";
      }
      stats.lastError = `read ${action.orderID}: ${read.detail || read.reason}`;
      return read.reason === "unavailable" ? "unavailable" : "done";
    }
    const stray = action.reason === "stray";
    if (stray ? !isStray(read.order) : !isOurs(read.order)) {
      if (stray && read.order.ownerID === issuer) return "done";
      foreign.add(action.orderID);
      noteOnce(`foreign:${action.orderID}`, `market: order ${action.orderID} skipped - not a seed sell order of `
        + `corporation ${issuer}`);
      return "done";
    }
    if (read.order.state !== "open") {
      report.closed += 1;
      return "done";
    }
    const result = await vendor.cancel(action.orderID);
    if (result.ok) {
      report.closed += 1;
      if (CANCELLED_STATES.includes(String(result.state || ""))) report.cancelled += 1;
      if (stray) {
        log(`market: order ${action.orderID} of corporation ${read.order.ownerID} cancelled - `
          + "a seed sell order of a previous issuer");
      }
      return "done";
    }
    stats.lastError = `cancel ${action.orderID}: ${result.detail || result.reason}`;
    return result.reason === "unavailable" ? "unavailable" : "done";
  }

  function passFailed(reason) {
    failedPasses += 1;
    if (failedPasses === 1 && reason !== "EXCEPTION") {
      logError(`market: pass failed (${reason}) - ${stats.lastError || "no detail"}; `
        + `retrying every ${market.passSeconds} s`);
    }
  }

  function passSucceeded() {
    if (failedPasses > 0) log(`market: passes work again after ${failedPasses} failed`);
    failedPasses = 0;
  }

  async function runPass() {
    const report = { ok: false, reason: null, placed: 0, cancelled: 0, closed: 0, deferred: 0, open: 0 };
    if (finished()) return { ...report, ok: true, reason: state };
    if (inFlight) return { ...report, reason: "IN_FLIGHT" };
    inFlight = true;
    try {
      const sweeping = cleanupOnly || state === STATE.STARTING || state === STATE.SWEEP;
      if (state === STATE.STARTING) state = cleanupOnly ? STATE.CLEANUP : STATE.SWEEP;
      const read = await readRows(sweeping);
      if (!read.ok) {
        report.reason = read.reason === "unavailable" ? "UNAVAILABLE" : "READ_FAILED";
        stats.lastError = `read: ${read.detail || read.reason}`;
        return report;
      }
      const plan = planMarket({ targets, rows: read.rows, strays: read.strays, maxActions: market.maxActionsPerPass });
      report.deferred = plan.deferred;
      let outcome = "done";
      for (const action of plan.actions) {
        outcome = action.kind === "PLACE" ? await place(action, report) : await cancel(action, report);
        if (outcome !== "done") break;
      }
      report.open = Math.max(0, read.rows.length + report.placed - report.closed);
      if (outcome === "unavailable") {
        report.reason = "UNAVAILABLE";
        return report;
      }
      if (outcome === "off") {
        report.reason = STATE.OFF;
        return report;
      }
      report.ok = true;
      if (cleanupOnly && report.open === 0 && report.deferred === 0) {
        state = STATE.STOPPED;
        log("market cleanup done, 0 orders left");
      } else if (state === STATE.SWEEP && report.deferred === 0) {
        state = STATE.RUNNING;
      }
      return report;
    } catch (error) {
      report.reason = "EXCEPTION";
      stats.lastError = errorTextOf(error);
      logError(`market: pass failed - ${stats.lastError}`);
      return report;
    } finally {
      inFlight = false;
      stats.passes += 1;
      stats.placed += report.placed;
      stats.cancelled += report.cancelled;
      stats.deferred = report.deferred;
      if (report.ok) passSucceeded();
      else if (report.reason !== STATE.OFF) passFailed(report.reason);
      if (report.placed + report.cancelled > 0) {
        log(`market: placed ${report.placed}, cancelled ${report.cancelled}, deferred ${report.deferred}, open ${report.open}`);
      }
      if (onPass) {
        try {
          onPass({ ...report });
        } catch (error) {
          logError(`market: pass listener failed - ${errorTextOf(error)}`);
        }
      }
    }
  }

  if (!cleanupOnly) {
    const types = new Set(targets.map((target) => target.typeID)).size;
    const stations = new Set(targets.map((target) => target.stationID)).size;
    log(`market: ${types} types at ${stations} stations, quantity ${market.quantity}`);
  }
  arm(cleanupOnly ? 0 : intervalMs);

  return {
    stop,
    runPass,
    state: () => state,
    stats: () => ({ state, ...stats }),
  };
}

function errorTextOf(error) {
  return String((error && error.message) || error || "unknown error").slice(0, 300);
}

module.exports = {
  STATE,
  startMarket,
};
