"use strict";

const assert = require("node:assert/strict");
const { FIELDS, NO_TIMER, secTenthsOf, statusOf, buildStationsView } = require("../../lib/window/stationView");
const { cfg } = require("../helpers");

const NOW = 1800000000000;
const HOUR = 3600000;
const STRUCTURE_STATE = Object.freeze({ UNANCHORED: 1, ANCHORING: 2, ONLINING_VULNERABLE: 102, SHIELD_VULNERABLE: 110,
  ARMOR_REINFORCE: 111, ARMOR_VULNERABLE: 112, HULL_REINFORCE: 113, HULL_VULNERABLE: 114, ANCHOR_VULNERABLE: 115,
  DEPLOY_VULNERABLE: 116 });
const STRUCTURE_UPKEEP_STATE = Object.freeze({ FULL_POWER: 1, LOW_POWER: 2, ABANDONED: 3 });
const CONSTANTS = Object.freeze({ STRUCTURE_STATE, STRUCTURE_UPKEEP_STATE });
const SYSTEMS = Object.freeze({
  30000142: { name: "Jita", regionID: 10000002, regionName: "The Forge", security: 0.9459 },
  30002187: { name: "Amarr", regionID: 10000043, regionName: "", security: 0.4 },
});

function station(id, typeID, owner, extra = {}) {
  return { structureID: id, typeID, itemName: `Base ${id}`, solarSystemID: 30000142, state: STRUCTURE_STATE.SHIELD_VULNERABLE,
    upkeepState: STRUCTURE_UPKEEP_STATE.FULL_POWER, timerPausedAt: 0, devFlags: { outlandsDeployerID: owner }, ...extra };
}

function view(structures, settings = {}, characterID = 9001) {
  return buildStationsView({ characterID, nowMs: NOW, structures, settings: cfg(settings), constants: CONSTANTS,
    systemOf: (id) => SYSTEMS[id] || null, usageOf: (id) => ({ ships: id % 10, volume: 12400000.6 }) });
}

function records(result) {
  return result.rows.map((row) => Object.fromEntries(result.fields.map((field, index) => [field, row[index]])));
}

module.exports = ({ test }) => {
  test("stations window view lists only own stations in order", () => {
    const result = view([
      station(1000000003, 341704, 9001, { destroyedAt: NOW - HOUR, itemName: "Alpha" }),
      station(1000000002, 341702, 9001, { solarSystemID: 30002187 }),
      station(1000000001, 341700, 9001, { state: STRUCTURE_STATE.ANCHORING, stateEndsAt: NOW + 90500 }),
      station(1000000004, 341700, 9002),
      station(1000000005, 35832, 9001),
    ]);
    assert.equal(result.ok, true);
    assert.deepEqual(result.fields, FIELDS);
    const rows = records(result);
    assert.deepEqual(rows.map((row) => row.structureId), [1000000002, 1000000001, 1000000003]);
    assert.deepEqual(rows.map((row) => row.status), ["ONLINE", "ANCHORING", "DESTROYED"]);
    assert.deepEqual(rows.map((row) => row.renderTypeId), [35833, 35832, 35834]);
    assert.equal(rows[1].endsIn, 91);
    assert.equal(rows[0].endsIn, NO_TIMER);
    assert.equal(rows[1].secTenths, 9);
    assert.equal(rows[0].secTenths, 4);
    assert.equal(rows[0].regionName, "");
    assert.equal(rows[1].regionName, "The Forge");
    assert.ok(result.rows.flat().every((value) => typeof value !== "number" || Number.isInteger(value)),
      "numbers on the wire are integers");
    assert.deepEqual([rows[2].ships, rows[2].volume], [-1, -1]);
    assert.deepEqual([rows[0].ships, rows[0].shipLimit, rows[0].volume], [2, 10, 12400001]);
    assert.deepEqual(result.limits, { mini: { count: 1, limit: 2 }, standard: { count: 1, limit: 1 },
      huge: { count: 0, limit: 1 } });
    assert.equal(result.pollSeconds, 10);
  });

  test("stations window status follows the state table", () => {
    const cases = [
      [{ destroyedAt: NOW - 1, unanchoring: NOW + 5000 }, "DESTROYED", NO_TIMER, false],
      [{ unanchoring: NOW + 5000 }, "UNANCHORING", 5, false],
      [{ state: STRUCTURE_STATE.ARMOR_REINFORCE, stateEndsAt: NOW + 2 * HOUR }, "REINFORCED", 7200, false],
      [{ state: STRUCTURE_STATE.HULL_VULNERABLE, stateEndsAt: NOW + 1000 }, "VULNERABLE", 1, false],
      [{ state: STRUCTURE_STATE.ONLINING_VULNERABLE, stateEndsAt: NOW + 60000, timerPausedAt: NOW - 30000 },
        "ONLINING", 90, true],
      [{ upkeepState: STRUCTURE_UPKEEP_STATE.LOW_POWER }, "LOW_POWER", NO_TIMER, false],
      [{ upkeepState: STRUCTURE_UPKEEP_STATE.ABANDONED, timerPausedAt: NOW }, "ABANDONED", NO_TIMER, false],
      [{ state: STRUCTURE_STATE.UNANCHORED }, "UNKNOWN", NO_TIMER, false],
      [{ state: STRUCTURE_STATE.SHIELD_VULNERABLE }, "ONLINE", NO_TIMER, false],
    ];
    for (const [extra, status, endsInSec, paused] of cases) {
      assert.deepEqual(statusOf(station(1, 341700, 1, extra), NOW, CONSTANTS), { status, endsInSec, paused },
        JSON.stringify(extra));
    }
  });

  test("stations window drops old wrecks and limits when off", () => {
    const structures = [station(1000000007, 341700, 9001, { destroyedAt: NOW - 169 * HOUR }),
      station(1000000008, 341702, 9001)];
    const rows = records(view(structures, { hangarLimitsEnabled: false }));
    assert.deepEqual(rows.map((row) => row.structureId), [1000000008]);
    assert.deepEqual([rows[0].shipLimit, rows[0].volumeLimit], [-1, -1]);
    assert.deepEqual(view([], {}, 0), { ok: false, reason: "NO_CHARACTER" });
  });

  test("stations window security rounds like the game and marks unknown systems", () => {
    assert.deepEqual([0.0001, 0.049, 0.05, 0.0, -0.04, -0.05, 0.449, 0.45, 0.9459, -0.99].map(secTenthsOf),
      [1, 1, 1, 0, 0, 0, 4, 5, 9, -10]);
    assert.deepEqual([NaN, undefined, null, "0.5"].map(secTenthsOf), [null, null, null, null]);
    assert.ok(Object.is(secTenthsOf(-0.04), 0), "no negative zero");
    const rows = records(view([station(1000000009, 341700, 9001, { solarSystemID: 30099999 })]));
    assert.equal(rows[0].secTenths, null);
    assert.equal(rows[0].systemName, "");
  });
};
