"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { BASE_SERVICE_PATH } = require("./clientService");

const WORLD_ROLE = "world";
const GAMESTORE_SEARCH_MAX_DEPTH = 6;
const GAMESTORE_ENTRY = path.join("gameStore", "index.js");
const GAME_MODULES = Object.freeze([BASE_SERVICE_PATH]);

function hasOwn(value, property) {
  return value !== null && (typeof value === "object" || typeof value === "function")
    && Object.prototype.hasOwnProperty.call(value, property);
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

function evaluateWorldGate({ isMainThread, envRole, world }) {
  if (isMainThread !== true) return { ok: false, reason: "not_main_thread" };
  if (envRole !== WORLD_ROLE) return { ok: false, reason: `env_role_not_world:${envRole || "unset"}` };
  const database = hasOwn(world, "database") ? world.database : null;
  if (!hasOwn(database, "_processRole")) return { ok: false, reason: "gamestore_role_unknown" };
  if (database._processRole !== WORLD_ROLE) {
    return { ok: false, reason: `gamestore_role_not_world:${database._processRole}` };
  }
  return { ok: true, reason: null };
}

function createAdapter({ moduleApi, serverSrc, requireFn = (file) => require(file), existsSync = fs.existsSync }) {
  function requireGame(relPath) {
    if (!serverSrc) return { ok: false, reason: "server_src_unknown" };
    if (!GAME_MODULES.includes(relPath)) return { ok: false, reason: "not_in_game_modules" };
    const file = path.join(serverSrc, `${relPath}.js`);
    try {
      const cache = moduleApi._cache;
      if (hasOwn(cache, file) && cache[file]) return { ok: true, exports: cache[file].exports };
      if (!existsSync(file)) return { ok: false, reason: "file_not_found" };
      return { ok: true, exports: requireFn(file) };
    } catch (err) {
      return { ok: false, reason: `require_failed: ${(err && err.message) || err}` };
    }
  }

  return Object.freeze({ requireGame });
}

module.exports = { GAME_MODULES, findServerSrc, evaluateWorldGate, createAdapter };
