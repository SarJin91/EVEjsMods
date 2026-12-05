"use strict";

const assert = require("node:assert");

const { decideWave, bandOf, countFor } = require("../../lib/siteReinforcements/policy");
const S = require("../../lib/siteReinforcements/schema");

const T0 = 1760000000000;
const KILL = Object.freeze({ characterId: 91000001, factionId: 500010, systemId: 30002510, instanceId: 7001,
  atMs: T0 });
const SITE = Object.freeze({ ok: true, combatAnomaly: true, excluded: false, factionId: 500010 });

function params(over = {}) {
  const r = S.settingsOf({ enabled: true, ...over });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

function facts(over = {}) {
  return { site: SITE, secClass: "lowsec", standing: -6, killsInSite: 3, wavesInSite: 0, lastWaveAt: null, ...over };
}

module.exports = ({ test }) => {
  test("SRP1 policy: bands, highsec cap, reasons in the closed order, purity, settings validation", () => {
    const p = params();
    assert.deepStrictEqual([-0.5, -1, -1.5, -3.5, -6].map((s) => bandOf(s, p)), [0, 1, 1, 2, 3]);
    const at = (standing, over = {}) => decideWave(KILL, facts({ standing, ...over }), p, 0, 7);
    const b1 = at(-1.5);
    const b2 = at(-3.5);
    const b3 = at(-6);
    assert.deepStrictEqual([b1.band, b2.band, b3.band], [1, 2, 3]);
    assert.deepStrictEqual([b1.specialKind, b2.specialKind, b3.specialKind], [null, null, "commander"]);
    assert.deepStrictEqual([b1.count, b2.count, b3.count], [countFor(1, p, 7), countFor(2, p, 7), countFor(3, p, 7)]);
    assert.ok(b3.count >= 4 && b3.count <= 6);
    const day = Math.floor(T0 / S.DAY_MS);
    assert.deepStrictEqual([b3.spawn, b3.waveIndex, b3.day, b3.key],
      [true, 0, day, `srf:${day}:30002510:7001:91000001:0`]);
    assert.deepStrictEqual(at(-0.5), { spawn: false, reason: "STANDING_OK" });
    const hs = at(-6, { secClass: "highsec" });
    assert.deepStrictEqual([hs.band, hs.specialKind], [1, null]);
    assert.strictEqual(decideWave(KILL, facts({ secClass: "highsec" }), params({ highsecMaxBand: 0 }), 0).reason,
      "SEC_CLASS");
    assert.strictEqual(at(-6, { killsInSite: 2 }).reason, "TOO_FEW_KILLS");
    assert.strictEqual(at(-6, { site: { ...SITE, factionId: 500011 } }).reason, "FACTION_MISMATCH");
    assert.strictEqual(at(-6, { site: { ...SITE, factionId: null } }).spawn, true);

    const steps = [
      [{ ...KILL, instanceId: null }, facts(), "NOT_SITE_KILL"],
      [KILL, facts({ site: { ok: false } }), "NOT_COMBAT_ANOMALY"],
      [KILL, facts({ site: { ...SITE, combatAnomaly: false, excluded: true } }), "NOT_COMBAT_ANOMALY"],
      [KILL, facts({ site: { ...SITE, excluded: true }, secClass: null }), "EXCLUDED_SITE"],
      [{ ...KILL, factionId: 500001 }, facts({ secClass: null }), "FACTION_OFF"],
      [KILL, facts({ site: { ...SITE, factionId: 500011 }, secClass: null }), "FACTION_MISMATCH"],
      [KILL, facts({ secClass: null, standing: null }), "SEC_CLASS"],
      [KILL, facts({ secClass: "wormhole", standing: null }), "SEC_CLASS"],
      [KILL, facts({ standing: null, killsInSite: 0 }), "STANDING_UNKNOWN"],
      [KILL, facts({ standing: 2, killsInSite: 0 }), "STANDING_OK"],
      [KILL, facts({ killsInSite: 1, wavesInSite: 9 }), "TOO_FEW_KILLS"],
      [KILL, facts({ wavesInSite: 2, lastWaveAt: T0 }), "SITE_WAVES_MAX"],
      [KILL, facts({ wavesInSite: 1, lastWaveAt: T0 - 1000 }), "WAVE_GAP"],
    ];
    for (const [k, f, reason] of steps) assert.deepStrictEqual(decideWave(k, f, p, 0), { spawn: false, reason });
    assert.strictEqual(decideWave(KILL, facts(), p, 900).reason, "CHANCE_MISS");
    assert.strictEqual(decideWave(KILL, facts(), p, 899).spawn, true);
    assert.strictEqual(decideWave(KILL, facts({ wavesInSite: 1, lastWaveAt: T0 - 120000 }), p, 0).waveIndex, 1);
    for (const reason of S.DECISION_REASONS) assert.ok(S.COUNTER_NAMES.includes(S.camelOf(reason)), reason);

    const f = facts();
    const frozen = JSON.stringify(f);
    assert.deepStrictEqual(decideWave(KILL, f, p, 123, 55), decideWave(KILL, f, p, 123, 55));
    assert.strictEqual(JSON.stringify(f), frozen);
    const src = require("node:fs").readFileSync(require.resolve("../../lib/siteReinforcements/policy"), "utf8");
    assert.ok(!/Date\.now|Math\.rand|require\("node:/.test(src), "pure policy");

    assert.deepStrictEqual(S.settingsOf({ band2MaxStanding: -0.5 }),
      { ok: false, reason: "SITE_REINF_START_FAILED", detail: "settings.bandOrder" });
    assert.strictEqual(S.settingsOf({ band1MinCount: 4, band1MaxCount: 3 }).detail, "settings.band1Count");
    assert.strictEqual(S.settingsOf({ secClasses: "lowsec,wormhole" }).detail, "settings.secClasses");
    assert.strictEqual(S.settingsOf({ maxPerDay: 0 }).detail, "settings.maxPerDay");
    assert.deepStrictEqual(S.settingsOf({}).settings.factionIds, [500010, 500011, 500012, 500019, 500020]);
    assert.strictEqual(S.RETENTION_CLASS.pattern.test(b3.key), true);
    assert.strictEqual(S.RETENTION_CLASS.guard(b3.key), b3.key);
  });
};
