"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { rowBoundsOfConfig } = require("../../lib/strategy/reviewBound");
const { TRIBUTE_MARKER_ROWS } = require("../../lib/strategy/reviewRows");

const MOD_DIR = path.resolve(__dirname, "..", "..");

function reviewOf(env) {
  const r = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(), ...env } });
  assert.deepStrictEqual(r.errors, []);
  assert.strictEqual(r.config.modules.strategy.enabled, true);
  return rowBoundsOfConfig(r.config).review;
}

module.exports = ({ test }) => {
  test("tribute review row bound: on adds the marker row; logistics off or rate 0 adds nothing", () => {
    const ON = { EVEJS_LNE_TRIBUTE_ENABLED: "1" };
    assert.strictEqual(reviewOf(ON) - reviewOf({}), TRIBUTE_MARKER_ROWS);
    assert.strictEqual(TRIBUTE_MARKER_ROWS, 1);
    const noLogistics = { EVEJS_LNE_LOGISTICS_ENABLED: "0" };
    assert.strictEqual(reviewOf({ ...ON, ...noLogistics }) - reviewOf(noLogistics), 0);
    const noRate = { EVEJS_LNE_TRIBUTE_RATE_PERMILLE: "0" };
    assert.strictEqual(reviewOf({ ...ON, ...noRate }) - reviewOf(noRate), 0);
  });
};
