"use strict";

const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DRIVE = path.join(__dirname, "fixtures", "drive.js");
const RUN = path.join(__dirname, "..", "run.js");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "lne-runner-"));
}

module.exports = ({ test }) => {
  test("report lists per-file totals, skip and fail names and quiet output hides PASS", () => {
    const dir = tempDir();
    try {
      const reportFile = path.join(dir, "report.json");
      const r = childProcess.spawnSync(process.execPath, [DRIVE, "--quiet", "--report", reportFile, "passSkipFail.fixture.js"],
        { encoding: "utf8", stdio: "pipe" });
      const out = `${r.stdout}\n${r.stderr}`;
      assert.equal(r.status, 0, out);
      const report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
      assert.equal(report.schema, 1);
      assert.equal(report.kind, "lne-test-report");
      assert.deepEqual(report.summary, { pass: 1, total: 2, skip: 1 });
      assert.deepEqual(report.files, { "./passSkipFail.fixture.js": { total: 3, skip: 1 } });
      assert.deepEqual(report.skips, ["fixture case skipped"]);
      assert.deepEqual(report.fails, ["fixture case fails"]);
      assert.equal(/^PASS /m.test(out), false, out);
      assert.equal(/^SKIP /m.test(out), false, out);
      assert.match(out, /^FAIL fixture case fails$/m);
      assert.match(r.stdout, /^1\/2 PASS, 1 SKIP \(/m);
      assert.equal(fs.existsSync(`${reportFile}.tmp`), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("files-from rejects an entry outside TEST_FILES", () => {
    const dir = tempDir();
    try {
      const listFile = path.join(dir, "files.txt");
      fs.writeFileSync(listFile, "./loader/loader.test.js\n./nope.test.js\n");
      const r = childProcess.spawnSync(process.execPath, [RUN, "--files-from", listFile], { encoding: "utf8", stdio: "pipe" });
      assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
      assert.match(r.stderr, /nope\.test\.js/);
      assert.equal(/PASS, \d+ SKIP/.test(r.stdout), false, r.stdout);
      assert.equal(/^PASS /m.test(r.stdout), false, r.stdout);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
};
