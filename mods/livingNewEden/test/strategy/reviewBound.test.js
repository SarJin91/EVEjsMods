"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../_support/configCache");
const { rowBoundsOfConfig } = require("../../lib/strategy/reviewBound");
const { TRIBUTE_MARKER_ROWS, TOWER_BUILD_ROWS, SENTRY_BUILD_ROWS, GUARD_POST_OPEN_ROWS, HULL_TAKE_ROWS, REVIEW_ROWS,
  guardMobilizeRows } = require("../../lib/strategy/reviewRows");
const { guardPostsParamsOf } = require("../../lib/strategy/factionPosParams");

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

  test("faction tower review row bound with defaults stays within the transaction row limit", () => {
    const r = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } });
    const bound = reviewOf({ EVEJS_LNE_FACTION_POS_ENABLED: "1" });
    assert.ok(bound <= r.config.persistence.maxRowsPerTransaction,
      `${bound} > ${r.config.persistence.maxRowsPerTransaction}`);
  });

  test("guard post review row bound: with defaults the post shares tower and mobilization slots and adds nothing",
    () => {
    const r = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } });
    const FP = { EVEJS_LNE_FACTION_POS_ENABLED: "1" };
    const on = reviewOf({ ...FP, EVEJS_LNE_GUARD_POSTS_ENABLED: "1" });
    const gp = guardPostsParamsOf(resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(), ...FP,
      EVEJS_LNE_GUARD_POSTS_ENABLED: "1" } }).config);
    const slot = Math.max(REVIEW_ROWS.mobilize, REVIEW_ROWS.standaloneMobilize) + HULL_TAKE_ROWS;
    assert.deepStrictEqual([on, on - reviewOf(FP), TOWER_BUILD_ROWS + GUARD_POST_OPEN_ROWS <= SENTRY_BUILD_ROWS],
      [998, 0, true]);
    assert.ok(on <= r.config.persistence.maxRowsPerTransaction, `${on}`);
    assert.ok(guardMobilizeRows(gp) <= slot, `${guardMobilizeRows(gp)} > ${slot}`);
    const wide = reviewOf({ ...FP, EVEJS_LNE_GUARD_POSTS_ENABLED: "1",
      EVEJS_LNE_FACTION_POS_ESCORT_TEMPLATE: "battleship:1,battlecruiser:1,cruiser:1,logistics:1,tackle:1,"
        + "destroyer:1,frigate:1,ewar:1,industrial:1,mining_frigate:1,mining_barge:1,exhumer:1" });
    assert.ok(wide > on, "a template wider than the slot is counted on top");
  });
};
