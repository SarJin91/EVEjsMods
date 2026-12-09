"use strict";

const assert = require("node:assert");

const { planSortie, retargetOnArrival, parseSortieKinds } = require("../../lib/playerHunt/sortie");

const PIRATE = 500019;
const OTHER = 500020;
const fleet = (fleetId, shipCount, extra = {}) => ({ fleetId, factionId: PIRATE, currentSystemId: 30000100,
  shipCount, ...extra });
const BASE = Object.freeze({ characterId: 9001, systemId: 30000200, controllerFactionId: PIRATE, keepShipsMin: 4,
  maxShips: 6, scaleCap: null, now: 1000, musterMs: 30000, jumpMs: 45000 });

module.exports = ({ test }) => {
  test("SO1 planSortie: nearest jumps then fleetId; keepShipsMin and the scale cap trim the detachment; "
    + "a fleet of another faction or too small is skipped; nothing left -> NO_SOURCE or TOO_SMALL", () => {
    const candidates = [{ fleet: fleet("f-b", 40), jumps: 3 }, { fleet: fleet("f-a", 40), jumps: 3 },
      { fleet: fleet("f-z", 40, { factionId: OTHER }), jumps: 1 }, { fleet: fleet("f-small", 4), jumps: 2 }];
    assert.deepStrictEqual(planSortie({ ...BASE, candidates }), { ok: true, fleetId: "f-a", maxMembers: 6,
      originSystemId: 30000100, arriveAt: 1000 + 30000 + (3 * 45000), jumps: 3 });
    assert.strictEqual(planSortie({ ...BASE, candidates, scaleCap: 3 }).maxMembers, 3);
    assert.strictEqual(planSortie({ ...BASE, candidates: [{ fleet: fleet("f-7", 7), jumps: 1 }] }).maxMembers, 3);
    assert.deepStrictEqual(planSortie({ ...BASE, candidates: [{ fleet: fleet("f-small", 4), jumps: 1 }] }),
      { ok: false, reason: "TOO_SMALL" });
    assert.deepStrictEqual(planSortie({ ...BASE, candidates: [{ fleet: fleet("f-z", 40, { factionId: OTHER }),
      jumps: 1 }] }), { ok: false, reason: "NO_SOURCE" });
    assert.deepStrictEqual(planSortie({ ...BASE, candidates: [] }), { ok: false, reason: "NO_SOURCE" });
    assert.deepStrictEqual(parseSortieKinds("pirate,invader"), ["pirate", "invader"]);
    assert.strictEqual(parseSortieKinds("pirate,pirate"), null);
    assert.strictEqual(parseSortieKinds("pirate,dragon"), null);
  });

  test("SO2 retargetOnArrival: before arriveAt wait; the planned system spawns; a jump in range spawns in the new "
    + "system; highsec, out of range or docked wait in the grace and expire after it", () => {
    const plan = { systemId: 30000200, originSystemId: 30000100, arriveAt: 10000 };
    const base = { plan, playerSystemId: 30000200, playerSecClass: "nullsec", jumpsFromOrigin: 3, jumpsFromTarget: 0,
      maxJumps: 4, retargetMaxJumps: 2, secClasses: ["lowsec", "nullsec"], now: 10000, graceMs: 5000 };
    assert.deepStrictEqual(retargetOnArrival({ ...base, now: 9999 }), { action: "wait" });
    assert.deepStrictEqual(retargetOnArrival(base), { action: "spawn", systemId: 30000200 });
    const moved = { ...base, playerSystemId: 30000201, jumpsFromOrigin: 4, jumpsFromTarget: 1 };
    assert.deepStrictEqual(retargetOnArrival(moved), { action: "spawn", systemId: 30000201 });
    const cases = [
      [{ ...moved, playerSecClass: "highsec" }, "SEC_CLASS"],
      [{ ...moved, jumpsFromTarget: 3 }, "OUT_OF_RANGE"],
      [{ ...moved, jumpsFromOrigin: 5 }, "OUT_OF_RANGE"],
      [{ ...moved, jumpsFromOrigin: null }, "OUT_OF_RANGE"],
      [{ ...base, playerSystemId: null, playerSecClass: null }, "NOT_IN_SPACE"],
    ];
    for (const [input, reason] of cases) {
      assert.deepStrictEqual(retargetOnArrival({ ...input, now: 14999 }), { action: "wait" }, reason);
      assert.deepStrictEqual(retargetOnArrival({ ...input, now: 15000 }), { action: "expire", reason }, reason);
    }
  });
};
