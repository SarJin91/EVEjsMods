"use strict";

const assert = require("node:assert");

const { SCHEMA } = require("../../config");
const { parseHourCurve } = require("../../lib/highsecLife/schema");
const { hourPermilleAt } = require("../../lib/highsecLife/density");
const { rhythmSettingsOf, createRhythm, startRhythm, createUnavailableRhythm, KIND } = require("../../lib/rhythm");
const { zoneCurvePermille, mixPermille } = require("../../lib/rhythm/curve");

const SEED = 424242;
const HOUR = 3600000;
const DAY0 = Date.UTC(2026, 0, 1);
const at = (h, m = 0) => DAY0 + h * HOUR + m * 60000;
const CALDARI = 500001;
const REGION = 10000002;
const SYSTEM = 30000142;

const RHYTHM_DEFAULTS = Object.freeze(Object.fromEntries(SCHEMA.filter((r) => r.key.startsWith("rhythm."))
  .map((r) => [r.key.slice("rhythm.".length), r.default])));
const ON = Object.freeze({ rhythm: { ...RHYTHM_DEFAULTS, enabled: true } });

function settings(rhythm = {}) {
  const parsed = rhythmSettingsOf({ rhythm: { ...RHYTHM_DEFAULTS, enabled: true, ...rhythm } });
  assert.strictEqual(parsed.ok, true, JSON.stringify(parsed));
  return parsed.settings;
}

function rhythmOf(s, regionOf = () => REGION, worldSeed = SEED) {
  const created = createRhythm({ settings: s, worldSeed, regionOf });
  assert.strictEqual(created.ok, true);
  return created.rhythm;
}

module.exports = ({ test }) => {
  test("rhythm parity: EU curve and single-zone activity equal the highsecLife default hour curve", () => {
    const highsecText = SCHEMA.find((r) => r.key === "highsecLife.hourCurvePermille").default;
    const highsec = parseHourCurve(highsecText);
    const s = settings({ zoneWeightsPermille: "EU:1000,US:0,AU:0", regionBiasPermille: 0 });
    const r = rhythmOf(s);
    for (let h = 0; h < 24; h += 1) {
      assert.strictEqual(r.zonePermille("EU", at(h, 30)), hourPermilleAt(highsec, at(h, 30)), `EU hour ${h}`);
      assert.strictEqual(r.activityPermille(SYSTEM, at(h, 30)), hourPermilleAt(highsec, at(h, 30)), `activity hour ${h}`);
    }
  });

  test("rhythm shifts and weighted mix", () => {
    const s = settings();
    const r = rhythmOf(s);
    assert.strictEqual(r.zonePermille("US", at(2)), s.base[19]);
    assert.strictEqual(r.zonePermille("AU", at(9)), s.base[18]);
    const t = at(5);
    const expected = Math.round((500 * s.base[5] + 350 * s.base[22] + 150 * s.base[14]) / 1000);
    assert.strictEqual(mixPermille(s.base, s.shifts, s.weights, t), expected);
    assert.strictEqual(r.entityPermille("BOGUS", 1, t), expected);
    const regionZone = r.zoneOf(KIND.REGION, REGION);
    const regional = zoneCurvePermille(s.base, s.shifts, regionZone, t);
    assert.strictEqual(r.activityPermille(SYSTEM, t), Math.round((expected * 600 + regional * 400) / 1000));
  });

  test("rhythm zones: deterministic after re-create, faction override, capsuleer zone, memo clear", () => {
    const s = settings({ factionZones: `${CALDARI}:AU`, capsuleerZone: "US" });
    const first = rhythmOf(s);
    const ids = Array.from({ length: 40 }, (_, i) => 98000001 + i);
    const zones = ids.map((id) => first.zoneOf(KIND.CORP, id));
    const second = rhythmOf(s);
    assert.deepStrictEqual(ids.map((id) => second.zoneOf(KIND.CORP, id)), zones);
    assert.ok(new Set(zones).size > 1, "hash spreads corps over zones");
    assert.strictEqual(first.zoneOf(KIND.FACTION, CALDARI), "AU");
    assert.strictEqual(first.zoneOf(KIND.CAPSULEER, 90000001), "US");
    assert.strictEqual(first.zoneOf(KIND.CORP, -1), null);
    const small = rhythmOf({ ...s, memoMax: 3 });
    assert.deepStrictEqual(ids.map((id) => small.zoneOf(KIND.CORP, id)), zones);
    const status = small.status();
    assert.ok(status.memoClears > 0 && status.memoSize <= 3, JSON.stringify(status));
  });

  test("rhythm alignToPrime: in prime, next prime hour, window beyond limit", () => {
    const r = rhythmOf(settings({ factionZones: `${CALDARI}:EU` }));
    assert.strictEqual(r.isPrime(KIND.FACTION, CALDARI, at(15, 20)), true);
    assert.strictEqual(r.alignToPrime(KIND.FACTION, CALDARI, at(15, 20), HOUR), at(15, 20));
    assert.strictEqual(r.alignToPrime(KIND.FACTION, CALDARI, at(10, 30), 4 * HOUR), at(14));
    assert.strictEqual(r.alignToPrime(KIND.FACTION, CALDARI, at(10, 30), HOUR), at(10, 30));
  });

  test("rhythm unavailable facade, unknown system and invalid weights", () => {
    const off = startRhythm({ config: {}, getGraph: () => null, worldSeed: SEED });
    assert.deepStrictEqual(off, { ok: false, reason: "RHYTHM_DISABLED" });
    const u = createUnavailableRhythm(off.reason);
    assert.strictEqual(u.available, false);
    assert.strictEqual(u.activityPermille(SYSTEM, at(3)), 1000);
    assert.strictEqual(u.entityPermille(KIND.CORP, 1, at(3)), 1000);
    assert.strictEqual(u.isPrime(KIND.CORP, 1, at(3)), true);
    assert.strictEqual(u.alignToPrime(KIND.CORP, 1, at(3), HOUR), at(3));
    assert.strictEqual(u.zoneOf(KIND.CORP, 1), null);
    assert.deepStrictEqual(u.status(), { ok: false, reason: "RHYTHM_DISABLED" });
    const noGraph = startRhythm({ config: ON, getGraph: () => null, worldSeed: SEED });
    assert.strictEqual(noGraph.ok, true);
    const s = settings();
    assert.strictEqual(noGraph.rhythm.activityPermille(SYSTEM, at(5)), mixPermille(s.base, s.shifts, s.weights, at(5)));
    assert.strictEqual(noGraph.rhythm.status().unknownSystem, 1);
    const graph = { getSystem: (id) => (id === SYSTEM ? { regionId: REGION } : null) };
    const live = startRhythm({ config: ON, worldSeed: SEED,
      getGraph: () => ({ getGraph: () => ({ ok: true, graph }) }) });
    assert.strictEqual(live.rhythm.activityPermille(SYSTEM, at(5)), rhythmOf(s).activityPermille(SYSTEM, at(5)));
    assert.strictEqual(live.rhythm.status().unknownSystem, 0);
    assert.deepStrictEqual(rhythmSettingsOf({ rhythm: { ...RHYTHM_DEFAULTS, zoneWeightsPermille: "EU:0,US:0,AU:0" } }),
      { ok: false, reason: "INVALID_SETTINGS", detail: "zoneWeightsPermille" });
    assert.strictEqual(startRhythm({ config: ON, worldSeed: undefined }).reason, "NO_SEED");
  });
};
