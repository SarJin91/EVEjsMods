"use strict";

const HANDLER = "Handle_GetCombatAnomalyInstances";

function defaultNow() {
  return Number(process.hrtime.bigint()) / 1e6;
}

function createAnomalyListsPrewarm(deps) {
  const log = deps.log;
  const warn = deps.warn || ((line) => console.warn(`[hotPathPerf] WARN ${line}`));
  const now = deps.now || defaultNow;
  let CacheMgrClass = null;
  const state = { done: false, ok: null, coldMs: null, warmMs: null, reason: null };

  function setCacheMgr(exportsValue) {
    if (typeof exportsValue !== "function" || !exportsValue.prototype) return false;
    if (typeof exportsValue.prototype[HANDLER] !== "function") return false;
    CacheMgrClass = exportsValue;
    return true;
  }

  function callHandler() {
    const fn = CacheMgrClass.prototype[HANDLER];
    const belowMeasurement = (fn && fn.__hotPathPerf) || fn;
    belowMeasurement.call(CacheMgrClass.prototype);
  }

  function vendorInvalidate() {
    const testing = CacheMgrClass._testing;
    return testing && typeof testing.invalidateCache === "function" ? testing.invalidateCache : null;
  }

  function finish(ok, reason, coldMs, warmMs) {
    state.ok = ok;
    state.reason = reason;
    state.coldMs = coldMs;
    state.warmMs = warmMs;
  }

  function runOnce() {
    if (state.done) return { ok: false, reason: "ALREADY_DONE" };
    state.done = true;
    if (!CacheMgrClass) {
      finish(false, "CACHE_MGR_NOT_LOADED", null, null);
      try {
        warn("prewarm anomalyLists skipped: CACHE_MGR_NOT_LOADED");
      } catch (_error) {}
      return { ok: false, reason: "CACHE_MGR_NOT_LOADED" };
    }
    let started = null;
    let coldMs = null;
    try {
      started = now();
      callHandler();
      coldMs = Math.round(now() - started);
      let warmMs = null;
      const invalidate = vendorInvalidate();
      if (invalidate) {
        invalidate();
        started = now();
        callHandler();
        warmMs = Math.round(now() - started);
      }
      finish(true, null, coldMs, warmMs);
      log(`prewarm anomalyLists cold=${coldMs}ms warm=${warmMs === null ? "-" : `${warmMs}ms`}`);
      return { ok: true, coldMs, warmMs };
    } catch (error) {
      let ms = 0;
      try {
        ms = started === null ? 0 : Math.round(now() - started);
      } catch (_error) {
        ms = 0;
      }
      finish(false, "THREW", coldMs === null ? ms : coldMs, coldMs === null ? null : ms);
      try {
        warn(`prewarm anomalyLists failed after ${ms}ms: ${error && error.message || error}`);
      } catch (_error) {}
      return { ok: false, reason: "THREW", ms };
    }
  }

  function wrapPreload(original) {
    const wrapped = function hotPathPerfAnomalyPrewarmPreload(...args) {
      const result = original.apply(this, args);
      runOnce();
      return result;
    };
    Object.defineProperty(wrapped, "__hotPathPerfAnomalyPrewarm", { value: original });
    return wrapped;
  }

  function status() {
    return { done: state.done, ok: state.ok, coldMs: state.coldMs, warmMs: state.warmMs, reason: state.reason };
  }

  return { setCacheMgr, wrapPreload, runOnce, status };
}

module.exports = { createAnomalyListsPrewarm, HANDLER };
