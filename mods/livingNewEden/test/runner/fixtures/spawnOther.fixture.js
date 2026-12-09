"use strict";

const childProcess = require("node:child_process");

module.exports = ({ test }) => {
  test("spawn other runs a non-node command", () => {
    childProcess.spawnSync("git", ["--version"], { encoding: "utf8" });
  });
};
