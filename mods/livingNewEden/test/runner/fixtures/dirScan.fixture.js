"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

module.exports = ({ test }) => {
  test("dir scan lists a directory and probes a missing file", () => {
    const dir = path.join(__dirname, "scanned");
    assert.deepEqual(fs.readdirSync(dir), ["one.json"]);
    assert.equal(fs.existsSync(path.join(dir, "absent.txt")), false);
  });
};
