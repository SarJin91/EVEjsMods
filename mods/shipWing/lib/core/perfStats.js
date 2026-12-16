"use strict";

const PERF_NAMES = Object.freeze([
  "rpc.GetState", "rpc.Command", "rpc.SetDrones", "rpc.SetEngage", "rpc.SetFormation", "rpc.Report",
  "rpc.GetCargo", "rpc.MoveCargo", "rpc.CollectCargo",
  "notify.OnShipWingState", "notify.OnShipWingOpen",
  "tick.total", "tick.twins", "tick.relaunch", "tick.lossSweep", "tick.pending", "tick.flush", "tick.onTick",
  "launch",
  "tick.launch", "tick.fire", "tick.step.mine", "tick.step.attack", "tick.step.salvage", "tick.side.active", "tick.side.ewar",
  "tick.side.burst", "tick.side.drones", "tick.active.logiStart", "tick.active.logiFinish",
  "hook.mining.activate", "hook.mining.cycle", "store.write",
]);

const MS_PER_MIN = 60000;
const P95 = 0.95;

function defaultHrNow() {
  return Number(process.hrtime.bigint()) / 1e6;
}

function createPerfStats(opts = {}) {
  const windowSamples = Math.max(1, Math.floor(Number(opts.windowSamples) || 1));
  const slowMs = Number(opts.slowMs);
  const slowLogMinIntervalMs = Math.max(0, Number(opts.slowLogMinIntervalMs) || 0);
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();
  const hrNow = typeof opts.hrNow === "function" ? opts.hrNow : defaultHrNow;
  const log = opts.log && typeof opts.log.log === "function" ? opts.log : null;
  const known = new Set(PERF_NAMES);
  const stats = new Map();
  const lastSlowLogAt = new Map();
  let badName = 0;
  let errors = 0;
  let windowStartMs = now();

  function entryOf(name) {
    let entry = stats.get(name);
    if (!entry) {
      entry = { calls: 0, slow: 0, maxMs: 0, ring: new Float64Array(windowSamples), next: 0, count: 0 };
      stats.set(name, entry);
    }
    return entry;
  }

  function logSlow(name, ms, detail) {
    if (!log) return;
    const at = now();
    const last = lastSlowLogAt.get(name);
    if (last !== undefined && at - last < slowLogMinIntervalMs) return;
    lastSlowLogAt.set(name, at);
    const extra = typeof detail === "function" ? detail() : detail;
    const tail = typeof extra === "string" && extra !== "" ? ` ${extra}` : "";
    log.log(`SHIPWING_PERF slow name=${name} ms=${Math.ceil(ms)} at=${new Date(at).toISOString()}${tail}`);
  }

  function observe(name, ms, detail) {
    try {
      if (!known.has(name)) {
        badName += 1;
        return;
      }
      if (typeof ms !== "number" || !Number.isFinite(ms)) {
        errors += 1;
        return;
      }
      const value = Math.max(0, ms);
      const entry = entryOf(name);
      entry.calls += 1;
      if (value > entry.maxMs) entry.maxMs = value;
      entry.ring[entry.next] = value;
      entry.next = (entry.next + 1) % windowSamples;
      if (entry.count < windowSamples) entry.count += 1;
      if (Number.isFinite(slowMs) && value >= slowMs) {
        entry.slow += 1;
        logSlow(name, value, detail);
      }
    } catch (_err) {
      errors += 1;
    }
  }

  function start() {
    try {
      return hrNow();
    } catch (_err) {
      errors += 1;
      return Number.NaN;
    }
  }

  function record(name, startedHrMs, detail) {
    let ms;
    try {
      ms = hrNow() - startedHrMs;
    } catch (_err) {
      errors += 1;
      return;
    }
    observe(name, ms, detail);
  }

  function time(name, fn) {
    const started = start();
    try {
      return fn();
    } finally {
      record(name, started);
    }
  }

  function p95Of(entry) {
    const samples = Array.from(entry.ring.subarray(0, entry.count)).sort((a, b) => a - b);
    const rank = Math.max(1, Math.ceil(P95 * samples.length));
    return Math.ceil(samples[rank - 1]);
  }

  function snapshot(options = {}) {
    const counters = {};
    try {
      const at = now();
      const minutes = Math.max(1, (at - windowStartMs) / MS_PER_MIN);
      for (const name of PERF_NAMES) {
        const entry = stats.get(name);
        if (!entry || entry.calls === 0) continue;
        counters[`perf.${name}.calls`] = entry.calls;
        counters[`perf.${name}.perMin`] = Math.round((entry.calls / minutes) * 100) / 100;
        counters[`perf.${name}.p95Ms`] = p95Of(entry);
        counters[`perf.${name}.maxMs`] = Math.ceil(entry.maxMs);
        counters[`perf.${name}.slow`] = entry.slow;
      }
      if (badName > 0) counters["perf.badName"] = badName;
      if (errors > 0) counters["perf.error"] = errors;
      if (options && options.reset === true) {
        stats.clear();
        badName = 0;
        errors = 0;
        windowStartMs = at;
      }
    } catch (_err) {
      errors += 1;
    }
    return { counters };
  }

  return { start, record, observe, time, snapshot, names: PERF_NAMES };
}

module.exports = { PERF_NAMES, createPerfStats };
