"use strict";

const assert = require("node:assert");
const { createStepBudget, takeStep, stepSpent } = require("../../lib/core/stepBudget");
const { createWingTasks } = require("../../lib/core/wingTasks");
const { createSalvageEngine } = require("../../lib/core/salvageTask");
const { createHostCargoMemo } = require("../../lib/core/hostCargoMemo");
const { fixtures } = require("./wingService.test.js");

const W1 = 4100000000000001;

function hrClock() {
  const c = { t: 0 };
  c.now = () => c.t;
  return c;
}

function slowCargoSalvage(hr, readMs, salvagerIds) {
  const w = { reads: 0, activatedAt: new Map(), nowMs: 0 };
  const wreck = { itemID: W1, position: { x: 3000, y: 0, z: 0 } };
  const effects = new Map();
  const access = {
    salvagerModules: (twin) => (twin ? salvagerIds.map((id) => {
      const itemID = `${twin.itemID}:${id}`;
      return { moduleId: itemID, module: { itemID }, effectName: "salvaging" };
    }) : []),
    workRangeM: () => 4500,
    candidates: () => [{ wreckId: W1, distanceM: 3000 }],
    isSalvageable: () => true,
    wreckDistanceM: () => ({ ok: true, distanceM: 3000 }),
    hostCargoFreeM3: () => {
      w.reads += 1;
      hr.t += readMs;
      return { ok: true, freeM3: 100 };
    },
  };
  const scene = {
    entity: (_s, id) => (id === W1 ? wreck : null),
    surfaceDistance: () => 1000, approach: () => true, followHost: () => true, orbit: () => true,
    lock: () => ({ ok: true }), targetsOf: () => [],
    activate: (_s, _twin, module, _effect, targetId) => {
      effects.set(module.itemID, { targetID: targetId });
      w.activatedAt.set(module.itemID, w.nowMs);
      return { ok: true };
    },
    deactivate: (_s, _twin, id) => effects.delete(id),
    activeEffect: (_twin, id) => effects.get(id) || null,
  };
  w.engine = createSalvageEngine({ access, scene, hookReady: () => true,
    config: { salvageSearchRangeMeters: 15000, salvageLeashMarginMeters: 2500, salvageSeekRetryMs: 10000,
      salvageFullRetryMs: 30000, salvageMinFreeCargoM3: 1, salvageMaxSeeksPerTick: 5, miningRangeBufferMeters: 500,
      followRangeMeters: 1500, followRetuneMs: 1000, salvageCargoCacheMs: 0 } });
  return w;
}

module.exports = ({ test }) => {
  test("SB1 step budget: the first take always passes, later takes pass until tickStepBudgetMs or the tick deadline; "
    + "no budget in ctx never refuses", () => {
    const hr = hrClock();
    const b = createStepBudget({ hrNow: hr.now, stepMs: 10, deadlineAt: 100 });
    hr.t = 50;
    assert.deepStrictEqual([b.take(), b.spent()], [true, true], "first call passes even when spent");
    assert.deepStrictEqual([b.take(), b.calls, b.deferred], [false, 1, 1]);
    const late = createStepBudget({ hrNow: hr.now, stepMs: 10, deadlineAt: 52 });
    assert.deepStrictEqual([late.take(), late.take()], [true, true]);
    hr.t = 52;
    assert.deepStrictEqual([late.spent(), late.take()], [true, false], "the tick deadline ends the step");
    assert.deepStrictEqual([takeStep({}), stepSpent({}), takeStep(null)], [true, false, true]);
  });

  test("SB2 a spent step leaves its remaining side tasks to the next step, which starts with the first one that "
    + "waited; the engine's movement claim holds while it waits", () => {
    const hr = hrClock();
    const log = [];
    const unit = (name, out) => ({ name, canRun: () => ({ ok: true }), step() {
      log.push(name);
      hr.t += 6;
      return out;
    } });
    const tasks = createWingTasks({ engines: { attack: unit("attack", { controlsMovement: true }) },
      sidecars: [unit("active"), unit("ewar"), unit("drones")] });
    const record = { shipItemId: 601 };
    tasks.start(record);
    assert.strictEqual(tasks.order(record, null, "attack", { twin: {} }).ok, true);
    const step = () => {
      log.length = 0;
      const budget = createStepBudget({ hrNow: hr.now, stepMs: 10 });
      const out = tasks.step(record, null, { nowMs: 1000, budget });
      return [[...log], out.controlsMovement];
    };
    assert.deepStrictEqual(step(), [["attack", "active"], true]);
    assert.deepStrictEqual(step(), [["ewar", "drones"], true], "resumes at the cut side task, engine waits");
    assert.deepStrictEqual(step(), [["attack", "active"], true]);
    assert.strictEqual(tasks.stats().counters["task.step.cut"], 3);
  });

  test("SB5 a new order or a pause forgets the side tasks' last movement claims and the resume point", () => {
    const hr = hrClock();
    let engineMs = 0;
    const tasks = createWingTasks({
      engines: { attack: { name: "attack", canRun: () => ({ ok: true }), step() {
        hr.t += engineMs;
        return { controlsMovement: false };
      } } },
      sidecars: ["active", "ewar", "drones"].map((name) => ({ name, step() {
        hr.t += 6;
        return name === "active" ? { controlsMovement: true } : undefined;
      } })),
    });
    const record = { shipItemId: 601 };
    tasks.start(record);
    const step = () => tasks.step(record, null, { nowMs: 1000,
      budget: createStepBudget({ hrNow: hr.now, stepMs: 10 }) }).controlsMovement;
    assert.strictEqual(tasks.order(record, null, "attack", { twin: {}, targetId: 5 }).ok, true);
    assert.strictEqual(step(), true, "the active side task steers");
    assert.strictEqual(tasks.order(record, null, "attack", { twin: {}, targetId: 6 }).ok, true);
    engineMs = 12;
    assert.strictEqual(step(), false, "after a new order a cut side task has no old claim");
    assert.strictEqual(tasks.context(601).stepCursor, 1);
    tasks.pause(601, "WARP");
    assert.deepStrictEqual([tasks.context(601).stepMemo, tasks.context(601).stepCursor], [null, null]);
  });

  test("SB3 salvage: Salvager activations past tickStepBudgetMs wait for the next step and start there", () => {
    const hr = hrClock();
    const host = { itemID: 1000000400, position: { x: 0, y: 0, z: 0 } };
    const wreck = { itemID: W1, position: { x: 3000, y: 0, z: 0 } };
    const activated = [];
    const access = {
      salvagerModules: (twin) => twin.salvagers.map((id) => ({ moduleId: id, module: { itemID: id },
        effectName: "salvaging" })),
      workRangeM: () => 4500,
      candidates: () => [{ wreckId: W1, distanceM: 3000 }],
      isSalvageable: () => true,
      wreckDistanceM: () => ({ ok: true, distanceM: 3000 }),
      hostCargoFreeM3: () => ({ ok: true, freeM3: 100 }),
    };
    const scene = {
      entity: () => wreck,
      surfaceDistance: () => 1000,
      approach: () => true,
      orbit: (_s, twin, id) => {
        twin.mode = "ORBIT";
        twin.targetEntityID = id;
        return true;
      },
      followHost: () => true,
      lock: () => ({ ok: true }),
      targetsOf: () => [],
      activate: (_s, twin, module, _effect, targetId) => {
        hr.t += 6;
        twin.effects.set(module.itemID, { targetID: targetId });
        activated.push(module.itemID);
        return { ok: true };
      },
      deactivate: (_s, twin, id) => twin.effects.delete(id),
      activeEffect: (twin, id) => twin.effects.get(id) || null,
    };
    const engine = createSalvageEngine({ access, scene, config: { salvageSearchRangeMeters: 15000,
      salvageLeashMarginMeters: 2500, salvageSeekRetryMs: 10000, salvageFullRetryMs: 30000, salvageMinFreeCargoM3: 1,
      salvageMaxSeeksPerTick: 2, miningRangeBufferMeters: 500, followRangeMeters: 1500, followRetuneMs: 1000 },
    hookReady: () => true });
    const twin = { itemID: 7001, salvagers: [11, 12, 13], effects: new Map() };
    const rt = { task: "SALVAGE", targetId: null, sub: null, nextActionAtMs: 0, lastRefusal: null,
      record: { ownerCharacterId: 90000001, hostShipId: host.itemID, twinEntityId: 7001 } };
    engine.start(rt, { record: rt.record });
    const step = (nowMs) => engine.step(rt, { scene: {}, twin, host, nowMs, record: rt.record,
      budget: createStepBudget({ hrNow: hr.now, stepMs: 10 }) });
    step(1000);
    step(1500);
    assert.strictEqual(rt.sub, "LOCK");
    step(2000);
    assert.deepStrictEqual([rt.sub, activated], ["SALVAGING", [11, 12]]);
    assert.strictEqual(engine.stats().counters["salvage.engine.stepDeferred"], 1);
    step(2500);
    assert.deepStrictEqual(activated, [11, 12, 13], "the waiting Salvager starts in the next step");
  });

  test("SB6 salvage: copies of one host read its free cargo once per tick; a move into that cargo reads it again "
    + "in the same tick; the next tick reads it again", () => {
    const host = { itemID: 1000000400, position: { x: 0, y: 0, z: 0 } };
    const wreck = { itemID: W1, position: { x: 3000, y: 0, z: 0 } };
    const w = { reads: 0, free: 100 };
    const access = {
      salvagerModules: (twin) => twin.salvagers.map((id) => ({ moduleId: id, module: { itemID: id },
        effectName: "salvaging" })),
      workRangeM: () => 4500,
      candidates: () => [{ wreckId: W1, distanceM: 3000 }],
      isSalvageable: () => true,
      wreckDistanceM: () => ({ ok: true, distanceM: 3000 }),
      hostCargoFreeM3: () => {
        w.reads += 1;
        return { ok: true, freeM3: w.free };
      },
    };
    const scene = {
      entity: () => wreck, surfaceDistance: () => 1000, approach: () => true, followHost: () => true,
      orbit: (_s, twin, id) => {
        twin.mode = "ORBIT";
        twin.targetEntityID = id;
        return true;
      },
      lock: () => ({ ok: true }), targetsOf: () => [],
      activate: (_s, twin, module, _effect, targetId) => {
        twin.effects.set(module.itemID, { targetID: targetId });
        return { ok: true };
      },
      deactivate: (_s, twin, id) => twin.effects.delete(id),
      activeEffect: (twin, id) => twin.effects.get(id) || null,
    };
    const memo = createHostCargoMemo({ ttlMs: 0 });
    const engine = createSalvageEngine({ access, scene, cargoMemo: memo, hookReady: () => true,
      config: { salvageSearchRangeMeters: 15000, salvageLeashMarginMeters: 2500, salvageSeekRetryMs: 10000,
        salvageFullRetryMs: 30000, salvageMinFreeCargoM3: 1, salvageMaxSeeksPerTick: 5, miningRangeBufferMeters: 500,
        followRangeMeters: 1500, followRetuneMs: 1000 } });
    const copies = [7001, 7002, 7003].map((id) => {
      const twin = { itemID: id, salvagers: [id * 10], effects: new Map() };
      const rt = { task: "SALVAGE", targetId: null, sub: null, nextActionAtMs: 0, lastRefusal: null,
        record: { ownerCharacterId: 90000001, hostShipId: host.itemID, twinEntityId: id } };
      engine.start(rt, { record: rt.record });
      return { twin, rt };
    });
    const tick = (nowMs) => {
      for (const c of copies) engine.step(c.rt, { scene: {}, twin: c.twin, host, nowMs, record: c.rt.record });
    };
    tick(1000);
    tick(1500);
    tick(2000);
    assert.deepStrictEqual(copies.map((c) => c.rt.sub), ["SALVAGING", "SALVAGING", "SALVAGING"]);
    w.reads = 0;
    tick(2500);
    assert.strictEqual(w.reads, 1, "one read for three copies of one host");
    engine.step(copies[0].rt, { scene: {}, twin: copies[0].twin, host, nowMs: 2500, record: copies[0].rt.record });
    w.free = 0;
    memo.forget(host.itemID);
    engine.step(copies[1].rt, { scene: {}, twin: copies[1].twin, host, nowMs: 2500, record: copies[1].rt.record });
    assert.deepStrictEqual([w.reads, copies[1].rt.sub], [2, "FULL"], "a cargo move reads again in the same tick");
    tick(3000);
    assert.deepStrictEqual([w.reads, copies.map((c) => c.rt.sub)], [3, ["FULL", "FULL", "FULL"]]);
    assert.deepStrictEqual([engine.stats().counters["salvage.cargo.read"] > 0, memo.size()], [true, 1]);
  });

  test("SB7 once a copy's step did its first piece of work, a spent budget refuses the first take of a later side "
    + "task; that side task starts first in the next step and gets its work done there", () => {
    const hr = hrClock();
    const log = [];
    const engine = { name: "attack", canRun: () => ({ ok: true }), step() {
      log.push("attack");
      hr.t += 4;
      return { controlsMovement: true };
    } };
    const drones = { name: "drones", step(_rt, ctx) {
      hr.t += 7;
      log.push(takeStep(ctx) ? "drones.fire" : "drones.wait");
      return undefined;
    } };
    const tasks = createWingTasks({ engines: { attack: engine }, sidecars: [drones] });
    const record = { shipItemId: 601 };
    tasks.start(record);
    assert.strictEqual(tasks.order(record, null, "attack", { twin: {} }).ok, true);
    const step = () => {
      log.length = 0;
      tasks.step(record, null, { nowMs: 1000, budget: createStepBudget({ hrNow: hr.now, stepMs: 10 }) });
      return [...log];
    };
    assert.deepStrictEqual(step(), ["attack", "drones.wait"]);
    assert.deepStrictEqual(step(), ["drones.fire", "attack"], "the side task that waited goes first");
    assert.deepStrictEqual(step(), ["attack", "drones.wait"]);
  });

  test("SB8 salvage: a host cargo read longer than tickStepBudgetMs still lets one Salvager start in each step, "
    + "also when side tasks run in between", () => {
    const run = (readMs, sideMs) => {
      const hr = hrClock();
      const w = slowCargoSalvage(hr, readMs, [1, 2, 3]);
      const sidecars = sideMs > 0 ? [{ name: "active", step() {
        hr.t += sideMs;
      } }] : [];
      const tasks = createWingTasks({ engines: { salvage: w.engine }, sidecars });
      const record = { shipItemId: 601, ownerCharacterId: 90000001, hostShipId: 1000000400, twinEntityId: 7001 };
      const twin = { itemID: 7001 };
      const host = { itemID: 1000000400 };
      tasks.start(record);
      assert.strictEqual(tasks.order(record, null, "salvage", { twin, scene: {}, host }).ok, true);
      for (let k = 1; k <= 10; k += 1) {
        w.nowMs = k * 500;
        tasks.step(record, null, { scene: {}, twin, host, nowMs: w.nowMs,
          budget: createStepBudget({ hrNow: hr.now, stepMs: 10, deadlineAt: hr.t + 25 }) });
      }
      return [...w.activatedAt.values()];
    };
    for (const readMs of [11, 30]) {
      assert.deepStrictEqual(run(readMs, 0), [2000, 2500, 3000], `read ${readMs} ms`);
      const mixed = run(readMs, 3);
      assert.strictEqual(mixed.length, 3, `read ${readMs} ms with a side task: ${mixed}`);
      assert.ok(mixed[2] <= 4000, `read ${readMs} ms with a side task: ${mixed}`);
    }
  });

  test("SB9 salvage: three copies share one slow host cargo; every copy gets all its Salvagers running", () => {
    const run = (readMs) => {
      const hr = hrClock();
      const w = slowCargoSalvage(hr, readMs, [1, 2]);
      const ids = [601, 602, 603];
      const t = fixtures.setup({ taskEngines: { salvage: w.engine }, taskReady: () => true, hrNow: hr.now,
        config: { maxWingPerPilot: 3, salvageEnabled: true },
        adapterExtra: (world) => {
          world.bay = ids.map((id) => ({ itemID: id, typeID: 22544, groupID: 543, categoryID: 6,
            ownerID: fixtures.CHAR, singleton: 1, itemName: `Hulk ${id}` }));
          return {};
        } });
      try {
        for (const id of ids) {
          assert.strictEqual(t.svc.orderCopy(fixtures.CHAR, id, "launch", { commandId: "c" }).ok, true, id);
          assert.strictEqual(t.svc.orderCopy(fixtures.CHAR, id, "salvage", { commandId: "s" }).ok, true, id);
        }
        for (let k = 0; k < 30; k += 1) {
          t.clock.t += 500;
          w.nowMs = t.clock.t;
          t.svc.tick(t.clock.t);
        }
        return ids.map((id) => [1, 2].filter((m) => w.activatedAt.has(`${fixtures.twinOf(t, id)}:${m}`)).length);
      } finally {
        fixtures.cleanup(t.dir);
      }
    };
    assert.deepStrictEqual([run(2), run(11), run(30)], [[2, 2, 2], [2, 2, 2], [2, 2, 2]]);
  });

  test("SB10 the first task part that waited for the budget starts the next step, the main task included: every part "
    + "works at least once in as many steps as there are parts", () => {
    const run = (parts) => {
      const hr = hrClock();
      const worked = parts.map(() => []);
      let stepNo = 0;
      const part = (k) => ({ name: `part${k}`, canRun: () => ({ ok: true }), step(_rt, ctx) {
        const [beforeMs, workMs, units = 1] = parts[k];
        hr.t += beforeMs;
        if (workMs !== null && !takeStep(ctx)) return;
        hr.t += workMs || 0;
        worked[k].push(stepNo);
        for (let n = 1; n < units && takeStep(ctx); n += 1) hr.t += workMs;
      } });
      const tasks = createWingTasks({ engines: { attack: part(0) }, sidecars: parts.slice(1).map((_p, i) => part(i + 1)) });
      const record = { shipItemId: 601 };
      tasks.start(record);
      assert.strictEqual(tasks.order(record, null, "attack", { twin: {} }).ok, true);
      for (stepNo = 1; stepNo <= 200; stepNo += 1) {
        tasks.step(record, null, { nowMs: stepNo * 500, budget: createStepBudget({ hrNow: hr.now, stepMs: 10 }) });
      }
      return worked.map((at) => Math.max(...[...at, 201].map((n, i) => n - (i === 0 ? 0 : at[i - 1]))));
    };
    const cases = [
      [[6, null], [5, null], [1, null], [1, null], [9, 0]],
      [[9, null], [2, null], [1, null], [1, null], [9, 0]],
      [[9, 3], [4, null], [9, 2], [9, 0]],
      [[12, 0], [12, 0], [12, 0]],
      [[0, 12, 3], [4, null], [1, 2]],
    ];
    for (const parts of cases) {
      const gaps = run(parts);
      assert.ok(gaps.every((n) => n <= parts.length), `${JSON.stringify(parts)} longest waits ${gaps}`);
    }
  });

  test("SB4 a tick past tickWorkBudgetMs: the next tick forces no copy, the tick after forces one again; "
    + "tickWorkRestAfterOverrun=false keeps forcing", () => {
    const run = (rest) => {
      let hr = 0;
      let stepped = [];
      const tasks = {
        start() {}, drop() {}, suspend() {}, beforeEnd() {}, dropAll() {}, view: () => null, context: () => null,
        supports: () => false, stats: () => ({ tasks: 0, counters: {} }),
        step(record) {
          stepped.push(record.shipItemId);
          hr += 60;
          return { controlsMovement: false };
        },
      };
      const ids = [601, 602, 603];
      const t = fixtures.setup({ tasks, hrNow: () => hr,
        config: { maxWingPerPilot: 3, tickWorkBudgetMs: 25, tickWorkRestAfterOverrun: rest },
        adapterExtra: (w) => {
          w.bay = ids.map((id) => ({ itemID: id, typeID: 22544, groupID: 543, categoryID: 6,
            ownerID: fixtures.CHAR, singleton: 1, itemName: `Hulk ${id}` }));
          return {};
        } });
      try {
        for (const id of ids) {
          assert.strictEqual(t.svc.orderCopy(fixtures.CHAR, id, "launch", { commandId: "c" }).ok, true, id);
        }
        const perTick = [];
        for (let k = 0; k < 3; k += 1) {
          stepped = [];
          t.clock.t += 500;
          t.svc.tick(t.clock.t);
          perTick.push(stepped);
        }
        return [perTick, t.svc.stats().counters["tick.work.debt"]];
      } finally {
        fixtures.cleanup(t.dir);
      }
    };
    assert.deepStrictEqual(run(true), [[[601], [], [602]], 1]);
    assert.deepStrictEqual(run(false), [[[601], [602], [603]], 0]);
  });
};
