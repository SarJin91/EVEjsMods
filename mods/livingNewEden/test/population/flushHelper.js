"use strict";

const assert = require("node:assert");

const { createPopulationService } = require("../../lib/population/service");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const F = require("./fixture");
const { harness: H } = require("./registryWrite.test");

function plain(rows) {
  return rows.map((row) => Object.fromEntries(Object.entries(row)
    .map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v])));
}

function tableDump(store) {
  const r = store.transaction("test.read", (tx) => ({
    pilots: plain(tx.prepare("SELECT * FROM world_npc_pilots ORDER BY pilot_id").all()),
    meta: plain(tx.prepare("SELECT * FROM world_npc_population ORDER BY id").all()),
    regPilots: plain(tx.prepare("SELECT * FROM lne_aff_pilots ORDER BY pilot_id").all()),
    regOrgs: plain(tx.prepare("SELECT * FROM lne_aff_orgs ORDER BY org_id").all()) }));
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

async function bootFlushRun(store, o) {
  const clock = { t: H.T0, now() { return this.t; } };
  const aff = H.startAff(store, clock);
  const perf = { ms: 0 };
  const flushes = [];
  const observed = new Map();
  const logs = [];
  const spy = { limits: store.limits, labelTx: (label) => store.labelTx(label), transaction: (name, fn) => {
    const r = store.transaction(name, fn);
    if (name === "population.flush" && r && r.ok === true) {
      flushes.push(r.value.written);
      perf.ms += (o.rowCostMs || 0) * r.value.written;
    }
    return r;
  } };
  const telemetry = { observe: (name, v) => observed.set(name, (observed.get(name) || []).concat([v])),
    count() {}, gauge() {} };
  const settings = F.settings({ enabled: true, size: o.size, seedRowsPerSlice: 400, flushRowsPerSlice: 400,
    maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 5000, standings: { enabled: true },
    corps: o.corps || { enabled: false }, registryWrite: true, flushTxBudgetMs: o.budgetMs || 0,
    flushRowsMin: o.rowsMin || 100 });
  const svc = createPopulationService({ store: spy, worldSeed: H.SEED, clock, settings, telemetry,
    logger: { log: (line) => logs.push(line) }, nowMs: () => perf.ms, slowOpMs: o.slowOpMs, slowOpLogPerMin: 10,
    getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph: F.fakeGraph() }) }),
    listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(), generateName: H.fakeName,
    getAffiliation: () => aff.aff });
  assert.strictEqual(await svc.boot(), "running", JSON.stringify(svc.getStatus()));
  return { svc, clock, flushes, observed, logs };
}

module.exports = { bootFlushRun, tableDump };
