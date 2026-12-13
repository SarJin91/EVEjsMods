"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { evaluateTributeBench, summaryLine, CAMPAIGN_REFUSED } = require("../../tools/measure/tributeBench");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const LIMITS = Object.freeze({ sliceMs: 4, reviewSlackMs: 0.5, reviewPermille: 1100, wallPermille: 1150 });

function configOf(env) {
  const r = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(), ...env } });
  assert.deepStrictEqual(r.errors, []);
  return r.config;
}

const stat = (n, p95, max = p95) => ({ n, p50: p95, p95, max });

function run({ tributeN = 0, tributeP95 = 0, stationN = 0, stationP95 = 0, stationMax = stationP95, reviewP95 = 1, decideP95 = 0.5, convoys = {}, wallMs = 1000,
  config, counts = {} }) {
  return { samples: [{ day: 1, perFaction: {}, global: { tribute: { convoys, recipient: {} } } }], wallMs,
    configWarnings: [], counts, failures: [], config,
    observe: { "strategy.tributeReadMs": stat(tributeN, tributeP95),
      "strategy.tributeStationReadMs": stat(stationN, stationP95, stationMax), "strategy.reviewReadMs": stat(380, reviewP95),
      "strategy.decideMs": stat(380, decideP95) } };
}

module.exports = ({ test }) => {
  const offConfig = configOf({});
  const onConfig = configOf({ EVEJS_LNE_TRIBUTE_ENABLED: "1" });
  const offRun = (extra = {}) => run({ config: offConfig, ...extra });
  const onRun = (extra = {}) => run({ config: onConfig, tributeN: 380, tributeP95: 0.3, stationN: 5, stationP95: 0.9, stationMax: 1.2, reviewP95: 1.02,
    decideP95: 0.51, wallMs: 1020, convoys: { 500001: { DELIVERED: 1, LOST: 0, ABORTED: 0, open: 0 } }, ...extra });
  const failed = (r) => r.rows.filter((x) => !x.ok).map((x) => x.id);

  test("tribute-bench pass: p95 0.3 ms within the slice, review +2%, off clean, one marker row", () => {
    const r = evaluateTributeBench(offRun(), onRun(), LIMITS);
    assert.deepStrictEqual(failed(r), [], r.rows.map((x) => x.line).join("\n"));
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.rows[0].line, "T1 PASS scheduler.sliceMs=4: p95 tributeReadMs=0.3 ms <= slice (n=380); "
      + "p95 tributeStationReadMs=0.9 ms <= slice, max=1.2 ms <= slice (n=5)");
    assert.strictEqual(summaryLine(r), "tribute-bench: PASS");
    assert.deepStrictEqual(r.info.samples, { off: 0, on: 380, reviewOff: 380, reviewOn: 380 });
  });

  test("tribute-bench T1 fail: p95 above the slice and zero samples", () => {
    const slow = evaluateTributeBench(offRun(), onRun({ tributeP95: 6 }), LIMITS);
    assert.deepStrictEqual(failed(slow), ["T1"]);
    assert.strictEqual(summaryLine(slow), "tribute-bench: FAIL T1");
    const none = evaluateTributeBench(offRun(), onRun({ tributeN: 0 }), LIMITS);
    assert.deepStrictEqual(failed(none), ["T1"]);
    assert.ok(none.rows[0].line.includes("TRIBUTE_NOT_EXERCISED"), none.rows[0].line);
  });

  test("tribute-bench T1 fail: one slow recipient station read with every p95 within the slice, and no station read", () => {
    const spike = evaluateTributeBench(offRun(), onRun({ stationP95: 0.3, stationMax: 6 }), LIMITS);
    assert.deepStrictEqual(failed(spike), ["T1"]);
    assert.ok(spike.rows[0].line.includes("max=6 ms > slice"), spike.rows[0].line);
    const none = evaluateTributeBench(offRun(), onRun({ stationN: 0 }), LIMITS);
    assert.deepStrictEqual(failed(none), ["T1"]);
    assert.ok(none.rows[0].line.includes("0 samples of strategy.tributeStationReadMs"), none.rows[0].line);
  });

  test("tribute-bench T2 fail: review read on = off x 1.3", () => {
    const r = evaluateTributeBench(offRun({ reviewP95: 10 }), onRun({ reviewP95: 13 }), LIMITS);
    assert.deepStrictEqual(failed(r), ["T2"]);
  });

  test("tribute-bench refused campaign: CAMPAIGN_REFUSED with the reason, no T1/T2 verdict", () => {
    const refused = { ...onRun(), samples: [], observe: null,
      failures: ["SERVICE_NOT_RUNNING modsHelp:failed:MODS_HELP_SEAM_UNAVAILABLE"] };
    const r = evaluateTributeBench(offRun(), refused, LIMITS);
    assert.strictEqual(r.ok, false);
    assert.deepStrictEqual(r.rows.map((x) => x.id), [CAMPAIGN_REFUSED]);
    assert.ok(r.rows[0].line.includes("on: SERVICE_NOT_RUNNING modsHelp"), r.rows[0].line);
    assert.strictEqual(summaryLine(r), "tribute-bench: FAIL CAMPAIGN_REFUSED");
  });

  test("tribute-bench T3 fail: off has tribute samples or a tribute convoy", () => {
    const samples = evaluateTributeBench(offRun({ tributeN: 3, tributeP95: 0.2 }), onRun(), LIMITS);
    assert.deepStrictEqual(failed(samples), ["T3"]);
    const convoy = evaluateTributeBench(offRun({ convoys: { 500001: { DELIVERED: 0, LOST: 0, ABORTED: 0, open: 1 } } }),
      onRun(), LIMITS);
    assert.deepStrictEqual(failed(convoy), ["T3"]);
  });
};
