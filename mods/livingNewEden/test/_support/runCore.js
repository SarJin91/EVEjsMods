"use strict";

const fs = require("node:fs");
const path = require("node:path");

const UNREGISTERED = "(unregistered)";
const BENCH_FLAG = "--bench";

function createRegistry({ benchEnabled = false } = {}) {
  const cases = [];
  const registered = [];
  let current = null;
  const test = (name, fn) => { cases.push({ name, fn, file: current }); };
  const skip = (name, reason) => { cases.push({ name, skipped: String(reason), file: current }); };
  const bench = (name, fn) => {
    if (benchEnabled) test(name, fn);
    else skip(name, `benchmark, run with ${BENCH_FLAG}`);
  };
  return {
    api: { test, skip, bench, benchEnabled },
    cases,
    registered,
    setFile(file) {
      current = file == null ? null : file;
      if (current !== null && !registered.includes(current)) registered.push(current);
    },
  };
}

function registerFiles(registry, files, baseDir, recorder = null) {
  for (const file of files) {
    registry.setFile(file);
    if (recorder) recorder.setCase(file);
    try {
      require(path.join(baseDir, file))(registry.api);
    } finally {
      registry.setFile(null);
      if (recorder) recorder.setCase(null);
    }
  }
}

async function runCases(registry, { quiet = false, recorder = null } = {}) {
  let failed = 0;
  let skipped = 0;
  const byFile = new Map();
  const fileMs = new Map();
  for (const file of registry.registered || []) byFile.set(file, { total: 0, skip: 0 });
  const skips = [];
  const fails = [];
  for (const entry of registry.cases) {
    const key = entry.file == null ? UNREGISTERED : entry.file;
    let slot = byFile.get(key);
    if (!slot) {
      slot = { total: 0, skip: 0 };
      byFile.set(key, slot);
    }
    slot.total += 1;
    if (entry.skipped !== undefined) {
      skipped += 1;
      slot.skip += 1;
      skips.push(entry.name);
      if (!quiet) console.log(`SKIP ${entry.name} - ${entry.skipped}`);
      continue;
    }
    if (recorder) recorder.setCase(entry.file == null ? null : entry.file);
    const started = Date.now();
    try {
      await entry.fn();
      if (!quiet) console.log(`PASS ${entry.name}`);
    } catch (err) {
      failed += 1;
      fails.push(entry.name);
      console.error(`FAIL ${entry.name}`);
      console.error(`     ${(err && err.stack) || err}`);
    }
    fileMs.set(key, (fileMs.get(key) || 0) + Date.now() - started);
  }
  if (recorder) recorder.setCase(null);
  return { ran: registry.cases.length - skipped, failed, skipped, byFile, skips, fails, fileMs };
}

function formatSummary(result, { ms, benchEnabled = false, selected = null, totalFiles = 0 }) {
  const bench = benchEnabled ? " [bench]" : "";
  const only = selected === null ? "" : ` [only ${selected} of ${totalFiles} files]`;
  return `\n${result.ran - result.failed}/${result.ran} PASS, ${result.skipped} SKIP (${ms} ms)${bench}${only}`;
}

function toReport(result) {
  return {
    schema: 1,
    kind: "lne-test-report",
    summary: { pass: result.ran - result.failed, total: result.ran, skip: result.skipped },
    files: Object.fromEntries(result.byFile),
    skips: result.skips.slice(),
    fails: result.fails.slice(),
    fileMs: Object.fromEntries(result.fileMs || []),
  };
}

function writeAtomic(file, text) {
  const tmp = `${file}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function writeReport(file, result) {
  writeAtomic(file, `${JSON.stringify(toReport(result), null, 2)}\n`);
}

module.exports = { UNREGISTERED, BENCH_FLAG, createRegistry, registerFiles, runCases, formatSummary, toReport, writeReport, writeAtomic };
