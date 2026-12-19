"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { generateGalaxy } = require("../../lib/generator");
const { factionStationBands, ownsStation, securityClass } = require("../../lib/generator/skins");
const { validateGalaxy } = require("../../lib/generator/validate");
const { loadSeason } = require("../../lib/galaxyControl");
const { sealSeason } = require("../../lib/season");
const { parseUniverse, readUniverse } = require("../../lib/universe");
const { APPROVED_AT, removeDir, tempDir } = require("../helpers");

const SEED = "HYIVTF";
const BLOOD_RAIDERS = 500012;
const ROGUE_DRONES = 500025;

const clone = (value) => JSON.parse(JSON.stringify(value));
const withoutOwners = (universe) => ({ ...universe,
  systems: universe.systems.map((system) => ({ ...system, stationFactions: null })) });

module.exports = ({ test }) => {
  const { universe } = readUniverse();
  let made = null;
  const galaxy = () => {
    if (made === null) {
      const result = generateGalaxy({ seed: SEED, universe });
      assert.equal(result.ok, true, result.detail);
      made = result.galaxy;
    }
    return made;
  };
  const codesOf = (shown, real, options) => validateGalaxy(shown, real, options).problems.map(({ code }) => code);

  test("universe: version 1 reads without owners of stations, version 2 with them", () => {
    const row = [30000001, "A", 0, 0, 0, 0.9, 500001, 0, 2, [50000001]];
    const doc = (version, systems) => ({ version, sdeBuild: 1, regions: ["R"], factions: [],
      pochven: { systems: [], links: [] }, systems });
    const old = parseUniverse(doc(1, [row]));
    assert.equal(old.ok, true);
    assert.equal(old.universe.systems[0].stationFactions, null);
    const now = parseUniverse(doc(2, [[...row, [500001, 500020]]]));
    assert.deepEqual(now.universe.systems[0].stationFactions, [500001, 500020]);
    assert.deepEqual(parseUniverse(doc(2, [row])), { ok: false, reason: "INVALID" });
    assert.deepEqual(parseUniverse(doc(3, [[...row, []]])), { ok: false, reason: "INVALID" });
    assert.ok(universe.systems.every((system) => Array.isArray(system.stationFactions)));
    assert.ok(universe.systems.find((system) => system.id === 30004709).stationFactions.includes(BLOOD_RAIDERS));
  });

  test("generator: every faction with stations in the class of its capital owns a station there", () => {
    const real = new Map(universe.systems.map((system) => [system.id, system]));
    const capitalOf = new Map(galaxy().factions.map(({ factionId, capitalId }) => [factionId, real.get(capitalId)]));
    assert.equal(capitalOf.size, 10);
    for (const [factionId, capital] of capitalOf) {
      const bands = factionStationBands(universe, factionId);
      if (factionId === ROGUE_DRONES) {
        assert.equal(bands.size, 0);
        continue;
      }
      assert.ok(bands.has(securityClass(capital.security)), `${factionId} owns stations in the class of its capital`);
      assert.ok(ownsStation(capital, factionId), `${factionId} capital ${capital.id}`);
    }
    assert.ok(ownsStation(capitalOf.get(BLOOD_RAIDERS), BLOOD_RAIDERS));
    assert.deepEqual(validateGalaxy(galaxy(), universe), { ok: true, problems: [] });
  });

  test("validator: a capital without a station of its own faction is refused only when the data knows the owners", () => {
    const shown = galaxy();
    const target = shown.factions.find(({ factionId, capitalId }) => factionId !== ROGUE_DRONES
      && universe.systems.some((system) => system.id !== capitalId && ownsStation(system, factionId)
        && securityClass(system.security) === securityClass(universe.systems.find(({ id }) => id === capitalId).security)));
    const changed = clone(universe);
    const capital = changed.systems.find((system) => system.id === target.capitalId);
    capital.stationFactions = capital.stationFactions.filter((id) => id !== target.factionId);
    assert.deepEqual(codesOf(shown, changed), ["CAPITAL_WITHOUT_OWN_STATION"]);
    assert.deepEqual(validateGalaxy(shown, changed).problems[0].systems, [target.capitalId]);
    assert.deepEqual(codesOf(shown, withoutOwners(changed)), []);
    assert.deepEqual(codesOf(shown, changed, { ownCapitalStations: false }), []);
  });

  test("season: a galaxy approved before the own-station rule still loads on the server", () => {
    const before = generateGalaxy({ seed: SEED, universe: withoutOwners(universe) });
    assert.equal(before.ok, true, before.detail);
    const old = { ...before.galaxy, generatorVersion: 1 };
    const oldCapital = old.factions.find(({ factionId }) => factionId === BLOOD_RAIDERS).capitalId;
    assert.ok(validateGalaxy(old, universe).problems.some(({ code, systems }) => code === "CAPITAL_WITHOUT_OWN_STATION"
      && systems.includes(oldCapital)), `old capital ${oldCapital}`);
    const root = tempDir("old-season");
    try {
      const file = path.join(root, "galaxy.json");
      fs.writeFileSync(file, sealSeason(old, APPROVED_AT));
      const read = loadSeason(file);
      assert.equal(read.ok, true, read.reason);
      assert.equal(read.season.generatorVersion, 1);
    } finally {
      removeDir(root);
    }
  });
};
