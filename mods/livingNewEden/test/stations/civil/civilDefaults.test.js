"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const config = require("../../../config");

const MOD_DIR = path.resolve(__dirname, "..", "..", "..");
const CIVIL_ON = Object.freeze({ EVEJS_LNE_CIVIL_STRUCTURES_ENABLED: "1", EVEJS_LNE_CIVIL_STRUCTURES_PIRATE_ENABLED: "1",
  EVEJS_LNE_CIVIL_STRUCTURES_PROJECTION_ENABLED: "1" });

module.exports = ({ test }) => {
  test("CD1 civil on with pirates and projection at the default targets adds no config warning", () => {
    const r = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(), ...CIVIL_ON } });
    assert.deepStrictEqual(r.errors, []);
    assert.deepStrictEqual(r.warnings.filter((w) => w.startsWith("civilStructures targets")
      || w.includes("vendor structure tick")), []);
    const civ = r.config.civilStructures;
    assert.deepStrictEqual([civ.enabled, civ.pirate.enabled, civ.projection.enabled, civ.projection.maxProjected,
      r.config.structures.maxProjected], [true, true, true, 48, 96]);
  });
};
