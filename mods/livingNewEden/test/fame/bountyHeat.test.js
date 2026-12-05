"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { planFameBounty } = require("../../lib/fame/bounty");
const FS = require("../../lib/fame/schema");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = 1760000000000;
const MIN = 60000;
const SYS = 4;

const resolve = (env) => config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(), ...env },
  settings: {}, envFile: {} });

module.exports = ({ test }) => {
  test("BH1 planFameBounty heat gate: empty = no check, WARY below HOSTILE = COLD, HOSTILE/VENDETTA post, null = COLD",
    () => {
      const p = { bountyEnabled: true, bountyDelayAfterTierMs: 10 * MIN, bountyCooldownMs: 86400000, enemyMax: -2,
        bountyLevelBase: 2, bountyLevelStep: 1.5, bountyMaxLevel: 5, bountyMinHeatTier: "" };
      const pair = { tier: "PUBLIC_ENEMY", standing: -2, enemySince: T0 };
      const now = T0 + 10 * MIN;
      const facts = { now, located: { systemId: SYS, state: "space" }, secClass: "nullsec" };
      const posted = { post: true, period: Math.floor(now / 86400000), level: 2, systemId: SYS };
      assert.deepStrictEqual(planFameBounty(pair, facts, p), posted);
      const { bountyMinHeatTier: _omit, ...legacy } = p;
      assert.deepStrictEqual(planFameBounty(pair, facts, legacy), posted, "settings without the key");
      assert.deepStrictEqual(planFameBounty(pair, { ...facts, heatTier: null }, p), posted, "empty tier: no read");
      const hot = { ...p, bountyMinHeatTier: "HOSTILE" };
      const rows = [["NONE", "COLD"], ["WARY", "COLD"], [null, "COLD"], [undefined, "COLD"], ["HOSTILE", null],
        ["VENDETTA", null]];
      for (const [heatTier, wait] of rows) {
        const got = planFameBounty(pair, { ...facts, heatTier }, hot);
        assert.deepStrictEqual(got, wait ? { post: false, wait } : posted, String(heatTier));
      }
      assert.deepStrictEqual(planFameBounty(pair, { ...facts, now: now - 1, heatTier: "WARY" }, hot),
        { post: false, wait: "DELAY" }, "DELAY before COLD");
      assert.deepStrictEqual(planFameBounty(pair, { ...facts, located: null, heatTier: "WARY" }, hot),
        { post: false, wait: "COLD" }, "COLD before NOT_LOCATED");
      assert.ok(FS.FAME_COUNTER_NAMES.includes("bountyWaitCold"));
    });

  test("BH2 config: defaults off, tier and caps validated, W380 without corpMemory", () => {
    const base = resolve({});
    assert.strictEqual(base.ok, true, JSON.stringify(base.errors));
    const F = base.config.fame;
    assert.deepStrictEqual([F.bountyMinHeatTier, F.bountyHullCapEnabled, F.bountyHullCaps], ["", false,
      "frigate:2:destroyer,destroyer:2:cruiser,cruiser:3:battlecruiser,battlecruiser:4:battleship"]);
    assert.strictEqual(FS.fameSettingsOf(base.config).ok, true);
    assert.strictEqual(FS.fameSettingsOf({ fame: { ...F, bountyMinHeatTier: "HOT" } }).detail, "bountyMinHeatTier");
    const bad = resolve({ EVEJS_LNE_FAME_BOUNTY_MIN_HEAT_TIER: "HOT", EVEJS_LNE_FAME_BOUNTY_HULL_CAPS: "frigate:2:titan" });
    const touched = [...(bad.errors || []), ...(bad.warnings || [])].join("\n");
    assert.ok(touched.includes("EVEJS_LNE_FAME_BOUNTY_MIN_HEAT_TIER=\"HOT\"")
      && touched.includes("EVEJS_LNE_FAME_BOUNTY_HULL_CAPS=\"frigate:2:titan\""), touched);
    assert.deepStrictEqual([bad.config.fame.bountyMinHeatTier, bad.config.fame.bountyHullCaps.startsWith("frigate:2:d")],
      ["", true], "invalid values fall back to the defaults");
    const on = { EVEJS_LNE_FAME_ENABLED: "1", EVEJS_LNE_FAME_BOUNTY_ENABLED: "1",
      EVEJS_LNE_FAME_BOUNTY_MIN_HEAT_TIER: "HOSTILE" };
    const w380 = (r) => r.warnings.some((x) => x.startsWith("fame.bountyMinHeatTier=HOSTILE without corpMemory.enabled"));
    assert.strictEqual(w380(resolve(on)), true);
    assert.strictEqual(w380(resolve({ ...on, EVEJS_LNE_CORP_MEMORY_ENABLED: "1" })), false);
  });
};
