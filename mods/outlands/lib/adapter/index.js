"use strict";

const path = require("node:path");
const fs = require("node:fs");
const { GAME_MODULES, PILLARS } = require("./gameModules");

const WORLD_ROLE = "world";
const GAMESTORE_SEARCH_MAX_DEPTH = 6;
const GAMESTORE_ENTRY = path.join("gameStore", "index.js");
const PILLAR_STATE = Object.freeze({ OK: "ok", DRIFT: "drift" });

function hasOwn(value, property) {
  return value !== null && (typeof value === "object" || typeof value === "function")
    && Object.prototype.hasOwnProperty.call(value, property);
}

function isObjectLike(value) {
  return value !== null && (typeof value === "object" || typeof value === "function");
}

function findServerSrc(cache, startFile, maxDepth = GAMESTORE_SEARCH_MAX_DEPTH) {
  if (!cache || typeof startFile !== "string" || startFile === "") {
    return { ok: false, reason: "gamestore_not_cached" };
  }
  let dir = path.dirname(startFile);
  for (let depth = 0; depth < maxDepth; depth += 1) {
    for (const srcDir of [dir, path.join(dir, "src")]) {
      if (hasOwn(cache, path.join(srcDir, GAMESTORE_ENTRY))) return { ok: true, srcDir };
    }
    const parentDir = path.dirname(dir);
    if (parentDir === dir) break;
    dir = parentDir;
  }
  return { ok: false, reason: "gamestore_not_cached" };
}

function processRoleFromWorld(world) {
  if (!hasOwn(world, "database") || !isObjectLike(world.database)) return { ok: false, reason: "world_invalid" };
  const database = world.database;
  return { ok: true, processRole: hasOwn(database, "_processRole") ? database._processRole : undefined };
}

function evaluateWorldGate(input) {
  let reason = null;
  if (input.isMainThread !== true) reason = "not_main_thread";
  else if (input.envRole !== WORLD_ROLE) reason = `env_role_not_world:${input.envRole || "unset"}`;
  else if (input.processRole === undefined) reason = "gamestore_role_unknown";
  else if (input.processRole !== WORLD_ROLE) reason = `gamestore_role_not_world:${input.processRole}`;
  return { ok: reason === null, reason };
}

function symbolPresent(exportsObject, symbol) {
  if (symbol.kind === "export") {
    return hasOwn(exportsObject, symbol.name) && typeof exportsObject[symbol.name] === (symbol.valueType || "function");
  }
  if (symbol.kind === "property") return hasOwn(exportsObject, symbol.name);
  if (symbol.kind === "moduleClass") return typeof exportsObject === "function";
  if (symbol.kind === "classMethod") {
    return typeof exportsObject === "function" && isObjectLike(exportsObject.prototype)
      && typeof exportsObject.prototype[symbol.name] === "function";
  }
  if (symbol.kind === "prototypeMethod") {
    if (!hasOwn(exportsObject, symbol.cls) || typeof exportsObject[symbol.cls] !== "function") return false;
    const proto = exportsObject[symbol.cls].prototype;
    return isObjectLike(proto) && typeof proto[symbol.name] === "function";
  }
  return false;
}

function safeLoad(load, relPath) {
  try {
    const result = load(relPath);
    if (result && result.ok === true) return result;
    return { ok: false, reason: (result && result.reason) || "load_failed" };
  } catch (err) {
    return { ok: false, reason: `require_failed: ${(err && err.message) || err}` };
  }
}

function probeModules(table, load) {
  const pillars = {};
  for (const name of Object.values(PILLARS)) pillars[name] = PILLAR_STATE.OK;
  const problems = [];
  for (const entry of Array.isArray(table) ? table : []) {
    const symbols = Array.isArray(entry.symbols) ? entry.symbols : [];
    const loaded = safeLoad(load, entry.path);
    let missing;
    try {
      missing = loaded.ok ? symbols.filter((s) => !symbolPresent(loaded.exports, s)) : symbols;
    } catch (_err) {
      missing = symbols;
    }
    if (missing.length === 0) continue;
    const optional = entry.optional === true;
    problems.push({ path: entry.path, pillar: entry.pillar, optional, missing: missing.map((s) => s.name),
      reason: loaded.ok ? null : loaded.reason });
    if (!optional) pillars[entry.pillar] = PILLAR_STATE.DRIFT;
  }
  return { passed: problems.length === 0, pillars, problems };
}

function formatProbeLog(report, moduleCount) {
  if (report.error) return [`probe failed - ${report.error}; all pillars off`];
  if (report.passed) return [`probe ok (${moduleCount} modules)`];
  const lines = [];
  for (const p of report.problems) {
    const effect = p.optional ? `${p.pillar} kept (optional)` : `${p.pillar} off`;
    const cause = p.reason ? ` (${p.reason})` : "";
    for (const name of p.missing) lines.push(`DRIFT ${p.path}.${name} missing${cause} - ${effect}`);
  }
  return lines;
}

function createAdapter(deps = {}) {
  const moduleApi = deps.moduleApi || {};
  const requireFn = typeof deps.requireFn === "function" ? deps.requireFn : (absolutePath) => require(absolutePath);
  const existsSync = typeof deps.existsSync === "function" ? deps.existsSync : fs.existsSync;
  const gameModules = Array.isArray(deps.gameModules) ? deps.gameModules : GAME_MODULES;
  const allowed = new Set(gameModules.map((entry) => entry.path));
  const state = { serverSrc: null, booted: false, report: null };

  function setServerSrc(srcDir) {
    if (typeof srcDir !== "string" || srcDir === "") return { ok: false, reason: "server_src_invalid" };
    if (state.serverSrc !== null) {
      return state.serverSrc === srcDir ? { ok: true } : { ok: false, reason: "server_src_already_set" };
    }
    state.serverSrc = srcDir;
    return { ok: true };
  }

  function requireGame(relPath) {
    if (state.serverSrc === null) return { ok: false, reason: "server_src_unknown" };
    if (!allowed.has(relPath)) return { ok: false, reason: "not_in_game_modules" };
    const absolutePath = path.join(state.serverSrc, `${relPath}.js`);
    try {
      const cache = moduleApi._cache;
      if (hasOwn(cache, absolutePath) && cache[absolutePath]) return { ok: true, exports: cache[absolutePath].exports };
      if (!state.booted) return { ok: false, reason: "not_booted" };
      if (!existsSync(absolutePath)) return { ok: false, reason: "file_not_found" };
      return { ok: true, exports: requireFn(absolutePath) };
    } catch (err) {
      return { ok: false, reason: `require_failed: ${(err && err.message) || err}` };
    }
  }

  function runProbe() {
    if (state.serverSrc === null) {
      const pillars = {};
      for (const name of Object.values(PILLARS)) pillars[name] = PILLAR_STATE.DRIFT;
      state.report = { passed: false, pillars, problems: [], error: "server_src_not_found" };
    } else {
      state.report = probeModules(gameModules, requireGame);
    }
    return state.report;
  }

  return Object.freeze({
    setServerSrc,
    requireGame,
    markBooted() { state.booted = true; },
    runProbe,
    getServerSrc: () => state.serverSrc,
    getReport: () => state.report,
    pillarState: (pillar) => (state.report && state.report.pillars[pillar]) || PILLAR_STATE.DRIFT,
    moduleCount: gameModules.length,
  });
}

module.exports = {
  WORLD_ROLE, PILLAR_STATE, GAMESTORE_SEARCH_MAX_DEPTH,
  findServerSrc, processRoleFromWorld, evaluateWorldGate,
  symbolPresent, probeModules, formatProbeLog, createAdapter,
};
