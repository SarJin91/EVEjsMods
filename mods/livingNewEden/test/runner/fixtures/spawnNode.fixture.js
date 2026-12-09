"use strict";

const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const path = require("node:path");

module.exports = ({ test }) => {
  test("spawn node runs a child that reads a data file", () => {
    const r = childProcess.spawnSync(process.execPath, [path.join(__dirname, "child.js")], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "child 3");
  });
};
