"use strict";

const assert = require("node:assert");

const { createJournal } = require("../../../lib/persistence/journal");
const { createManualClock } = require("../../../lib/util/clock");
const { createIdGenerator } = require("../../../lib/util/ids");
const { createRng } = require("../../../lib/util/rng");
const { harness: H } = require("../../battle/settlement.test");
const { createStationRepository } = require("../../../lib/stations/stationRepository");
const { HULL_GROUPS } = require("../../../lib/fleets/schema");
const { createCivilService } = require("../../../lib/stations/civil/service");
const S = require("../../../lib/stations/civil/schema");
const { loadDriver, withStore } = require("../../notices/storeHelper");
const F = require("./fixture");

const LIMITS = Object.freeze({ maxPerSystem: 8, maxPerSystemPerFaction: 8, maxPerFaction: 64, maxStations: 2000,
  maxStockItemsPerStation: 256, maxStockQuantity: 1000000000000, maxDeltasPerChange: 32 });

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const run = driver.ok ? test : (name) => skip(name, `no sqlite driver: ${driver.detail}`);

  run("civil-isolation civil rows never show up in the station repository", () => withStore(driver, (opened) => {
    const clock = createManualClock(F.T0);
    const journal = createJournal({ clock, maxPayloadBytes: 4096, maxRows: 500 });
    const registry = F.fakeRegistry();
    const svc = createCivilService({ store: opened.store, journal, registry, settings: F.settings(),
      worldSeed: opened.worldSeed, getGraph: () => F.fakeGraph(),
      corporationOf: (f) => registry.getFaction(f).ownerCorporationId,
      getFaction: () => ({ ok: true, record: { upkeepUnpaidPeriods: 0, resourceUnits: 1000 } }),
      telemetry: { count() {}, gauge() {}, observe() {} }, logger: { log() {} }, nowMs: () => 0 });
    svc.runPass(F.T0);
    svc.runPass(F.T0 + F.HOUR);

    const stations = createStationRepository({ journal, limits: LIMITS, isKnownFaction: () => true,
      hullGroups: HULL_GROUPS });
    const r = opened.store.transaction("t", (db) => {
      const civil = db.prepare(`SELECT system_id FROM ${S.TABLE_NAME}`).all().map((x) => Number(x.system_id));
      return { civil, live: stations.listLiveStations(db), all: stations.countLiveAll(db),
        a: stations.listStationsOfFaction(db, F.EMPIRE_A), b: stations.listStationsOfFaction(db, F.EMPIRE_B),
        bySystem: stations.countLiveBySystem(db, civil) };
    });
    assert.ok(r.ok, JSON.stringify(r));
    const v = r.value;
    assert.ok(v.civil.length >= 6, `civil rows exist: ${v.civil.length}`);
    assert.deepStrictEqual([v.live.ok, v.live.records, v.live.truncated], [true, [], false]);
    assert.deepStrictEqual(v.all, { ok: true, count: 0 });
    assert.deepStrictEqual([v.a.records, v.b.records], [[], []]);
    assert.deepStrictEqual(v.bySystem, { ok: true, rows: [] });
  }));

  run("civil-isolation review snapshot gets civil upkeep counts only, stations and supply unchanged", () =>
    H.withStore(driver, async (reopen) => {
      const R = require("../../strategy/review.test").harness;
      const clock = createManualClock(R.START_MS);
      const controllers = new Map(R.THEATRE.map((id) => [id, R.SANSHA]));
      const shared = { clock, ids: createIdGenerator({ clock, rng: createRng(61) }), graph: R.graphOf(),
        controllers };
      const civil = { getMode: () => "ready", readForUpkeepInTx: () => ({ ok: true, online: 3, anchoring: 1 }) };
      let civilOn = false;
      const seen = [new Map(), new Map()];
      const hooks = { beforeEffect: (d, s) => {
        const into = seen[civilOn ? 1 : 0];
        if (!into.has(s.factionId)) into.set(s.factionId, { upkeep: s.upkeep, stations: s.stations, supply: d.supply });
        return d;
      } };
      const e = await R.bootAll(reopen(), shared, { EVEJS_LNE_STRATEGY_CAMPAIGNS: "none",
        EVEJS_LNE_STRATEGY_MAX_REVIEWS_PER_PASS: "8" },
      { world: R.upkeepWorld(controllers, new Map()), hooks, getCivilStructures: () => (civilOn ? civil : null) });
      await R.passesAt(e, shared, R.START_MS + R.I);
      civilOn = true;
      await R.passesAt(e, shared, R.START_MS + 2 * R.I);
      e.strategy.stop("test");
      assert.ok(seen[0].has(R.AMARR) && seen[1].has(R.AMARR), JSON.stringify(seen.map((m) => [...m.keys()])));
      const [off, on] = seen.map((m) => m.get(R.AMARR));
      assert.ok(!("civilOnline" in off.upkeep) && !("civilAnchoring" in off.upkeep));
      assert.deepStrictEqual([on.upkeep.civilOnline, on.upkeep.civilAnchoring], [3, 1]);
      assert.strictEqual(on.upkeep.stationCount, off.upkeep.stationCount);
      assert.deepStrictEqual(on.stations, off.stations);
      const reach = (s) => [s.anchors, s.bases, s.reachSystems, s.captureJumps, s.captureSystems, s.borderSystems];
      assert.deepStrictEqual(reach(on.supply), reach(off.supply));
      assert.ok(on.supply.captureSystems > 0, "the fixture has a capture reach");
    }));

  run("civil-refineries review snapshot: refinery count reaches snapshot.mining only with a positive permille; "
    + "sites carry secClass only with a non-neutral band weight", async () => {
    const R = require("../../strategy/review.test").harness;
    const civil = { getMode: () => "ready",
      readForUpkeepInTx: () => ({ ok: true, online: 3, anchoring: 1, refineries: 2 }) };
    const firstMining = (env) => H.withStore(driver, async (reopen) => {
      const clock = createManualClock(R.START_MS);
      const shared = { clock, ids: createIdGenerator({ clock, rng: createRng(62) }), graph: R.graphOf(),
        controllers: new Map(R.THEATRE.map((id) => [id, R.SANSHA])) };
      const snaps = [];
      const hooks = { beforeEffect: (d, s) => {
        if (d.factionId === R.SANSHA) snaps.push(s);
        return d;
      } };
      const e = await R.bootAll(reopen(), shared, { EVEJS_LNE_STRATEGY_ACTIVE_FACTIONS: String(R.SANSHA), ...env },
        { mining: true, hooks, getCivilStructures: () => civil });
      await R.passesAt(e, shared, R.START_MS + R.I);
      e.strategy.stop("test");
      assert.ok(snaps.length >= 1, "a Sansha round ran");
      return { mining: snaps[0].mining, graph: shared.graph };
    });
    const off = await firstMining({});
    assert.strictEqual(off.mining.mode, "ready");
    assert.ok(off.mining.sites.length > 0, "the fixture has mining sites");
    assert.ok(!("civilRefineries" in off.mining), "permille 0: no refinery read for mining");
    assert.ok(off.mining.sites.every((s) => !("secClass" in s)), "neutral bands: sites unchanged");
    const on = await firstMining({ EVEJS_LNE_MINING_CIVIL_REFINERY_FLEETS_PERMILLE: "500",
      EVEJS_LNE_MINING_SEC_BAND_HIGHSEC_PERMILLE: "1300" });
    assert.strictEqual(on.mining.civilRefineries, 2);
    assert.deepStrictEqual(on.mining.sites.map((s) => s.secClass),
      on.mining.sites.map((s) => on.graph.getSystem(s.systemId).secClass));
    assert.ok(on.mining.sites.every((s) => typeof s.secClass === "string"), JSON.stringify(on.mining.sites));
  });
};
