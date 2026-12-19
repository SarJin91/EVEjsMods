"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const config = require("../_support/configCache");
const { CONCORD_STATE, CONCORD_COUNTER_NAMES, CONCORD_METRICS } = require("../../lib/highsecLife/schema");
const { concordSettingsOf, createCivilianConcord } = require("../../lib/highsecLife/concord");
const { COUNTER_NAMES } = require("../../lib/adapter/civilianCrimewatch");
const { startHighsecLife } = require("../../lib/highsecLife");
const VC_DATA = require("../../lib/strategy/data/virtualCorps");
const { findCompose, readCompose } = require("../config/composeKeys.test");
const HS = require("./highsecLife.test").harness;

const MOD_DIR = path.resolve(__dirname, "..", "..");

function defaultConcord() {
  return config.resolveConfig({ modDir: MOD_DIR, env: {} }).config.highsecLife.concord;
}

function fakeFacade(result = { ok: true, installed: true }) {
  const calls = [];
  const facade = {
    setPolicy(policy) {
      calls.push(policy);
      return policy === null ? { ok: true, installed: true } : result;
    },
    getStats: () => ({ installed: true, active: calls.length > 0 && calls[calls.length - 1] !== null,
      counters: { triggered: 3 } }),
  };
  return { facade, calls };
}

const enabledSettings = () => concordSettingsOf({ highsecLife: { concord: { ...defaultConcord(), enabled: true } } })
  .settings;

async function bootHighsecLife(concord, getCivilianCrimewatch) {
  const base = HS.baseConfig();
  const cfg = { ...base, highsecLife: { ...base.highsecLife, concord: { ...defaultConcord(), ...concord } } };
  const lines = [];
  const clock = { t: 0, now() { return clock.t; } };
  const vc = { ensureOwnerIdentity: () => ({ ok: true }), getOwnerIdentity: () => ({ ok: true, state: "LINKED",
    characterIds: Array.from({ length: 10 }, (_, i) => 92000000 + i), refusedMemberCount: 0 }) };
  const r = startHighsecLife({ config: cfg, worldSeed: HS.SEED, clock, logger: { log: (l) => lines.push(l) },
    setTimer: (fn) => ({ fn, cancel() {}, hasRef: () => false }),
    getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph: HS.fakeGraph() }) }),
    getVirtualCorps: () => vc, listStations: () => ({ ok: true, stations: [] }),
    bloodlinesOf: (fid) => (VC_DATA.getById(fid) ? VC_DATA.getById(fid).bloodlineIds : null),
    ...(getCivilianCrimewatch ? { getCivilianCrimewatch } : {}) });
  assert.ok(r.ok, JSON.stringify(r));
  await r.highsecLife.whenReady();
  return { hs: r.highsecLife, lines };
}

module.exports = ({ test, skip }) => {
  test("CC5 concordSettingsOf: SCHEMA default off, enabled settings validated", () => {
    const def = defaultConcord();
    assert.deepStrictEqual(def, { enabled: false, requireRedSafety: true, secPenaltyMilli: 500,
      penaltyWindowMs: 900000, maxPenaltyKeys: 1000 });
    assert.deepStrictEqual(concordSettingsOf({ highsecLife: { concord: def } }), { ok: false, reason: "CONCORD_DISABLED" });
    const on = concordSettingsOf({ highsecLife: { concord: { ...def, enabled: true } } });
    assert.strictEqual(on.ok, true);
    assert.strictEqual(on.settings.requireRedSafety, true);
    assert.strictEqual(on.settings.secPenaltyMilli, 500);
    const bad = concordSettingsOf({ highsecLife: { concord: { ...def, enabled: true, maxPenaltyKeys: 0 } } });
    assert.deepStrictEqual(bad, { ok: false, reason: "CONCORD_CONFIG", detail: "concord.maxPenaltyKeys" });
    assert.strictEqual(concordSettingsOf({ highsecLife: {} }).reason, "CONCORD_CONFIG");
    assert.deepStrictEqual([...CONCORD_COUNTER_NAMES], [...COUNTER_NAMES]);
  });

  test("CC5 concord subservice off: no setPolicy call, status off", () => {
    const { facade, calls } = fakeFacade();
    const made = createCivilianConcord({ settings: { ...defaultConcord() }, getCivilianCrimewatch: () => facade });
    assert.strictEqual(made.ok, true);
    assert.deepStrictEqual(made.concord.start(), { ok: false, reason: "CONCORD_DISABLED" });
    made.concord.stop();
    assert.strictEqual(calls.length, 0);
    assert.strictEqual(made.concord.getStatus().state, CONCORD_STATE.OFF);
  });

  test("CC5 concord subservice on: setPolicy once after start, null on stop, metric on trigger", () => {
    const { facade, calls } = fakeFacade();
    const lines = [];
    const counts = [];
    const made = createCivilianConcord({ settings: enabledSettings(), getCivilianCrimewatch: () => facade,
      telemetry: { count: (n, v) => counts.push([n, v]) }, logger: { log: (l) => lines.push(l) } });
    const c = made.concord;
    assert.deepStrictEqual(c.start(), { ok: true });
    assert.deepStrictEqual(c.start(), { ok: true });
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].requireRedSafety, true);
    assert.strictEqual(calls[0].secPenaltyMilli, 500);
    assert.deepStrictEqual(lines, ["highsecLife: concord running (red safety true, penalty 500)"]);
    calls[0].onTriggered();
    assert.deepStrictEqual(counts, [[CONCORD_METRICS.triggered, 1]]);
    const st = c.getStatus();
    assert.strictEqual(st.state, CONCORD_STATE.RUNNING);
    assert.strictEqual(st.active, true);
    assert.strictEqual(st.counters.triggered, 3);
    assert.strictEqual(st.counters.errors, 0);
    c.stop();
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(calls[1], null);
    assert.strictEqual(c.getStatus().state, CONCORD_STATE.STOPPED);
  });

  test("CC5 concord subservice without facade or with refused policy stays off and logs the reason", () => {
    const lines = [];
    const logger = { log: (l) => lines.push(l) };
    const missing = createCivilianConcord({ settings: enabledSettings(), getCivilianCrimewatch: () => null, logger });
    assert.strictEqual(missing.concord.start().reason, "MISSING_DEPS");
    assert.strictEqual(lines[0], "highsecLife: concord off - MISSING_DEPS:civilianCrimewatch");
    assert.strictEqual(missing.concord.getStatus().state, CONCORD_STATE.OFF);
    const { facade } = fakeFacade({ ok: false, reason: "SEAM_UNAVAILABLE", detail: "getSafetyLevel" });
    const refused = createCivilianConcord({ settings: enabledSettings(), getCivilianCrimewatch: () => facade, logger });
    assert.strictEqual(refused.concord.start().reason, "SEAM_UNAVAILABLE");
    assert.strictEqual(lines[1], "highsecLife: concord off - SEAM_UNAVAILABLE:getSafetyLevel");
    assert.strictEqual(refused.concord.getStatus().error, "SEAM_UNAVAILABLE:getSafetyLevel");
    assert.deepStrictEqual(createCivilianConcord({ settings: enabledSettings() }),
      { ok: false, reason: "MISSING_DEPS", detail: "getCivilianCrimewatch" });
  });

  test("CC5 highsecLife: flag off no setPolicy; flag on setPolicy after RUNNING and null on stop; no facade keeps "
    + "highsecLife running", async () => {
    const off = fakeFacade();
    const a = await bootHighsecLife({ enabled: false }, () => off.facade);
    assert.strictEqual(off.calls.length, 0);
    assert.strictEqual(a.hs.getStatus().concord.state, "off");
    a.hs.stop();
    assert.strictEqual(off.calls.length, 0);
    const on = fakeFacade();
    const b = await bootHighsecLife({ enabled: true }, () => on.facade);
    assert.strictEqual(b.hs.getStatus().state, "running");
    assert.strictEqual(on.calls.length, 1);
    assert.strictEqual(on.calls[0].requireRedSafety, true);
    assert.strictEqual(b.hs.getStatus().concord.state, "running");
    b.hs.stop();
    assert.deepStrictEqual(on.calls.slice(1), [null]);
    assert.strictEqual(b.hs.getStatus().concord.state, "stopped");
    const c = await bootHighsecLife({ enabled: true }, null);
    assert.strictEqual(c.hs.getStatus().state, "running");
    assert.ok(c.lines.includes("highsecLife: concord off - MISSING_DEPS:civilianCrimewatch"), c.lines.join("\n"));
    c.hs.stop();
  });

  const composeFile = findCompose();
  if (!composeFile) {
    skip("CC5 compose: highsecLife.concord.* keys", "compose.yaml not found above the mod (Docker image)");
    return;
  }
  test("CC5 compose: every highsecLife.concord.* SCHEMA key has a ${NAME:-...} line, the flag defaults 0", () => {
    const text = fs.readFileSync(composeFile, "utf8");
    const { env } = readCompose(composeFile);
    const rows = config.SCHEMA.filter((row) => row.key.startsWith("highsecLife.concord."));
    assert.strictEqual(rows.length, 5);
    const missing = rows.filter((row) => !text.includes(`\${${row.env}:-`)).map((row) => row.env);
    assert.deepStrictEqual(missing, []);
    assert.strictEqual(env.EVEJS_LNE_HIGHSEC_LIFE_CONCORD_ENABLED, "0");
  });
};
