"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { sharedTexts } = require("../../lib/i18n/content");
const { createViewRegistry } = require("../../lib/observer/views");
const { ensurePricesView } = require("../../lib/runtime/services");
const { createUnavailablePrices } = require("../../lib/economy/prices");
const { itemLabels } = require("../../lib/economy/prices/labels");
const V = require("../../lib/economy/prices/view");
const { DAY_MS } = require("../../lib/economy/prices/schema");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const TODAY = 20000;
const REGION_A = 10000002;
const REGION_B = 10000043;

const cell = (regionId, commodity, indexPermille, history) => ({ regionId, commodity, indexPermille,
  row: { targetPermille: indexPermille + 10, supplyPermille: 0, demandPermille: 5, warPermille: 7 }, history });

const flow = (day, commodity, extra) => ({ day, commodity, soldUnits: 0, soldIsk: 0, taxIsk: 0, shortUnits: 0,
  importIsk: 0, boughtUnits: 0, boughtIsk: 0, feeIsk: 0, ...extra });

function sample() {
  return {
    ok: true,
    today: TODAY,
    cells: [
      cell(REGION_A, "min:34", 1050, []),
      cell(REGION_B, "hull:frigate", 1300, [{ day: TODAY - 6, open: 1000, close: 1100, low: 1000, high: 1100 },
        { day: TODAY, open: 1200, close: 1300, low: 1200, high: 1300 }]),
      cell(REGION_B, "ammo", 800, [{ day: TODAY - 1, open: 1000, close: 800, low: 800, high: 1000 }]),
    ],
    movers24h: [{ regionId: REGION_B, commodity: "hull:frigate", fromPermille: 1200, toPermille: 1300,
      deltaPermille: 100 }],
    movers7d: [{ regionId: REGION_B, commodity: "hull:frigate", fromPermille: 1000, toPermille: 1300,
      deltaPermille: 300 }],
    flow: { rows: [
      flow(TODAY, "min:mix", { boughtUnits: 10, boughtIsk: 500, feeIsk: 3 }),
      flow(TODAY, "type:999", { soldUnits: 2, soldIsk: 100, taxIsk: 4 }),
      flow(TODAY - 1, "hull:frigate", { soldUnits: 1, soldIsk: 50 }),
    ] },
    recentNews: [{ seq: 4, kind: "PRICE_SPIKE", regionId: REGION_B, commodity: "hull:frigate", day: TODAY,
      at: TODAY * DAY_MS, fromPermille: 1000, toPermille: 1300, deltaPermille: 300 }],
  };
}

module.exports = ({ test }) => {
  test("SDP38 prices view: off, empty and filled; cells by deviation cut to pageRows, 24 h and 7 d changes, "
    + "movers, flow day totals with the mixed mineral label and raw unknown codes; one registration; W402", () => {
    const texts = sharedTexts();
    const labels = V.labelsOf(texts);
    assert.deepStrictEqual(Object.keys(labels), [...V.LABEL_KEYS]);
    assert.strictEqual(labels.off, texts.t("pricesView.off"));

    const off = V.buildPricesView(null, { state: "off", reason: "PRICES_DISABLED", labels });
    assert.deepStrictEqual([off.available, off.state, off.reason, off.labels.off],
      [false, "off", "PRICES_DISABLED", texts.t("pricesView.off")]);
    const broken = V.buildPricesView({ ok: false, reason: "PRICES_READ_FAILED" }, { state: "on", labels });
    assert.deepStrictEqual([broken.available, broken.state, broken.reason], [false, "error", "PRICES_READ_FAILED"]);

    const empty = V.buildPricesView({ ok: true, today: TODAY, cells: [], movers24h: [], movers7d: [],
      flow: { rows: [] }, recentNews: [] }, { state: "on", labels, pageRows: 2 });
    assert.deepStrictEqual([empty.available, empty.state, empty.cells, empty.movers24h, empty.movers7d,
      empty.flow, empty.news], [true, "on", [], [], [], { days: [], truncated: false }, []]);

    const snap = sample();
    const items = itemLabels(texts, V.codesOf(snap));
    assert.deepStrictEqual(Object.keys(items), ["ammo", "hull:frigate", "min:34", "min:mix", "type:999"]);
    const names = { [REGION_A]: "The Forge", [REGION_B]: "Domain" };
    const view = V.buildPricesView(snap, { state: "on", labels, items, pageRows: 2, snapshotRows: 3,
      regionName: (id) => names[id] || null });
    assert.deepStrictEqual([view.available, view.state, view.today, view.snapshotRows, view.truncated],
      [true, "on", TODAY, 3, false]);
    assert.deepStrictEqual(view.cells.map((c) => [c.region, c.commodity, c.indexPermille, c.change24hPermille,
      c.change7dPermille]), [["Domain", "hull:frigate", 1300, 83, 300], ["Domain", "ammo", 800, 0, -200]]);
    assert.deepStrictEqual([view.cells[0].item, view.cells[0].targetPermille, view.cells[0].warPermille],
      [texts.t("prices.item.hull.frigate"), 1310, 7]);
    assert.deepStrictEqual(view.movers24h.map((m) => [m.region, m.commodity, m.deltaPermille, m.changePermille]),
      [["Domain", "hull:frigate", 100, 83]]);
    assert.deepStrictEqual(view.movers7d.map((m) => m.changePermille), [300]);
    assert.deepStrictEqual(view.flow.days.map((d) => [d.day, d.at, d.total.soldIsk, d.total.boughtIsk,
      d.total.feeIsk, d.total.taxIsk, d.rows.length]), [[TODAY, TODAY * DAY_MS, 100, 500, 3, 4, 2],
      [TODAY - 1, (TODAY - 1) * DAY_MS, 50, 0, 0, 0, 1]]);
    const mix = view.flow.days[0].rows.find((r) => r.commodity === "min:mix");
    assert.strictEqual(mix.item, texts.t("prices.item.min.mix"));
    assert.notStrictEqual(mix.item, "min:mix");
    assert.strictEqual(view.flow.days[0].rows.find((r) => r.commodity === "type:999").item, "type:999");
    assert.deepStrictEqual(view.news.map((n) => [n.seq, n.kind, n.region, n.item, n.deltaPermille]),
      [[4, "PRICE_SPIKE", "Domain", texts.t("prices.item.hull.frigate"), 300]]);
    assert.deepStrictEqual([3, 4].map((pageRows) => V.buildPricesView(snap, { state: "on", labels, items,
      pageRows }).flow.truncated), [true, false]);

    const cells = V.pickCells(new Map([[`${REGION_A}|min:34`, 1050], [`${REGION_B}|ammo`, 800],
      [`${REGION_B}|hull:frigate`, 1300], ["bad", 900]]), 2);
    assert.deepStrictEqual(cells.map((c) => [c.regionId, c.commodity]),
      [[REGION_B, "hull:frigate"], [REGION_B, "ammo"]]);

    const unavailable = createUnavailablePrices("PRICES_DISABLED", "disabled_by_config");
    const uv = unavailable.viewData();
    assert.deepStrictEqual([uv.available, uv.state, uv.reason, uv.labels.off],
      [false, "off", "PRICES_DISABLED", texts.t("pricesView.off")]);
    assert.strictEqual(unavailable.newsAfter(0, 10).reason, "PRICES_OFF");
    assert.strictEqual(unavailable.viewCacheKey(), "pxoff");

    const views = createViewRegistry();
    const ctx = { views, prices: unavailable };
    ensurePricesView(ctx, null);
    ensurePricesView(ctx, null);
    assert.deepStrictEqual(views.listViews().filter((v) => v.id === V.VIEW_ID).length, 1);
    const def = views.getView(V.VIEW_ID);
    assert.deepStrictEqual([def.order, def.title, def.cacheKey()], [V.VIEW_ORDER, texts.t("pricesView.title"),
      "pxoff"]);
    assert.strictEqual(def.getData().state, "off");
    ctx.prices = null;
    assert.deepStrictEqual([def.getData().available, def.cacheKey()], [false, "pxoff"]);

    const env0 = { EVEJS_DATA_ROOT: os.tmpdir() };
    const w402 = (env) => config.resolveConfig({ modDir: MOD_DIR, env: { ...env0, ...env } }).warnings
      .some((w) => w.includes("(W402)"));
    assert.strictEqual(w402({}), false);
    assert.strictEqual(w402({ EVEJS_LNE_PRICES_NEWS_ENABLED: "1" }), true);
    assert.strictEqual(w402({ EVEJS_LNE_PRICES_NEWS_ENABLED: "1", EVEJS_LNE_PRICES_ENABLED: "1" }), true);
    assert.strictEqual(w402({ EVEJS_LNE_PRICES_NEWS_ENABLED: "1", EVEJS_LNE_PRICES_ENABLED: "1",
      EVEJS_LNE_NEWS_ENABLED: "1" }), false);
    const C = config.resolveConfig({ modDir: MOD_DIR, env: env0 }).config.prices;
    assert.deepStrictEqual([C.newsEnabled, C.newsThresholdPermille, C.newsCooldownDays, C.newsMaxPerPass,
      C.view.pageRows, C.view.topMovers, C.view.flowDays], [false, 250, 3, 3, 50, 10, 7]);
  });
};
