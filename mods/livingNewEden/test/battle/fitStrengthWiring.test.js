"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { startBattle } = require("../../lib/battle");
const { harness: H } = require("./settlement.test");
const { harness: C } = require("./contacts.test");

const OVERLAY_FILE = path.join(__dirname, "..", "..", "lib", "battle", "data", "fitStrengthTypes.js");

function restart(env, over) {
  env.battle.stop("test");
  const br = startBattle({ ...env.battleDeps, ...over });
  assert.ok(br.ok, JSON.stringify(br));
  env.battle = br.battle;
  return br.battle.getStatus();
}

function enabledConfig(env) {
  const cfg = JSON.parse(JSON.stringify(env.cfg));
  cfg.realFits = { enabled: true, strength: { enabled: true, ehpEnabled: true } };
  return cfg;
}

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const name = "RFS5 startBattle fit strength source: off loads no overlay, applied changes the method, "
    + "rejected and an invalid applied catalogue fall back to strength-v2 with one log line and a counter";
  if (!driver.ok) {
    skip(name, `better-sqlite3 unavailable (${driver.detail})`);
    return;
  }
  test(name, () => {
    delete require.cache[require.resolve(OVERLAY_FILE)];
    const env = C.createEnv(driver);
    try {
      const counts = env.telemetry.counts;
      assert.strictEqual(require.cache[require.resolve(OVERLAY_FILE)], undefined, "off: overlay not required");
      assert.strictEqual(env.battle.getStatus().strengthMethod, "strength-v2");
      assert.ok(!env.lines.some((l) => /fit strength/.test(l)), env.lines.join(" | "));

      const applied = restart(env, { config: enabledConfig(env) });
      assert.strictEqual(applied.strengthMethod, "strength-v2+fits-v1");
      const appliedLine = /^battle: fit strength overlay strength-v2\+fits-v1 on \d+ types \(fields dps,alpha,ehp/;
      assert.ok(env.lines.some((l) => appliedLine.test(l)), env.lines.join(" | "));

      const before = env.lines.length;
      const rejected = restart(env, { strengthSourceOf: () => ({ state: "rejected", data: undefined,
        reason: "FIT_STRENGTH_STALE", detail: "other base" }) });
      assert.strictEqual(rejected.strengthMethod, "strength-v2");
      assert.strictEqual(counts["battle.fitStrength.rejected"], 1);
      const fitLines = env.lines.slice(before).filter((l) => /fit strength/.test(l));
      assert.deepStrictEqual(fitLines,
        ["battle: fit strength overlay rejected FIT_STRENGTH_STALE: other base; using strength-v2"]);

      const base = require("../../lib/battle/data/strengthCatalog");
      const key = Object.keys(base.TYPES)[0];
      const broken = { HEADER: { ...base.HEADER, methodVersion: "strength-v2+fits-v1", sourceHash: "x" },
        GROUPS: base.GROUPS, TYPES: { ...base.TYPES, [key]: { ...base.TYPES[key], ehp: 0 } } };
      const fallback = restart(env, { strengthSourceOf: () => ({ state: "applied", data: broken, applied: 1,
        fields: ["dps", "alpha", "ehp"], sourceHash: "x" }) });
      assert.strictEqual(fallback.strengthMethod, "strength-v2");
      assert.strictEqual(counts["battle.fitStrength.rejected"], 2);
      assert.ok(env.lines.some((l) => /^battle: fit strength overlay rejected .+; using strength-v2$/.test(l)
        && !/FIT_STRENGTH_STALE/.test(l)), env.lines.join(" | "));
    } finally {
      env.close();
    }
  });
};
