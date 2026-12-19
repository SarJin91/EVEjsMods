"use strict";

const assert = require("node:assert/strict");
const { loadSellTypeSeams, installSellTypeGuard, SELL_HANDLERS } = require("../../lib/adapter/sellTypeGuard");
const { createRuntime } = require("../../lib/runtime");
const { cfg } = require("../helpers");
const { JITA, PIRATE, STRUCTURE, VELDSPAR, CANNON, wireDict, wireList, keyValEntry, dbRowEntry, decoyEntry, fakeVendor,
  capture, install } = require("./fakeMarket");

const CANNON_ITEM = 501;
const VELDSPAR_ITEM = 502;
const PLEX = 44992;
const PLEX_ITEM = 503;
const ITEMS = new Map([[CANNON_ITEM, { itemID: CANNON_ITEM, typeID: CANNON }],
  [VELDSPAR_ITEM, { itemID: VELDSPAR_ITEM, typeID: VELDSPAR }], [PLEX_ITEM, { itemID: PLEX_ITEM, typeID: PLEX }]]);

const entry = keyValEntry;
const POISON = wireDict({ type: "objectex1", header: wireList(["foo", wireList([]),
  wireDict({ type: "dict", entries: wireList([1]) })]) });

function wireEntry(fields) {
  return wireDict(fields);
}

function sellArgs(...entries) {
  return [{ type: "list", items: entries }, false, 90];
}

async function refusal(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  return null;
}

function guard(vendor, logger = capture().logger) {
  const loaded = loadSellTypeSeams(vendor.requireGame);
  assert.equal(loaded.ok, true, loaded.detail);
  const installed = installSellTypeGuard(loaded.seams, { logger });
  assert.equal(installed.ok, true, installed.detail);
  return installed;
}

module.exports = ({ test }) => {
  test("sell type guard refuses an item sold as another type at any station", async () => {
    const vendor = fakeVendor(undefined, ITEMS);
    const { lines, logger } = capture();
    const installed = guard(vendor, logger);
    for (const stationID of [PIRATE, STRUCTURE, JITA]) {
      const err = await refusal(vendor.proxy.Handle_PlaceMultiSellOrder(sellArgs(
        entry({ itemID: VELDSPAR_ITEM, typeID: VELDSPAR, stationID }),
        entry({ itemID: VELDSPAR_ITEM, typeID: CANNON, stationID })), {}));
      assert.equal(err && err.userError, "CustomInfo");
      assert.equal(err.values.info, "The sell order names 125mm Gatling AutoCannon I, but the item is Veldspar. "
        + "The sale was refused.");
    }
    const plex = await refusal(vendor.proxy.Handle_PlacePlexSellOrder([entry({ itemID: VELDSPAR_ITEM, typeID: PLEX,
      stationID: PIRATE }), false, 0], {}));
    assert.equal(plex && plex.userError, "CustomInfo");
    const unreadableFirst = await refusal(vendor.proxy.Handle_PlaceMultiSellOrder(sellArgs(entry({ typeID: CANNON }),
      entry({ itemID: VELDSPAR_ITEM, typeID: CANNON })), {}));
    assert.ok(unreadableFirst, "an entry without a station is still checked");
    assert.equal(vendor.trades.length, 0);
    assert.equal(installed.counters.refused, 5);
    assert.deepEqual(lines, [`sell type guard: refused item ${VELDSPAR_ITEM} of type ${VELDSPAR} sold as type `
      + `${CANNON}; further refusals are only counted`]);
    assert.equal(installed.restore(), true);
  });

  test("sell type guard reads a decoy plex entry the way the vendor does", async () => {
    const vendor = fakeVendor(undefined, ITEMS);
    const installed = guard(vendor);
    const plex = await refusal(vendor.proxy.Handle_PlacePlexSellOrder([decoyEntry(
      { itemID: VELDSPAR_ITEM, typeID: PLEX, stationID: JITA, quantity: 1 },
      { itemID: PLEX_ITEM, typeID: PLEX, stationID: JITA }), false, 0], {}));
    assert.equal(plex && plex.userError, "CustomInfo");
    assert.equal(vendor.trades.length, 0);
    assert.equal(installed.counters.refused, 1);
    assert.equal(installed.restore(), true);
  });

  test("sell type guard refuses a swapped type behind a value decoy or a database row", async () => {
    const vendor = fakeVendor(undefined, ITEMS);
    const installed = guard(vendor);
    const swapped = { itemID: VELDSPAR_ITEM, typeID: CANNON, stationID: PIRATE, quantity: 1 };
    const decoyed = await refusal(vendor.proxy.Handle_PlaceMultiSellOrder(sellArgs(wireDict({ ...swapped,
      value: wireDict({ itemID: VELDSPAR_ITEM, typeID: VELDSPAR, stationID: PIRATE }) })), {}));
    assert.equal(decoyed && decoyed.userError, "CustomInfo");
    assert.equal(decoyed.values.info, "The sell order names 125mm Gatling AutoCannon I, but the item is Veldspar. "
      + "The sale was refused.");
    const row = await refusal(vendor.proxy.Handle_PlaceMultiSellOrder(sellArgs(dbRowEntry(swapped)), {}));
    assert.equal(row && row.userError, "CustomInfo");
    assert.deepEqual([vendor.daemonCalls.length, vendor.trades.length, installed.counters.refused], [0, 0, 2]);
    const honest = sellArgs(dbRowEntry({ ...swapped, typeID: VELDSPAR }));
    assert.equal(await vendor.proxy.Handle_PlaceMultiSellOrder(honest, {}), true);
    assert.equal(vendor.trades.length, 1);
    assert.equal(installed.restore(), true);
  });

  test("sell type guard checks the other entries when one entry breaks the vendor reader", async () => {
    const vendor = fakeVendor(undefined, ITEMS);
    const installed = guard(vendor);
    const swapped = wireEntry({ itemID: VELDSPAR_ITEM, typeID: CANNON, stationID: PIRATE, quantity: 1 });
    const err = await refusal(vendor.proxy.Handle_PlaceMultiSellOrder(sellArgs(swapped, POISON), {}));
    assert.equal(err && err.userError, "CustomInfo");
    assert.equal(err.values.info, "The sell order names 125mm Gatling AutoCannon I, but the item is Veldspar. "
      + "The sale was refused.");
    assert.deepEqual([vendor.daemonCalls.length, vendor.trades.length], [0, 0]);
    assert.deepEqual([installed.counters.refused, installed.counters.errors], [1, 0]);
    const honest = sellArgs(wireEntry({ itemID: VELDSPAR_ITEM, typeID: VELDSPAR, stationID: PIRATE, quantity: 1 }));
    assert.equal(await vendor.proxy.Handle_PlaceMultiSellOrder(honest, {}), true);
    assert.equal(vendor.trades.length, 1);
    installed.restore();
  });

  test("sell type guard passes honest sales unchanged", async () => {
    const vendor = fakeVendor(undefined, ITEMS);
    const originals = SELL_HANDLERS.map((name) => vendor.MarketProxyService.prototype[name]);
    const installed = guard(vendor);
    const args = sellArgs(entry({ itemID: CANNON_ITEM, typeID: CANNON, stationID: PIRATE }),
      entry({ itemID: VELDSPAR_ITEM, typeID: VELDSPAR, stationID: JITA }),
      entry({ itemID: 999, typeID: CANNON, stationID: JITA }), entry({ typeID: CANNON }));
    assert.equal(await vendor.proxy.Handle_PlaceMultiSellOrder(args, {}), true);
    const plexArgs = [entry({ itemID: PLEX_ITEM, typeID: PLEX, stationID: JITA }), false, 0];
    assert.equal(await vendor.proxy.Handle_PlacePlexSellOrder(plexArgs, {}), true);
    assert.equal(vendor.trades.length, 2);
    assert.equal(vendor.trades[0].args, args);
    assert.equal(vendor.trades[1].args, plexArgs);
    assert.deepEqual([installed.counters.checked, installed.counters.refused], [2, 0]);
    assert.equal(installed.restore(), true);
    assert.deepEqual(SELL_HANDLERS.map((name) => vendor.MarketProxyService.prototype[name]), originals);
  });

  test("sell type guard works with and without the empire market and fails open", async () => {
    const vendor = fakeVendor(undefined, ITEMS);
    const empire = install(vendor);
    const installed = guard(vendor);
    assert.equal(empire.listingsRefused, true);
    await vendor.proxy.Handle_PlaceMultiSellOrder(sellArgs(entry({ itemID: VELDSPAR_ITEM, typeID: VELDSPAR,
      stationID: JITA })), {});
    assert.equal(vendor.trades.length, 1);
    assert.ok(await refusal(vendor.proxy.Handle_PlaceMultiSellOrder(sellArgs(entry({ itemID: VELDSPAR_ITEM,
      typeID: CANNON, stationID: PIRATE })), {})));
    assert.ok(await refusal(vendor.proxy.Handle_PlaceMultiSellOrder(sellArgs(entry({ itemID: CANNON_ITEM,
      typeID: CANNON, stationID: JITA })), {})));
    assert.deepEqual([installed.counters.refused, empire.counters.refusedSell], [1, 1]);
    assert.equal(installed.restore(), true);
    assert.equal(empire.restore(), true);

    const stacked = fakeVendor(undefined, ITEMS);
    const handlers = SELL_HANDLERS.map((name) => stacked.MarketProxyService.prototype[name]);
    const below = install(stacked);
    const above = guard(stacked);
    assert.equal(below.restore(), true);
    await stacked.proxy.Handle_PlaceMultiSellOrder(sellArgs(entry({ itemID: CANNON_ITEM, typeID: CANNON,
      stationID: JITA })), {});
    assert.equal(stacked.trades.length, 1);
    assert.ok(await refusal(stacked.proxy.Handle_PlaceMultiSellOrder(sellArgs(entry({ itemID: VELDSPAR_ITEM,
      typeID: CANNON, stationID: PIRATE })), {})));
    const again = install(stacked);
    assert.equal(again.restore(), true);
    assert.equal(above.restore(), true);
    assert.deepEqual(SELL_HANDLERS.map((name) => stacked.MarketProxyService.prototype[name]).map((fn, at) =>
      fn === handlers[at] || fn[Symbol.for("outlands.original")] === handlers[at]), [true, true]);

    const broken = fakeVendor(undefined, ITEMS);
    const loaded = loadSellTypeSeams(broken.requireGame);
    const { lines, logger } = capture();
    const seams = { ...loaded.seams, itemStore: { findItemById: () => { throw new Error("store down"); } } };
    const failing = installSellTypeGuard(seams, { logger });
    await broken.proxy.Handle_PlaceMultiSellOrder(sellArgs(entry({ itemID: VELDSPAR_ITEM, typeID: CANNON,
      stationID: PIRATE })), {});
    await broken.proxy.Handle_PlacePlexSellOrder([entry({ itemID: VELDSPAR_ITEM, typeID: PLEX })], {});
    assert.equal(broken.trades.length, 2);
    assert.equal(failing.counters.errors, 2);
    assert.deepEqual(lines, ["sell type guard: check failed - store down; sale passed to EveJS"]);
    const several = await refusal(broken.proxy.Handle_PlaceMultiSellOrder(sellArgs(entry({ itemID: VELDSPAR_ITEM,
      typeID: VELDSPAR, stationID: PIRATE }), entry({ itemID: VELDSPAR_ITEM, typeID: CANNON, stationID: PIRATE })), {}));
    assert.equal(several && several.values.info,
      "The sell order could not be checked, so the sale of several items was refused.");
    assert.deepEqual([broken.trades.length, failing.counters.refusedUnchecked], [2, 1]);
    failing.restore();
  });

  test("sell type guard setting and vendor drift", () => {
    const vendor = fakeVendor(undefined, ITEMS);
    const originals = SELL_HANDLERS.map((name) => vendor.MarketProxyService.prototype[name]);
    const startWith = (settings) => {
      const { lines, logger } = capture();
      const runtime = createRuntime({ settings: cfg({ industrySpeedOverride: "off", stationsEnabled: false,
        iceBuyOrdersEnabled: false, gateTollEnabled: false, empireMarketEnabled: false, ...settings }), logger });
      runtime.start({ runProbe: () => ({ passed: true, pillars: {}, problems: [] }), moduleCount: 1,
        pillarState: () => "ok", requireGame: vendor.requireGame });
      return { runtime, line: lines.find((line) => line.startsWith("sell type guard")) };
    };
    const off = startWith({ sellTypeGuardEnabled: false });
    assert.equal(off.line, "sell type guard: off");
    assert.deepEqual(SELL_HANDLERS.map((name) => vendor.MarketProxyService.prototype[name]), originals);
    const on = startWith({});
    assert.equal(on.line, "sell type guard: on");
    assert.notEqual(vendor.MarketProxyService.prototype.Handle_PlacePlexSellOrder, originals[1]);
    assert.equal(on.runtime.sellTypeGuard.restore(), true);

    const drifted = fakeVendor(undefined, ITEMS);
    drifted.MarketProxyService.prototype.Handle_PlacePlexSellOrder = async function placePlex(args) {
      return Boolean(args);
    };
    const loaded = loadSellTypeSeams(drifted.requireGame);
    assert.deepEqual(installSellTypeGuard(loaded.seams, { logger: capture().logger }),
      { ok: false, reason: "SEAM_DRIFT", detail: "Handle_PlacePlexSellOrder" });
    const readerless = fakeVendor(undefined, ITEMS, { readers: false });
    assert.deepEqual(loadSellTypeSeams(readerless.requireGame), { ok: false, reason: "SEAM_UNAVAILABLE",
      detail: "services/market/marketProxyService: market readers not exposed" });
  });
};
