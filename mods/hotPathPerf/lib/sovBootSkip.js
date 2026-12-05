"use strict";

const Module = require("module");
const path = require("path");
const { isDeepStrictEqual } = require("util");

const TYPE_INFRASTRUCTURE_HUB = 32458;
const MARKER = "__hotPathPerfSovBootSkip";
const MIRROR_SKIP_STATS = Symbol.for("evejs.sharedStorePerfFix.mirrorSkip");
const IDLE_PHASES = Object.freeze(["secure", "vulnerable"]);
const LIVE_JOB_STATES = Object.freeze(["scheduled", "running"]);
const REASON_MAX = 160;
const JOBS_SQL = "SELECT job_key, state, json_extract(payload_json, '$.captureEpoch') AS capture_epoch " +
  "FROM scheduled_jobs WHERE job_type = ? AND state IN ('scheduled', 'running')";

function isObject(value) {
  return Boolean(value) && typeof value === "object";
}

function fit(text) {
  const s = String(text);
  return s.length > REASON_MAX ? s.slice(0, REASON_MAX) : s;
}

function reasonOf(error) {
  if (error && typeof error.code === "string" && error.code) return error.code;
  return fit(error && error.message || error);
}

function devFlagOf(structure, key) {
  const flags = structure && structure.devFlags;
  const value = isObject(flags) ? flags[key] : null;
  return isObject(value) ? value : null;
}

function isTerminalCampaign(campaign) {
  return Boolean(campaign) &&
    (campaign.status === "terminal-pending" || (campaign.status === "completed" && Boolean(campaign.result)));
}

function hasLiveJob(vendor, jobs, structure, nowMs) {
  const state = devFlagOf(structure, "sovereigntyOwnedHubCapture");
  if (!state || !IDLE_PHASES.includes(state.phase)) return false;
  if (isTerminalCampaign(devFlagOf(structure, "sovereigntyCampaign"))) return false;
  let expected;
  try {
    expected = vendor.buildJob(state, null, nowMs);
  } catch (_error) {
    return false;
  }
  if (!expected || typeof expected.jobID !== "string" || expected.jobID === "") return false;
  const row = jobs.get(expected.jobID);
  if (!row || !LIVE_JOB_STATES.includes(row.state)) return false;
  return row.captureEpoch === String(state.captureEpoch || "");
}

function filterSystems(vendor, jobs, systems, nowMs) {
  const originals = new WeakMap();
  let hubs = 0;
  let skipped = 0;
  if (!Array.isArray(systems)) return { systems, originals, hubs, skipped };
  const out = systems.map((system) => {
    const structures = system && Array.isArray(system.structures) ? system.structures : null;
    if (!structures) return system;
    let kept = null;
    for (let i = 0; i < structures.length; i += 1) {
      const structure = structures[i];
      const isHub = Number(structure && structure.typeID) === vendor.hubTypeID;
      if (isHub) hubs += 1;
      if (isHub && hasLiveJob(vendor, jobs, structure, nowMs)) {
        if (!kept) kept = structures.slice(0, i);
        skipped += 1;
      } else if (kept) {
        kept.push(structure);
      }
    }
    if (!kept) return system;
    const clone = { ...system, structures: kept };
    originals.set(clone, system);
    return clone;
  });
  return { systems: out, originals, hubs, skipped };
}

function readCampaignJobs(dbPath, jobType, busyTimeoutMs, Database) {
  if (typeof dbPath !== "string" || dbPath === "") return { ok: false, reason: "no_db_path" };
  if (typeof Database !== "function") return { ok: false, reason: "no_driver" };
  let db = null;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
    db.pragma(`busy_timeout = ${Math.max(0, Math.floor(Number(busyTimeoutMs) || 0))}`);
    const rows = db.prepare(JOBS_SQL).all(String(jobType));
    const jobs = new Map();
    for (const row of rows) {
      jobs.set(String(row.job_key), { state: String(row.state), captureEpoch: String(row.capture_epoch || "") });
    }
    return { ok: true, jobs };
  } catch (error) {
    return { ok: false, reason: reasonOf(error) };
  } finally {
    if (db && db.open) db.close();
  }
}

function loadDriver(storeFile) {
  return Module.createRequire(storeFile)("better-sqlite3");
}

function createJobsReader(sovCampaignStateFilename, options = {}) {
  const cache = options.cache || Module._cache;
  const driverOf = typeof options.driverOf === "function" ? options.driverOf : loadDriver;
  const storeFile = path.resolve(path.dirname(String(sovCampaignStateFilename)), "..", "..", "gameStore", "sqliteStore.js");
  return function readJobs(jobType, busyTimeoutMs) {
    const entry = cache[storeFile];
    const store = entry && entry.loaded ? entry.exports : null;
    if (!isObject(store) || typeof store.getDatabasePath !== "function") return { ok: false, reason: "no_sqlite_store" };
    let dbPath;
    let Database;
    try {
      dbPath = store.getDatabasePath();
      Database = driverOf(storeFile);
    } catch (error) {
      return { ok: false, reason: reasonOf(error) };
    }
    return readCampaignJobs(dbPath, jobType, busyTimeoutMs, Database);
  };
}

function normalizeNowMs(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? Math.trunc(numeric) : Date.now();
}

function isMirrorRepairOptions(options) {
  return isObject(options) && Object.keys(options).length === 2 &&
    options.broadcast === false && options.syncScene === false;
}

function defaultYield() {
  return new Promise((resolve) => setImmediate(resolve));
}

function readMirrorSkipStats() {
  const stats = globalThis[MIRROR_SKIP_STATS];
  if (!isObject(stats)) return null;
  return {
    skipped: Number(stats.skipped) || 0,
    written: Number(stats.written) || 0,
    passed: Number(stats.passed) || 0,
    errors: Number(stats.errors) || 0,
    passReasons: isObject(stats.passReasons) ? { ...stats.passReasons } : {},
  };
}

function mirrorSkipDeltaText(before, after) {
  if (!before || !after) return "";
  const reasons = Object.keys(after.passReasons).sort()
    .map((key) => [key, (Number(after.passReasons[key]) || 0) - (Number(before.passReasons[key]) || 0)])
    .filter(([, count]) => count > 0)
    .map(([key, count]) => `${key}:${count}`);
  return ` upserts skipped=${after.skipped - before.skipped} written=${after.written - before.written}` +
    ` passed=${after.passed - before.passed}${reasons.length > 0 ? ` (${reasons.join(",")})` : ""}` +
    ` errors=${after.errors - before.errors}`;
}

function markWrapped(wrapper, original) {
  Object.defineProperty(wrapper, MARKER, { value: original });
  Object.defineProperty(wrapper, "name", { value: original.name });
  return wrapper;
}

function createSovBootSkip(options = {}) {
  const config = options.config || {};
  const log = options.log || (() => {});
  const clock = typeof options.clock === "function" ? options.clock : Date.now;
  const dryRun = config.sovBootSkipDryRun === true;
  const busyTimeoutMs = config.sovBootSkipBusyTimeoutMs;
  const sliceMs = Math.max(0, Math.floor(Number(config.sovBootSkipMirrorSliceMs) || 0));
  const yieldFn = typeof options.yieldFn === "function" ? options.yieldFn : defaultYield;
  let disabledReason = null;
  let listWrapped = false;
  let syncWrapped = false;
  let listVendor = null;
  let syncVendor = null;
  let vendor = null;
  let readJobs = null;
  let armed = null;
  let originals = new WeakMap();
  let presyncRunning = false;
  let presynced = null;

  function disable(reason, detail) {
    if (disabledReason) return;
    disabledReason = String(reason);
    armed = null;
    log(`WARN sovBootSkip disabled: ${disabledReason}${detail ? ` (${fit(detail)})` : ""}`);
  }

  function wrapList(original) {
    return markWrapped(function hotPathPerfSovBootSkipList(...args) {
      const result = original.apply(this, args);
      const scope = armed;
      if (!scope) return result;
      armed = null;
      scope.listed = true;
      let filtered;
      try {
        filtered = filterSystems(vendor, scope.jobs, result, scope.nowMs);
      } catch (error) {
        disable("error", error && error.message || error);
        return result;
      }
      log(`sovBootSkip hubs=${filtered.hubs} skipped=${filtered.skipped} kept=${filtered.hubs - filtered.skipped}` +
        ` jobs=${scope.jobs.size} readMs=${scope.readMs} mode=${dryRun ? "dry-run" : "on"}`);
      if (dryRun) return result;
      originals = filtered.originals;
      return filtered.systems;
    }, original);
  }

  function wrapSync(original) {
    return markWrapped(function hotPathPerfSovBootSkipSync(system, ...rest) {
      const real = isObject(system) ? (originals.get(system) || system) : system;
      const reused = takePresynced(real, rest[0]);
      if (reused) return reused;
      return original.call(this, real, ...rest);
    }, original);
  }

  function takePresynced(real, syncOptions) {
    const reuse = presynced;
    if (!reuse || !isObject(real) || !isMirrorRepairOptions(syncOptions)) return null;
    const entry = reuse.done.get(real.solarSystemID);
    if (!entry) return null;
    reuse.done.delete(real.solarSystemID);
    if (!isDeepStrictEqual(entry.system, real)) {
      reuse.resynced += 1;
      return null;
    }
    reuse.reused += 1;
    return entry.result;
  }

  async function presyncMirrors() {
    const reuse = { done: new Map(), reused: 0, resynced: 0 };
    const before = readMirrorSkipStats();
    const t0 = clock();
    let sliceStart = t0;
    let slices = 1;
    let maxSliceMs = 0;
    let systems = 0;
    let stopped = null;
    let list;
    try {
      list = listVendor();
    } catch (error) {
      list = null;
      stopped = reasonOf(error);
    }
    for (const system of Array.isArray(list) ? list : []) {
      systems += 1;
      let result;
      try {
        result = syncVendor(system, { broadcast: false, syncScene: false });
      } catch (error) {
        stopped = reasonOf(error);
        break;
      }
      if (!result || result.success === false) {
        stopped = fit(result && result.errorMsg || "sync_failed");
        break;
      }
      const id = isObject(system) ? system.solarSystemID : null;
      if (Number.isSafeInteger(id) && id > 0 && !reuse.done.has(id)) reuse.done.set(id, { system, result });
      const now = clock();
      if (now - sliceStart >= sliceMs) {
        maxSliceMs = Math.max(maxSliceMs, now - sliceStart);
        await yieldFn();
        slices += 1;
        sliceStart = clock();
      }
    }
    maxSliceMs = Math.max(maxSliceMs, clock() - sliceStart);
    log(`sovBootSkip mirror presync systems=${systems} synced=${reuse.done.size} slices=${slices}` +
      ` maxSliceMs=${Math.round(maxSliceMs)} totalMs=${Math.round(clock() - t0)} sliceMs=${sliceMs}` +
      `${stopped ? ` stopped=${fit(stopped)}` : ""}${mirrorSkipDeltaText(before, readMirrorSkipStats())}`);
    return reuse;
  }

  function finishPresynced(reuse) {
    if (presynced === reuse) presynced = null;
    log(`sovBootSkip mirror reuse reused=${reuse.reused} resynced=${reuse.resynced} unused=${reuse.done.size}`);
    reuse.done.clear();
  }

  function runFiltered(self, args, original) {
    const options = isObject(args[0]) ? args[0] : {};
    const nowMs = normalizeNowMs(options.nowMs);
    const t0 = clock();
    let read;
    try {
      read = readJobs();
    } catch (error) {
      read = { ok: false, reason: reasonOf(error) };
    }
    const readMs = Math.max(0, Math.round(clock() - t0));
    if (!read || read.ok !== true || !(read.jobs instanceof Map)) {
      log(`sovBootSkip: no filter (${fit(read && read.reason || "unreadable")}) readMs=${readMs}`);
      return original.apply(self, args);
    }
    const scope = { jobs: read.jobs, nowMs, readMs, listed: false };
    armed = scope;
    try {
      return original.apply(self, args);
    } finally {
      armed = null;
      if (!scope.listed) log("WARN sovBootSkip: list not called before the first await, nothing filtered");
    }
  }

  async function runPaced(self, args, original) {
    presyncRunning = true;
    let reuse;
    try {
      reuse = await presyncMirrors();
    } catch (error) {
      log(`WARN sovBootSkip mirror presync failed: ${reasonOf(error)}`);
      return runFiltered(self, args, original);
    } finally {
      presyncRunning = false;
    }
    presynced = reuse;
    let result;
    try {
      result = runFiltered(self, args, original);
    } catch (error) {
      finishPresynced(reuse);
      throw error;
    }
    if (!result || typeof result.then !== "function") {
      finishPresynced(reuse);
      return result;
    }
    return Promise.resolve(result).finally(() => finishPresynced(reuse));
  }

  function wrapReconcile(original) {
    return markWrapped(function hotPathPerfSovBootSkipReconcile(...args) {
      if (disabledReason || !readJobs) return original.apply(this, args);
      const paced = sliceMs > 0 && !dryRun && !presyncRunning && !presynced && listVendor && syncVendor;
      if (!paced) return runFiltered(this, args, original);
      return runPaced(this, args, original);
    }, original);
  }

  function wrapProperty(holder, property, wrap) {
    const current = holder && holder[property];
    if (typeof current !== "function") return null;
    if (!current[MARKER]) {
      holder[property] = wrap(current);
      return current;
    }
    return current[MARKER];
  }

  function patchSovSpaceInterop(exportsValue, late) {
    if (disabledReason || syncWrapped) return syncWrapped;
    if (late) {
      disable("late_wrap", "sovCampaignState loaded before sovSpaceInterop wrap");
      return false;
    }
    syncVendor = wrapProperty(exportsValue, "syncSovereigntyStructureRuntime", wrapSync);
    syncWrapped = Boolean(syncVendor);
    return syncWrapped;
  }

  function patchSovState(exportsValue, late) {
    if (disabledReason || listWrapped) return listWrapped;
    if (late) {
      disable("late_wrap", "sovCampaignState loaded before sovState wrap");
      return false;
    }
    listVendor = wrapProperty(exportsValue, "listAllSovereigntySystemStates", wrapList);
    listWrapped = Boolean(listVendor);
    return listWrapped;
  }

  function attachCampaignState(exportsValue, reader) {
    if (disabledReason) return { ok: false, reason: disabledReason };
    if (!listWrapped || !syncWrapped) {
      disable("order", `listAll=${listWrapped} sync=${syncWrapped}`);
      return { ok: false, reason: disabledReason };
    }
    const missing = [];
    const m = isObject(exportsValue) ? exportsValue : {};
    if (typeof m.reconcileSovereigntyCampaigns !== "function") missing.push("reconcileSovereigntyCampaigns");
    if (typeof m.buildCampaignTickJob !== "function") missing.push("buildCampaignTickJob");
    if (typeof m.DURABLE_CAMPAIGN_TICK_JOB_TYPE !== "string" || m.DURABLE_CAMPAIGN_TICK_JOB_TYPE === "") {
      missing.push("DURABLE_CAMPAIGN_TICK_JOB_TYPE");
    }
    if (typeof reader !== "function") missing.push("readJobs");
    if (missing.length > 0) {
      disable("drift", `DRIFT: ${missing.join(", ")}`);
      return { ok: false, reason: disabledReason };
    }
    const buildCampaignTickJob = m.buildCampaignTickJob;
    vendor = Object.freeze({
      hubTypeID: TYPE_INFRASTRUCTURE_HUB,
      jobType: m.DURABLE_CAMPAIGN_TICK_JOB_TYPE,
      buildJob: (state, campaign, nowMs) => buildCampaignTickJob(state, campaign, nowMs),
    });
    readJobs = () => reader(vendor.jobType, busyTimeoutMs);
    wrapProperty(m, "reconcileSovereigntyCampaigns", wrapReconcile);
    return { ok: true };
  }

  function status() {
    return { disabledReason, listWrapped, syncWrapped, attached: Boolean(readJobs), dryRun, mirrorSliceMs: sliceMs };
  }

  return { patchSovState, patchSovSpaceInterop, attachCampaignState, disable, status };
}

module.exports = {
  createSovBootSkip, filterSystems, readCampaignJobs, createJobsReader, TYPE_INFRASTRUCTURE_HUB, MARKER,
};
