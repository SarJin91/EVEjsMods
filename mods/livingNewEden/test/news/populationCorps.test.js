"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const NS = require("../../lib/news/schema");
const { sentenceOf } = require("../../lib/news/fallback");
const { startNews } = require("../../lib/news");
const { factsOfPopulationEvents } = require("../../lib/news/collect/populationCorpsFacts");
const { createJournal } = require("../../lib/persistence/journal");
const { createManualClock } = require("../../lib/util/clock");
const { createNewsFeed, NEWS_EVENT } = require("../../lib/population/newsFeed");
const { createAlliancesService } = require("../../lib/population/alliances/service");
const { alliancesSettingsOf, ALLIANCE_STATE } = require("../../lib/population/alliances/schema");
const { createCorpsService } = require("../../lib/population/corps/service");
const { CORP_STATE, FOCUS, OPS_STATE, OPS_CLASS } = require("../../lib/population/corps/schema");
const { STATE, ARCHETYPE } = require("../../lib/population/schema");
const { createPopulationService } = require("../../lib/population/service");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { openStore } = require("../../lib/persistence/store");
const { seedDbFile } = require("../_support/dbTemplate");
const { generateName } = require("../../lib/freeCorps/names");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const { findCompose } = require("../config/composeKeys.test");
const { loadDriver, withStore } = require("../notices/storeHelper");
const F = require("../population/fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SEED = 4711;
const T0 = 1700000000000;
const MIN = 60000;
const MERLIN = 603;
const K = NS.KIND;

const GRAPH = Object.freeze({
  getSystemIds: () => [1, 2, 3, 4],
  getSystem: (id) => ({ regionId: id * 10 }),
  getNeighbors: (id) => [id - 1, id + 1].filter((n) => n >= 1 && n <= 4),
});

const ALLY_BASE = Object.freeze({ maxAlliances: 1, corpsPerAllianceMax: 4, minCorps: 2, founderMinMembers: 10,
  foundingIntervalMs: MIN, foundScanPerPass: 64, reviewMs: MIN, maxAlliancesPerPass: 8, scanPerReview: 64,
  recruitsPerReview: 2, leavePermille: 0, joinMaxDistance: 40, leaveMinDistance: 60, nearRegionHops: 1,
  dissolveAfterMs: 5 * MIN, relationsMax: 6, warsMax: 2, relationDwellMs: 0, relationChangesPerReview: 0,
  napMaxDistance: 30, napPermille: 0, warMinDistance: 70, warPermille: 0, warSizeRatioPermille: 3000,
  warMinMs: 5 * MIN, warMaxMs: 1000 * MIN, peacePermille: 0, upkeepIskPerCorp: 0 });

const corpOf = (corpId, region, profile, allianceId = 0) => ({ corpId, regionId: region, homeId: region / 10,
  profile, members: 30, allianceId, state: 1 });

function fakeCorps(list) {
  const recs = new Map(list.map((c) => [c.corpId, { ...c }]));
  const openIds = () => [...recs.keys()].filter((id) => recs.get(id).state === 1).sort((a, b) => a - b);
  return {
    recs,
    allianceOf: (id) => {
      const r = recs.get(id);
      return r && r.state === 1 ? r.allianceId : 0;
    },
    setAlliance(id, allianceId) {
      const r = recs.get(id);
      if (!r || r.state !== 1) return { ok: false, reason: "NOT_ACTIVE" };
      if (allianceId > 0 && r.allianceId > 0) return { ok: false, reason: "HAS_ALLIANCE" };
      r.allianceId = allianceId;
      return { ok: true };
    },
    scanOpen(cursor, limit, visit) {
      const ids = openIds();
      if (ids.length === 0) return { next: 0, scanned: 0 };
      let i = ids.findIndex((id) => id >= cursor);
      if (i < 0) i = 0;
      let scanned = 0;
      while (scanned < Math.min(limit, ids.length)) {
        const r = recs.get(ids[i]);
        visit({ corpId: r.corpId, members: r.members, profile: r.profile, regionId: r.regionId, homeId: r.homeId,
          allianceId: r.allianceId });
        scanned += 1;
        i = (i + 1) % ids.length;
      }
      return { next: ids[i], scanned };
    },
    isDirty: () => false,
    corp: (id) => (recs.has(id) ? Object.freeze({ ...recs.get(id) }) : null),
    size: () => recs.size,
  };
}

const allianceRow = (allianceId) => ({ allianceId, name: `Test Alliance ${allianceId}`, ticker: `TA${allianceId}`,
  state: ALLIANCE_STATE.ACTIVE, executorCorpId: 0, profile: 0, corps: 0, pilots: 0, seq: 0, foundedAt: T0,
  nextAt: T0, lowSince: 0, endedAt: 0, relChangedAt: 0, isk: 0, iskReceived: 0, iskSpent: 0, version: 1 });

function allianceHarness(over, corpList, rows = []) {
  const S = Object.freeze({ alliances: alliancesSettingsOf({ alliances: { enabled: true, ...ALLY_BASE, ...over } }) });
  const corps = fakeCorps(corpList);
  const events = [];
  const svc = createAlliancesService({ S, worldSeed: SEED, corps, standings: { distance: (a, b) => Math.abs(a - b) },
    getGraph: () => GRAPH, bump: () => {}, metric: () => {}, nowMs: () => 0, onEvent: (e) => events.push(e) });
  assert.strictEqual(svc.load(rows, [], T0).ok, true);
  return { svc, corps, events };
}

const corpsBase = (over) => ({ enabled: true, targetCorps: 0, foundPerPass: 0, foundingIntervalMs: 1000,
  maxCorpsPerPass: 16, reviewMs: MIN, scanPerReview: 64, recruitsPerReview: 0, leavePermille: 0, membersMin: 1,
  membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
  dissolveAfterMs: 3 * MIN, retentionMs: 31536000000, flushRowsPerSlice: 100, maxNameAttempts: 8, ...over });

const corpRow = (corpId, over) => ({ corpId, name: `Corp Row ${corpId}`, ticker: `R${corpId}`, focus: FOCUS.PVE,
  state: CORP_STATE.ACTIVE, homeId: F.sid(8), regionId: 20, profile: 0, ceoPilotId: corpId * 2 - 1, members: 2,
  seq: 0, foundedAt: T0 - MIN, nextAt: T0, lowSince: 0, endedAt: 0, version: 1, ...over });

function corpsHarness(S, corpOfPilot, rows, ctx = null) {
  const graph = F.fakeGraph();
  const table = F.table(S, graph);
  const pos = new Map();
  const corp = new Int32Array(9);
  for (const [id, c] of Object.entries(corpOfPilot)) corp[Number(id)] = c;
  const pilots = { capacity: 8, size: () => 8, has: (id) => id >= 1 && id <= 8, homeOf: () => F.sid(8),
    corpOf: (id) => corp[id], setCorp: (id, c) => { corp[id] = c; }, archetypeOf: () => ARCHETYPE.RATTER,
    systemOf: (id) => pos.get(id) || F.sid(8), stateOf: () => STATE.ACTIVE, shipOf: () => MERLIN };
  const events = [];
  const svc = createCorpsService({ S, worldSeed: SEED, pilots, getTable: () => table, getGraph: () => graph,
    standings: { profileOfPilot: () => 0, distance: () => 0 },
    generateName: ({ corpId }) => ({ name: `Corp ${corpId}`, ticker: `C${corpId % 1000}` }), bump: () => {},
    ...(ctx ? { getContext: () => ctx } : {}), onEvent: (e) => events.push(e) });
  assert.strictEqual(svc.load(rows, T0).ok, true);
  return { svc, pos, events };
}

const hullsOf = (c) => c.hulls.reduce((a, b) => a + b, 0);

const POP_RUN = Object.freeze({ enabled: true, targetCorps: 8, foundPerPass: 2, foundingIntervalMs: 1000,
  maxCorpsPerPass: 8, reviewMs: 10 * MIN, scanPerReview: 64, recruitsPerReview: 10, leavePermille: 50, membersMin: 1,
  membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
  dissolveAfterMs: 3 * MIN, retentionMs: 31536000000, flushRowsPerSlice: 100, maxNameAttempts: 8,
  economy: { enabled: true, upkeepIskPerMember: 200 } });

const ALLY_RUN = Object.freeze({ enabled: true, maxAlliances: 3, minCorps: 2, founderMinMembers: 1,
  foundingIntervalMs: MIN, reviewMs: 10 * MIN, joinMaxDistance: 200, leaveMinDistance: 200, nearRegionHops: 3,
  retentionMs: 31536000000, taxPermille: 300, upkeepIskPerCorp: 500, relationDwellMs: 0, napMaxDistance: 200,
  napPermille: 500, warMinDistance: 0, warPermille: 500, warMinMs: 20 * MIN, peacePermille: 200 });

function withRowsStore(driver, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-popnews-"));
  const file = path.join(tmp, "world.sqlite");
  let store = null;
  return (async () => {
    try {
      seedDbFile(driver, file, { migrations: MIGRATIONS, seed: 1 });
      const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
        busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5, randomSeed: () => 1,
        migrations: MIGRATIONS });
      assert.ok(opened.ok, JSON.stringify(opened));
      store = opened.store;
      return await fn(store);
    } finally {
      if (store) store.close("test_cleanup");
      try {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch (_err) {
      }
    }
  })();
}

function readAll(store, sql) {
  const r = store.transaction("test.read", (tx) => tx.prepare(sql).all()
    .map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v]))));
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

async function simulate(store, newsFeed) {
  const clock = { t: T0, now() { return this.t; } };
  const settings = F.settings({ enabled: true, size: 200, seedRowsPerSlice: 400, flushRowsPerSlice: 400,
    maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 5000, standings: { enabled: true }, corps: POP_RUN,
    alliances: ALLY_RUN });
  const svc = createPopulationService({ store, worldSeed: SEED, clock, settings,
    getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph: F.fakeGraph() }) }),
    listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0,
    generateName, ...(newsFeed ? { newsFeed: true } : {}) });
  assert.strictEqual(await svc.boot(), "running", JSON.stringify(svc.getStatus()));
  for (let t = T0; t <= T0 + 2 * 3600000; t += 5 * MIN) {
    clock.t = t;
    assert.strictEqual(svc.runPass(t).ok, true);
  }
  const feed = svc.corpsNewsAfter(0, 1000);
  svc.stop();
  const counters = svc.getStatus().counters;
  const world = ["SELECT * FROM world_npc_pilots ORDER BY pilot_id", "SELECT * FROM world_npc_corps ORDER BY corp_id",
    "SELECT * FROM world_npc_alliances ORDER BY alliance_id",
    "SELECT * FROM world_npc_alliance_relations ORDER BY a, b"].map((sql) => readAll(store, sql));
  return { feed, counters, world };
}

const PLACE = (id) => ({ systemName: `Sys ${id}`, regionName: "The Forge" });

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  test("PN1 population corps news: the ring drops the oldest events and pages by seq; the collector maps all eight "
    + "kinds to pc: facts, places only claims and skips kinds that are off; English sentences", () => {
    let drops = 0;
    const feed = createNewsFeed({ max: 3, onDrop: () => { drops += 1; } });
    for (let i = 1; i <= 5; i += 1) feed.push({ key: `k${i}`, kind: NEWS_EVENT.HULLS_UP, at: T0 + i, a: "X", n: i });
    feed.push({ key: "", kind: NEWS_EVENT.HULLS_UP, at: T0 });
    assert.deepStrictEqual([feed.size(), drops], [3, 2]);
    const first = feed.listAfter(0, 2);
    assert.deepStrictEqual([first.events.map((e) => e.key), first.next, first.dropped], [["k3", "k4"], 4, 2]);
    const second = feed.listAfter(first.next, 2);
    assert.deepStrictEqual([second.events.map((e) => e.key), second.next, second.dropped], [["k5"], 5, 0]);
    assert.deepStrictEqual([feed.listAfter(5, 2).events.length, feed.listAfter(5, 2).next], [0, 5]);
    assert.deepStrictEqual(feed.listAfter(99, 10).events.map((e) => e.key), ["k3", "k4", "k5"]);

    const ev = [
      { key: "paf:1:5", kind: K.POP_ALLIANCE_FOUNDED, at: 5, a: "Red Dawn", n: 3 },
      { key: "pad:1:9", kind: K.POP_ALLIANCE_DISSOLVED, at: 9, a: "Red Dawn" },
      { key: "paw:1:2:6", kind: K.POP_ALLIANCE_WAR, at: 6, a: "Red Dawn", b: "Blue Sky" },
      { key: "pap:1:2:6", kind: K.POP_ALLIANCE_PEACE, at: 8, a: "Red Dawn", b: "Blue Sky" },
      { key: "pcw:3:30001:7", kind: K.POP_CORP_CLAIM_WON, at: 7, systemId: 30001, a: "Iron Hands" },
      { key: "pcl:3:30001:7", kind: K.POP_CORP_CLAIM_LOST, at: 9, systemId: 30001, a: "Iron Hands" },
      { key: "pch:3:4", kind: K.POP_CORP_HULLS_UP, at: 7, a: "Iron Hands", n: 20, m: 30 },
      { key: "pch:3:5", kind: K.POP_CORP_HULLS_DOWN, at: 8, a: "Iron Hands", n: 25, m: 5 },
      { key: "pcl:4:0:1", kind: K.POP_CORP_CLAIM_LOST, at: 9, systemId: 0, a: "No System" },
    ];
    const all = factsOfPopulationEvents(ev, { place: PLACE, kinds: NS.POP_CORPS_KINDS });
    assert.strictEqual(all.skipped, 1);
    assert.deepStrictEqual(all.facts.map((f) => [f.factKey, f.kind, f.systemId, f.weight]), [
      ["pc:paf:1:5", K.POP_ALLIANCE_FOUNDED, null, 35], ["pc:pad:1:9", K.POP_ALLIANCE_DISSOLVED, null, 40],
      ["pc:paw:1:2:6", K.POP_ALLIANCE_WAR, null, 60], ["pc:pap:1:2:6", K.POP_ALLIANCE_PEACE, null, 45],
      ["pc:pcw:3:30001:7", K.POP_CORP_CLAIM_WON, 30001, 50], ["pc:pcl:3:30001:7", K.POP_CORP_CLAIM_LOST, 30001, 45],
      ["pc:pch:3:4", K.POP_CORP_HULLS_UP, null, 25], ["pc:pch:3:5", K.POP_CORP_HULLS_DOWN, null, 30]]);
    assert.deepStrictEqual(all.facts.map((f) => sentenceOf(f, "en")), [
      "Red Dawn, a new alliance of 3 corporations, has been founded.",
      "The alliance Red Dawn has dissolved.",
      "Red Dawn is at war with Blue Sky. Member corporations are arming.",
      "The war between Red Dawn and Blue Sky is over.",
      "Sys 30001 (The Forge): Iron Hands claimed the system.",
      "Sys 30001 (The Forge): Iron Hands lost its claim on the system.",
      "Iron Hands added 20 hulls to its stock (30 in total).",
      "Iron Hands lost 25 hulls from its stock (5 left)."]);
    const onlyHulls = factsOfPopulationEvents(ev, { place: PLACE, kinds: [K.POP_CORP_HULLS_UP, K.POP_CORP_HULLS_DOWN] });
    assert.deepStrictEqual([onlyHulls.facts.length, onlyHulls.skipped], [2, 7]);
  });

  needsDriver("PN2 population corps news: alliances emit founded, war, peace and dissolved, corps ops emit claim won "
    + "and lost, the hull stock emits up and down past the threshold; flag off = no feed and the world bit for bit",
  async () => {
    const life = allianceHarness({}, [corpOf(1, 10, 0), corpOf(2, 10, 5), corpOf(3, 10, 10), corpOf(4, 20, 15)]);
    life.svc.step(T0);
    const name = life.svc.view(1).name;
    assert.deepStrictEqual(life.events.map((e) => [e.key, e.kind, e.a]), [[`paf:1:${T0}`, K.POP_ALLIANCE_FOUNDED, name]]);
    assert.ok(life.events[0].n >= 2);
    for (const r of life.corps.recs.values()) if (r.allianceId === 1) r.state = 2;
    let t = T0 + MIN;
    for (; life.svc.view(1).state === ALLIANCE_STATE.ACTIVE && t < T0 + 30 * MIN; t += MIN) life.svc.step(t);
    const gone = life.events.filter((e) => e.kind === K.POP_ALLIANCE_DISSOLVED);
    assert.deepStrictEqual(gone.map((e) => [e.key, e.a]), [[`pad:1:${t - MIN}`, name]]);

    const rel = allianceHarness({ maxAlliances: 2, minCorps: 1, leaveMinDistance: 200, relationChangesPerReview: 1,
      warPermille: 1000, peacePermille: 1000 }, [corpOf(1, 10, 0, 1), corpOf(2, 10, 0, 1), corpOf(3, 10, 150, 2),
      corpOf(4, 10, 150, 2)], [allianceRow(1), allianceRow(2)]);
    rel.svc.step(T0);
    rel.svc.step(T0 + 5 * MIN);
    assert.deepStrictEqual(rel.events.slice(0, 2).map((e) => [e.key, e.kind, e.a, e.b]), [
      [`paw:1:2:${T0}`, K.POP_ALLIANCE_WAR, "Test Alliance 1", "Test Alliance 2"],
      [`pap:1:2:${T0}`, K.POP_ALLIANCE_PEACE, "Test Alliance 1", "Test Alliance 2"]]);

    const opsS = F.settings({ enabled: true, context: { enabled: true }, standings: { enabled: true },
      corps: corpsBase({ ops: { enabled: true, minMembers: 2, minBorderJumps: 1, presenceJumps: 0, minPresence: 2,
        claimReviews: 2, holdGraceReviews: 2, stagingMaxReviews: 10, cooldownMs: 2 * MIN } }) });
    const classes = new Map();
    const ops = corpsHarness(opsS, { 1: 1, 2: 1 }, [corpRow(1)],
      { opsClassOf: (id) => (classes.has(id) ? classes.get(id) : OPS_CLASS.FREE) });
    ops.svc.step(T0);
    ops.svc.step(T0 + MIN);
    ops.pos.set(1, F.sid(11));
    ops.pos.set(2, F.sid(11));
    for (let i = 2; i <= 4; i += 1) ops.svc.step(T0 + i * MIN);
    assert.strictEqual(ops.svc.corp(1).opsState, OPS_STATE.HOLDING);
    const since = ops.svc.corp(1).opsSince;
    classes.set(F.sid(11), OPS_CLASS.PIRATE);
    ops.svc.step(T0 + 5 * MIN);
    assert.deepStrictEqual(ops.events.map((e) => [e.key, e.kind, e.systemId, e.a]), [
      [`pcw:1:${F.sid(11)}:${since}`, K.POP_CORP_CLAIM_WON, F.sid(11), "Corp Row 1"],
      [`pcl:1:${F.sid(11)}:${since}`, K.POP_CORP_CLAIM_LOST, F.sid(11), "Corp Row 1"]]);

    const econ = { enabled: true, orePerActivity: "10,20,30", iskPerActivity: "1000,2000,3000", iskPerTrade: 500,
      corpTaxPermille: 100, upkeepIskPerMember: 10, hullIskCost: "100,300,900,0,0,0,0,0,0,0,0,0" };
    const faction = { enabled: true, refineYieldPermille: 500, buildsPerReview: 2,
      hullMineralCost: "40,0,0,0,0,0,0,0,0,0,0,0", oreSellIsk: "1,2,3", mineralSellIsk: 2, marketTaxPermille: 100,
      rearmBelowPermille: 500, rearmDonePermille: 1000, stockpileAboveIsk: 10000, growRecruitPermille: 1500 };
    const hullS = (min) => F.settings({ enabled: true, standings: { enabled: true },
      corps: corpsBase({ economy: econ, smallFaction: faction, newsHullDeltaMin: min }) });
    const members = { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1 };
    const stock = corpRow(1, { members: 6, ceoPilotId: 1, isk: 1000, minerals: 1000 });
    const h = corpsHarness(hullS(2), members, [stock]);
    h.svc.step(T0);
    assert.deepStrictEqual(h.events, [], "the first review only records the base");
    const base = hullsOf(h.svc.corp(1));
    h.svc.step(T0 + MIN);
    const up = hullsOf(h.svc.corp(1));
    assert.ok(up - base >= 2, `${base} -> ${up}`);
    for (let p = 1; p <= 4; p += 1) h.svc.reshipHull(p, MERLIN, [MERLIN]);
    h.svc.step(T0 + 2 * MIN);
    const down = hullsOf(h.svc.corp(1));
    assert.ok(up - down >= 2, `${up} -> ${down}`);
    assert.deepStrictEqual(h.events.map((e) => [e.kind, e.a, e.n, e.m]), [
      [K.POP_CORP_HULLS_UP, "Corp Row 1", up - base, up], [K.POP_CORP_HULLS_DOWN, "Corp Row 1", up - down, down]]);
    assert.ok(h.events.every((e) => /^pch:1:\d+$/.test(e.key)) && h.events[0].key !== h.events[1].key);
    const quiet = corpsHarness(hullS(1000), members, [stock]);
    for (let i = 0; i < 3; i += 1) quiet.svc.step(T0 + i * MIN);
    assert.deepStrictEqual(quiet.events, []);

    let off = null;
    await withRowsStore(driver, async (store) => {
      off = await simulate(store, false);
    });
    await withRowsStore(driver, async (store) => {
      const on = await simulate(store, true);
      assert.deepStrictEqual(off.feed, { ok: false, reason: "NEWS_FEED_OFF" });
      assert.strictEqual(on.feed.ok, true, JSON.stringify(on.feed));
      assert.ok(on.feed.events.some((e) => e.kind === K.POP_ALLIANCE_FOUNDED), JSON.stringify(on.feed.events));
      assert.deepStrictEqual(on.world, off.world);
      assert.deepStrictEqual(on.counters, off.counters);
      assert.strictEqual(off.counters["corps.newsDropped"], 0);
    });
  });

  needsDriver("PN3 population corps news pass: one fact per event, a news restart rereads the ring without "
    + "duplicates; flag off = no part and no kinds; defaults, W372, compose and both .env.example", () =>
    withStore(driver, (opened) => {
      const store = opened.store;
      const env0 = { EVEJS_DATA_ROOT: os.tmpdir() };
      const base = resolveConfig({ modDir: MOD_DIR, env: { ...env0, EVEJS_LNE_NEWS_ENABLED: "1" } }).config;
      const pop = base.population;
      const config = { ...base, news: { ...base.news, populationCorpsEnabled: true },
        population: { ...pop, corps: { ...pop.corps, enabled: true, ops: { ...pop.corps.ops, enabled: true } },
          alliances: { ...pop.alliances, enabled: true } } };
      const s = NS.newsSettingsOf(config).settings;
      assert.deepStrictEqual(NS.POP_CORPS_KINDS.filter((k) => !s.kinds.includes(k)), []);
      assert.deepStrictEqual(NS.POP_CORPS_KINDS.filter((k) => NS.newsSettingsOf(base).settings.kinds.includes(k)), []);
      const corpsOnly = { ...config, population: { ...pop, corps: { ...pop.corps, enabled: true } } };
      assert.deepStrictEqual(NS.newsSettingsOf(corpsOnly).settings.kinds.filter((k) => NS.POP_CORPS_KINDS.includes(k)),
        [K.POP_CORP_HULLS_UP, K.POP_CORP_HULLS_DOWN]);

      const ring = createNewsFeed({ max: 16 });
      ring.push({ key: `paf:1:${T0}`, kind: K.POP_ALLIANCE_FOUNDED, at: T0, a: "Red Dawn", n: 2 });
      ring.push({ key: `paw:1:2:${T0}`, kind: K.POP_ALLIANCE_WAR, at: T0, a: "Red Dawn", b: "Blue Sky" });
      ring.push({ key: `pcw:3:30001:${T0}`, kind: K.POP_CORP_CLAIM_WON, at: T0, systemId: 30001, a: "Iron Hands" });
      const reads = [];
      const population = { corpsNewsAfter: (after, limit) => {
        reads.push([after, limit]);
        return { ok: true, ...ring.listAfter(after, limit) };
      } };
      const graph = { getGraph: () => ({ ok: true, graph: { getSystem: (id) => ({ name: `Sys ${id}`, regionId: 1 }),
        getRegionName: () => "The Forge" } }) };
      const facts = () => {
        const r = store.transaction("test", (db) => db.prepare("SELECT fact_key AS k, merges FROM lne_news_facts "
          + "WHERE fact_key LIKE 'pc:%' ORDER BY fact_key").all());
        assert.ok(r.ok, JSON.stringify(r));
        return r.value.map((x) => [x.k, Number(x.merges)]);
      };
      const start = (cfg, ctxPop) => {
        const clock = createManualClock(T0);
        const journal = createJournal({ clock, maxPayloadBytes: 8192, maxRows: 500 });
        const started = startNews({ config: cfg, clock, setTimer: () => ({ cancel() {}, hasRef: () => false }),
          ctx: { persistence: { ok: true, store, journal }, graph, population: ctxPop } });
        assert.ok(started.ok, JSON.stringify(started));
        return started.news;
      };
      const want = [[`pc:paf:1:${T0}`, 1], [`pc:pcw:3:30001:${T0}`, 1], [`pc:paw:1:2:${T0}`, 1]].sort();
      const first = start(config, population);
      const p1 = first.runPassNow(T0 + 1000);
      assert.deepStrictEqual([p1.populationCorps.facts, facts()], [3, want], JSON.stringify(p1));
      assert.strictEqual(first.runPassNow(T0 + 2000).populationCorps.events, 0);
      assert.strictEqual(first.getStatus().populationCorpsFacts, 3);
      first.stop("test");
      const again = start(config, population);
      const p2 = again.runPassNow(T0 + 3000);
      assert.deepStrictEqual([p2.populationCorps.events, facts()], [3, want], "the restart reread is idempotent");
      assert.strictEqual(again.getStatus().populationCorpsFacts || 0, 0);
      assert.deepStrictEqual(reads.map((x) => x[0]), [0, 3, 0]);
      const gone = again.runPassNow(T0 + 4000);
      again.stop("test");
      assert.ok(gone.populationCorps.ok);
      const lost = start(config, { corpsNewsAfter: () => ({ ok: false, reason: "NOT_RUNNING" }) });
      assert.deepStrictEqual(lost.runPassNow(T0 + 5000).populationCorps,
        { ok: true, deferred: true, reason: "NOT_RUNNING" });
      assert.strictEqual(lost.getStatus().populationCorpsFeedUnavailable, 1);
      lost.stop("test");
      let called = 0;
      const offNews = start(base, { corpsNewsAfter: () => { called += 1; return { ok: true, events: [], next: 0 }; } });
      assert.ok(!("populationCorps" in offNews.runPassNow(T0 + 6000)));
      offNews.stop("test");
      assert.strictEqual(called, 0);

      const def = resolveConfig({ modDir: MOD_DIR, env: env0 });
      assert.deepStrictEqual([def.config.news.populationCorpsEnabled, def.config.news.maxPopulationCorpsEventsPerPass,
        def.config.population.corps.newsFeedMax, def.config.population.corps.newsHullDeltaMin], [false, 50, 256, 20]);
      assert.ok(!def.warnings.some((x) => x.includes("(W372)")));
      const flag = "EVEJS_LNE_NEWS_POPULATION_CORPS_ENABLED";
      const w = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [flag]: "1" } });
      assert.ok(w.warnings.some((x) => x.includes("(W372)")), w.warnings.join(" | "));
      const ok = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [flag]: "1", EVEJS_LNE_POPULATION_ENABLED: "1",
        EVEJS_LNE_POPULATION_CORPS_ENABLED: "1" } });
      assert.ok(!ok.warnings.some((x) => x.includes("(W372)")), ok.warnings.join(" | "));

      const keys = [flag, "EVEJS_LNE_NEWS_MAX_POPULATION_CORPS_EVENTS_PER_PASS",
        "EVEJS_LNE_POPULATION_CORPS_NEWS_FEED_MAX", "EVEJS_LNE_POPULATION_CORPS_NEWS_HULL_DELTA_MIN"];
      const modEnv = fs.readFileSync(path.join(MOD_DIR, ".env.example"), "utf8");
      assert.deepStrictEqual(keys.filter((k) => !modEnv.includes(`# ${k}=`)), []);
      const composeFile = findCompose();
      if (composeFile) {
        const compose = fs.readFileSync(composeFile, "utf8");
        assert.deepStrictEqual(keys.filter((k) => !compose.includes(`${k}: \${${k}:-}`)), []);
        const rootEnv = fs.readFileSync(path.join(path.dirname(composeFile), ".env.example"), "utf8");
        assert.deepStrictEqual(keys.filter((k) => !rootEnv.includes(`# ${k}=`)), []);
      }
    }));
};
