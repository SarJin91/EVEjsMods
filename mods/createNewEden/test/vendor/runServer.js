"use strict";

const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const path = require("node:path");
const { removeDir, tempDir } = require("../helpers");

const results = new Map();

function runServer(script, prepare) {
  if (results.has(script)) return results.get(script);
  const root = tempDir("server");
  try {
    prepare(root);
    const run = childProcess.spawnSync(process.execPath, [path.join(__dirname, script)], {
      cwd: root, encoding: "utf8", timeout: 30000,
      env: { ...process.env, EVEJS_DATA_ROOT: root, EVEJS_GAMESTORE_DATA_DIR: path.join(root, "data") },
    });
    const line = String(run.stdout).split(/\r?\n/).find((text) => text.startsWith("RESULT:"));
    assert.ok(line, `no result (exit ${run.status})\n${run.stdout}\n${run.stderr}`);
    results.set(script, JSON.parse(line.slice("RESULT:".length)));
    return results.get(script);
  } finally {
    removeDir(root);
  }
}

module.exports = { runServer };
