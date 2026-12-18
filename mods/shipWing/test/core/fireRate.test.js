"use strict";

const assert = require("node:assert");
const path = require("node:path");
const { createAttackEngine } = require("../../lib/core/combatTask");
const { createDroneSidecar } = require("../../lib/core/droneTask");
const { createWingTasks } = require("../../lib/core/wingTasks");
const { ranges } = require("../../lib/adapter/droneAccess");
const { resolveConfig } = require("../../config");
const { fixtures } = require("./wingService.test");

const MOD_DIR = path.join(__dirname, "..", "..");
const RAT = 9000001;
const COPIES = 18;
const DRONES = 5;
const TICK_MS = 500;
const WARM_UP_MS = 20000;
const WINDOW_MS = 120000;
const SLOW_EVERY_MS = 5000;
const SLOW_MS = 300;

function wing(opts = {}) {
  const copies = opts.copies || COPIES;
  const ids = Array.from({ length: copies }, (_v, i) => 601 + i);
  const s = { hr: 0, orders: [], shots: new Map(), droneM: 1000, shipM: 4000, locks: new Map(), nextDrone: 8000,
    killAfter: 0, fired: 0, slowAt: 0, cheapMs: opts.cheapMs || 0, slow: opts.slow === true, work: null };
  const cycleMs = opts.cycleMs || 4000;
  let t = null;
  const shoot = (key, target) => {
    if (!s.shots.has(key)) s.shots.set(key, []);
    s.shots.get(key).push(t.clock.t);
    s.fired += 1;
    const destroyed = s.killAfter > 0 && s.fired >= s.killAfter;
    if (destroyed) t.w.scene.entities.delete(target.itemID);
    return destroyed;
  };
  const ts = {
    simNow: () => t.clock.t,
    entity: (scene, id) => scene.entities.get(Number(id)) || null,
    surfaceDistance: (_scene, a) => (a.kind === "drone" ? s.droneM : s.shipM),
    targetsOf: (_scene, e) => (s.locks.has(e.itemID) ? [s.locks.get(e.itemID)] : []),
    lock(_scene, twin, target) {
      s.orders.push("lock");
      s.locks.set(twin.itemID, target.itemID);
      return { ok: true };
    },
    approach: () => s.orders.push("approach") > 0,
    stop: () => s.orders.push("stop") > 0,
  };
  const combat = {
    listWeapons: () => (opts.weapons ? [{ moduleId: 100, flagId: 27, family: "energyTurret", needsAmmo: false,
      chargeItemId: 0, chargeQuantity: 0 }] : []),
    checkTarget: (scene, _twin, _host, target) => ({ ok: Boolean(target) && scene.entities.get(target.itemID) === target }),
    hostWeaponTargets: () => [RAT],
    threatsOf: () => [],
    weaponRange: () => ({ ok: true, optimalM: 5000, falloffM: 2000 }),
    isGone: (scene, e) => scene.entities.get(e.itemID) !== e,
    fireVolley: (_scene, twin, weapon, target) => ({ ok: true, durationMs: cycleMs,
      data: { hit: true, applied: 1, destroyed: shoot(`${twin.itemID}:${weapon.moduleId}`, target) } }),
  };
  const drones = {
    makeProxy: (o) => o,
    bayDrones: () => ({ ok: true, drones: opts.weapons ? [] : [{ itemId: 701, typeId: 2488, quantity: DRONES,
      bandwidth: 5, kind: "combat" }] }),
    limits: () => ({ ok: true, maxActive: DRONES, bandwidth: 25 }),
    launch(scene, twin) {
      s.orders.push("launch");
      s.nextDrone += 1;
      scene.entities.set(s.nextDrone, { itemID: s.nextDrone, kind: "drone", controllerID: twin.itemID });
      return { ok: true, droneId: s.nextDrone };
    },
    recall: () => ({ ok: false }),
    combatSnapshot: () => ({ ok: true, snapshot: { durationMs: cycleMs, orbitDistanceMeters: 1000,
      attackRangeMeters: 5000 } }),
    ranges,
    orbit: () => s.orders.push("orbit") > 0,
    fireCombat: (_scene, drone, target) => ({ ok: true, destroyed: shoot(drone.itemID, target) }),
    stats: () => ({ counters: {} }),
  };
  const config = { ...resolveConfig({ modDir: MOD_DIR, env: { EVEJS_SHIPWING_ENABLED: "1" } }).config,
    combatEnabled: true, combatAssistOnLaunch: true, dronesEnabled: true, maxWingPerPilot: copies,
    droneMaxPerCopy: DRONES, droneMaxPerPilot: 0, ...opts.config };
  const engine = createAttackEngine({ access: combat, scene: ts, config, droneWeapons: () => !opts.weapons });
  const sidecar = createDroneSidecar({ access: drones, scene: ts, combat, config });
  const cost = { name: "active", step(_rt, ctx) {
    const slowTurn = s.slow && ctx.record.shipItemId === ids[0] && ctx.nowMs >= s.slowAt;
    if (slowTurn) s.slowAt = ctx.nowMs + SLOW_EVERY_MS;
    s.hr += slowTurn ? SLOW_MS : s.cheapMs;
    if (s.work) s.hr += s.work(ctx.record.shipItemId);
  } };
  const tasks = createWingTasks({ engines: { attack: engine }, sidecars: [cost, sidecar], config });
  s.contextOf = tasks.context;
  t = fixtures.setup({ config, hrNow: () => s.hr, taskReady: () => true, tasks, adapterExtra: (w) => {
    w.bay = ids.map((id) => ({ itemID: id, typeID: 22544, groupID: 543, categoryID: 6, ownerID: fixtures.CHAR,
      singleton: 1, itemName: `Hulk ${id}` }));
    w.scene.entities.set(RAT, { itemID: RAT, kind: "ship" });
    return {};
  } });
  for (const id of ids) {
    assert.strictEqual(t.svc.orderCopy(fixtures.CHAR, id, "launch", { commandId: "c" }).ok, true, id);
  }
  s.tick = () => {
    t.clock.t += TICK_MS;
    return t.svc.tick(t.clock.t);
  };
  s.counters = () => t.svc.stats().counters;
  return Object.assign(s, { t, ids, cycleMs, units: copies * (opts.weapons ? 1 : DRONES),
    close: () => fixtures.cleanup(t.dir) });
}

function percentOfTheory(opts) {
  const s = wing(opts);
  try {
    for (let at = 0; at < WARM_UP_MS; at += TICK_MS) s.tick();
    assert.strictEqual(s.shots.size, s.units, "every weapon or drone fights after the warm-up");
    const from = s.t.clock.t;
    for (let at = 0; at < WINDOW_MS; at += TICK_MS) s.tick();
    let made = 0;
    for (const [key, shots] of s.shots) {
      assert.strictEqual(new Set(shots).size, shots.length, `${key} fired twice in one tick`);
      shots.forEach((at, i) => assert.ok(i <= Math.floor((at - shots[0]) / s.cycleMs), `${key} shot ${i} at ${at}`));
      made += shots.filter((at) => at > from).length;
    }
    assert.strictEqual(s.counters()["tick.error"], 0);
    return 100 * made / (s.units * WINDOW_MS / s.cycleMs);
  } finally {
    s.close();
  }
}

function restTick(opts, change) {
  const s = wing({ copies: 3, cycleMs: TICK_MS, ...opts });
  try {
    for (let i = 0; i < 20; i += 1) s.tick();
    s.work = () => SLOW_MS;
    s.tick();
    s.work = null;
    if (change) change(s);
    s.orders.length = 0;
    const fired = s.fired;
    const deferred = s.counters()["tick.work.deferred"];
    s.tick();
    const counters = s.counters();
    assert.strictEqual(counters["tick.work.deferred"] - deferred, 3, "no copy gets a turn");
    return { shots: s.fired - fired, orders: s.orders.slice(), errors: counters["tick.error"], counters };
  } finally {
    s.close();
  }
}

module.exports = ({ test }) => {
  const scenes = {
    "one slow copy": { slow: true, cheapMs: 0.3 },
    "one slow copy, every task step takes 5 ms": { slow: true, cheapMs: 5 },
  };
  const kinds = {
    "FR1 drones (18 copies, 5 each)": {},
    "FR2 weapons (18 copies)": { weapons: true },
  };

  for (const [kind, base] of Object.entries(kinds)) {
    test(`${kind}: one copy takes 300 ms every 5 s; with cycles of 4000 and 1000 ms at least 95 % of the shots, never `
      + "two in one tick and never more than the cycle allows", () => {
      for (const [name, scene] of Object.entries(scenes)) {
        for (const cycleMs of [4000, 1000]) {
          const percent = percentOfTheory({ ...base, ...scene, cycleMs });
          assert.ok(percent >= 95 && percent <= 100, `${name}, ${cycleMs} ms: ${percent.toFixed(1)} %`);
        }
      }
    });
  }

  test("FR3 more due drones than the shared limit of a tick: a shot over the limit stays due and fires in the next "
    + "tick, so the limit loses no shot", () => {
    for (const limit of [32, 8]) {
      const percent = percentOfTheory({ slow: true, cheapMs: 0.3, cycleMs: 1000,
        config: { droneMaxCyclesPerTick: limit } });
      assert.ok(percent >= 95 && percent <= 100, `limit ${limit}: ${percent.toFixed(1)} %`);
    }
  });

  test("FR8 a shot over the limit stays due for the next tick only: drones that spend some ticks out of range come "
    + "back under the shared limit", () => {
    const limit = 4;
    const s = wing({ copies: 3, cycleMs: TICK_MS, config: { droneMaxCyclesPerTick: limit } });
    try {
      for (let i = 0; i < 20; i += 1) s.tick();
      s.droneM = 50000;
      for (let i = 0; i < 6; i += 1) s.tick();
      s.droneM = 1000;
      const perTick = [];
      for (let i = 0; i < 4; i += 1) {
        const fired = s.fired;
        s.tick();
        perTick.push(s.fired - fired);
      }
      assert.ok(perTick[0] > 0 && perTick[0] <= limit, `first tick back: ${perTick.join(",")}`);
      assert.ok(perTick[1] > limit, `the tick after it fires the deferred shots: ${perTick.join(",")}`);
      assert.strictEqual(s.counters()["tick.error"], 0);
    } finally {
      s.close();
    }
  });

  test("FR4 a tick without any turn: the pass fires what is due and gives no orders; switched off it fires "
    + "nothing", () => {
    for (const [weapons, units] of [[false, 15], [true, 3]]) {
      const on = restTick({ weapons });
      assert.deepStrictEqual([on.shots, on.orders, on.errors], [units, [], 0]);
      const off = restTick({ weapons, config: { firePassEnabled: false } });
      assert.deepStrictEqual([off.shots, off.orders, off.counters["tick.fire.copies"]], [0, [], 0]);
    }
  });

  test("FR5 the pass checks again: target or ship out of range, lock lost, drones on the way home or ordered to another "
    + "target, paused task -> no shot and no order", () => {
    const drones = (s) => s.ids.map((id) => s.contextOf(id).drones);
    const cases = [
      [{}, "drones out of range", (s) => { s.droneM = 50000; }],
      [{}, "drones return", (s) => drones(s).forEach((d) => { d.phase = "RETURNING"; })],
      [{}, "drones ordered elsewhere", (s) => drones(s).forEach((d) => d.out.forEach((info) => {
        info.movedTo = { targetId: 1, rangeM: 0 };
      }))],
      [{}, "task paused", (s) => s.ids.forEach((id) => { s.contextOf(id).paused = true; })],
      [{ weapons: true }, "ship out of range", (s) => { s.shipM = 50000; }],
      [{ weapons: true }, "lock lost", (s) => s.locks.clear()],
      [{ weapons: true }, "target gone", (s) => s.t.w.scene.entities.delete(RAT)],
    ];
    for (const [opts, name, change] of cases) {
      const out = restTick(opts, change);
      assert.deepStrictEqual([out.shots, out.orders, out.errors], [0, [], 0], name);
    }
  });

  test("FR6 the first shot of the pass destroys the target: no other copy fires and nothing throws", () => {
    for (const weapons of [false, true]) {
      const out = restTick({ weapons }, (s) => { s.killAfter = s.fired + 1; });
      assert.deepStrictEqual([out.shots, out.orders, out.errors], [1, [], 0]);
    }
  });

  test("FR7 an error in the pass of one copy is counted and the next copies still fire", () => {
    const out = restTick({ weapons: true }, (s) => {
      Object.defineProperty(s.contextOf(s.ids[0]).combat, "near", { get() {
        throw new Error("boom");
      } });
    });
    assert.deepStrictEqual([out.shots, out.errors, out.counters["tick.fire.error"]], [2, 1, 1]);
  });
};

module.exports.fakes = { wing, percentOfTheory };
