"use strict";

const assert = require("node:assert");
const crypto = require("node:crypto");

const { loadDriver } = require("../notices/storeHelper");
const { createPopulationService } = require("../../lib/population/service");
const rules = require("../../lib/population/rules");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const F = require("./fixture");

const SEED = 77;
const T0 = 1700000000000;
const N = 300;
const LATE = T0 + 6 * 3600000;
const OFF = { maxRouteMsPerPass: 0, routeBudgetHoldsHead: false, catchUp: { coalesceLagMs: 0 } };

function routeLog(graph) {
  const from = [];
  const inner = graph.findRoute;
  graph.findRoute = (a, b, c) => {
    from.push(a);
    return inner(a, b, c);
  };
  return from;
}

async function booted(store, opts = {}) {
  const graph = opts.graph || F.fakeGraph();
  const clock = { t: T0, now() { return this.t; } };
  const svc = createPopulationService({ store, worldSeed: SEED, clock,
    settings: F.settings({ enabled: true, size: N, seedRowsPerSlice: 100, flushRowsPerSlice: 400,
      maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 100, ...(opts.settings || {}) }),
    getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph }) }),
    getPresence: opts.presence ? () => opts.presence : undefined,
    listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(),
    nowMs: opts.nowMs || (() => 0) });
  await svc.boot();
  return { svc, graph };
}

const views = (svc) => Array.from({ length: N }, (_, i) => svc.pilot(i + 1));

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("CU1-CU4 population catch-up", `no sqlite driver: ${driver.detail || driver.reason}`);
    return;
  }

  test("CU1 route budget in ms: cheap searches run past maxRoutesPerPass; 0 ms = the count budget", async () => {
    const run = async (routeMs) => {
      let out = null;
      await F.withStore(driver, async (store) => {
        let ms = 0;
        const { svc, graph } = await booted(store, { nowMs: () => (ms += 0.01),
          settings: { ...OFF, maxRoutesPerPass: 2, maxRouteMsPerPass: routeMs } });
        const before = graph.routeCalls();
        svc.runPass(LATE);
        out = { routes: graph.routeCalls() - before, deferred: svc.getStatus().counters["deferred.ROUTE_BUDGET"] };
      });
      return out;
    };
    const timed = await run(2);
    assert.ok(timed.routes > 2, `routes in one pass with a 2 ms budget: ${timed.routes}`);
    const counted = await run(0);
    assert.strictEqual(counted.routes, 2);
    assert.ok(counted.deferred > 0);
  });

  test("CU2 routeBudgetHoldsHead: the refused pilot keeps its dueAt, ends the pass and steps first next pass",
    async () => {
      await F.withStore(driver, async (store) => {
        const { svc } = await booted(store, { settings: { ...OFF, maxRoutesPerPass: 1, routeBudgetHoldsHead: true } });
        const before = views(svc);
        const first = svc.runPass(LATE);
        assert.strictEqual(svc.getStatus().counters["deferred.ROUTE_BUDGET"], 1);
        const after = views(svc);
        const untouched = after.filter((v, i) => v.seq === before[i].seq);
        const moved = untouched.filter((v) => v.dueAt !== before[v.pilotId - 1].dueAt || v.dueAt > LATE);
        assert.deepStrictEqual(moved.map((v) => v.pilotId), [], "no waiting pilot gets a new dueAt");
        assert.strictEqual(after.length - untouched.length, first.events - 1, "every other event committed");
        const head = untouched.reduce((a, v) => (v.dueAt < a.dueAt ? v : a));
        svc.runPass(LATE);
        assert.strictEqual(svc.pilot(head.pilotId).seq, head.seq + 1, "the held pilot steps in the next pass");
      });
    });

  test("CU2b routeBudgetHoldsHead: a held decision that needs two searches still progresses each pass",
    async () => {
      const inner = rules.rollIntent;
      rules.rollIntent = (p, table, S, rng, findRoute, nowMs, opts) => {
        for (let i = 0; i < 2; i += 1) {
          const r = findRoute(p.systemId, p.homeId);
          if (r && r.reason === "ROUTE_BUDGET") return { ok: false, reason: "ROUTE_BUDGET" };
        }
        return inner(p, table, S, rng, findRoute, nowMs, opts);
      };
      try {
        const progress = async (settings, nowMs) => {
          let out = null;
          await F.withStore(driver, async (store) => {
            const { svc } = await booted(store, { settings: { ...OFF, routeBudgetHoldsHead: true, ...settings },
              nowMs });
            const before = views(svc);
            for (let i = 0; i < 3; i += 1) svc.runPass(LATE + i * 60000);
            out = views(svc).filter((v, i) => v.seq > before[i].seq).length;
          });
          return out;
        };
        assert.ok(await progress({ maxRoutesPerPass: 1 }) >= 3, "count budget of one search");
        let ms = 0;
        assert.ok(await progress({ maxRoutesPerPass: 100, maxRouteMsPerPass: 2 }, () => (ms += 5)) >= 3,
          "every search costs more than the ms budget");
      } finally {
        rules.rollIntent = inner;
      }
    });

  test("CU3 coalescing: a late FAR DOCKED / ACTIVE pilot dwells in place without a route; NEAR gets the full step",
    async () => {
      await F.withStore(driver, async (store) => {
        const graph = F.fakeGraph();
        const presence = F.fakePresence(graph);
        presence.set([F.sid(6)]);
        const { svc } = await booted(store, { graph, presence, settings: { maxRoutesPerPass: 1000,
          catchUp: { coalesceLagMs: 1800000 }, near: { enabled: true, nearJumps: 2 } } });
        const from = routeLog(graph);
        const before = views(svc);
        svc.runPass(LATE);
        const coalesced = svc.getStatus().counters["catchUp.coalesced"];
        assert.ok(coalesced > 0, `coalesced: ${coalesced}`);
        const farFrom = from.filter((s) => svc.tierOf(s) === "FAR");
        assert.deepStrictEqual(farFrom, [], "no route search from a FAR system");
        assert.ok(from.some((s) => svc.tierOf(s) !== "FAR"), "NEAR / LIVE pilots still search routes");
        const after = views(svc);
        const farStill = after.filter((v, i) => svc.tierOf(before[i].systemId) === "FAR"
          && ["DOCKED", "ACTIVE"].includes(before[i].state) && v.seq === before[i].seq + 1);
        assert.ok(farStill.length > 0 && farStill.every((v) => v.state !== "TRAVEL"), "FAR pilots stay put");
      });
    });

  test("CU4 flags off: the same seed gives the same pass result; a budget that does not bind changes nothing",
    async () => {
      const run = async (settings) => {
        let out = null;
        await F.withStore(driver, async (store) => {
          const { svc } = await booted(store, { settings });
          svc.runPass(LATE);
          svc.runPass(LATE + 60000);
          svc.runPass(LATE + 300000);
          out = views(svc);
        });
        return out;
      };
      const off = await run(OFF);
      const hash = crypto.createHash("sha256").update(JSON.stringify(off)).digest("hex").slice(0, 16);
      assert.ok(off.some((v) => v.seq > 1), "pilots moved");
      assert.strictEqual(hash, "fd2c23bc1afc4369");
      const counted = await run({ ...OFF, maxRoutesPerPass: 1000 });
      const timed = await run({ maxRoutesPerPass: 1000, maxRouteMsPerPass: 2, routeBudgetHoldsHead: true,
        catchUp: { coalesceLagMs: 0 } });
      assert.deepStrictEqual(timed, counted);
    });
};
