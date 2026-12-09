"use strict";

const assert = require("node:assert");

const { loadDriver } = require("../notices/storeHelper");
const { createPopulationService, passBudgetOf, createNearScan } = require("../../lib/population/service");
const { createPilotStore } = require("../../lib/population/store");
const { createNearLayer } = require("../../lib/population/near");
const { ARCHETYPE, INTENT, STATE } = require("../../lib/population/schema");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const { buildAlarms } = require("../../lib/telemetry/snapshot");
const F = require("./fixture");

const SEED = 77;
const T0 = 1700000000000;
const N = 300;
const REFUSE_OPERATIONAL = Object.freeze({ admits: (c) => c !== "OPERATIONAL", getPolicy: () => ({ mode: "SHED" }) });

function makeService(store, opts = {}) {
  const graph = opts.graph || F.fakeGraph();
  const clock = { t: T0, now() { return this.t; } };
  const lines = [];
  const svc = createPopulationService({ store, worldSeed: SEED, clock,
    settings: F.settings({ enabled: true, size: N, seedRowsPerSlice: 100, flushRowsPerSlice: 400,
      maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 100, ...(opts.settings || {}) }),
    getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph }) }),
    getGovernor: opts.governor ? () => opts.governor : undefined,
    getPresence: opts.presence ? () => opts.presence : undefined,
    logger: { log: (line) => lines.push(line) },
    listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(),
    nowMs: opts.nowMs || (() => 0) });
  return { svc, clock, lines };
}

async function booted(store, opts) {
  const m = makeService(store, opts);
  await m.svc.boot();
  assert.strictEqual(m.svc.getStatus().state, "running");
  return m;
}

const views = (svc) => Array.from({ length: N }, (_, i) => svc.pilot(i + 1));
const byDue = (svc) => views(svc).filter((v) => v && v.systemId > 0).sort((a, b) => a.dueAt - b.dueAt
  || a.pilotId - b.pilotId);

module.exports = ({ test, skip }) => {
  test("AD0 passBudgetOf: FULL when admitted, TRICKLE capped by the pass cap, HELD without trickle or elapsed time",
    () => {
      const base = { admitted: false, maxPassMs: 4, trickleMsPerSec: 1, trickleMaxPassMs: 6, sinceLastPassMs: 3000 };
      assert.deepStrictEqual(passBudgetOf({ ...base, admitted: true }), { mode: "FULL", budgetMs: 4 });
      assert.deepStrictEqual(passBudgetOf(base), { mode: "TRICKLE", budgetMs: 3 });
      assert.deepStrictEqual(passBudgetOf({ ...base, sinceLastPassMs: 60000 }), { mode: "TRICKLE", budgetMs: 6 });
      assert.strictEqual(passBudgetOf({ ...base, trickleMsPerSec: 0 }).mode, "HELD");
      assert.strictEqual(passBudgetOf({ ...base, sinceLastPassMs: -5 }).mode, "HELD");
      assert.strictEqual(passBudgetOf({ ...base, sinceLastPassMs: Number.NaN }).mode, "HELD");
    });

  test("AD5 near scan: LIVE system before a crowded NEAR hub; the cursor reaches later hub pilots next pass", () => {
    const hub = F.sid(3);
    const liveSys = F.sid(4);
    const pilots = createPilotStore(20);
    const put = (pilotId, systemId, dueAt) => pilots.put({ pilotId, systemId, prevId: 0, destId: 0, homeId: systemId,
      shipTypeId: 648, archetype: ARCHETYPE.TRADER, intent: INTENT.DOCK, state: STATE.DOCKED, seq: 0, sinceAt: T0,
      dueAt, flags: 0 });
    for (let id = 1; id <= 10; id += 1) put(id, hub, id === 5 ? T0 - 1 : T0 + 3600000);
    put(11, liveSys, T0 - 1);
    const graph = F.fakeGraph();
    const presence = F.fakePresence(graph);
    const S = F.settings({ near: { enabled: true, nearJumps: 1 } });
    const near = createNearLayer({ S, worldSeed: SEED, pilots, getPresence: () => presence, getGraph: () => graph,
      getTable: () => F.table(S, graph), bump: () => {} });
    presence.set([liveSys]);
    assert.strictEqual(near.refresh(), true);
    assert.strictEqual(near.tierOf(hub), "NEAR");
    const scan = createNearScan({ pilots, near, size: 4, skip: () => false });
    const dueIds = () => Array.from({ length: scan.collectDue(T0) }, (_, i) => scan.idAt(i));
    assert.deepStrictEqual(dueIds(), [11], "the LIVE pilot is found although the hub comes first in the tier map");
    pilots.setDue(11, T0 + 3600000);
    assert.deepStrictEqual(dueIds(), [5], "the next pass continues past the hub pilots already checked");
    assert.deepStrictEqual(dueIds(), [], "pilots 7..9");
    assert.deepStrictEqual(dueIds(), [], "pilot 10, end of the hub: the cursor wraps");
    assert.deepStrictEqual(dueIds(), [], "pilots 1..3 again");
    assert.deepStrictEqual(dueIds(), [5]);
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("AD1-AD4 population admission", `no sqlite driver: ${driver.detail || driver.reason}`);
    return;
  }

  test("AD1 governor refuses + trickle 0: no event, deferred.GOVERNOR, lastPass.mode HELD, pilots untouched",
    async () => {
      await F.withStore(driver, async (store) => {
        const { svc } = await booted(store, { governor: REFUSE_OPERATIONAL,
          settings: { governorTrickleMsPerSec: 0 } });
        const before = views(svc);
        assert.strictEqual(svc.runPass(T0 + 6 * 3600000).events, 0);
        const st = svc.getStatus();
        assert.strictEqual(st.counters["deferred.GOVERNOR"], 1);
        assert.deepStrictEqual([st.counters.governorTrickle, st.counters.trickleEvents], [0, 0]);
        assert.strictEqual(st.lastPass.mode, "HELD");
        assert.deepStrictEqual(views(svc), before);
      });
    });

  test("AD2 governor refuses + trickle 1 ms/s: events within the time budget, trickle counters, mode TRICKLE",
    async () => {
      await F.withStore(driver, async (store) => {
        let clockMs = 0;
        const { svc } = await booted(store, { governor: REFUSE_OPERATIONAL, nowMs: () => (clockMs += 0.5),
          settings: { governorTrickleMsPerSec: 1, governorTrickleMaxPassMs: 6 } });
        const t1 = T0 + 6 * 3600000;
        const first = svc.runPass(t1).events;
        const second = svc.runPass(t1 + 3000).events;
        assert.ok(second > 0, `events in the trickle pass: ${second}`);
        assert.ok(second < N - first, `the time budget stops the pass: ${second}`);
        assert.ok(second > first, `3 s since the last pass gives more budget than the first 1 s pass: ${first} / ${second}`);
        const st = svc.getStatus();
        assert.strictEqual(st.lastPass.mode, "TRICKLE");
        assert.deepStrictEqual([st.counters.governorTrickle, st.counters.trickleEvents, st.counters["deferred.GOVERNOR"]],
          [2, first + second, 0]);
      });
    });

  test("AD3 nearFirst: an overdue NEAR pilot steps before earlier overdue FAR pilots at maxEventsPerPass 1",
    async () => {
      await F.withStore(driver, async (store) => {
        const graph = F.fakeGraph();
        const presence = F.fakePresence(graph);
        const { svc } = await booted(store, { graph, presence,
          settings: { maxEventsPerPass: 1, near: { enabled: true, nearJumps: 1 }, nearFirst: { enabled: true,
            maxScanPerPass: 64 } } });
        const order = byDue(svc);
        const far = order.slice(0, 2);
        const farIdx = far.map((v) => v.systemId - F.BASE);
        const pick = order.slice(2).find((v) => {
          const k = v.systemId - F.BASE;
          return k >= 1 && k <= 12 && farIdx.every((f) => Math.abs(f - k) > 2);
        });
        assert.ok(pick, "a later pilot far enough from the two earliest");
        presence.set([pick.systemId]);
        const nearSet = new Set([pick.systemId - 1, pick.systemId, pick.systemId + 1]);
        assert.strictEqual(svc.runPass(pick.dueAt).events, 1);
        const moved = views(svc).filter((v) => v && v.seq > 0);
        assert.strictEqual(moved.length, 1);
        const was = order.find((v) => v.pilotId === moved[0].pilotId);
        assert.ok(nearSet.has(was.systemId), `stepped pilot ${was.pilotId} was in a NEAR system`);
        for (const v of far) assert.strictEqual(svc.pilot(v.pilotId).seq, 0, `FAR pilot ${v.pilotId} waits`);
        const st = svc.getStatus();
        assert.deepStrictEqual([st.counters.nearFirstEvents, st.lastPass.mode], [1, "FULL"]);
      });
    });

  test("AD4 lagWarn: once per crossing, re-armed below the threshold, one log line each; snapshot alarm warn",
    async () => {
      await F.withStore(driver, async (store) => {
        const { svc, lines } = await booted(store, { governor: REFUSE_OPERATIONAL,
          settings: { governorTrickleMsPerSec: 0, lagWarnMs: 60000 } });
        const head = byDue(svc)[0].dueAt;
        svc.runPass(head + 120000);
        svc.runPass(head + 180000);
        assert.strictEqual(svc.getStatus().counters.lagWarn, 1);
        svc.runPass(head + 30000);
        assert.strictEqual(svc.getStatus().counters.lagWarn, 1);
        svc.runPass(head + 240000);
        assert.strictEqual(svc.getStatus().counters.lagWarn, 2);
        const warned = lines.filter((l) => l.startsWith("population: queue lag "));
        assert.strictEqual(warned.length, 2);
        assert.strictEqual(warned[0], "population: queue lag 2 min above 1 min (mode HELD, governor SHED)");
      });
      assert.deepStrictEqual(buildAlarms({ "population.lagWarn": 1 }).map((a) => [a.id, a.level]),
        [["population.lagWarn", "warn"]]);
    });
};
