"use strict";

const assert = require("node:assert");
const { fixtures } = require("./wingService.test.js");

const { setup, cleanup, CHAR, HOST } = fixtures;
const IDS = [601, 602];

function bayShip(itemID) {
  return { itemID, typeID: 22544, groupID: 543, categoryID: 6, ownerID: CHAR, singleton: 1, itemName: `Hulk ${itemID}` };
}

function queuedRig() {
  const t = setup({ hrNow: () => 0, config: { maxWingPerPilot: 3, launchesPerTick: 2 },
    adapterExtra: (w) => {
      w.bay = IDS.map(bayShip);
      return {};
    } });
  for (const id of IDS) {
    assert.strictEqual(t.svc.orderCopy(CHAR, id, "launch", { commandId: "c", source: "window", queue: true }).queued,
      true, `ship ${id}`);
  }
  t.tick = () => {
    t.clock.t += 500;
    t.svc.tick(t.clock.t);
  };
  t.spawns = () => t.w.calls.filter((c) => c[0] === "spawn").length;
  t.states = () => t.svc.listWing(CHAR).ships.filter((s) => IDS.includes(s.shipItemId)).map((s) => s.state);
  return t;
}

module.exports = ({ test }) => {
  const cases = [
    ["docking host", (t) => { t.w.scene.entities.get(HOST).pendingDock = true; },
      (t) => { t.w.scene.entities.get(HOST).pendingDock = false; }, "DOCKED"],
    ["docked session", (t) => { t.w.sessions.get(CHAR).stationid = 60003760; },
      (t) => { delete t.w.sessions.get(CHAR).stationid; }, "DOCKED"],
    ["logoff", (t) => { t.saved = t.w.sessions.get(CHAR); t.w.sessions.delete(CHAR); },
      (t) => { t.w.sessions.set(CHAR, t.saved); }, "LOGOFF"],
  ];
  for (const [name, leave, back, reason] of cases) {
    test(`LQ-DROP queued launches are dropped when the pilot leaves space (${name}) and never start on return`, () => {
      const t = queuedRig();
      try {
        leave(t);
        t.tick();
        assert.strictEqual(t.svc.stats().counters[`launch.queue.dropped.${reason}`], 2);
        back(t);
        assert.deepStrictEqual(t.states(), ["IN_BAY", "IN_BAY"]);
        t.tick();
        t.tick();
        assert.strictEqual(t.spawns(), 0, "no launch without a new order");
      } finally {
        cleanup(t.dir);
      }
    });
  }

  test("LQ-WARP a warp without docking keeps the queue: nothing dropped while warping, both ships launch after landing",
    () => {
      const t = queuedRig();
      try {
        const host = t.w.scene.entities.get(HOST);
        host.mode = "WARP";
        t.tick();
        t.tick();
        const dropped = Object.keys(t.svc.stats().counters).filter((k) => k.startsWith("launch.queue.dropped."));
        assert.deepStrictEqual(dropped, []);
        assert.deepStrictEqual(t.states(), ["LAUNCHING", "LAUNCHING"]);
        host.mode = "STOP";
        t.tick();
        assert.strictEqual(t.spawns(), 2);
      } finally {
        cleanup(t.dir);
      }
    });
};
