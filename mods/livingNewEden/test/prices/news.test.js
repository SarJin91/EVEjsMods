"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { loadDriver, withStore } = require("../notices/storeHelper");
const { createManualClock } = require("../../lib/util/clock");
const { createJournal } = require("../../lib/persistence/journal");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { TABLE_POLICY, ACTION } = require("../../lib/persistence/worldReset");
const { createStationRepository } = require("../../lib/stations/stationRepository");
const { addRowsInTx } = require("../../lib/lossReplacement/ledgerRepository");
const { startLossReplacement } = require("../../lib/lossReplacement");
const { startPrices } = require("../../lib/economy/prices");
const { DAY_MS, INDEX_TABLE, DAYS_TABLE, NEWS_TABLE } = require("../../lib/economy/prices/schema");
const newsFeed = require("../../lib/economy/prices/newsFeed");
const { startNews } = require("../../lib/news");
const { sentenceOf } = require("../../lib/news/fallback");
const { factsOfPriceEvents } = require("../../lib/news/collect/priceFacts");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = 1760000000000;
const TODAY = Math.floor(T0 / DAY_MS);
const REGION = 10000043;
const SYSTEM = 30004759;
const REGION_NAME = "Domain";
const GRAPH = Object.freeze({ getSystem: (id) => (id === SYSTEM ? { regionId: REGION, name: "Amarr" } : null),
  getRegionName: (id) => (id === REGION ? REGION_NAME : null) });
const NO_TIMER = () => ({ cancel() {}, hasRef: () => false });

function tx(store, fn) {
  const r = store.transaction("test", fn);
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

function resolved(extra) {
  const r = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(),
    EVEJS_LNE_LOSS_REPLACEMENT_ENABLED: "1", EVEJS_LNE_PRICES_ENABLED: "1", EVEJS_LNE_PRICES_NEWS_ENABLED: "1",
    EVEJS_LNE_PRICES_SMOOTHING_PERMILLE: "1000", EVEJS_LNE_PRICES_MAX_STEP_PERMILLE: "5000", ...extra } });
  assert.deepStrictEqual(r.errors, []);
  return r.config;
}

function seed(store) {
  tx(store, (db) => {
    db.prepare(`INSERT INTO world_stations (station_id, kind, system_id, owner_faction_id, owner_corporation_id,
      state, origin, created_at, updated_at, version) VALUES ('st-b', 'upwell', ?, 500001, 1000001, 'ONLINE', 'built',
      ?, ?, 1)`).run(SYSTEM, T0, T0);
    db.prepare(`INSERT INTO world_station_stock (station_id, item_kind, item_key, quantity, updated_at)
      VALUES ('st-b', 'mineral', 'type:34', 1000, ?)`).run(T0);
    db.prepare(`INSERT INTO ${INDEX_TABLE} (region_id, commodity, index_permille, target_permille, supply_permille,
      demand_permille, war_permille, pass_bucket, updated_at, version) VALUES (?, 'ammo', 2000, 2000, 0, 0, 0, 0, 0, 1)`)
      .run(REGION);
  });
  tx(store, (db) => addRowsInTx(db, [
    { day: TODAY, actor: "faction", regionId: REGION, hull: "frigate", lost: 20, lostIsk: 10000000000 },
    { day: TODAY, actor: "population", regionId: REGION, hull: "FRIGATE", lost: 5, lostIsk: 0 }], T0));
}

function boot(store, clock, cfg) {
  const lr = startLossReplacement({ config: cfg, persistence: { ok: true, store }, clock, setTimer: NO_TIMER,
    getGraph: () => GRAPH });
  assert.strictEqual(lr.ok, true, JSON.stringify(lr));
  const repo = createStationRepository({ journal: createJournal({ clock, maxPayloadBytes: 8192, maxRows: 500 }),
    limits: { maxPerSystem: 10, maxPerSystemPerFaction: 10, maxPerFaction: 100, maxStations: 100,
      maxStockItemsPerStation: 100, maxStockQuantity: 1000000000, maxDeltasPerChange: 32 },
    isKnownFaction: () => true, hullGroups: ["frigate"] });
  const started = startPrices({ config: cfg, persistence: { ok: true, store }, clock, setTimer: NO_TIMER,
    nowMs: () => 0, getLossReplacement: () => lr.lossReplacement, getStationRepository: () => repo,
    getGraph: () => GRAPH });
  assert.strictEqual(started.ok, true, JSON.stringify(started));
  return started.prices;
}

const rowsOf = (store, table) => tx(store, (db) => db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).all());
const newsRows = (store) => tx(store, (db) => db.prepare(`SELECT seq, fact_key, region_id, commodity, day, kind,
  from_permille, to_permille, delta_permille, at FROM ${NEWS_TABLE} ORDER BY seq`).all());
const resetIndex = (store, commodity, value) => tx(store, (db) => db.prepare(`UPDATE ${INDEX_TABLE}
  SET index_permille = ? WHERE region_id = ? AND commodity = ?`).run(value, REGION, commodity));

function expectedFacts(store, threshold) {
  return rowsOf(store, DAYS_TABLE).map((d) => ({ d, delta: Math.trunc(((d.close_permille - d.open_permille) * 1000)
    / d.open_permille) })).filter((x) => Math.abs(x.delta) >= threshold)
    .map((x) => [x.d.commodity, x.d.open_permille, x.d.close_permille, x.delta]).sort();
}

function candidate(commodity, deltaPermille) {
  return { regionId: REGION, commodity, day: TODAY, kind: deltaPermille > 0 ? "PRICE_SPIKE" : "PRICE_CRASH",
    fromPermille: 1000, toPermille: 1000 + deltaPermille, deltaPermille };
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("SDP39-SDP42 price news on SQLite", `no SQLite driver: ${driver.detail}`);
    return;
  }

  test("SDP39 a day move past the threshold writes one spike or crash fact; a smaller move none; news off keeps "
    + "the index and day rows bit for bit and writes no fact; migration 153 WIPE", () => {
    const m = MIGRATIONS.find((x) => x.version === 153);
    assert.ok(m && m.name === "price-news");
    assert.strictEqual(TABLE_POLICY[NEWS_TABLE], ACTION.WIPE);
    let on = null;
    withStore(driver, (opened) => {
      const s = opened.store;
      const clock = createManualClock(T0);
      seed(s);
      const prices = boot(s, clock, resolved());
      const r = prices.runPass();
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      const news = newsRows(s);
      const want = expectedFacts(s, 250);
      assert.deepStrictEqual(news.map((n) => [n.commodity, n.from_permille, n.to_permille, n.delta_permille]).sort(),
        want);
      const spike = news.find((n) => n.commodity === "hull:frigate");
      assert.deepStrictEqual([spike.fact_key, spike.kind, spike.from_permille, spike.to_permille, spike.delta_permille,
        spike.day, spike.at], [`price:${REGION}:hull:frigate:${TODAY}:PRICE_SPIKE`, "PRICE_SPIKE", 1000, 1310, 310,
        TODAY, T0]);
      const crash = news.find((n) => n.commodity === "ammo");
      assert.deepStrictEqual([crash.fact_key, crash.kind, crash.from_permille],
        [`price:${REGION}:ammo:${TODAY}:PRICE_CRASH`, "PRICE_CRASH", 2000]);
      assert.ok(crash.delta_permille <= -250, String(crash.delta_permille));
      const small = rowsOf(s, DAYS_TABLE).filter((d) => d.open_permille !== d.close_permille
        && Math.abs(d.close_permille - d.open_permille) * 1000 < 250 * d.open_permille);
      assert.ok(small.length > 0, "a move below the threshold exists");
      assert.ok(small.every((d) => !news.some((n) => n.commodity === d.commodity)));
      assert.deepStrictEqual([r.news.inserted, prices.getStatus().counters.newsFacts], [news.length, news.length]);
      on = [rowsOf(s, INDEX_TABLE), rowsOf(s, DAYS_TABLE)];
    });
    withStore(driver, (opened) => {
      const s = opened.store;
      seed(s);
      const prices = boot(s, createManualClock(T0), resolved({ EVEJS_LNE_PRICES_NEWS_ENABLED: "0" }));
      const r = prices.runPass();
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      assert.ok(!("news" in r));
      assert.deepStrictEqual([rowsOf(s, INDEX_TABLE), rowsOf(s, DAYS_TABLE)], on);
      assert.deepStrictEqual(newsRows(s), []);
      assert.strictEqual(prices.newsAfter(0, 10).reason, "PRICES_NEWS_OFF");
      assert.strictEqual(prices.getStatus().counters.newsFacts, 0);
    });
  });

  test("SDP40 cooldown 3 holds the same region and commodity on D+1 and D+2 and lets D+3 through; cooldown 0 "
    + "never doubles a key on a second pass of the same day", () => {
    withStore(driver, (opened) => {
      const s = opened.store;
      const clock = createManualClock(T0);
      seed(s);
      const prices = boot(s, clock, resolved());
      assert.ok(prices.runPass().ok);
      const frigates = () => newsRows(s).filter((n) => n.commodity === "hull:frigate").map((n) => n.day);
      assert.deepStrictEqual(frigates(), [TODAY]);
      const held = [];
      for (let d = 1; d <= 3; d += 1) {
        resetIndex(s, "hull:frigate", 1000);
        clock.advance(DAY_MS);
        const r = prices.runPass();
        assert.ok(r.ok, JSON.stringify(r));
        held.push(r.news.cooldown);
      }
      assert.deepStrictEqual([frigates(), held], [[TODAY, TODAY + 3], [1, 1, 0]]);
      assert.strictEqual(prices.getStatus().counters.newsCooldown, 2);
    });
    withStore(driver, (opened) => {
      const s = opened.store;
      const clock = createManualClock(T0);
      seed(s);
      const cfg = resolved({ EVEJS_LNE_PRICES_NEWS_COOLDOWN_DAYS: "0" });
      const prices = boot(s, clock, cfg);
      assert.ok(prices.runPass().ok);
      const before = newsRows(s);
      resetIndex(s, "hull:frigate", 1000);
      clock.advance(cfg.prices.passMs);
      assert.strictEqual(Math.floor(clock.now() / DAY_MS), TODAY);
      const r = prices.runPass();
      assert.deepStrictEqual([r.ok, r.news.inserted, r.news.cooldown], [true, 0, 0]);
      assert.deepStrictEqual(newsRows(s), before);
    });
  });

  test("SDP41 newsAfter pages by seq with next and drops facts before minAt; a news pass reads the prices feed, "
    + "a restart rereads it into one fact per key; the English sentence", () => {
    withStore(driver, (opened) => {
      const s = opened.store;
      const clock = createManualClock(T0);
      seed(s);
      const cfg = resolved({ EVEJS_LNE_NEWS_ENABLED: "1" });
      const prices = boot(s, clock, cfg);
      assert.ok(prices.runPass().ok);
      const all = newsRows(s);
      assert.ok(all.length >= 2, JSON.stringify(all));
      const page = prices.newsAfter(0, 1);
      assert.deepStrictEqual([page.ok, page.events.map((e) => e.seq), page.next], [true, [all[0].seq], all[0].seq]);
      assert.deepStrictEqual(page.events[0].key, all[0].fact_key);
      const rest = prices.newsAfter(page.next, 50);
      assert.deepStrictEqual([rest.events.map((e) => e.seq), rest.next], [all.slice(1).map((n) => n.seq),
        all[all.length - 1].seq]);
      const none = prices.newsAfter(rest.next, 50);
      assert.deepStrictEqual([none.events, none.next], [[], rest.next]);
      assert.deepStrictEqual(prices.newsAfter(0, 50, T0 + 1).events, []);
      assert.strictEqual(prices.newsAfter(0, 50, T0).events.length, all.length);
      assert.strictEqual(prices.newsAfter(-1, 5).reason, "PRICES_INVALID_INPUT");
      const view = prices.viewData();
      assert.deepStrictEqual([view.available, view.news.length, view.cells[0].region, view.movers24h.length > 0],
        [true, all.length, REGION_NAME, true], JSON.stringify(view));
      assert.strictEqual(prices.viewCacheKey(), `px1:${Math.floor(T0 / cfg.prices.passMs)}`);

      const reads = [];
      const feed = { newsAfter: (after, limit, minAt) => {
        reads.push([after, minAt]);
        return prices.newsAfter(after, limit, minAt);
      } };
      const facts = () => tx(s, (db) => db.prepare("SELECT fact_key AS k FROM lne_news_facts WHERE fact_key LIKE "
        + "'price:%' ORDER BY fact_key").all()).map((x) => x.k);
      const start = () => {
        const nc = createManualClock(T0);
        const journal = createJournal({ clock: nc, maxPayloadBytes: 8192, maxRows: 500 });
        const started = startNews({ config: cfg, clock: nc, setTimer: NO_TIMER,
          ctx: { persistence: { ok: true, store: s, journal }, graph: { getGraph: () => ({ ok: true, graph: GRAPH }) },
            prices: feed } });
        assert.ok(started.ok, JSON.stringify(started));
        return started.news;
      };
      const want = all.map((n) => n.fact_key).sort();
      const first = start();
      const p1 = first.runPassNow(T0 + 1000);
      assert.deepStrictEqual([p1.prices.events, p1.prices.facts, facts()], [all.length, all.length, want],
        JSON.stringify(p1));
      assert.strictEqual(first.runPassNow(T0 + 2000).prices.events, 0);
      first.stop("test");
      const again = start();
      const p2 = again.runPassNow(T0 + 3000);
      assert.deepStrictEqual([p2.prices.events, facts()], [all.length, want], "the restart reread is idempotent");
      again.stop("test");
      assert.deepStrictEqual(reads.map((x) => x[0]), [0, all[all.length - 1].seq, 0]);
      assert.ok(reads.every((x) => x[1] >= 0 && x[1] <= T0));
      const late = start();
      assert.strictEqual(late.runPassNow(T0 + 3 * DAY_MS).prices.events, 0, "facts older than maxFactAgeMs");
      late.stop("test");

      const got = factsOfPriceEvents([{ key: "price:1:min:34:1:PRICE_SPIKE", seq: 1, kind: "PRICE_SPIKE", regionId: 1,
        commodity: "min:34", day: 1, fromPermille: 1000, toPermille: 1300, deltaPermille: 300, at: 5 },
      { key: "price:1:ammo:1:PRICE_CRASH", seq: 2, kind: "PRICE_CRASH", regionId: 1, commodity: "ammo", day: 1,
        fromPermille: 1000, toPermille: 600, deltaPermille: -400, at: 5 }],
      { kinds: ["PRICE_SPIKE", "PRICE_CRASH"], regionName: () => REGION_NAME });
      assert.deepStrictEqual(got.facts.map((f) => sentenceOf(f, "en")), [
        `Tritanium prices in ${REGION_NAME} rose 30% in a day.`,
        `Ammunition prices in ${REGION_NAME} fell 40% in a day.`]);
      assert.deepStrictEqual(factsOfPriceEvents(got.facts, { kinds: [] }).skipped, 2);
    });
  });

  test("SDP42 newsMaxPerPass keeps the largest moves and counts the cut; the next pass of the day adds the rest; "
    + "a short row budget cuts facts", () => {
    withStore(driver, (opened) => {
      const s = opened.store;
      const list = [candidate("min:34", 300), candidate("min:35", -700), candidate("min:36", 500),
        candidate("min:37", -260), candidate("min:38", 400)];
      const opts = { day: TODAY, at: T0, cooldownDays: 3, maxFacts: 2 };
      const r1 = tx(s, (db) => newsFeed.writeFactsInTx(db, list, opts));
      assert.deepStrictEqual(r1, { ok: true, inserted: 2, cooldown: 0, cut: 3 });
      assert.deepStrictEqual(newsRows(s).map((n) => n.commodity), ["min:35", "min:36"]);
      const r2 = tx(s, (db) => newsFeed.writeFactsInTx(db, list, opts));
      assert.deepStrictEqual(r2, { ok: true, inserted: 2, cooldown: 0, cut: 1 });
      assert.deepStrictEqual(newsRows(s).map((n) => n.commodity), ["min:35", "min:36", "min:38", "min:34"]);
      const r3 = tx(s, (db) => newsFeed.writeFactsInTx(db, list, { ...opts, maxFacts: 0 }));
      assert.deepStrictEqual(r3, { ok: true, inserted: 0, cooldown: 0, cut: 1 }, "reported cells are not cut");
      const r4 = tx(s, (db) => newsFeed.writeFactsInTx(db, list.map((c) => ({ ...c, day: TODAY + 1 })),
        { ...opts, day: TODAY + 1, maxFacts: 0 }));
      assert.deepStrictEqual(r4, { ok: true, inserted: 0, cooldown: 4, cut: 1 }, "cooled cells are not cut");
      assert.deepStrictEqual(newsFeed.pickFacts([null, ...list]).map((c) => c.commodity),
        ["min:35", "min:36", "min:38", "min:34", "min:37"]);
      assert.strictEqual(newsFeed.candidateOf({ regionId: REGION, commodity: "ammo", day: TODAY }, 1000, 1249, 250),
        null);
      assert.strictEqual(newsFeed.candidateOf({ regionId: REGION, commodity: "ammo", day: TODAY }, 1000, 750, 250)
        .kind, "PRICE_CRASH");
    });
    let ref = null;
    withStore(driver, (opened) => {
      const s = opened.store;
      seed(s);
      const r = boot(s, createManualClock(T0), resolved()).runPass();
      assert.ok(r.ok && r.news.inserted >= 2, JSON.stringify(r));
      ref = { rows: r.rows, first: newsRows(s).slice().sort((a, b) => Math.abs(b.delta_permille)
        - Math.abs(a.delta_permille))[0].commodity };
    });
    withStore(driver, (opened) => {
      const s = opened.store;
      seed(s);
      const tight = Object.freeze({ ...s, limits: Object.freeze({ ...s.limits, maxRowsPerTransaction: ref.rows + 1 }) });
      const prices = boot(tight, createManualClock(T0), resolved());
      const r = prices.runPass();
      assert.ok(r.ok, JSON.stringify(r));
      assert.deepStrictEqual([r.rows, r.news.inserted], [ref.rows, 1]);
      assert.ok(r.news.cut >= 1);
      assert.deepStrictEqual(newsRows(s).map((n) => n.commodity), [ref.first]);
      assert.strictEqual(prices.getStatus().counters.newsCut, r.news.cut);
    });
  });
};
