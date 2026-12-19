"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { seasonFileOf } = require("../../lib/season");
const { approveSmallGalaxy, smallGalaxy } = require("../helpers");
const { runServer } = require("./runServer");

const LONGEST_JUMP_LY = 10;
const EMPIRE_OF_RACE = Object.freeze({ 1: 500001, 2: 500002, 4: 500003, 8: 500004 });

const runGalaxy = () => runServer("galaxyRun.js", (root) => assert.deepEqual(
  approveSmallGalaxy(seasonFileOf(path.join(root, "mods", "createNewEden"))), { ok: true }));

module.exports = ({ test }) => {
  test("EveJS plays on the approved galaxy: gates, security, factions, ranges, wormholes and the start station", () => {
    const { universe, galaxy } = smallGalaxy();
    const run = runGalaxy();
    assert.equal(run.installed, null);
    assert.deepEqual([run.gates, run.systems], [{ wrong: 0, missing: 0 }, 0]);
    assert.ok(run.nearestOutside > 2 * LONGEST_JUMP_LY, `${run.nearestOutside} ly`);
    assert.deepEqual(run.wormholes, { wrong: 0, open: galaxy.systems.length - galaxy.factions.length, others: true });
    const { capitalId } = galaxy.factions.find((faction) => faction.group === "empire");
    const { name } = universe.systems.find((system) => system.id === capitalId);
    assert.deepEqual(run.start, { stationID: 60000001 + (capitalId - 30000000) * 10, solarSystemID: capitalId,
      stationName: `${name} 1`, solarSystemName: name });
    assert.deepEqual([run.outsideSame, run.reloaded, run.sharedRows, run.filesUntouched, run.rowsUntouched],
      [true, 0, true, true, true]);
    assert.equal(run.contractBeforeRead, false);
    assert.deepEqual([run.contract.status.ok, run.contract.status.systems, run.contract.links, run.contract.frozen,
      run.contract.inside, run.contract.outside], [true, 400, galaxy.links.length, true, true, false]);
    assert.deepEqual(run.client, { ok: true, reason: null }, "the login seam matches this EveJS version");
    assert.equal(run.logs.length, 1, run.logs.join("\n"));
    assert.ok(run.logs[0].startsWith(`create new eden: on (seed alpha, 400 systems, ${galaxy.links.length} links, `));
  });

  test("the home station of every school is in the capital of its empire, and of an unknown school in the start system", () => {
    const { galaxy } = smallGalaxy();
    const { homes, unknownHomes, start } = runGalaxy();
    const capitals = new Map(galaxy.factions.map((faction) => [faction.factionId, faction.capitalId]));
    assert.equal(homes.length, 8);
    for (const [race, system] of homes) {
      assert.equal(system, capitals.get(EMPIRE_OF_RACE[race]) || start.solarSystemID, `race ${race}`);
    }
    assert.deepEqual(unknownHomes, Array(4).fill(start.solarSystemID));
  });
};
