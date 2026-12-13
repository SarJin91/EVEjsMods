"use strict";

const assert = require("node:assert/strict");

const catalog = require("../lib/roles/catalog");
const rows = require("../lib/adapter/rows");

const VENDOR_LOADOUTS = Object.freeze([Object.freeze({ loadoutID: "vendor_loadout" })]);
const VENDOR_PROFILES = Object.freeze([Object.freeze({ profileID: "vendor_profile" })]);

function fakeCatalogExports() {
  return {
    getCapitalNpcGeneratedRows(tableName) {
      if (tableName === "npcLoadouts") return VENDOR_LOADOUTS;
      if (tableName === "npcProfiles") return VENDOR_PROFILES;
      return [];
    },
  };
}

function allTypeIds(fits) {
  const ids = new Set();
  for (const fit of fits) {
    ids.add(fit.hullTypeId);
    for (const module of fit.modules) ids.add(module.typeId);
    for (const charge of fit.charges) ids.add(charge.typeId);
  }
  return ids;
}

module.exports = ({ test }) => {
  test("wrap appends rows only to npcLoadouts and skips invalid fits", () => {
    const fits = catalog.listFits();
    const known = allTypeIds(fits);
    const missingFit = fits.find((fit) => fit.role === "tackle");
    const mismatchFit = fits.find((fit) => fit.role === "logistics");
    const mismatchType = mismatchFit.modules.find((module) => module.family.startsWith("remote")).typeId;
    known.delete(missingFit.modules[0].typeId);
    const lookup = {
      typeExists: (typeId) => known.has(typeId),
      typeHasEffect: (typeId) => typeId !== mismatchType,
    };
    const outcomes = [];
    const exportsObject = fakeCatalogExports();
    const first = rows.install(exportsObject, {
      build: () => rows.buildLoadoutRows({ fits, loadoutRowOf: catalog.loadoutRowOf, lookup }),
      onOutcome: (outcome, detail) => outcomes.push({ outcome, detail }),
    });
    assert.deepEqual(first, { ok: true, alreadyInstalled: false });

    assert.equal(exportsObject.getCapitalNpcGeneratedRows("npcProfiles"), VENDOR_PROFILES);
    const loadouts = exportsObject.getCapitalNpcGeneratedRows("npcLoadouts");
    assert.equal(loadouts[0], VENDOR_LOADOUTS[0]);
    const ids = loadouts.map((row) => row.loadoutID);
    assert.ok(!ids.includes(catalog.loadoutIdOf(missingFit.fitId)));
    assert.ok(!ids.includes(catalog.loadoutIdOf(mismatchFit.fitId)));
    const invalidIds = fits.filter((fit) => fit.modules.some((module) => !known.has(module.typeId) || module.typeId === mismatchType))
      .map((fit) => fit.fitId);
    assert.equal(loadouts.length, 1 + fits.length - invalidIds.length);
    assert.ok(ids.every((id) => id === "vendor_loadout" || id.startsWith("dangernpc_")));
    assert.equal(exportsObject.getCapitalNpcGeneratedRows("npcLoadouts"), loadouts);

    assert.equal(outcomes.length, 1);
    assert.equal(outcomes[0].outcome, "built");
    assert.deepEqual(outcomes[0].detail.invalid.map((entry) => entry.fitId).sort(), [...invalidIds].sort());

    assert.deepEqual(rows.install(exportsObject, { build: () => ({ ok: true, rows: [] }) }), { ok: true, alreadyInstalled: true });
    assert.deepEqual(rows.install({}, { build: () => null }), { ok: false, reason: "NOT_A_FUNCTION" });
  });
};
