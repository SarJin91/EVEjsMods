"use strict";

const assert = require("node:assert");

const { loadDriver } = require("../notices/storeHelper");
const { createPopulationService } = require("../../lib/population/service");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const F = require("./fixture");

const SEED = 77;
const T0 = 1700000000000;
const N = 300;
const LIVE = F.sid(5);
const STEP_MS = 10000;
const MAX_STEPS = 2000;
const MAX_EVENT_AGE_MS = 60000;
const ALL = 1000;

function presenceOf(graph, live) {
  return {
    getVersion: () => 1,
    observedSystems: () => [...live],
    observedWithin(radius) {
      const map = new Map(live.map((id) => [id, 0]));
      let frontier = [...live];
      for (let d = 1; d <= radius; d += 1) {
        const next = [];
        for (const id of frontier) {
          for (const n of graph.getNeighbors(id) || []) {
            if (map.has(n)) continue;
            map.set(n, d);
            next.push(n);
          }
        }
        frontier = next;
      }
      return { ok: true, systems: [...map] };
    },
  };
}

async function service(store, clock, trafficEnabled) {
  const graph = F.fakeGraph();
  const svc = createPopulationService({ store, worldSeed: SEED, clock,
    settings: F.settings({ enabled: true, size: N, seedRowsPerSlice: 100, flushRowsPerSlice: 400,
      maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 100, near: { enabled: true, attractPermille: 0 },
      live: { trafficEnabled, localStates: "docked_or_owned", maxEventAgeMs: MAX_EVENT_AGE_MS } }),
    getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph }) }), listStations: F.listStations,
    buildHubDistance, getPresence: () => presenceOf(graph, [LIVE]), yieldTurn: () => Promise.resolve(),
    nowMs: () => 0, liveMaxOwned: 12 });
  assert.strictEqual(await svc.boot(), "running");
  return svc;
}

function undockedCandidates(svc, clock) {
  for (let k = 0; k < MAX_STEPS; k += 1) {
    clock.t = T0 + k * STEP_MS;
    svc.runPass(clock.t);
    const all = svc.liveCandidatesIn(LIVE, clock.t - MAX_EVENT_AGE_MS, ALL);
    const list = all.filter((c) => svc.pilot(c.pilotId).state !== "DOCKED");
    const ids = new Set(all.map((c) => c.pilotId));
    const shipless = svc.listIn(LIVE, ALL).some((v) => v.state !== "DOCKED" && v.state !== "POD" && !ids.has(v.pilotId));
    if (list.length >= 2 && shipless) return list;
  }
  throw new Error("no undocked candidates");
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("local-awaiting live candidates stay in Local", `no sqlite driver: ${driver.detail || driver.reason}`);
    return;
  }

  test("local-awaiting: an undocked pilot with a fresh live event stays in Local until claimed or the event ages out; "
    + "others without a ship drop out; traffic off = docked only", async () => {
    await F.withStore(driver, async (store, reopen) => {
      const clock = { t: T0, now() { return this.t; } };
      const svc = await service(store, clock, true);
      const [kept, aged] = undockedCandidates(svc, clock);
      const waiting = new Set(svc.liveCandidatesIn(LIVE, clock.t - MAX_EVENT_AGE_MS, ALL).map((c) => c.pilotId));
      const local = svc.localIdsIn(LIVE, ALL);
      const views = svc.listIn(LIVE, ALL).filter((v) => v.state !== "POD");
      const expected = views.filter((v) => v.state === "DOCKED" || waiting.has(v.pilotId)).map((v) => v.pilotId)
        .sort((a, b) => a - b);
      assert.ok(views.some((v) => v.state !== "DOCKED" && !waiting.has(v.pilotId)), "fixture has a pilot without a ship");
      assert.deepStrictEqual([...local], expected);
      assert.ok(local.includes(kept.pilotId) && local.includes(aged.pilotId));
      assert.deepStrictEqual(svc.localStateOf(kept.pilotId),
        { state: svc.pilot(kept.pilotId).state, owned: false });

      const c = svc.claimLive(kept.pilotId, LIVE, clock.t);
      assert.strictEqual(c.ok, true, JSON.stringify(c));
      assert.strictEqual(svc.localStateOf(kept.pilotId).owned, true);
      assert.ok(svc.localIdsIn(LIVE, ALL).includes(kept.pilotId), "owned stays in Local");

      clock.t = aged.at + MAX_EVENT_AGE_MS + 1;
      const later = svc.localIdsIn(LIVE, ALL);
      assert.ok(!later.includes(aged.pilotId), "an aged event no longer holds the pilot in Local");
      assert.ok(later.includes(kept.pilotId));
      svc.stop();

      const off = await service(reopen(), { t: T0, now() { return this.t; } }, false);
      const docked = off.listIn(LIVE, ALL).filter((v) => v.state === "DOCKED").map((v) => v.pilotId)
        .sort((a, b) => a - b);
      assert.deepStrictEqual([...off.localIdsIn(LIVE, ALL)], docked);
      off.stop();
    });
  });
};
