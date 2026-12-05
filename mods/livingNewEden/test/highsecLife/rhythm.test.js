"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { SCHEMA, resolveConfig } = require("../../config");
const { settingsOf, gankSettingsOf } = require("../../lib/highsecLife/schema");
const { computeCivilianTarget } = require("../../lib/highsecLife/density");
const { ROLL, planGank } = require("../../lib/highsecLife/gank/plan");
const { createGank } = require("../../lib/highsecLife/gank/service");
const { startHighsecLife } = require("../../lib/highsecLife");
const { rhythmSettingsOf, createRhythm, createUnavailableRhythm, KIND } = require("../../lib/rhythm");
const VC_DATA = require("../../lib/strategy/data/virtualCorps");
const HS = require("./highsecLife.test").harness;

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SEED = 424242;
const HOUR = 3600000;
const DAY0 = Date.UTC(2026, 0, 1);
const at = (h, m = 0) => DAY0 + h * HOUR + m * 60000;
const PEAK_MS = Date.UTC(2026, 10, 10, 17, 0, 0);
const FLAT = Object.freeze(Array.from({ length: 24 }, () => 1000));
const GANK_SYS = 30002768;
const GANK_SYS_2 = 30002769;
const SYS_EU = 30000142;
const SYS_US = 30000144;

const RHYTHM_DEFAULTS = Object.freeze(Object.fromEntries(SCHEMA.filter((r) => r.key.startsWith("rhythm."))
  .map((r) => [r.key.slice("rhythm.".length), r.default])));

function rhythmWith(over, regionOf) {
  const parsed = rhythmSettingsOf({ rhythm: { ...RHYTHM_DEFAULTS, enabled: true, ...over } });
  assert.strictEqual(parsed.ok, true, JSON.stringify(parsed));
  const created = createRhythm({ settings: parsed.settings, worldSeed: SEED, regionOf });
  assert.strictEqual(created.ok, true);
  return created.rhythm;
}

function hubSystem(systemId) {
  return { systemId, secClass: "highsec", stationCount: 3, hubJumps: 0, isHub: true, isPrimeHub: true };
}

function gankSettings(over) {
  const defaults = resolveConfig({ modDir: MOD_DIR, env: {} }).config.highsecLife.gank;
  const r = gankSettingsOf({ highsecLife: { gank: { ...defaults, enabled: true, ...over } } });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

function regionInZone(r, zone) {
  for (let id = 10000001; id < 10000200; id += 1) {
    if (r.zoneOf(KIND.REGION, id) === zone) return id;
  }
  throw new Error(`no region in zone ${zone}`);
}

function startDeps(config, extra) {
  const graph = HS.fakeGraph();
  const vc = {
    ensureOwnerIdentity: () => ({ ok: true, queued: true }),
    getOwnerIdentity: () => ({ ok: true, state: "PENDING" }),
  };
  return { config, worldSeed: SEED,
    getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph }) }), getVirtualCorps: () => vc,
    listStations: (id) => ({ ok: true, stations: id === HS.JITA ? [{ stationId: 60003760, corporationId: 1000035,
      name: null }] : [] }),
    bloodlinesOf: (f) => (VC_DATA.getById(f) ? VC_DATA.getById(f).bloodlineIds : null), ...(extra || {}) };
}

module.exports = ({ test }) => {
  test("rhythm-density: US-zone region outranks EU-zone region at 03 UTC; EU-only mix with zero bias equals the "
    + "flag-off targets every hour", () => {
    const S = settingsOf(HS.baseConfig({ hs: { jitterPermille: 0 } })).settings;
    const probe = rhythmWith({ regionBiasPermille: 1000 }, () => null);
    const regions = new Map([[SYS_EU, regionInZone(probe, "EU")], [SYS_US, regionInZone(probe, "US")]]);
    const r = rhythmWith({ regionBiasPermille: 1000 }, (id) => regions.get(id) || null);
    const hourOf = (systemId, t) => r.activityPermille(systemId, t);
    const night = at(3, 30);
    assert.ok(r.activityPermille(SYS_US, night) > r.activityPermille(SYS_EU, night));
    const us = computeCivilianTarget(hubSystem(SYS_US), night, SEED, S, hourOf).wanted;
    const eu = computeCivilianTarget(hubSystem(SYS_EU), night, SEED, S, hourOf).wanted;
    assert.ok(us > eu, `us ${us} eu ${eu}`);

    const J = settingsOf(HS.baseConfig()).settings;
    const parity = rhythmWith({ zoneWeightsPermille: "EU:1000,US:0,AU:0", regionBiasPermille: 0 },
      (id) => regions.get(id) || null);
    const parityOf = (systemId, t) => parity.activityPermille(systemId, t);
    for (let h = 0; h < 24; h += 1) {
      for (const id of [SYS_EU, SYS_US]) {
        assert.deepStrictEqual(computeCivilianTarget(hubSystem(id), at(h, 30), SEED, J, parityOf),
          computeCivilianTarget(hubSystem(id), at(h, 30), SEED, J), `hour ${h} system ${id}`);
      }
    }
  });

  test("rhythm-gank: activity scales the hit threshold at bucket start, same rolls; service asks once per pass", () => {
    const S = gankSettings({ chancePermille: 600, systemIds: String(GANK_SYS) });
    let full = 0;
    let half = 0;
    for (let b = 1000; b < 1200; b += 1) {
      const base = planGank(GANK_SYS, b, SEED, FLAT, S);
      const asked = [];
      const same = planGank(GANK_SYS, b, SEED, FLAT, S, (s, t) => {
        asked.push([s, t]);
        return 1000;
      });
      assert.deepStrictEqual(same, base);
      assert.deepStrictEqual(asked, [[GANK_SYS, b * S.bucketMs]]);
      const zero = planGank(GANK_SYS, b, SEED, FLAT, S, () => 0);
      assert.deepStrictEqual(zero, { roll: ROLL.QUIET, at: base.at });
      const mid = planGank(GANK_SYS, b, SEED, FLAT, S, () => 500);
      assert.strictEqual(mid.at, base.at);
      if (mid.roll === ROLL.GANK) {
        assert.deepStrictEqual(mid, base);
        half += 1;
      }
      if (base.roll === ROLL.GANK) full += 1;
    }
    assert.ok(half > 0 && half < full, `half ${half} full ${full}`);

    let getterCalls = 0;
    const asked = [];
    const G2 = gankSettings({ chancePermille: 1000, systemIds: `${GANK_SYS},${GANK_SYS_2}` });
    const made = createGank({ settings: G2, worldSeed: SEED, hourCurvePermille: FLAT,
      describeSystem: () => ({ secClass: "highsec" }), empireFactionOf: () => ({ ok: true, factionId: 500001 }),
      getWrecks: () => ({ placeGankField: () => ({ ok: true, duplicate: false, fieldId: "f" }) }),
      onRumour: () => true, nowMs: () => 0,
      getHourOf: () => {
        getterCalls += 1;
        return (s, t) => {
          asked.push([s, t]);
          return 0;
        };
      } });
    assert.ok(made.ok, JSON.stringify(made));
    const bucket = 5000;
    made.gank.runPass(bucket * G2.bucketMs + 1);
    assert.strictEqual(getterCalls, 1);
    assert.deepStrictEqual(asked, [[GANK_SYS, bucket * G2.bucketMs], [GANK_SYS_2, bucket * G2.bucketMs]]);
    assert.strictEqual(made.gank.getStatus().counters.quiet, 2);
    made.gank.stop();
  });

  test("rhythm-off: flag off, unavailable facade or failing facade keep civilian targets and gank plans bit for bit",
    async () => {
      const ids = [HS.JITA, HS.PERIMETER, HS.SYS_C];
      let getterCalls = 0;
      const asked = [];
      const counting = (facade) => () => {
        getterCalls += 1;
        return facade;
      };
      const zeroFacade = { available: true, activityPermille: (s) => {
        asked.push(s);
        return 0;
      } };
      async function targets(hs, extra) {
        const started = startHighsecLife(startDeps(HS.baseConfig({ hs }), extra));
        assert.strictEqual(started.ok, true, JSON.stringify(started));
        await started.highsecLife.whenReady();
        const t = started.highsecLife.civilianTargets(ids, PEAK_MS);
        started.highsecLife.stop();
        assert.strictEqual(t.ok, true);
        return { bucket: t.bucket, targets: [...t.targets.entries()] };
      }
      const plain = await targets({}, {});
      assert.ok(plain.targets.length > 0);
      assert.deepStrictEqual(await targets({ rhythmEnabled: false }, { getRhythm: counting(zeroFacade) }), plain);
      assert.strictEqual(getterCalls, 0);
      assert.deepStrictEqual(await targets({ rhythmEnabled: true },
        { getRhythm: counting(createUnavailableRhythm("RHYTHM_DISABLED")) }), plain);
      assert.deepStrictEqual(await targets({ rhythmEnabled: true }, { getRhythm: counting({ available: true,
        activityPermille: () => {
          throw new Error("boom");
        } }) }), plain);
      assert.deepStrictEqual(await targets({ rhythmEnabled: true }, { getRhythm: () => null }), plain);
      assert.deepStrictEqual(asked, []);
      getterCalls = 0;
      const quiet = await targets({ rhythmEnabled: true }, { getRhythm: counting(zeroFacade) });
      assert.deepStrictEqual(quiet, { bucket: plain.bucket, targets: [] });
      assert.strictEqual(getterCalls, 1);
      assert.deepStrictEqual(asked, ids);

      let thrown = 0;
      const failing = startHighsecLife(startDeps(HS.baseConfig({ hs: { rhythmEnabled: true } }), {
        getRhythm: () => ({ available: true, activityPermille: () => {
          thrown += 1;
          throw new Error("boom");
        } }) }));
      await failing.highsecLife.whenReady();
      assert.strictEqual(failing.highsecLife.getStatus().rhythmFallback, 0);
      failing.highsecLife.civilianTargets(ids, PEAK_MS);
      failing.highsecLife.civilianTargets(ids, PEAK_MS);
      assert.ok(thrown > 0);
      assert.strictEqual(failing.highsecLife.getStatus().rhythmFallback, thrown);
      failing.highsecLife.stop();
      const offStarted = startHighsecLife(startDeps(HS.baseConfig({ hs: {} }), { getRhythm: counting(zeroFacade) }));
      await offStarted.highsecLife.whenReady();
      assert.ok(!("rhythmFallback" in offStarted.highsecLife.getStatus()));
      offStarted.highsecLife.stop();

      const S = gankSettings({ chancePermille: 600, systemIds: String(GANK_SYS) });
      for (let b = 0; b < 50; b += 1) {
        const base = planGank(GANK_SYS, b, SEED, FLAT, S);
        assert.deepStrictEqual(planGank(GANK_SYS, b, SEED, FLAT, S, undefined), base);
        assert.deepStrictEqual(planGank(GANK_SYS, b, SEED, FLAT, S, () => null), base);
      }
    });
};
