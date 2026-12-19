"use strict";

const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DEFAULTS } = require("../config");

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const SERVER_SRC = path.join(REPO_ROOT, "server", "src");
const PYTHON27_CANDIDATES = Object.freeze([
  process.env.OUTLANDS_PYTHON27,
  path.join(REPO_ROOT, "tools", ".elysian-suite", "runtime", "python27", "python.exe"),
  "python2.7",
  "python2",
].filter((candidate) => typeof candidate === "string" && candidate !== ""));

function findPython27() {
  for (const candidate of PYTHON27_CANDIDATES) {
    if (path.isAbsolute(candidate) && !fs.existsSync(candidate)) continue;
    const probe = childProcess.spawnSync(candidate, ["-c", "import sys; print('%d.%d' % sys.version_info[:2])"],
      { encoding: "utf8", timeout: 10000 });
    if (!probe.error && probe.status === 0 && probe.stdout.trim() === "2.7") return candidate;
  }
  return null;
}

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `outlands-${label}-`));
}

function removeDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function cfg(overrides = {}) {
  return Object.freeze({ ...DEFAULTS, ...overrides });
}

function manualTimers() {
  const queue = [];
  return {
    queue,
    setTimeout(fn, ms) {
      queue.push({ fn, ms });
      return {};
    },
    clearTimeout() {},
    fire() {
      for (const entry of queue.splice(0)) entry.fn();
    },
  };
}

module.exports = { SERVER_SRC, tempDir, removeDir, cfg, manualTimers, findPython27 };
