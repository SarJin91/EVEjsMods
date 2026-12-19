"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  readBuyOrderArgs, readSellEntries, readSingleSellEntry, argumentDrift, ARGUMENT_POSITIONS,
} = require("../../lib/adapter/marketArgs");
const { exposeReaders } = require("../../lib/adapter/marketReaders");
const { checkListing } = require("../../lib/market/listing");
const { createMarketPolicy } = require("../../lib/market/policy");
const { loadEmpireMarketSeams, installEmpireMarket } = require("../../lib/adapter/empireMarketWrap");
const { SERVER_SRC, cfg } = require("../helpers");
const {
  JITA, PIRATE, STRUCTURE, VELDSPAR, CANNON, rules, world, vendorReaders, wireDict, wireList, keyValEntry, dbRowEntry,
  decoyEntry, fakeVendor, capture, install, ids,
} = require("./fakeMarket");

const CANNON_ITEM = 501;
const VELDSPAR_ITEM = 502;
const ITEMS = new Map([[CANNON_ITEM, { itemID: CANNON_ITEM, typeID: CANNON }],
  [VELDSPAR_ITEM, { itemID: VELDSPAR_ITEM, typeID: VELDSPAR }]]);
const CANNON_AT_JITA = { itemID: CANNON_ITEM, typeID: CANNON, stationID: JITA, quantity: 1, price: 10 };
const VELDSPAR_AT_JITA = { itemID: VELDSPAR_ITEM, typeID: VELDSPAR, stationID: JITA };
const CANNON_REFUSED = "125mm Gatling AutoCannon I cannot be sold at empire stations. "
  + "Sell it at a pirate station or a player structure.";

function dict(fields) {
  return { type: "dict", entries: Object.entries(fields).map(([key, value]) => [Buffer.from(key), value]) };
}

function sellArgs(...entries) {
  return [{ type: "list", items: entries }, false, 90];
}

function buyArgs(stationID, typeID, durationDays) {
  return [stationID, typeID, 10, 5, 0, 1, durationDays, false];
}

async function refusal(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  return null;
}

function vendorBody(source, name) {
  const start = source.indexOf(`\n  async ${name}(`);
  assert.ok(start >= 0, name);
  const next = source.indexOf("\n  async Handle_", start + 1);
  return source.slice(start, next < 0 ? undefined : next);
}

const allFields = (read) => (read.ok ? [...read.entries, ...read.unreadable] : []);

module.exports = ({ test }) => {
  test("empire listing arguments decode keyval, long and text numbers like the vendor", () => {
    const readers = vendorReaders();
    const keyVal = { type: "object", name: "util.KeyVal",
      args: dict({ itemID: { type: "long", value: 7n }, typeID: "2929", stationID: JITA }) };
    const objectEx = { type: "objectex2", header: ["market.SellItem", [], dict({ itemID: 8, typeID: VELDSPAR,
      stationID: BigInt(STRUCTURE) })] };
    const sells = readSellEntries(sellArgs(keyVal, objectEx, keyValEntry({ itemID: 9, typeID: CANNON,
      stationID: PIRATE })), readers);
    assert.deepEqual(sells, { ok: true, entries: [{ itemID: 7, typeID: CANNON, stationID: JITA },
      { itemID: 9, typeID: CANNON, stationID: PIRATE }], unreadable: [{ itemID: 0, typeID: 0, stationID: 0 }] });
    assert.deepEqual(readSellEntries(sellArgs(keyValEntry({ itemID: 9, typeID: "2929.7", stationID: "60003760L" }),
      keyValEntry({ itemID: 0.5, typeID: CANNON, stationID: JITA }), keyValEntry({ note: "x" })), readers),
    { ok: true, entries: [{ itemID: 9, typeID: CANNON, stationID: JITA }],
      unreadable: [{ itemID: 0, typeID: CANNON, stationID: JITA }, { itemID: 0, typeID: 0, stationID: 0 }] });
    assert.deepEqual(readSellEntries([{ type: "dict", entries: [] }], readers), { ok: false });
    assert.deepEqual(readBuyOrderArgs(buyArgs(JITA, { type: "int", value: CANNON }, "90"), readers),
      { ok: true, stationID: JITA, typeID: CANNON, durationDays: 90 });
    assert.deepEqual(readBuyOrderArgs([JITA, CANNON], readers), { ok: true, stationID: JITA, typeID: CANNON, durationDays: 0 });
    assert.deepEqual(readBuyOrderArgs(buyArgs(JITA, -3, 0), readers), { ok: false });
    for (const [duration, days] of [[90.5, 90], ["90L", 90], [{ value: "30" }, 30], [-1, -1], ["soon", 0]]) {
      assert.equal(readBuyOrderArgs(buyArgs(JITA, CANNON, duration), readers).durationDays, days, String(duration));
    }
    const policy = createMarketPolicy(rules(), world());
    assert.deepEqual(checkListing(policy, { typeID: CANNON, stationID: JITA }),
      { refuse: true, typeID: CANNON, stationID: JITA });
    for (const entry of [{ typeID: CANNON, stationID: PIRATE }, { typeID: CANNON, stationID: STRUCTURE },
      { typeID: VELDSPAR, stationID: JITA }]) assert.deepEqual(checkListing(policy, entry), { refuse: false });
  });

  test("empire listing refuses a forbidden item sold at an empire station", async () => {
    const vendor = fakeVendor(undefined, ITEMS);
    const installed = install(vendor);
    const err = await refusal(vendor.proxy.Handle_PlaceMultiSellOrder(sellArgs(
      keyValEntry({ itemID: VELDSPAR_ITEM, typeID: VELDSPAR, stationID: JITA }),
      keyValEntry({ itemID: CANNON_ITEM, typeID: CANNON, stationID: JITA })), {}));
    assert.ok(err, "refused");
    assert.equal(err.userError, "CustomInfo");
    assert.equal(err.values.info, CANNON_REFUSED);
    assert.equal(vendor.trades.length, 0);
    const spoofed = await refusal(vendor.proxy.Handle_PlaceMultiSellOrder(sellArgs(
      keyValEntry({ itemID: CANNON_ITEM, typeID: VELDSPAR, stationID: JITA })), {}));
    assert.ok(spoofed, "item type wins over the entry type");
    assert.equal(vendor.trades.length, 0);
    assert.equal(installed.counters.refusedSell, 2);
    installed.restore();
  });

  test("empire listing refuses a multi-sell with an unreadable entry at an empire station", async () => {
    const vendor = fakeVendor(undefined, ITEMS);
    const installed = install(vendor);
    const forbidden = await refusal(vendor.proxy.Handle_PlaceMultiSellOrder(sellArgs(
      keyValEntry({ itemID: CANNON_ITEM, typeID: CANNON, stationID: JITA }),
      keyValEntry({ typeID: VELDSPAR, stationID: JITA })), {}));
    assert.equal(forbidden && forbidden.userError, "CustomInfo");
    const unreadable = await refusal(vendor.proxy.Handle_PlaceMultiSellOrder(sellArgs(
      keyValEntry({ itemID: VELDSPAR_ITEM, typeID: VELDSPAR, stationID: JITA }),
      keyValEntry({ typeID: CANNON })), {}));
    assert.equal(unreadable && unreadable.values.info,
      "The sell order could not be read, so the sale at an empire station was refused.");
    assert.equal(vendor.trades.length, 0);
    await vendor.proxy.Handle_PlaceMultiSellOrder(sellArgs(
      keyValEntry({ itemID: CANNON_ITEM, typeID: CANNON, stationID: PIRATE }), keyValEntry({ typeID: CANNON })), {});
    assert.equal(vendor.trades.length, 1);
    assert.deepEqual([installed.counters.refusedSell, installed.counters.refusedUnreadable,
      installed.counters.unreadable], [1, 1, 1]);
    installed.restore();
  });

  test("empire listing reads every entry the way the vendor sale does", async () => {
    const readers = vendorReaders();
    const codec = require(path.join(SERVER_SRC, "network", "tcp", "utils", "marshal.js"));
    const decoded = codec.marshalDecode(codec.marshalEncode(wireList([
      { type: "objectex1", header: [{ type: "token", value: "util.KeyVal" }, [], wireDict({ ...CANNON_AT_JITA,
        itemID: { type: "long", value: 2n ** 40n } })] },
      { type: "object", name: { type: "token", value: "util.KeyVal" }, args: wireDict({ ...CANNON_AT_JITA,
        itemID: 2n ** 40n + 1n }) },
      wireDict(VELDSPAR_AT_JITA),
    ])));
    const valueDecoy = wireDict({ ...CANNON_AT_JITA, value: wireDict(VELDSPAR_AT_JITA) });
    const dbRow = dbRowEntry(CANNON_AT_JITA);
    const inputs = [...(decoded.items || decoded), keyValEntry(CANNON_AT_JITA), valueDecoy, dbRow, { type: "object", name: "util.KeyVal", args: wireDict({ ...CANNON_AT_JITA,
        value: wireDict(VELDSPAR_AT_JITA) }) },
      decoyEntry(CANNON_AT_JITA, VELDSPAR_AT_JITA, true), decoyEntry(CANNON_AT_JITA, VELDSPAR_AT_JITA),
      { type: "objectex2", header: ["market.SellItem", [], dict(CANNON_AT_JITA)], dict: dict(VELDSPAR_AT_JITA) },
      new Map(Object.entries(CANNON_AT_JITA)), keyValEntry({ typeID: CANNON }), { type: "set", items: [] }, 7, null];
    const vendor = fakeVendor(undefined, ITEMS);
    for (const raw of inputs) {
      await vendor.proxy.Handle_PlaceMultiSellOrder(sellArgs(raw), {});
      await vendor.proxy.Handle_PlacePlexSellOrder([raw, false, 0], {});
      const [multi, plex] = vendor.trades.splice(0, 2);
      assert.deepEqual(allFields(readSellEntries(sellArgs(raw), readers)), multi.sold);
      assert.deepEqual(allFields(readSingleSellEntry([raw, false, 0], readers)), plex.sold);
    }
    const cannon = { itemID: CANNON_ITEM, typeID: CANNON, stationID: JITA };
    for (const raw of [valueDecoy, dbRow]) assert.deepEqual(allFields(readSellEntries(sellArgs(raw), readers)), [cannon]);
  });

  test("empire listing refuses forbidden items behind a value decoy or a database row", async () => {
    const vendor = fakeVendor(undefined, ITEMS);
    const installed = install(vendor);
    const decoyed = await refusal(vendor.proxy.Handle_PlaceMultiSellOrder(sellArgs(
      wireDict({ ...CANNON_AT_JITA, value: wireDict(VELDSPAR_AT_JITA) })), {}));
    assert.equal(decoyed && decoyed.userError, "CustomInfo");
    assert.equal(decoyed.values.info, CANNON_REFUSED);
    const row = await refusal(vendor.proxy.Handle_PlaceMultiSellOrder(sellArgs(dbRowEntry(CANNON_AT_JITA)), {}));
    assert.equal(row && row.values.info, CANNON_REFUSED);
    assert.deepEqual([vendor.daemonCalls.length, vendor.trades.length, installed.counters.refusedSell], [0, 0, 2]);
    const honest = sellArgs(wireDict({ ...VELDSPAR_AT_JITA, quantity: 1 }), dbRowEntry(VELDSPAR_AT_JITA));
    assert.equal(await vendor.proxy.Handle_PlaceMultiSellOrder(honest, {}), true);
    assert.deepEqual(vendor.trades[0].sold, [VELDSPAR_AT_JITA, VELDSPAR_AT_JITA]);
    installed.restore();
  });

  test("empire listing checks the other entries when one entry breaks the vendor reader", async () => {
    const vendor = fakeVendor(undefined, ITEMS);
    const installed = install(vendor);
    const poison = wireDict({ type: "objectex1", header: wireList(["foo", wireList([]),
      wireDict({ type: "dict", entries: wireList([1]) })]) });
    const err = await refusal(vendor.proxy.Handle_PlaceMultiSellOrder(sellArgs(wireDict(CANNON_AT_JITA), poison), {}));
    assert.equal(err && err.userError, "CustomInfo");
    assert.equal(err.values.info, CANNON_REFUSED);
    assert.deepEqual([vendor.daemonCalls.length, vendor.trades.length], [0, 0]);
    assert.deepEqual([installed.counters.refusedSell, installed.counters.errors], [1, 0]);
    const honest = sellArgs(wireDict({ ...VELDSPAR_AT_JITA, quantity: 1 }));
    assert.equal(await vendor.proxy.Handle_PlaceMultiSellOrder(honest, {}), true);
    assert.equal(vendor.trades.length, 1);
    installed.restore();
  });

  test("empire listing passes allowed sales unchanged", async () => {
    const vendor = fakeVendor(undefined, ITEMS);
    const installed = install(vendor);
    const args = sellArgs(keyValEntry({ itemID: VELDSPAR_ITEM, typeID: VELDSPAR, stationID: JITA }),
      keyValEntry({ itemID: CANNON_ITEM, typeID: CANNON, stationID: PIRATE }),
      keyValEntry({ itemID: CANNON_ITEM, typeID: CANNON, stationID: STRUCTURE }));
    assert.equal(await vendor.proxy.Handle_PlaceMultiSellOrder(args, {}), true);
    assert.equal(vendor.trades.length, 1);
    assert.equal(vendor.trades[0].args, args);
    assert.equal(installed.counters.refusedSell, 0);
    installed.restore();
  });

  test("empire listing refuses standing buy orders and filters immediate buys", async () => {
    const vendor = fakeVendor(undefined, ITEMS);
    const installed = install(vendor);
    const err = await refusal(vendor.proxy.Handle_PlaceBuyOrder(buyArgs(JITA, CANNON, 90), {}));
    assert.ok(err, "refused");
    assert.equal(err.values.info, "125mm Gatling AutoCannon I cannot be ordered at empire stations. "
      + "Buy it at a pirate station or a player structure.");
    assert.equal(vendor.trades.length, 0);
    assert.ok(await refusal(vendor.proxy.Handle_PlaceBuyOrder(buyArgs(JITA, CANNON, 90.5), {})), "fraction of a day");
    assert.equal(vendor.trades.length, 0);
    assert.equal(await vendor.proxy.Handle_PlaceBuyOrder(buyArgs(JITA, CANNON, 0), {}), null);
    assert.equal(vendor.trades.length, 1);
    assert.deepEqual(ids(vendor.trades[0].book.sells), [3, 4]);
    assert.deepEqual(ids(vendor.trades[0].book.buys), [6]);
    await vendor.proxy.Handle_PlaceBuyOrder(buyArgs(PIRATE, CANNON, 90), {});
    await vendor.proxy.Handle_PlaceBuyOrder(buyArgs(JITA, VELDSPAR, 90), {});
    assert.equal(vendor.trades.length, 3);
    assert.equal(installed.counters.refusedBuy, 2);
    installed.restore();
  });

  test("empire listing trade handlers read the filtered book and survive unreadable input", async () => {
    const vendor = fakeVendor(undefined, ITEMS);
    const installed = install(vendor);
    await vendor.proxy.Handle_BuyMultipleItems([JITA, { type: "list", items: [keyValEntry({ typeID: CANNON })] }], {});
    await vendor.proxy.Handle_ModifyCharOrder(["9001", 12], {});
    assert.deepEqual(ids(vendor.trades[0].books[0].sells), [3, 4]);
    assert.deepEqual(ids(vendor.trades[1].book.sells), [3, 4]);
    await vendor.proxy.Handle_PlaceMultiSellOrder([{ type: "list", items: [keyValEntry({ typeID: CANNON })] }], {});
    assert.equal(vendor.trades.length, 3);
    assert.equal(installed.counters.unreadable, 1);
    installed.restore();

    const broken = fakeVendor(undefined, ITEMS);
    const loaded = loadEmpireMarketSeams(broken.requireGame);
    const { lines, logger } = capture();
    const seams = { ...loaded.seams, itemStore: { findItemById: () => { throw new Error("store down"); } } };
    const failing = installEmpireMarket(seams, { settings: cfg(), logger });
    await broken.proxy.Handle_PlaceMultiSellOrder(sellArgs(keyValEntry({ itemID: CANNON_ITEM, typeID: CANNON,
      stationID: JITA })), {});
    assert.equal(broken.trades.length, 1);
    assert.equal(failing.counters.errors, 1);
    assert.ok(lines.some((line) => line.startsWith("empire market: listing check failed - store down")));
    const several = await refusal(broken.proxy.Handle_PlaceMultiSellOrder(sellArgs(keyValEntry({ itemID: VELDSPAR_ITEM,
      typeID: VELDSPAR, stationID: PIRATE }), keyValEntry({ itemID: CANNON_ITEM, typeID: CANNON, stationID: JITA })), {}));
    assert.equal(several && several.values.info,
      "The sell order could not be checked, so the sale of several items was refused.");
    assert.deepEqual([broken.trades.length, failing.counters.refusedUnchecked], [1, 1]);
    failing.restore();
  });

  test("empire listing refusals off by setting, vendor argument drift or missing readers", async () => {
    const vendor = fakeVendor(undefined, ITEMS);
    const installed = install(vendor, { empireMarketRefuseListings: false });
    assert.equal(installed.listingsRefused, false);
    await vendor.proxy.Handle_PlaceBuyOrder(buyArgs(JITA, CANNON, 90), {});
    assert.equal(vendor.trades.length, 1);
    assert.deepEqual(ids(vendor.trades[0].book.sells), [3, 4]);
    installed.restore();

    const drifted = fakeVendor(undefined, ITEMS);
    const original = drifted.MarketProxyService.prototype.Handle_PlaceBuyOrder;
    drifted.MarketProxyService.prototype.Handle_PlaceBuyOrder = async function placeBuyOrder(args, session) {
      const durationDays = Number(args && args[5]);
      return original.call(this, [args[0], args[1], 0, 0, 0, 0, durationDays], session);
    };
    const { lines, logger } = capture();
    const late = install(drifted, {}, logger);
    assert.equal(late.listingsRefused, false);
    assert.deepEqual(lines, ["empire market: listing refusals off - EveJS arguments changed in Handle_PlaceBuyOrder"]);
    await drifted.proxy.Handle_PlaceMultiSellOrder(sellArgs(keyValEntry({ itemID: CANNON_ITEM, typeID: CANNON,
      stationID: JITA })), {});
    assert.equal(drifted.trades.length, 1);
    late.restore();

    const readerless = fakeVendor(undefined, ITEMS, { readers: false });
    const quiet = capture();
    const blind = install(readerless, {}, quiet.logger);
    assert.equal(blind.listingsRefused, false);
    assert.deepEqual(quiet.lines, ["empire market: listing refusals off - EveJS market readers not exposed"]);
    await readerless.proxy.Handle_PlaceBuyOrder(buyArgs(JITA, CANNON, 90), {});
    assert.deepEqual(ids(readerless.trades[0].book.sells), [3, 4]);
    blind.restore();
  });

  test("vendor facts empire market listing arguments", () => {
    const raw = fs.readFileSync(path.join(SERVER_SRC, "services", "market", "marketProxyService.js"), "utf8");
    const proxy = raw.replace(/\r\n/g, "\n");
    const sources = {};
    for (const name of Object.keys(ARGUMENT_POSITIONS)) sources[name] = vendorBody(proxy, name);
    assert.deepEqual(argumentDrift(sources), []);
    assert.deepEqual(argumentDrift({}), Object.keys(ARGUMENT_POSITIONS));
    assert.ok(exposeReaders(raw) && exposeReaders(proxy), "market readers can be exposed on the shipped source");
    const listReader = proxy.slice(proxy.indexOf("\nfunction marshalListToPlainArray("));
    assert.ok(listReader.slice(0, listReader.indexOf("\n}\n")).includes("unwrapMarshalValue(rawValue)"),
      "the sell list is unwrapped by the unwrapMarshalValue of marketProxyService");
    assert.match(proxy, /\bnormalizeBigInt,\s*\} = require\(path\.join\(__dirname, "\.\.\/_shared\/serviceHelpers"\)\)/,
      "normalizeBigInt comes from serviceHelpers");
    const sell = proxy.slice(proxy.indexOf("async function executeSellEntryUnlocked("));
    const sellHead = sell.slice(0, sell.indexOf("resolveSellItemCustodySource"));
    for (const field of ["typeID", "stationID", "itemID"]) {
      assert.ok(sellHead.includes(`normalizePositiveInteger(entry && entry.${field}, 0)`), `sell entry reads ${field}`);
    }
    assert.ok(vendorBody(proxy, "Handle_PlaceMultiSellOrder").includes("executeSellEntry({"), "multi-sell sells each entry");
    assert.ok(vendorBody(proxy, "Handle_BuyMultipleItems").includes("durationDays: 0,"), "multi-buy never leaves an order");
  });
};
