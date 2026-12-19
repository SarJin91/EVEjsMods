"use strict";

const path = require("node:path");
const { createRequire } = require("node:module");

const DRIVER_PACKAGE = "better-sqlite3";

function resolveSqliteDriver(serverSrc, deps = { createRequire }) {
  if (typeof serverSrc !== "string" || serverSrc === "") {
    return { ok: false, reason: "SQLITE_DRIVER_UNAVAILABLE", detail: "server_src_invalid" };
  }
  try {
    const load = deps.createRequire(path.join(path.dirname(serverSrc), "package.json"));
    const Database = load(DRIVER_PACKAGE);
    if (typeof Database !== "function") {
      return { ok: false, reason: "SQLITE_DRIVER_UNAVAILABLE", detail: "export is not a constructor" };
    }
    let version = "unknown";
    try {
      const pkg = load(`${DRIVER_PACKAGE}/package.json`);
      if (pkg && typeof pkg.version === "string") version = pkg.version;
    } catch (_err) {
    }
    return { ok: true, Database, version };
  } catch (err) {
    return { ok: false, reason: "SQLITE_DRIVER_UNAVAILABLE", detail: String((err && err.message) || err) };
  }
}

module.exports = { DRIVER_PACKAGE, resolveSqliteDriver };
