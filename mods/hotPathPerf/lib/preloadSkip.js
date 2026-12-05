"use strict";

const path = require("path");

const MARKER = "__hotPathPerfPreloadSkip";
const REASON_MAX = 160;

function fit(text) {
  const s = String(text);
  return s.length > REASON_MAX ? s.slice(0, REASON_MAX) : s;
}

function parseTables(text) {
  const out = [];
  for (const part of String(text || "").split(",")) {
    const name = part.trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

function isThenable(value) {
  return Boolean(value) && (typeof value === "object" || typeof value === "function") && typeof value.then === "function";
}

function createPreloadSkip(options = {}) {
  const config = options.config || {};
  const log = options.log || (() => {});
  const fsModule = options.fs || require("fs");
  const tables = parseTables(config.preloadSkipTables);
  let disabledReason = null;
  let wrapped = false;
  let lastSkipped = null;

  function disable(reason, detail) {
    if (disabledReason) return;
    disabledReason = String(reason);
    log(`WARN preloadSkip disabled: ${disabledReason}${detail ? ` (${fit(detail)})` : ""}`);
  }

  function run(original, self, args, store) {
    const dataDir = store._dataDir;
    if (typeof dataDir !== "string" || dataDir === "") {
      disable("drift", "DRIFT: gameStore._dataDir");
      return original.apply(self, args);
    }
    const target = path.resolve(dataDir);
    const skip = new Set(tables);
    const sqliteTables = store._sqliteTables instanceof Set ? store._sqliteTables : new Set();
    const skipped = new Set();
    const realReaddir = fsModule.readdirSync;
    let active = true;
    const filtered = function readdirSync(dir) {
      const result = realReaddir.apply(this, arguments);
      if (!active || !Array.isArray(result)) return result;
      try {
        if (typeof dir !== "string" || path.resolve(dir) !== target) return result;
        return result.filter((entry) => {
          const name = typeof entry === "string" ? entry : entry && entry.name;
          if (!skip.has(name)) return true;
          skipped.add(name);
          return false;
        });
      } catch (_error) {
        return result;
      }
    };
    fsModule.readdirSync = filtered;
    let result;
    try {
      result = original.apply(self, args);
    } finally {
      active = false;
      if (fsModule.readdirSync === filtered) fsModule.readdirSync = realReaddir;
    }
    if (isThenable(result)) {
      disable("drift", "DRIFT: preloadAll returned a promise");
      return result;
    }
    lastSkipped = [...skipped];
    log(`preloadSkip tables=${lastSkipped.length > 0 ? lastSkipped.join(",") : "none"}`);
    const absent = tables.filter((name) => !skipped.has(name));
    if (absent.length > 0) log(`WARN preloadSkip: not in the data directory: ${absent.join(",")}`);
    const owned = tables.filter((name) => sqliteTables.has(name));
    if (owned.length > 0) log(`WARN preloadSkip: SQLite tables are preloaded anyway: ${owned.join(",")}`);
    return result;
  }

  function patchGameStore(exportsValue) {
    if (disabledReason) return false;
    if (wrapped) return true;
    const m = exportsValue && typeof exportsValue === "object" ? exportsValue : null;
    const current = m && m.preloadAll;
    if (typeof current !== "function") {
      disable("drift", "DRIFT: gameStore.preloadAll");
      return false;
    }
    if (current.constructor && current.constructor.name === "AsyncFunction") {
      disable("drift", "DRIFT: preloadAll is async");
      return false;
    }
    if (tables.length === 0) {
      wrapped = true;
      return true;
    }
    if (!current[MARKER]) {
      const wrapper = function preloadAll() {
        if (disabledReason) return current.apply(this, arguments);
        return run(current, this, arguments, m);
      };
      Object.defineProperty(wrapper, MARKER, { value: current });
      m.preloadAll = wrapper;
    }
    wrapped = true;
    return true;
  }

  function status() {
    return { disabledReason, wrapped, tables: tables.slice(), skipped: lastSkipped };
  }

  return { patchGameStore, disable, status };
}

module.exports = { createPreloadSkip, parseTables, MARKER };
