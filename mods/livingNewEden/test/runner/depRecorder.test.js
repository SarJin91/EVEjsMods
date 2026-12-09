"use strict";

const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DRIVE = path.join(__dirname, "fixtures", "drive.js");
const FIX = "mods/livingNewEden/test/runner/fixtures";

function drive(dir, name, files, { record = true } = {}) {
  const reportFile = path.join(dir, `${name}.report.json`);
  const depsFile = path.join(dir, `${name}.deps.json`);
  const args = [DRIVE, "--quiet", "--report", reportFile];
  if (record) args.push("--record-deps", depsFile);
  const r = childProcess.spawnSync(process.execPath, [...args, ...files], { encoding: "utf8", stdio: "pipe" });
  const out = `${r.stdout}\n${r.stderr}`;
  assert.equal(r.status === 0 || r.status === 1, true, out);
  return {
    out,
    report: JSON.parse(fs.readFileSync(reportFile, "utf8")),
    deps: record ? JSON.parse(fs.readFileSync(depsFile, "utf8")) : null,
  };
}

function withTemp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lne-deprec-test-"));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const edgesOf = (deps, from) => deps.edges[`${FIX}/${from}`] || [];

module.exports = ({ test }) => {
  test("cached require and lazily memoised reads link every test through the module", () => withTemp((dir) => {
    const { deps, report, out } = drive(dir, "lazy", ["readerA.fixture.js", "readerB.fixture.js"]);
    assert.deepEqual(report.fails, [], out);
    assert.equal(deps.kind, "lne-test-depmap");
    assert.equal(deps.tests["./readerB.fixture.js"], `${FIX}/readerB.fixture.js`);
    assert.ok(edgesOf(deps, "readerA.fixture.js").includes(`${FIX}/lazyLib.js`));
    assert.ok(edgesOf(deps, "readerB.fixture.js").includes(`${FIX}/lazyLib.js`));
    assert.ok(edgesOf(deps, "lazyLib.js").includes(`${FIX}/data/lazy.json`));
    assert.equal(edgesOf(deps, "readerA.fixture.js").includes(`${FIX}/data/lazy.json`), false);
    assert.equal(edgesOf(deps, "readerB.fixture.js").includes(`${FIX}/data/lazy.json`), false);
  }));

  test("child node reads are merged and non-node children make the spawner opaque", () => withTemp((dir) => {
    const { deps, report, out } = drive(dir, "spawn", ["spawnNode.fixture.js", "spawnOther.fixture.js"]);
    assert.deepEqual(report.fails, [], out);
    const spawner = edgesOf(deps, "spawnNode.fixture.js");
    assert.ok(spawner.includes(`${FIX}/data/child.json`), JSON.stringify(deps.edges));
    assert.ok(spawner.includes(`${FIX}/child.js`), JSON.stringify(deps.edges));
    assert.ok(deps.opaque.includes(`${FIX}/spawnOther.fixture.js`), JSON.stringify(deps.opaque));
    assert.equal(deps.opaque.includes(`${FIX}/spawnNode.fixture.js`), false, JSON.stringify(deps.opaque));
  }));

  test("directory listings and missing paths are recorded", () => withTemp((dir) => {
    const { deps, report, out } = drive(dir, "scan", ["dirScan.fixture.js"]);
    assert.deepEqual(report.fails, [], out);
    const edges = edgesOf(deps, "dirScan.fixture.js");
    assert.ok(edges.includes(`dir:${FIX}/scanned`), JSON.stringify(edges));
    assert.ok(edges.includes(`${FIX}/scanned/absent.txt`), JSON.stringify(edges));
    const recorded = drive(dir, "plainRecorded", ["passSkipFail.fixture.js"]);
    const plain = drive(dir, "plain", ["passSkipFail.fixture.js"], { record: false });
    const { fileMs: recordedMs, ...recordedReport } = recorded.report;
    const { fileMs: plainMs, ...plainReport } = plain.report;
    assert.deepEqual(recordedReport, plainReport);
    assert.deepEqual(Object.keys(recordedMs), Object.keys(plainMs));
  }));
};
