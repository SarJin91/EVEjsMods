"use strict";

const assert = require("node:assert");
const fx = require("./fixtures/fitFixture");
const { normalizeRecord } = require("../../tools/realFits/library");
const { resolveDefaultCharges } = require("../../tools/realFits/charges");
const { validateFit } = require("../../tools/realFits/validate");
const { WEAPON_GROUP_NAMES, resolveWeaponGroups } = require("../../tools/realFits/weaponGroups");

function setup() {
  const sde = fx.sde();
  const defaults = resolveDefaultCharges(sde, fx.DEFAULT_IDS);
  assert.strictEqual(defaults.ok, true, JSON.stringify(defaults));
  const opts = { hullGroups: fx.hullGroups, defaults: defaults.defaults, maxCargoUnits: 200 };
  const run = (raw) => validateFit(normalizeRecord(raw), sde, opts);
  return { sde, run };
}

module.exports = ({ test }) => {
  test("RF1 validateFit: good fit, unknown type, slot over limit, capital hull, default charge, officer to T2", () => {
    const { run } = setup();
    const r = fx.records();

    const good = run(r.good);
    assert.strictEqual(good.ok, true, JSON.stringify(good));
    assert.deepStrictEqual(good.fit.modules, [[fx.DC_T1, 11], [fx.BLASTER, 27], [fx.BLASTER, 28]]);
    assert.deepStrictEqual(good.fit.charges, [[fx.IRON_S, 200]], "largest quantity wins, cap = capacity / volume");
    assert.deepStrictEqual(good.fit.cargo, [[fx.ANTIMATTER_S, 1], [fx.PASTE, 200]], "spare charge and capped cargo");
    assert.strictEqual(good.fit.tier, 1);
    assert.strictEqual(good.fit.prop, 0);
    assert.strictEqual(good.fit.hullGroup, "frigate");
    assert.strictEqual(good.dropped, 1, "drone bay entry dropped");

    assert.strictEqual(run(r.unknownType).reason, "TYPE_UNKNOWN");
    assert.strictEqual(run(r.slotOverLimit).reason, "SLOT_INVALID");
    assert.strictEqual(run(r.capital).reason, "HULL_EXCLUDED");

    const withDefault = run(r.defaultCharge);
    assert.strictEqual(withDefault.ok, true, JSON.stringify(withDefault));
    assert.deepStrictEqual(withDefault.fit.charges, [[fx.SCOURGE_LIGHT, 40]]);

    const officer = run(r.officer);
    assert.strictEqual(officer.ok, true, JSON.stringify(officer));
    assert.deepStrictEqual(officer.fit.modules, [[fx.DC_T2, 11], [fx.BLASTER, 27]]);
    assert.strictEqual(officer.fit.tier, 2);

    const noDefaults = validateFit(normalizeRecord(r.defaultCharge), fx.sde(),
      { hullGroups: fx.hullGroups, defaults: [], maxCargoUnits: 200 });
    assert.strictEqual(noDefaults.reason, "NO_CHARGE");
    const kept = validateFit(normalizeRecord(r.officer), fx.sde(),
      { hullGroups: fx.hullGroups, defaults: [], maxCargoUnits: 200, keepOfficer: true });
    assert.strictEqual(kept.reason, "TIER_EXCLUDED");
  });

  test("RF1b weapons are listed SDE groups: probe launcher is not a weapon, disintegrator is", () => {
    const { run } = setup();
    const w = fx.weaponRecords();

    assert.strictEqual(run(w.probeOnly).reason, "NO_WEAPON");

    const mixed = run(w.blasterAndProbe);
    assert.strictEqual(mixed.ok, true, JSON.stringify(mixed));
    assert.deepStrictEqual(mixed.fit.charges, [[fx.ANTIMATTER_S, 200]]);
    assert.deepStrictEqual(mixed.fit.modules, [[fx.BLASTER, 27], [fx.PROBE_LAUNCHER, 28]]);

    const precursor = run(w.disintegrator);
    assert.strictEqual(precursor.ok, true, JSON.stringify(precursor));
    assert.deepStrictEqual(precursor.fit.charges, [[fx.PLASMA, 100]]);
    assert.deepStrictEqual(precursor.fit.cargo, []);

    const retired = run(w.retiredAmmo);
    assert.strictEqual(retired.ok, true, JSON.stringify(retired));
    assert.strictEqual(retired.dropped, 1, "unpublished cargo charge is dropped, not a fit rejection");
    assert.deepStrictEqual(retired.fit.cargo, []);

    const hauler = run(fx.rawRecord(fx.RIFTER, [[fx.BLASTER, 27, 1], [fx.ANTIMATTER_S, 5, 100], [fx.PASTE, 5, 9],
      [fx.DC_T2, 5, 1], [fx.SKILL_INJECTOR, 5, 1]]));
    assert.deepStrictEqual([hauler.fit.cargo, hauler.dropped], [[[fx.DC_T2, 1], [fx.PASTE, 9]], 1],
      "only supplies of a fight stay in the cargo");

    const groups = new Map([[53, { name: "Energy Weapon" }], [509, { name: "Missile Launcher Light" }]]);
    const missing = resolveWeaponGroups(groups);
    assert.strictEqual(missing.ok, false);
    assert.strictEqual(missing.reason, "SDE_WEAPON_GROUP_MISSING");
    const full = new Map(WEAPON_GROUP_NAMES.map((name, i) => [1000 + i, { name }]));
    full.set(481, { name: "Scan Probe Launcher" });
    const resolved = resolveWeaponGroups(full);
    assert.strictEqual(resolved.ok, true, JSON.stringify(resolved));
    assert.strictEqual(resolved.turret.size + resolved.missile.size, WEAPON_GROUP_NAMES.length);
    assert.strictEqual(resolved.turret.has(481) || resolved.missile.has(481), false);
  });

  test("RF2 propulsion modules are removed and the stronger one sets prop", () => {
    const { run } = setup();
    const result = run(fx.records().propulsion);
    assert.strictEqual(result.ok, true, JSON.stringify(result));
    assert.strictEqual(result.fit.prop, 2);
    assert.deepStrictEqual(result.fit.modules, [[fx.BLASTER, 27]]);
  });

  test("RF3 fitKey is stable across entry order and killmail", () => {
    const { run } = setup();
    const base = fx.records().good;
    const reordered = fx.rawRecord(fx.RIFTER, [...base.fitData].reverse(), 424242);
    const a = run(base);
    const b = run(reordered);
    assert.strictEqual(a.ok && b.ok, true);
    assert.match(a.fit.fitKey, new RegExp(`^${fx.RIFTER}-[0-9a-f]{10}$`));
    assert.strictEqual(a.fit.fitKey, b.fit.fitKey);
    assert.notStrictEqual(a.fit.fitKey, run(fx.records().officer).fit.fitKey);
  });
};
