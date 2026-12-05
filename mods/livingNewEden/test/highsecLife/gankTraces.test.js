"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { createGankRepository } = require("../../lib/highsecLife/gank/repository");
const { createGankFeed, createUnavailableGankFeed, UNKNOWN_GANG_NAME } = require("../../lib/highsecLife/gank/feed");
const { VICTIM_HULL_LABELS, GANK_HULLS, victimHullLabelOf } = require("../../lib/highsecLife/gank/data");
const { HULL_TYPES, HULL_CLASS } = require("../../lib/population/data/hullPools");
const { createKillboardRepository } = require("../../lib/killboard/repository");
const { createGankProjector, gankSettingsOf } = require("../../lib/killboard/gankProjector");
const { buildKbGanksView } = require("../../lib/killboard/views/ganks");
const { startKillboard } = require("../../lib/killboard");
const NS = require("../../lib/news/schema");
const { factsOfGankRows, factOfGankPeriod } = require("../../lib/news/collect/gankFacts");
const { sentenceOf } = require("../../lib/news/fallback");
const { startNews } = require("../../lib/news");
const { boundaryAtOrBefore } = require("../../lib/news/cycle");
const { createJournal } = require("../../lib/persistence/journal");
const { createManualClock } = require("../../lib/util/clock");
const { toGankRumour } = require("../../lib/highsecLife/rumours");
const { pickLine } = require("../../lib/highsecLife/chatter");
const { chatterSettingsOf } = require("../../lib/highsecLife/schema");
const { GANK_NAMED } = require("../../lib/highsecLife/data/chatterLines");
const { classifyEntries, KIND: NK, GANK_AGGREGATE, GANK_EVENT_SETTLED } = require("../../lib/notices/sources");
const { createTail } = require("../../lib/notices/tail");
const { createNoticeRepository } = require("../../lib/notices/repository");
const { formatNoticeLine } = require("../../lib/notices/format");
const { loadDriver, withStore } = require("../notices/storeHelper");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SYS = 30002768;
const SYS2 = 30002769;
const T0 = Date.UTC(2026, 10, 20, 17, 0, 0);
const H = 3600000;
const PLAYER = 90000001;

function tx(store, fn) {
  const r = store.transaction("test", fn);
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

function gang(id, name) {
  return { gang_id: id, name, base_system_id: SYS, empire_faction_id: 500001, sec_milli: -2000, sec_at: T0,
    standing_milli: 0, ganks: 0, kills: 0, state: "ACTIVE", created_at: T0, updated_at: T0, retired_at: null };
}

function event(key, at, o) {
  return { gank_key: key, system_id: SYS, bucket: 1, at, gang_id: 1, victim_pilot_id: 77, victim_identity_key: 5,
    victim_type_id: 20185, victim_class: "FREIGHTER", escorts: 0, gankers: 12, value_isk: 900000000, damage: 1,
    effective_ehp: 1, outcome: "VICTIM_KILLED", mode: "VIRTUAL", field_id: null, ...(o || {}) };
}

function seed(store) {
  const repo = createGankRepository();
  tx(store, (db) => {
    for (const g of [gang(1, "Crimson Reavers"), gang(2, "Iron Wolves")]) assert.ok(repo.insertGangInTx(db, g).ok);
    const rows = [event("g1", T0 + 1000), event("g2", T0 + 2000, { victim_type_id: 648, victim_class: "INDUSTRIAL",
      value_isk: 5000000, gang_id: 2, system_id: SYS2 }), event("g3", T0 + 2000, { outcome: "VICTIM_SURVIVED" }),
    event("g4", T0 + 3000, { mode: "LIVE", gang_id: 9, value_isk: 100 })];
    for (const r of rows) assert.ok(repo.insertEventInTx(db, r).ok);
    return null;
  });
}

const place = (id) => (id === SYS ? { systemName: "Uedama", regionName: "The Forge" } : { systemName: "Sivala",
  regionName: "The Forge" });

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  test("GT0 hull labels cover every industrial, DST and freighter hull and every gank victim hull", () => {
    const classes = [HULL_CLASS.INDUSTRIAL, HULL_CLASS.DST, HULL_CLASS.FREIGHTER];
    for (const [id, t] of Object.entries(HULL_TYPES)) {
      if (classes.includes(t.cls)) assert.strictEqual(VICTIM_HULL_LABELS[id], t.label, `type ${id}`);
    }
    for (const hulls of Object.values(GANK_HULLS)) {
      assert.ok(victimHullLabelOf(hulls.freighter) && victimHullLabelOf(hulls.industrial), JSON.stringify(hulls));
    }
    assert.strictEqual(victimHullLabelOf(1), null);
  });

  needsDriver("GT1 feed: rows after a key in (at, key) order without pilot ids, unknown gang name, window summary, "
    + "unavailable feed refuses", () => withStore(driver, (opened) => {
    const store = opened.store;
    seed(store);
    const feed = createGankFeed();
    const all = tx(store, (db) => feed.listEventsAfterInTx(db, { afterAt: 0, afterKey: "", limit: 10 }));
    assert.deepStrictEqual(all.rows.map((r) => r.gankKey), ["g1", "g2", "g3", "g4"]);
    assert.ok(all.rows.every((r) => !("victimPilotId" in r) && !("victimIdentityKey" in r)));
    assert.deepStrictEqual([all.rows[0].gangName, all.rows[3].gangName], ["Crimson Reavers", UNKNOWN_GANG_NAME]);
    const after = tx(store, (db) => feed.listEventsAfterInTx(db, { afterAt: T0 + 2000, afterKey: "g2", limit: 10 }));
    assert.deepStrictEqual(after.rows.map((r) => r.gankKey), ["g3", "g4"]);
    const sum = tx(store, (db) => feed.summarizeInTx(db, { fromAt: T0, toAt: T0 + 2500, scanLimit: 100 }));
    assert.deepStrictEqual([sum.kills, sum.ganks, sum.valueIsk, sum.topGang.name, sum.topSystemId, sum.truncated],
      [2, 3, 905000000, "Crimson Reavers", SYS, false]);
    const cut = tx(store, (db) => feed.summarizeInTx(db, { fromAt: T0, toAt: T0 + 9000, scanLimit: 2 }));
    assert.deepStrictEqual([cut.kills, cut.truncated], [2, true]);
    assert.strictEqual(createUnavailableGankFeed().listEventsAfterInTx().ok, false);
  }));

  needsDriver("GT2 killboard: projector copies rows once across passes and restarts, a late live row inside the "
    + "overlap is copied once, cursor only moves forward, view lists killed ganks with gang and hull, final blow only "
    + "on a kill, no feed -> deferred, flag off -> no feed reads and no writes", () => withStore(driver, (opened) => {
    const store = opened.store;
    seed(store);
    const repo = createKillboardRepository();
    const G = gankSettingsOf({ ganksEnabled: true }).settings;
    assert.strictEqual(gankSettingsOf({ gankOverlapMs: -1 }).ok, false);
    const counts = {};
    let writes = 0;
    const make = (feed) => createGankProjector({ store, repo, G, rowsCap: 500, getGovernor: () => null,
      getFeed: () => feed, count: (n, v = 1) => {
        counts[n] = (counts[n] || 0) + v;
      }, onWrite: () => {
        writes += 1;
      } });
    const p = make(createGankFeed());
    assert.deepStrictEqual([p.runPass(T0 + 5000).inserted, p.runPass(T0 + 6000).inserted], [4, 0]);
    assert.strictEqual(make(createGankFeed()).runPass(T0 + 7000).inserted, 0, "restart overlap is idempotent");
    assert.strictEqual(writes, 1);
    const cur = tx(store, (db) => repo.readGankCursor(db)).cursor;
    assert.deepStrictEqual([cur.atMs, cur.keyText], [T0 + 3000, "g4"]);
    assert.strictEqual(tx(store, (db) => repo.countGanks(db)).count, 4);
    tx(store, (db) => {
      assert.ok(createGankRepository().insertEventInTx(db, event("g5", T0 + 3000 - 60000, { mode: "LIVE",
        outcome: "VICTIM_SURVIVED" })).ok);
      return null;
    });
    assert.ok(60000 < G.gankOverlapMs);
    const late = make(createGankFeed());
    assert.deepStrictEqual([late.runPass(T0 + 7500).inserted, late.runPass(T0 + 7600).inserted], [1, 0],
      "late live row inside the overlap window is copied once");
    assert.strictEqual(tx(store, (db) => repo.countGanks(db)).count, 5);
    const cur2 = tx(store, (db) => repo.readGankCursor(db)).cursor;
    assert.deepStrictEqual([cur2.atMs, cur2.keyText], [T0 + 3000, "g4"]);
    const none = make(null).runPass(T0 + 8000);
    assert.deepStrictEqual([none.ok, none.deferred, counts["killboard.gankFeedUnavailable"]], [true, true, 1]);
    const view = buildKbGanksView({ store, repo, pageRows: 10, getGovernor: () => null, systemOf: (id) =>
      ({ name: place(id).systemName, security: 0.5 }), cacheVersion: () => "v", hullName: victimHullLabelOf });
    const data = view.getData({ params: {} });
    assert.deepStrictEqual(data.rows.map((r) => [r.at, r.gangName, r.victimHull, r.outcome]),
      [[T0 + 3000, UNKNOWN_GANG_NAME, "Charon", "VICTIM_KILLED"], [T0 + 2000, "Iron Wolves", "Badger", "VICTIM_KILLED"],
        [T0 + 1000, "Crimson Reavers", "Charon", "VICTIM_KILLED"]]);
    const allRows = view.getData({ params: { all: 1 } }).rows;
    assert.strictEqual(allRows.length, 5);
    assert.deepStrictEqual(allRows.filter((r) => r.outcome !== "VICTIM_KILLED").map((r) => r.finalBlow), [null, null]);
    assert.ok(allRows.every((r) => (r.outcome === "VICTIM_KILLED") === (r.finalBlow === "CONCORD")
      && !("victimPilotId" in r)));

    let facadeReads = 0;
    const spyFeed = { listEventsAfterInTx: () => {
      facadeReads += 1;
      return { ok: true, rows: [] };
    } };
    const hs = { get gankFeed() {
      facadeReads += 1;
      return spyFeed;
    } };
    const kb = resolveConfig({ modDir: MOD_DIR, env: {} }).config.killboard;
    const offCtx = { persistence: { store }, get highsecLife() {
      facadeReads += 1;
      return hs;
    } };
    const ganksState = () => tx(store, (db) => [repo.countGanks(db).count, repo.readGankCursor(db).cursor]);
    const before = ganksState();
    const off = startKillboard({ config: { killboard: { ...kb, enabled: true, ganksEnabled: false },
      persistence: { maxRowsPerTransaction: 500 } }, ctx: offCtx, adapter: null, clock: { now: () => T0 + 9000 },
    setTimer: () => ({ cancel() {}, hasRef: () => false }), getHighsecLife: () => {
      facadeReads += 1;
      return hs;
    } });
    assert.ok(off.ok, JSON.stringify(off));
    const offPass = off.killboard.runPassNow();
    assert.ok(!("ganks" in offPass) && !("gankProjector" in off.killboard.getStatus()));
    assert.strictEqual(facadeReads, 0, "flag off never touches the gank feed");
    assert.deepStrictEqual(ganksState(), before);
    off.killboard.stop("test");
  }));

  needsDriver("GT3 news: freighter fact only for a killed freighter over the floor, a repeated window keeps one gkf "
    + "fact, the cycle fact appears once after periodEnd + settle lag, zero kills -> no fact", () =>
    withStore(driver, (opened) => {
      const rows = [{ gankKey: "a", at: T0, systemId: SYS, outcome: "VICTIM_KILLED", victimClass: "FREIGHTER",
        victimTypeId: 20185, valueIsk: 600, gangName: "Crimson Reavers" },
      { gankKey: "b", at: T0, systemId: SYS, outcome: "VICTIM_KILLED", victimClass: "FREIGHTER", victimTypeId: 20185,
        valueIsk: 10, gangName: "x" },
      { gankKey: "c", at: T0, systemId: SYS, outcome: "VICTIM_SURVIVED", victimClass: "FREIGHTER",
        victimTypeId: 20185, valueIsk: 900, gangName: "x" },
      { gankKey: "d", at: T0, systemId: SYS, outcome: "VICTIM_KILLED", victimClass: "INDUSTRIAL", victimTypeId: 648,
        valueIsk: 900, gangName: "x" }];
      const got = factsOfGankRows(rows, { minIsk: 500, place, hullName: victimHullLabelOf });
      assert.deepStrictEqual(got.facts.map((f) => [f.factKey, f.kind, f.weight, f.merge]),
        [["gkf:a", "GANK_FREIGHTER", 30, undefined]]);
      assert.strictEqual(sentenceOf(got.facts[0], "en"),
        "Uedama (The Forge): the Crimson Reavers gang destroyed a Charon before CONCORD arrived.");
      assert.strictEqual(factOfGankPeriod(T0, { ok: true, kills: 0, ganks: 3 }, { place }), null);

      const store = opened.store;
      seed(store);
      const base = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_NEWS_ENABLED: "1" } }).config;
      const config = { ...base, news: { ...base.news, ganksEnabled: true, gankFreighterMinIsk: 1000 } };
      const s = NS.newsSettingsOf(config).settings;
      assert.ok(s.kinds.includes("GANKS_CYCLE") && !NS.newsSettingsOf(base).settings.kinds.includes("GANKS_CYCLE"));
      const end = boundaryAtOrBefore(T0 + s.cycleMs, s);
      assert.ok(end > T0 + 3000 && end - s.cycleMs <= T0, String(end));
      const clock = createManualClock(T0 + 4000);
      const journal = createJournal({ clock, maxPayloadBytes: 8192, maxRows: 500 });
      const hs = { gankFeed: createGankFeed() };
      const started = startNews({ config, clock, setTimer: () => ({ cancel() {}, hasRef: () => false }),
        ctx: { persistence: { ok: true, store, journal }, highsecLife: hs,
          graph: { getGraph: () => ({ ok: true, graph: { getSystem: (id) => ({ name: place(id).systemName,
            regionId: 1 }), getRegionName: () => "The Forge" } }) } } });
      assert.ok(started.ok, JSON.stringify(started));
      const facts = () => tx(store, (db) => db.prepare("SELECT fact_key AS k, merges FROM lne_news_facts "
        + "WHERE fact_key LIKE 'gk%' ORDER BY fact_key").all()).map((r) => [r.k, Number(r.merges)]);
      started.news.runPassNow(T0 + 4000);
      started.news.runPassNow(T0 + 5000);
      assert.deepStrictEqual(facts(), [["gkf:g1", 1]]);
      started.news.runPassNow(end + s.gankSettleLagMs - 1);
      assert.deepStrictEqual(facts(), [["gkf:g1", 1]], "no cycle fact before the settle lag");
      started.news.runPassNow(end + s.gankSettleLagMs);
      started.news.runPassNow(end + s.gankSettleLagMs + 1000);
      assert.deepStrictEqual(facts(), [["gkc:" + end, 1], ["gkf:g1", 1]]);
      const st = started.news.getStatus();
      assert.deepStrictEqual([st.gankFacts, st.gankCycleFacts], [2, 1]);
      started.news.stop("test");
    }));

  test("GT4 rumours: gank details only with the flag, bounded names, named line uses gang and hull", () => {
    const placeOf = () => ({ name: "Uedama", regionName: "The Forge" });
    const plain = toGankRumour({ systemId: SYS, bucket: 1, at: T0, shipsLost: 3 }, placeOf);
    assert.ok(!("gangName" in plain) && !("hullName" in plain));
    const named = toGankRumour({ systemId: SYS, bucket: 1, at: T0, shipsLost: 3, gangName: "Crimson Reavers",
      hullName: "x".repeat(49) }, placeOf);
    assert.deepStrictEqual([named.gangName, named.hullName], ["Crimson Reavers", null]);
    for (const line of GANK_NAMED) {
      assert.ok(/\{gang\}/.test(line.text) && /\{hull\}/.test(line.text), line.text);
    }
    const c = resolveConfig({ modDir: MOD_DIR, env: {} }).config.highsecLife.chatter;
    const C = chatterSettingsOf({ highsecLife: { chatter: { ...c, rumourPermille: 1000 } } }).settings;
    const rumour = { ...toGankRumour({ systemId: SYS, bucket: 1, at: T0, shipsLost: 3, gangName: "Crimson Reavers",
      hullName: "Charon" }, placeOf) };
    const input = (over) => ({ systemId: SYS, slot: 3, seed: 7, speakers: [92000101], lastSpeaker: null,
      place: { systemName: "Uedama", regionName: "The Forge", isHub: false, hubJumps: 5 }, rumours: [rumour],
      recentLineIds: [], C, ...(over || {}) });
    const on = pickLine(input({ gankDetails: true }));
    const off = pickLine(input());
    assert.ok(on.text.includes("Crimson Reavers") && on.text.includes("Charon"), on.text);
    assert.ok(!off.text.includes("Crimson Reavers"), off.text);
    assert.strictEqual(on.rumourKey, off.rumourKey);
  });

  needsDriver("GT5 notices: a live settle with a player victim -> one GANK_VICTIM for the victim, a pilot -> none, "
    + "bad payload skipped, the aggregate is tailed only with kindGank", () => withStore(driver, (opened) => {
    const entry = (journalId, payload) => ({ journalId, createdAt: T0, aggregateType: GANK_AGGREGATE,
      aggregateId: `k${journalId}`, eventType: GANK_EVENT_SETTLED, payload });
    const p = { systemId: SYS, bucket: 1, victimKind: "PLAYER", victimCharacterId: PLAYER, outcome: "VICTIM_KILLED",
      gangId: 1, v: 2 };
    const ctx = { now: T0 + 1000, maxEventAgeMs: H, kinds: new Set([NK.GANK_VICTIM]), sieges: new Map() };
    const r = classifyEntries([entry(1, p), entry(2, { ...p, victimKind: "PILOT", victimCharacterId: null }),
      entry(3, { ...p, outcome: "NOPE" })], new Map(), ctx);
    assert.deepStrictEqual(r.events.map((e) => [e.eventKey, e.kind, e.characterId, e.outcome]),
      [["j:1:GANK_VICTIM", "GANK_VICTIM", PLAYER, "VICTIM_KILLED"]]);
    assert.deepStrictEqual(r.skipped, { BAD_PAYLOAD: 1 });
    assert.strictEqual(classifyEntries([entry(1, p)], new Map(), { ...ctx, kinds: new Set() }).skipped.KIND_OFF, 1);
    assert.ok(formatNoticeLine({ ...r.events[0] }, { systemName: "Uedama" })
      .endsWith("Gankers destroyed your ship in Uedama. CONCORD responded."));

    const base = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_NOTICES_ENABLED: "1" } }).config.notices;
    const seen = [];
    let head = 5;
    const journal = { headId: () => ({ ok: true, headId: head++ }), listAfter: (_db, o) => {
      seen.push(o.aggregateTypes);
      return { ok: true, entries: [], scannedUpTo: o.uptoId };
    } };
    const repo = createNoticeRepository();
    const run = (settings) => {
      const t = createTail({ store: opened.store, journal, repo, settings, enqueue: () => ({ ok: true }),
        getGraph: () => null, getPresence: () => null, listLimit: 10,
        getWorldRepository: () => ({ listSystems: () => ({ ok: true, systems: [], nextAfterSystemId: null }) }) });
      t.bootstrap();
      t.runPass(T0);
    };
    run(base);
    run({ ...base, kindGank: true });
    assert.ok(seen.length >= 2, JSON.stringify(seen));
    assert.ok(!seen[0].includes(GANK_AGGREGATE));
    assert.ok(seen[seen.length - 1].includes(GANK_AGGREGATE));
  }));

  test("GT6 facts: every gank trace key has a compose line and is off by default, migration killboard_ganks "
    + "without gaps, reset policy, config warnings", () => {
    const fs = require("node:fs");
    const { SCHEMA } = require("../../config");
    const { MIGRATIONS, validateMigrations } = require("../../lib/persistence/migrations");
    const { TABLE_POLICY } = require("../../lib/persistence/worldReset");
    const keys = ["killboard.ganksEnabled", "killboard.maxGankRowsPerPass", "killboard.gankOverlapMs",
      "killboard.gankRetentionMs", "killboard.gankPruneMaxRows", "news.ganksEnabled", "news.maxGankRowsPerPass",
      "news.gankLookbackMs", "news.gankFreighterMinIsk", "news.gankPeriodsBack", "news.gankSettleLagMs",
      "news.gankScanLimit", "highsecLife.chatter.gankDetailsEnabled", "notices.kindGank"];
    const rows = keys.map((k) => SCHEMA.find((r) => r.key === k));
    assert.deepStrictEqual(rows.map((r, i) => (r ? r.key : `missing ${keys[i]}`)), keys);
    const compose = fs.readFileSync(path.join(MOD_DIR, "..", "..", "compose.yaml"), "utf8");
    assert.deepStrictEqual(rows.filter((r) => !compose.includes(`${r.env}: \${${r.env}:-}`)).map((r) => r.env), []);
    assert.deepStrictEqual(rows.filter((r) => r.type === "boolean").map((r) => r.default), [false, false, false, false]);
    assert.ok(validateMigrations(MIGRATIONS).ok);
    const m = MIGRATIONS.find((x) => x.name === "killboard_ganks");
    assert.deepStrictEqual([m && m.version, MIGRATIONS.indexOf(m) + 1], [136, 136]);
    assert.deepStrictEqual([TABLE_POLICY.kb_ganks, TABLE_POLICY.kb_gank_cursor], ["WIPE", "WIPE"]);
    const warningsOf = (env) => resolveConfig({ modDir: MOD_DIR, env }).warnings || [];
    const on = { EVEJS_LNE_KILLBOARD_ENABLED: "1", EVEJS_LNE_KILLBOARD_GANKS_ENABLED: "1",
      EVEJS_LNE_NEWS_GANKS_ENABLED: "1", EVEJS_LNE_NOTICES_KIND_GANK: "1" };
    const w = warningsOf(on);
    for (const text of ["killboard.ganksEnabled without", "news.ganksEnabled without", "notices.kindGank without"]) {
      assert.ok(w.some((x) => x.startsWith(text)), text);
    }
    assert.ok(!w.some((x) => x.startsWith("news.maxFactAgeMs=")), "defaults keep the cycle summary");
    assert.ok(warningsOf({ ...on, EVEJS_LNE_NEWS_MAX_FACT_AGE_MS: "3600000" })
      .some((x) => x.startsWith("news.maxFactAgeMs=3600000 below")));
    assert.ok(!w.some((x) => x.startsWith("news.passIntervalMs=")), "default pass is inside the lookback");
    assert.ok(warningsOf({ ...on, EVEJS_LNE_NEWS_PASS_INTERVAL_MS: "1200000", EVEJS_LNE_NEWS_GANK_LOOKBACK_MS: "600000" })
      .some((x) => x.startsWith("news.passIntervalMs=1200000 above news.gankLookbackMs=600000")));
    const live = { ...on, EVEJS_LNE_HIGHSEC_LIFE_GANK_ENABLED: "1", EVEJS_LNE_HIGHSEC_LIFE_GANK_LIVE_ENABLED: "1" };
    assert.ok(!warningsOf(live).some((x) => x.startsWith("killboard.gankOverlapMs=")), "default overlap is enough");
    assert.ok(warningsOf({ ...live, EVEJS_LNE_KILLBOARD_GANK_OVERLAP_MS: "0" })
      .some((x) => x.startsWith("killboard.gankOverlapMs=0 below")));
    assert.deepStrictEqual(warningsOf({}).filter((x) => /gank/i.test(x) && /killboard|news\.|notices\./.test(x)), []);
  });
};
