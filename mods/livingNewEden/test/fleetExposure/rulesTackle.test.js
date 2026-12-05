"use strict";

const assert = require("node:assert");

const R = require("../../lib/fleetExposure/rules");
const { harness: H } = require("../battle/settlement.test");
const { rig } = require("../materialization/exposureStep.test");

const { S } = H;
const { setup, convoyFleet, intoWindow, PLAYER_SHIP } = rig;
const P = Object.freeze({ exitGraceMs: 30000, maxHeldMs: 900000, holdQuietMs: 60000, exitWarpMaxMs: 30000 });
const SHIP = Object.freeze({ entityId: 7001, position: { x: 0, y: 0, z: 0 }, inWarp: false });

function facts(extra) {
  return { now: 100000, phase: "HELD", allDestroyed: false, sceneLoaded: true, alive: [SHIP], lastPlayerSeenAt: 100000,
    claimedAt: 0, lastAggressionAt: 0, newAggression: false, exitAt: null, exitPoint: null, ...extra };
}

function tackleRig(base, settings) {
  const t = setup(base, { settings });
  t.scram = new Set();
  t.readArgs = [];
  const read = t.w.scene.readShips;
  t.w.scene.readShips = (...args) => {
    t.readArgs.push(args.slice(2));
    const r = read(args[0], args[1]);
    const opts = args[2];
    if (opts && opts.tackle === true) for (const s of r.ships) s.scrambled = t.scram.has(s.entityId);
    return r;
  };
  return t;
}

function heldConvoy(t, tag) {
  const c = convoyFleet(t, tag);
  t.w.player(S.N6);
  intoWindow(t, c);
  t.pass();
  const [a] = t.w.ids();
  t.w.aggressors.set(a, { aggressorId: PLAYER_SHIP, aggressorKind: "player" });
  t.pass(1000);
  assert.strictEqual(t.step.getStatus().held, 1);
  t.pass(t.settings.holdQuietMs - 1000);
  assert.strictEqual(t.step.getStatus().held, 1, "still held before holdQuietMs");
  return a;
}

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  test("RTK1 decideHeld tackled: HELD past quiet holds, EXITING holds, no field = the old result", () => {
    assert.deepStrictEqual(R.decideHeld(facts({ tackled: true }), P), { action: R.ACTION.HOLD });
    assert.deepStrictEqual(R.decideHeld(facts({ tackled: false }), P), { action: R.ACTION.EXIT });
    assert.deepStrictEqual(R.decideHeld(facts(), P), { action: R.ACTION.EXIT });
    const exiting = { phase: "EXITING", exitAt: 99000, exitPoint: { x: 1e10, y: 0, z: 0 } };
    assert.deepStrictEqual(R.decideHeld(facts({ ...exiting, tackled: true }), P), { action: R.ACTION.HOLD });
    assert.deepStrictEqual(R.decideHeld(facts({ ...exiting, exitPoint: { ...SHIP.position } }), P),
      { action: R.ACTION.END, reason: "QUIET" });
    assert.deepStrictEqual(R.decideHeld(facts({ tackled: true, claimedAt: -900000 }), P),
      { action: R.ACTION.END, reason: "TIMEOUT" });
    assert.deepStrictEqual(R.decideHeld(facts({ tackled: true, lastAggressionAt: 90000 }), P),
      { action: R.ACTION.HOLD });
  });

  needsDriver("RTK2 exposure step: flag off reads ships without the tackle option and leaves under a scramble; flag "
    + "on holds a scrambled fleet, leaves at once when the point drops, and an exiting fleet under a point is held "
    + "again", () => H.withStore(driver, async (reopen) => {
    const off = tackleRig(reopen, {});
    const a0 = heldConvoy(off, "rtk2a");
    off.scram.add(a0);
    const warps0 = off.w.count("warpShips");
    off.pass(1000);
    assert.deepStrictEqual([off.step.getStatus().exiting, off.w.count("warpShips")], [1, warps0 + 1]);
    assert.ok(off.readArgs.length > 0 && off.readArgs.every((x) => x.length === 0), JSON.stringify(off.readArgs));
    assert.deepStrictEqual([off.counters().exitTackleHeld, off.counters().exitTackleBroke], [0, 0]);

    const t = tackleRig(off.base, { exitTackleGateEnabled: true });
    const a = heldConvoy(t, "rtk2b");
    assert.ok(t.readArgs.some((x) => x.length === 1 && x[0].tackle === true));
    t.scram.add(a);
    const warps = t.w.count("warpShips");
    t.pass(1000);
    t.pass(1000);
    assert.deepStrictEqual([t.step.getStatus().held, t.w.count("warpShips"), t.counters().exitTackleHeld],
      [1, warps, 2]);
    t.scram.delete(a);
    t.pass(1000);
    assert.deepStrictEqual([t.step.getStatus().exiting, t.w.count("warpShips"), t.counters().exited],
      [1, warps + 1, 1]);
    t.scram.add(a);
    t.pass(1000);
    assert.deepStrictEqual([t.step.getStatus().held, t.step.getStatus().exiting, t.counters().exitTackleBroke,
      t.spy.ends.length], [1, 0, 1, 0]);
    t.scram.delete(a);
    t.pass(1000);
    assert.deepStrictEqual([t.step.getStatus().exiting, t.w.count("warpShips")], [1, warps + 2]);
  }));
};
