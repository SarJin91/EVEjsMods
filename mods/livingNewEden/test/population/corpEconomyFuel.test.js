"use strict";

const assert = require("node:assert");

const { STATE, INTENT, ARCHETYPE } = require("../../lib/population/schema");
const { createCorpEconomy } = require("../../lib/population/corps/economy");
const { createPopulationService } = require("../../lib/population/service");
const rules = require("../../lib/population/rules");
const { generateName } = require("../../lib/freeCorps/names");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const { loadDriver } = require("../notices/storeHelper");
const F = require("./fixture");

const FRIGATE = 603;
const UNITS = 4;
const UNIT_ISK = 12.5;
const E = Object.freeze({ corpTaxPermille: 100, orePerActivity: [10, 20, 30], iskPerActivity: [1000, 2000, 3000],
  iskPerTrade: 500, upkeepIskPerMember: 0, hullIskCost: [100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] });

const fakeSurvival = (unitIsk = UNIT_ISK) => ({ unitsPerJumpForType: (typeId) => (typeId === FRIGATE ? UNITS : 0),
  isotopeUnitIsk: () => unitIsk });

function harness(survival) {
  const counters = {};
  const econ = createCorpEconomy({ E, bump: (name, n = 1) => { counters[name] = (counters[name] || 0) + n; },
    ...(survival !== undefined ? { survival } : {}) });
  return { econ, counters };
}

const corpRec = (isk) => ({ corpId: 1, isk, iskEarned: 0, iskSpent: 0, oreHs: 0, oreLs: 0, oreNs: 0, minerals: 0,
  hulls: new Array(12).fill(0) });

const rat = { pilotId: 1, state: STATE.ACTIVE, intent: INTENT.RAT, systemId: 30000001, archetype: ARCHETYPE.RATTER,
  shipTypeId: FRIGATE };
const traveller = { pilotId: 2, state: STATE.TRAVEL, intent: INTENT.TRAVEL, systemId: 30000001,
  archetype: ARCHETYPE.RATTER, shipTypeId: FRIGATE };

const MIN = 60000;
const HOUR = 3600000;
const T0 = 1700000000000;
const PILOTS = 300;

function populationService(store, t) {
  const clock = { t, now() { return this.t; } };
  const corps = { enabled: true, targetCorps: 6, foundPerPass: 2, foundingIntervalMs: 1000, maxCorpsPerPass: 8,
    reviewMs: 10 * MIN, scanPerReview: 64, recruitsPerReview: 10, leavePermille: 0, membersMin: 1, membersMax: 120,
    corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
    dissolveAfterMs: 3 * MIN, retentionMs: 31536000000, flushRowsPerSlice: 100, maxNameAttempts: 8,
    economy: { enabled: true, upkeepIskPerMember: 0 } };
  const settings = F.settings({ enabled: true, size: PILOTS, seedRowsPerSlice: 400, flushRowsPerSlice: 400,
    maxEventsPerPass: 5000, maxPassMs: 60000, maxRoutesPerPass: 5000, standings: { enabled: true }, corps });
  const units = { unitsPerJumpForType: () => 1, isotopeUnitIsk: () => 1 };
  const svc = createPopulationService({ store, worldSeed: 7311, clock, settings,
    getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph: F.fakeGraph() }) }),
    listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0,
    generateName, getSurvival: () => units });
  return { svc, clock, settings };
}

const charged = (counters) => (counters["corps.econ.fuel"] || 0) + (counters["corps.econ.fuelUnpaid"] || 0);

function feed(econ, jumps) {
  econ.note(1, rat, { state: STATE.TRAVEL }, false);
  for (let k = 0; k < jumps; k += 1) econ.note(1, traveller, { state: STATE.TRAVEL }, true);
}

module.exports = ({ test, skip }) => {
  test("PF1 population gate fuel: without survival the settle gives the same isk and iskSpent as before; three "
    + "jumps add 3 x units x price to iskSpent; a short balance counts the rest as fuelUnpaid", () => {
    const off = harness(undefined);
    const offline = harness(null);
    for (const h of [off, offline]) feed(h.econ, 3);
    const a = corpRec(1000);
    const b = corpRec(1000);
    off.econ.settle(a);
    offline.econ.settle(b);
    assert.deepStrictEqual([a.isk, a.iskEarned, a.iskSpent], [1100, 100, 0]);
    assert.deepStrictEqual(b, a);
    assert.deepStrictEqual(Object.keys(off.counters).filter((k) => k.includes("fuel")), []);

    const on = harness(fakeSurvival());
    feed(on.econ, 3);
    const c = corpRec(1000);
    on.econ.settle(c);
    const cost = 3 * UNITS * UNIT_ISK;
    assert.deepStrictEqual([c.isk, c.iskEarned, c.iskSpent], [1100 - cost, 100, cost]);
    assert.deepStrictEqual([on.counters["corps.econ.fuel"], on.counters["corps.econ.fuelUnpaid"] || 0], [cost, 0]);

    const poor = harness(fakeSurvival());
    feed(poor.econ, 3);
    const d = corpRec(0);
    poor.econ.settle(d);
    assert.deepStrictEqual([d.isk, d.iskSpent, poor.counters["corps.econ.fuel"],
      poor.counters["corps.econ.fuelUnpaid"]], [0, 100, 100, cost - 100]);

    const noPrice = harness(fakeSurvival(null));
    feed(noPrice.econ, 3);
    const e = corpRec(1000);
    noPrice.econ.settle(e);
    assert.deepStrictEqual([e.isk, e.iskSpent, noPrice.counters["corps.econ.fuelNoPrice"]], [1100, 0, 1]);
  });

  test("PF2 offline catch-up: one note with hops = 5 charges five jumps", () => {
    const h = harness(fakeSurvival());
    h.econ.note(1, traveller, { state: STATE.TRAVEL }, true, 5);
    const rec = corpRec(10000);
    assert.strictEqual(h.econ.settle(rec), true);
    assert.strictEqual(rec.iskSpent, 5 * UNITS * UNIT_ISK);
  });

  test("PF3 catch-up without a known route is capped at maxTripJumps", () => {
    const S = F.settings({ enabled: true });
    const p = { systemId: F.sid(1), destId: F.sid(3), prevId: 0, sinceAt: T0, homeId: F.sid(1),
      archetype: ARCHETYPE.TRADER, intent: INTENT.TRAVEL, state: STATE.TRAVEL };
    const f = rules.fastForward(p, null, T0 + 8 * HOUR, S, F.table(S), undefined);
    assert.strictEqual(f.arrived, true);
    assert.strictEqual(f.hops, S.maxTripJumps);
  });

  const driver = loadDriver();
  const name = "PF4 clock jump of 8 h: catch-up jumps go from the population pass into the corporation tally, at most "
    + "maxTripJumps per pilot";
  if (!driver.ok) {
    skip(name, `no sqlite driver: ${driver.detail || driver.reason}`);
    return;
  }
  test(name, async () => {
    const original = rules.fastForward;
    const hops = [];
    try {
      await F.withStore(driver, async (store) => {
        const a = populationService(store, T0);
        assert.strictEqual(await a.svc.boot(), "running", JSON.stringify(a.svc.getStatus()));
        let t = T0;
        for (; t <= T0 + 2 * HOUR; t += 5 * MIN) {
          a.clock.t = t;
          assert.strictEqual(a.svc.runPass(t).ok, true);
        }
        const before = charged(a.svc.getStatus().counters);
        assert.ok(before > 0, "pilots jump and pay before the clock jump");
        rules.fastForward = (p, _rs, ...rest) => {
          const f = original(p, null, ...rest);
          hops.push(f.hops);
          return f;
        };
        const later = t + 8 * HOUR;
        a.clock.t = later;
        assert.strictEqual(a.svc.runPass(later).ok, true);
        a.svc.stop();
        const paid = charged(a.svc.getStatus().counters) - before;
        const cap = a.settings.maxTripJumps;
        assert.ok(hops.length > 0 && hops.every((h) => h === cap), JSON.stringify(hops));
        assert.ok(paid > 0 && paid <= PILOTS * cap, String(paid));
      });
    } finally {
      rules.fastForward = original;
    }
  });
};
