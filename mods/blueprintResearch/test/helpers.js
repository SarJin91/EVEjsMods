"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { resolveSqliteDriver } = require("../lib/adapter/sqliteDriver");
const { DEFAULTS } = require("../config");

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "server", "src");

function sqliteDatabase() {
  const driver = resolveSqliteDriver(SERVER_SRC);
  if (!driver.ok) throw new Error(`better-sqlite3 not found under server/node_modules: ${driver.detail}`);
  return driver.Database;
}

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `blueprintResearch-${label}-`));
}

function removeDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function cfg(overrides = {}) {
  return Object.freeze({ ...DEFAULTS, ...overrides });
}

module.exports = { SERVER_SRC, sqliteDatabase, tempDir, removeDir, cfg };
