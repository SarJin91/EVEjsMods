"use strict";

const assert = require("node:assert");
const path = require("node:path");
const config = require("../../config");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const WARN = "near or above affiliation.maxPilots";

const ON = Object.freeze({
  EVEJS_LNE_AFFILIATION_ENABLED: "1",
  EVEJS_LNE_AFFILIATION_IMPORT_ENABLED: "1",
  EVEJS_LNE_POPULATION_ENABLED: "1",
});

function warned(env) {
  const r = config.resolveConfig({ env, modDir: MOD_DIR });
  assert.deepStrictEqual(r.errors, [], `errors: ${r.errors.join("; ")}`);
  return r.warnings.filter((w) => w.includes(WARN));
}

module.exports = ({ test }) => {
  test("affiliation pilot cap: population size plus headroom warned at the cap, silent below or with a flag off", () => {
    assert.strictEqual(config.resolveConfig({ env: {}, modDir: MOD_DIR }).config.affiliation.pilotHeadroomPermille,
      100);
    const CASES = [
      ["defaults", {}, 0],
      ["on, 10000 + 2000 < 20000", { ...ON }, 0],
      ["on, 17999 + 2000 < 20000", { ...ON, EVEJS_LNE_POPULATION_SIZE: "17999" }, 0],
      ["on, 18000 + 2000 = 20000", { ...ON, EVEJS_LNE_POPULATION_SIZE: "18000" }, 1],
      ["on, 20000 above a 15000 cap", { ...ON, EVEJS_LNE_POPULATION_SIZE: "20000",
        EVEJS_LNE_AFFILIATION_MAX_PILOTS: "15000" }, 1],
      ["headroom 0, 19999 < 20000", { ...ON, EVEJS_LNE_POPULATION_SIZE: "19999",
        EVEJS_LNE_AFFILIATION_PILOT_HEADROOM_PERMILLE: "0" }, 0],
      ["headroom 500, 10000 + 10000 = 20000", { ...ON, EVEJS_LNE_AFFILIATION_PILOT_HEADROOM_PERMILLE: "500" }, 1],
      ["import off", { ...ON, EVEJS_LNE_POPULATION_SIZE: "20000", EVEJS_LNE_AFFILIATION_IMPORT_ENABLED: "0" }, 0],
      ["population off", { ...ON, EVEJS_LNE_POPULATION_SIZE: "20000", EVEJS_LNE_POPULATION_ENABLED: "0" }, 0],
    ];
    for (const [name, env, want] of CASES) {
      const got = warned(env);
      assert.strictEqual(got.length, want, `${name}: ${got.join("; ")}`);
    }
    assert.ok(warned({ ...ON, EVEJS_LNE_POPULATION_SIZE: "18000" })[0].startsWith(
      "population.size=18000 near or above affiliation.maxPilots=20000 (headroom 2000"));
  });
};
