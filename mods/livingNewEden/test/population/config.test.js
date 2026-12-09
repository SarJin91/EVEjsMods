"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { settingsOf } = require("../../lib/population/schema");
const { startPopulation, createUnavailablePopulation, POPULATION_METHODS } = require("../../lib/population");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { TABLE_POLICY, ACTION } = require("../../lib/persistence/worldReset");
const { mask } = require("../_support/sourceScan");
const { findCompose, readCompose } = require("../config/composeKeys.test");
const F = require("./fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");

function listJs(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listJs(full));
    else if (e.name.endsWith(".js")) out.push(full);
  }
  return out;
}

module.exports = ({ test }) => {
  test("PA5 config / off: disabled_by_config without timers or writes; compose + .env.example; migration 120 WIPE; "
    + "no server require", () => {
    let timers = 0;
    let txs = 0;
    const persistence = { ok: true, worldSeed: 1, store: { limits: { maxRowsPerTransaction: 500 },
      transaction: () => {
        txs += 1;
        return { ok: false, reason: "TEST" };
      } } };
    const base = { persistence, clock: { now: () => 0 }, setTimer: () => {
      timers += 1;
      return { cancel() {}, hasRef: () => false };
    }, getGraph: () => null, listStations: F.listStations, buildHubDistance: () => new Map() };
    for (const cfg of [{ population: F.populationConfig({ enabled: false }) }, {}]) {
      assert.deepStrictEqual(startPopulation({ ...base, config: cfg }), { ok: false, reason: "disabled_by_config" });
    }
    assert.deepStrictEqual([timers, txs], [0, 0]);
    const stub = createUnavailablePopulation("disabled_by_config");
    assert.deepStrictEqual(Object.keys(stub).sort(), [...POPULATION_METHODS].sort());
    assert.strictEqual(stub.getStatus().state, "disabled_by_config");
    assert.strictEqual(stub.countIn(1), 0);

    const rows = config.SCHEMA.filter((row) => row.key.startsWith("population."));
    assert.strictEqual(rows.length, 257,`population.* SCHEMA rows: ${rows.length}`);
    const envText = fs.readFileSync(path.join(MOD_DIR, ".env.example"), "utf8");
    const noEnv = rows.filter((row) => !envText.includes(`# ${row.env}=`)).map((row) => row.env);
    assert.deepStrictEqual(noEnv, [], `missing in .env.example: ${noEnv.join(", ")}`);
    const composeFile = findCompose();
    if (composeFile) {
      const text = fs.readFileSync(composeFile, "utf8");
      const { env } = readCompose(composeFile);
      const missing = rows.filter((row) => !Object.prototype.hasOwnProperty.call(env, row.env)).map((row) => row.env);
      assert.deepStrictEqual(missing, [], `missing in compose env: ${missing.join(", ")}`);
      const wrong = rows.filter((row) => {
        const want = row.type === "boolean" ? `\${${row.env}:-${row.default ? 1 : 0}}` : `\${${row.env}:-}`;
        return !text.includes(`${row.env}: ${want}`);
      }).map((row) => row.env);
      assert.deepStrictEqual(wrong, [], `compose default other than :-0 / :- : ${wrong.join(", ")}`);
    }

    const m = MIGRATIONS.find((x) => x.name === "population");
    assert.ok(m && m.version === 120, JSON.stringify(m && m.version));
    assert.strictEqual(TABLE_POLICY.world_npc_pilots, ACTION.WIPE);
    assert.strictEqual(TABLE_POLICY.world_npc_population, ACTION.WIPE);

    const offenders = [];
    for (const file of listJs(path.join(MOD_DIR, "lib", "population"))) {
      const text = mask(fs.readFileSync(file, "utf8"), { strings: false });
      for (const m2 of text.matchAll(/require\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) {
        if (/server|adapter/.test(m2[1])) offenders.push(`${path.basename(file)}: ${m2[1]}`);
      }
      if (/Math\.random|setTimeout|setInterval/.test(text)) offenders.push(`${path.basename(file)}: timer / random`);
    }
    assert.deepStrictEqual(offenders, []);
  });

  test("PA5c config / pass budget keys: defaults, clamped ranges, settingsOf normalizes the off values", () => {
    const resolve = (e) => config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(), ...e } }).config;
    const pick = (P) => [P.governorTrickleMsPerSec, P.governorTrickleMaxPassMs, P.nearFirst.enabled,
      P.nearFirst.maxScanPerPass, P.lagWarnMs];
    assert.deepStrictEqual(pick(resolve({}).population), [1, 6, true, 64, 900000]);
    const high = resolve({ EVEJS_LNE_POPULATION_GOVERNOR_TRICKLE_MS_PER_SEC: "99",
      EVEJS_LNE_POPULATION_GOVERNOR_TRICKLE_MAX_PASS_MS: "999", EVEJS_LNE_POPULATION_NEAR_FIRST_ENABLED: "0",
      EVEJS_LNE_POPULATION_NEAR_FIRST_MAX_SCAN_PER_PASS: "99999", EVEJS_LNE_POPULATION_LAG_WARN_MS: "999999999" });
    assert.deepStrictEqual(pick(high.population), [20, 50, false, 2000, 86400000]);
    const low = resolve({ EVEJS_LNE_POPULATION_GOVERNOR_TRICKLE_MS_PER_SEC: "-1",
      EVEJS_LNE_POPULATION_GOVERNOR_TRICKLE_MAX_PASS_MS: "0", EVEJS_LNE_POPULATION_NEAR_FIRST_MAX_SCAN_PER_PASS: "0",
      EVEJS_LNE_POPULATION_LAG_WARN_MS: "-5" });
    assert.deepStrictEqual(pick(low.population), [0, 0.5, true, 1, 0]);
    const S = settingsOf({ population: { ...F.populationConfig(), nearFirst: undefined,
      governorTrickleMsPerSec: undefined, lagWarnMs: Number.NaN } });
    assert.deepStrictEqual([S.governorTrickleMsPerSec, S.lagWarnMs, S.nearFirst.enabled], [0, 0, false]);
  });
};
