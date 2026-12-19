"use strict";

const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const PYTHON27_CANDIDATES = Object.freeze([
  process.env.MIB_PYTHON27,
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

function type(typeID, packID, name, categoryID, categoryName, groupID, groupName, extra = {}) {
  return Object.freeze({
    typeID, packID, sourceTypeID: 1, name, names: Object.freeze({ en: name, ...(extra.names || {}) }),
    groupID, groupName, categoryID, categoryName, published: true, marketGroupID: null, iconID: null,
    blueprintTypeID: extra.blueprintTypeID || null, productTypeID: extra.productTypeID || null,
  });
}

function catalogFixture() {
  return {
    ok: true,
    code: "abc123",
    packs: [
      { packID: "fuel-station", version: 1, typeCount: 2, blueprintCount: 1 },
      { packID: "outlands-stations", version: 1, typeCount: 3, blueprintCount: 0 },
      { packID: "pi-blueprints", version: 1, typeCount: 1, blueprintCount: 1 },
    ],
    rejected: [],
    types: Object.freeze([
      type(340560, "fuel-station", "Fuel Station", 22, "Deployable", 1246, "Mobile Depot",
        { names: { pl: "Stacja paliwowa" }, blueprintTypeID: 340561 }),
      type(340561, "fuel-station", "Fuel Station Blueprint", 9, "Blueprint", 1247, "Deployable Blueprint",
        { productTypeID: 340560 }),
      type(350001, "outlands-stations", "Outlands Citadel", 65, "Structure", 1657, "Citadel"),
      type(350002, "outlands-stations", "Outlands Fortress", 65, "Structure", 1657, "Citadel"),
      type(350003, "outlands-stations", "Outlands Keep", 65, "Structure", 1658, "Keep"),
      type(360001, "pi-blueprints", "Drill Blueprint", 9, "Blueprint", 1300, "Drill Blueprint"),
    ]),
  };
}

function ownersFixture() {
  return new Map([
    ["fuel-station", ["livingNewEden"]],
    ["outlands-stations", ["outlands"]],
    ["pi-blueprints", ["outlands"]],
  ]);
}

function modInfoFixture() {
  return new Map([
    ["livingNewEden", { label: "Living New Eden", active: false }],
    ["outlands", { label: "Outlands", active: true }],
  ]);
}

module.exports = { catalogFixture, ownersFixture, modInfoFixture, findPython27 };
