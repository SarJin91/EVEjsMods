"use strict";

const assert = require("node:assert");

const { createPilotStore } = require("../../lib/population/store");
const { dockedGuestsOf } = require("../../lib/population/service");
const { STATE } = require("../../lib/population/schema");

const SYS = 30000145;
const STATIONS = Object.freeze([60003760, 60003757, 60003466]);
const DOCKED = Object.freeze([1, 2, 3, 4, 5, 6, 7]);
const ACTIVE = 8;

function row(pilotId, state) {
  return { pilotId, systemId: SYS, prevId: 0, destId: 0, homeId: SYS, shipTypeId: 0, archetype: 1, intent: 1, state,
    seq: 0, sinceAt: 0, dueAt: 0, flags: 0 };
}

module.exports = ({ test }) => {
  test("docked-guests: 3 stations, 7 docked pilots -> each in exactly one station, 7 in all, stable; "
    + "an ACTIVE pilot and an owned pilot are no guests; limit caps one station", () => {
    const pilots = createPilotStore(16);
    for (const id of DOCKED) pilots.put(row(id, STATE.DOCKED));
    pilots.put(row(ACTIVE, STATE.ACTIVE));
    const sorted = [...STATIONS].sort((a, b) => a - b);
    const localIds = [...DOCKED, ACTIVE];
    const at = (stationId, extra = {}) => dockedGuestsOf({ pilots, systemId: SYS, localIds, stations: sorted,
      stationId, limit: 50, ...extra });

    const lists = sorted.map((s) => at(s));
    const all = lists.flat();
    assert.strictEqual(all.length, DOCKED.length);
    assert.deepStrictEqual([...all].sort((a, b) => a - b), [...DOCKED]);
    assert.strictEqual(new Set(all).size, DOCKED.length, "no pilot in two stations");
    for (const [i, list] of lists.entries()) {
      for (const id of list) assert.strictEqual(sorted[id % sorted.length], sorted[i]);
    }
    assert.ok(!all.includes(ACTIVE), "ACTIVE pilot is no guest");
    assert.deepStrictEqual(sorted.map((s) => at(s)), lists, "same answer on the next call");

    const owned = at(sorted[1], { isOwned: (id) => id === 1 });
    assert.ok(!owned.includes(1) && lists[1].includes(1), "a pilot flying a ship is no guest");
    assert.strictEqual(at(sorted[1], { limit: 1 }).length, 1);
    assert.deepStrictEqual(at(99999999), []);
    assert.deepStrictEqual(at(sorted[0], { localIds: undefined }), [], "no Local list = no guests");
    assert.deepStrictEqual(at(sorted[0], { systemId: SYS + 1 }), [], "pilots of another system");
  });
};
