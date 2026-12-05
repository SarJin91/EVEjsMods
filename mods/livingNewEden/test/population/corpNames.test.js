"use strict";

const assert = require("node:assert");

const { loadDriver } = require("../notices/storeHelper");
const { createPopulationService } = require("../../lib/population/service");
const { createAlliancesService } = require("../../lib/population/alliances/service");
const { alliancesSettingsOf } = require("../../lib/population/alliances/schema");
const { generateName } = require("../../lib/freeCorps/names");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const F = require("./fixture");

const SEED = 91;
const T0 = 1700000000000;
const MIN = 60000;

const CORPS = Object.freeze({ enabled: true, targetCorps: 1, foundPerPass: 1, foundingIntervalMs: 1000,
  maxCorpsPerPass: 4, reviewMs: MIN, scanPerReview: 64, recruitsPerReview: 5, leavePermille: 0, membersMin: 1,
  membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
  dissolveAfterMs: 3 * MIN, retentionMs: 3600000, flushRowsPerSlice: 100, maxNameAttempts: 8 });

const ALLY = Object.freeze({ maxAlliances: 1, corpsPerAllianceMax: 4, minCorps: 2, founderMinMembers: 10,
  foundingIntervalMs: MIN, foundScanPerPass: 64, reviewMs: MIN, maxAlliancesPerPass: 8, scanPerReview: 64,
  recruitsPerReview: 2, leavePermille: 0, joinMaxDistance: 40, leaveMinDistance: 60, nearRegionHops: 0,
  dissolveAfterMs: 5 * MIN, retentionMs: 3600000, relationChangesPerReview: 0, upkeepIskPerCorp: 0 });

function recorder(answers) {
  const calls = [];
  const fn = (spec) => {
    calls.push(spec);
    return answers[Math.min(calls.length, answers.length) - 1];
  };
  return { calls, fn };
}

async function foundOne(driver, orgNameTaken) {
  return F.withStore(driver, async (store) => {
    const clock = { t: T0, now() { return this.t; } };
    const svc = createPopulationService({ store, worldSeed: SEED, clock,
      settings: F.settings({ enabled: true, size: 300, seedRowsPerSlice: 400, flushRowsPerSlice: 400,
        maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 5000, standings: { enabled: true }, corps: CORPS }),
      getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph: F.fakeGraph() }) }),
      listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0,
      generateName, ...(orgNameTaken ? { orgNameTaken } : {}) });
    assert.strictEqual(await svc.boot(), "running");
    assert.strictEqual(svc.corps().step(T0).founded, 1);
    const out = { name: svc.corps().corp(1).name, counters: svc.getStatus().counters };
    svc.stop();
    return out;
  });
}

function fakeCorps() {
  const recs = new Map([1, 2].map((corpId) => [corpId, { corpId, regionId: 10, profile: 0, members: 30,
    allianceId: 0, state: 1 }]));
  return {
    allianceOf: (id) => (recs.has(id) ? recs.get(id).allianceId : 0),
    setAlliance(id, allianceId) {
      recs.get(id).allianceId = allianceId;
      return { ok: true };
    },
    scanOpen(cursor, limit, visit) {
      for (const id of [1, 2]) visit({ ...recs.get(id), homeId: 10 });
      return { next: 0, scanned: 2 };
    },
    isDirty: () => false,
    corp: (id) => (recs.has(id) ? Object.freeze({ ...recs.get(id), homeId: 10 }) : null),
    size: () => recs.size,
  };
}

function foundAlliance(orgNameTaken) {
  const counters = {};
  const svc = createAlliancesService({ S: Object.freeze({ alliances: alliancesSettingsOf({ alliances: { enabled: true,
    ...ALLY } }) }), worldSeed: SEED, corps: fakeCorps(), standings: { distance: (a, b) => Math.abs(a - b) },
  getGraph: () => null, bump: (name, n = 1) => { counters[name] = (counters[name] || 0) + n; }, nowMs: () => 0,
  ...(orgNameTaken ? { orgNameTaken } : {}) });
  svc.load([], [], T0);
  svc.step(T0);
  const row = svc.affiliationRowOf(1);
  return { name: row ? row.name : null, counters };
}

module.exports = ({ test, skip }) => {
  test("ON2 alliance: an EveJS-taken attempt 0 moves to the next name, an unavailable index lets attempt 0 through",
    () => {
      const base = foundAlliance(null);
      assert.ok(base.name, "an alliance is founded without the check");
      const taken = recorder([{ ok: true, taken: true, by: "org" }, { ok: true, taken: false }]);
      const a = foundAlliance(taken.fn);
      assert.deepStrictEqual([taken.calls[0].kind, taken.calls[0].name, typeof taken.calls[0].ticker],
        ["alliance", base.name, "string"]);
      assert.strictEqual(a.name, taken.calls[1].name);
      assert.notStrictEqual(a.name, base.name);
      assert.deepStrictEqual([a.counters["alliances.nameExternalTaken"], a.counters["alliances.nameExternalUnchecked"]],
        [1, undefined]);
      const down = foundAlliance(() => ({ ok: false, reason: "SEAM_UNAVAILABLE" }));
      assert.deepStrictEqual([down.name, down.counters["alliances.nameExternalUnchecked"]], [base.name, 1]);
    });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("ON2 population corporation names", `no sqlite driver: ${driver.detail || driver.reason}`);
    return;
  }

  test("ON2 corporation: an EveJS-taken attempt 0 moves to attempt 1 (corps.nameExternalTaken), an unavailable "
    + "index lets attempt 0 through (corps.nameExternalUnchecked), no dependency = the name of today", async () => {
    const base = await foundOne(driver, null);
    assert.deepStrictEqual([base.counters["corps.nameExternalTaken"], base.counters["corps.nameExternalUnchecked"]],
      [0, 0]);
    const taken = recorder([{ ok: true, taken: true, by: "character" }, { ok: true, taken: false }]);
    const a = await foundOne(driver, taken.fn);
    assert.deepStrictEqual([taken.calls.length, taken.calls[0].kind, taken.calls[0].name, typeof taken.calls[0].ticker],
      [2, "corporation", base.name, "string"]);
    assert.deepStrictEqual([a.name, a.counters["corps.nameExternalTaken"]], [taken.calls[1].name, 1]);
    assert.notStrictEqual(a.name, base.name);
    const down = await foundOne(driver, () => ({ ok: false, reason: "INDEX_FAILED" }));
    assert.deepStrictEqual([down.name, down.counters["corps.nameExternalUnchecked"], down.counters["corps.nameExternalTaken"]],
      [base.name, 1, 0]);
    const threw = await foundOne(driver, () => {
      throw new Error("boom");
    });
    assert.deepStrictEqual([threw.name, threw.counters["corps.nameExternalUnchecked"]], [base.name, 1]);
  });
};
