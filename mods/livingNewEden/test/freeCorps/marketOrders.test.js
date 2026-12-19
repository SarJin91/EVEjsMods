"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const config = require("../_support/configCache");
const { createManualClock } = require("../../lib/util/clock");
const { chooseChannel, unitPriceCents, brokerFeeIsk, proceedsDelta } = require("../../lib/freeCorps/marketChannel");
const { upFreeCorpOutbox, upFreeCorpContracts, upFreeCorpCouriers, upFreeCorpMarketOrders } =
  require("../../lib/freeCorps/schema");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const contractModule = require("../../lib/freeCorps/contractRepository");
const outboxModule = require("../../lib/freeCorps/outboxRepository");
const { createFreeCorpRepository } = require("../../lib/freeCorps/repository");
const { createContractPump } = require("../../lib/freeCorps/contractPump");
const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../lib/adapter/locator");
const { loadDriver, withStoreAsync } = require("../notices/storeHelper");
const H = require("./hunting.test").harness;
const CT = require("./contracts.test").harness;

const MOD_DIR = path.resolve(__dirname, "..", "..");
const DURATIONS = [1, 3, 7, 14, 30, 90];
const MARKET_METHODS = ["freeCorpMarketPlaceSell", "freeCorpMarketFindSell", "freeCorpMarketDetach",
  "freeCorpMarketReturnEscrow", "freeCorpMarketListEscrows", "tradeMarketRead", "tradeMarketCancel",
  "tradeMarketDurationAllowed"];

function marketVendor() {
  const v = CT.fakeVendor();
  v.orders = new Map();
  v.escrows = new Map();
  v.escrowLoc = new Map();
  v.marketCalls = 0;
  v.nextOrder = 1;
  const order = (lotKey) => [...v.orders].find(([, o]) => o.lotKey === lotKey);
  const m = {
    async freeCorpMarketPlaceSell(spec) {
      const hit = [...v.escrows].find(([, e]) => e.lotKey === spec.lotKey);
      if (hit) return { ok: true, orderId: hit[0], duplicate: true };
      const id = String(v.nextOrder);
      v.nextOrder += 1;
      const items = spec.grantItemIds.filter((i) => v.hangar.has(i)).map((i) => [i, { ...v.hangar.get(i) }]);
      for (const [i] of items) v.hangar.delete(i);
      v.orders.set(id, { lotKey: spec.lotKey, state: "open", volEntered: spec.quantity, volRemaining: spec.quantity,
        priceCents: spec.priceCents, durationDays: spec.durationDays });
      v.escrows.set(id, { lotKey: spec.lotKey, state: "active", pendingFill: false, ownerId: spec.ownerId,
        stationId: spec.stationId, typeId: spec.typeId, items });
      return { ok: true, orderId: id };
    },
    async freeCorpMarketFindSell({ lotKey }) {
      const hit = [...v.escrows].find(([, e]) => e.lotKey === lotKey);
      if (hit) return { ok: true, found: "escrow", orderId: hit[0], escrowState: hit[1].state };
      const o = order(lotKey);
      return o ? { ok: true, found: "daemon", orderId: o[0] } : { ok: true, found: null };
    },
    freeCorpMarketDetach({ orderId, lotKey }) {
      const e = v.escrows.get(orderId);
      if (!e) return { ok: true, outcome: "ABSENT" };
      if (e.lotKey !== lotKey) return { ok: false, reason: "ESCROW_FOREIGN" };
      v.escrows.delete(orderId);
      v.escrowLoc.set(orderId, e.items);
      return { ok: true, outcome: "REMOVED" };
    },
    freeCorpMarketReturnEscrow({ orderId }) {
      if (v.escrows.has(orderId)) return { ok: false, reason: "ESCROW_PRESENT" };
      const items = (v.escrowLoc.get(orderId) || []).filter(([, it]) => it.quantity > 0);
      v.escrowLoc.delete(orderId);
      for (const [i, it] of items) v.hangar.set(i, it);
      const stacks = items.map(([itemId, it]) => ({ itemId, quantity: it.quantity }));
      return { ok: true, moved: stacks.length, units: stacks.reduce((n, s) => n + s.quantity, 0), stacks };
    },
    freeCorpMarketListEscrows({ limit, afterOrderId }) {
      const after = afterOrderId === undefined ? 0 : Number(afterOrderId);
      const all = [...v.escrows].filter(([id]) => Number(id) > after).sort((a, b) => Number(a[0]) - Number(b[0]));
      const escrows = all.slice(0, limit).map(([orderId, e]) => ({ orderId, lotKey: e.lotKey, ownerId: e.ownerId,
        pendingFill: e.pendingFill, stationId: e.stationId, typeId: e.typeId }));
      return { ok: true, escrows, truncated: all.length > limit,
        lastOrderId: escrows.length > 0 ? escrows[escrows.length - 1].orderId : null };
    },
    async tradeMarketRead(orderId) {
      const o = v.orders.get(orderId);
      if (!o) return { ok: true, missing: true, order: null, escrow: null };
      const e = v.escrows.get(orderId);
      return { ok: true, missing: false, order: { state: o.state, volEntered: o.volEntered,
        volRemaining: o.volRemaining }, escrow: e ? { pendingFill: e.pendingFill } : null };
    },
    async tradeMarketCancel(orderId) {
      const o = v.orders.get(orderId);
      if (!o) return { ok: true, state: "missing" };
      if (o.state === "open") o.state = "cancelled";
      return { ok: true, state: o.state };
    },
    tradeMarketDurationAllowed: (days) => DURATIONS.includes(days),
  };
  for (const name of MARKET_METHODS) {
    v.adapter[name] = (...args) => {
      v.marketCalls += 1;
      return m[name](...args);
    };
  }
  v.sell = (orderId, n) => {
    const o = v.orders.get(orderId);
    o.volRemaining -= n;
    const e = v.escrows.get(orderId);
    e.items[0][1].quantity -= n;
    if (o.volRemaining === 0) {
      o.state = "filled";
      v.escrows.delete(orderId);
    }
  };
  v.orphan = (orderId, lotKey, quantity) => {
    const itemId = v.nextItem;
    v.nextItem += 1;
    v.orders.set(orderId, { lotKey, state: "open", volEntered: quantity, volRemaining: quantity });
    v.escrows.set(orderId, { lotKey, state: "active", pendingFill: false, ownerId: CT.CEO, stationId: 60000011,
      typeId: 34, items: [[itemId, { typeId: 34, quantity }]] });
  };
  return v;
}

function marketCfg(over = {}) {
  const fc = H.cfgOf().freeCorps;
  return { ...fc, marketOrdersEnabled: true, marketSharePermille: 1000, marketMaxLotIsk: 1000000000, ...over };
}

function pumpOf(opened, { clock, vendor, S, market, contracts, counters = {}, mode = "RUN", withMarket = true,
  marketSeams = () => ({ ok: true }), getSurvival = null }) {
  const pump = createContractPump({ store: opened.store, outbox: outboxModule.createFreeCorpOutboxRepository(),
    contracts: contracts || contractModule.createFreeCorpContractRepository(), corps: createFreeCorpRepository(), clock,
    nowMs: () => 0, adapter: () => vendor.adapter, seams: () => ({ ok: true }), goods: () => CT.GOODS.goods,
    getGovernor: () => null, workClass: "MAINTENANCE", isRunning: () => true,
    bump: (name, n = 1) => { counters[name] = (counters[name] || 0) + n; }, metric: () => {}, log: () => {},
    setTimer: () => ({ cancel() {}, hasRef: () => false }), S,
    retention: { ventureRetentionMs: 7 * 86400000, pruneBatch: 50 }, mode,
    ...(withMarket ? { market, marketSeams } : {}), ...(getSurvival ? { getSurvival } : {}) });
  return { pump, counters };
}

const marketCounters = (counters) => Object.keys(counters).filter((k) => k.startsWith("ctMarket"));

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  test("SDP43 channel choice per key and gate, cumulative proceeds, migration 152 defaults an existing row", () => {
    const M = marketCfg({ marketSharePermille: 300 });
    const base = { contractKey: "fcc:2:1", kind: "WTS", lotIsk: 5000000, priceIsk: 4000000, quantity: 1000,
      corpIsk: 100000000, openForCorp: 0, openAtStation: 0, M, seamOk: true, durationOk: true };
    const first = chooseChannel(base);
    assert.deepStrictEqual(chooseChannel(base), first, "deterministic for one key");
    let market = 0;
    for (let n = 1; n <= 1000; n += 1) {
      if (chooseChannel({ ...base, contractKey: `fcc:2:${n}` }).channel === "MARKET") market += 1;
    }
    assert.ok(market >= 250 && market <= 350, String(market));
    const all = { ...base, M: { ...M, marketSharePermille: 1000 } };
    const reason = (over) => chooseChannel({ ...all, ...over }).reason;
    assert.strictEqual(reason({}), "MARKET");
    assert.strictEqual(reason({ M: { ...all.M, marketOrdersEnabled: false } }), "OFF");
    assert.strictEqual(reason({ kind: "COURIER" }), "OFF");
    assert.strictEqual(reason({ cleanup: true }), "OFF");
    assert.strictEqual(reason({ seamOk: false }), "SEAM");
    assert.strictEqual(reason({ durationOk: false }), "DURATION");
    assert.strictEqual(reason({ M: { ...all.M, marketSharePermille: 0 } }), "SHARE");
    assert.strictEqual(reason({ quantity: 0 }), "GOODS");
    assert.strictEqual(reason({ lotIsk: all.M.marketMaxLotIsk + 1 }), "LOT");
    assert.strictEqual(reason({ openForCorp: all.M.marketMaxOpenPerCorp }), "CORP_CAP");
    assert.strictEqual(reason({ openAtStation: all.M.marketMaxOpenPerStation }), "STATION_CAP");
    const unit = unitPriceCents(4000000, 1000);
    assert.strictEqual(unit, 400000);
    assert.strictEqual(brokerFeeIsk(unit, 1000, 30), 120000);
    assert.strictEqual(reason({ corpIsk: 119999 }), "NO_ISK");
    assert.strictEqual(reason({ corpIsk: 120000 }), "MARKET");
    const odd = unitPriceCents(1000, 3);
    const a = proceedsDelta(odd, 0, 3, 45);
    const b = proceedsDelta(odd, 3, 10, 45);
    const whole = proceedsDelta(odd, 0, 10, 45);
    assert.deepStrictEqual({ grossIsk: a.grossIsk + b.grossIsk, taxIsk: a.taxIsk + b.taxIsk,
      netIsk: a.netIsk + b.netIsk }, whole);
    assert.strictEqual(whole.grossIsk - whole.taxIsk, whole.netIsk);
    assert.deepStrictEqual(proceedsDelta(odd, 4, 4, 45), { grossIsk: 0, taxIsk: 0, netIsk: 0 });

    const m = MIGRATIONS.find((x) => x.version === 152);
    assert.ok(m && m.name === "free-corp-market-orders" && m.up === upFreeCorpMarketOrders);
    if (!driver.ok) return;
    const db = new driver.Database(":memory:");
    try {
      upFreeCorpOutbox(db);
      upFreeCorpContracts(db);
      upFreeCorpCouriers(db);
      db.prepare("INSERT INTO world_free_corp_contracts (contract_key, outbox_key, venture_id, corp_id, kind, goods, "
        + "state, open, type_id, station_id, system_id, issuer_character_id, issuer_corporation_id, lot_isk, "
        + "created_at, updated_at, version) VALUES ('fcc:2:1', 'lne:fc:ct:fcv:2:1', 'fcv:2:1', 2, 'WTS', 'ORE', "
        + "'PLANNED', 1, 34, 60000011, 30000001, 98000003, 98000002, 5000000, 1, 1, 1)").run();
      upFreeCorpMarketOrders(db);
      const row = db.prepare("SELECT channel, vendor_order_id, sold_quantity FROM world_free_corp_contracts").get();
      assert.deepStrictEqual({ ...row, sold_quantity: Number(row.sold_quantity) },
        { channel: "CONTRACT", vendor_order_id: null, sold_quantity: 0 });
      assert.throws(() => db.prepare("UPDATE world_free_corp_contracts SET vendor_order_id = '012'").run());
      assert.throws(() => db.prepare("UPDATE world_free_corp_contracts SET channel = 'OTHER'").run());
    } finally {
      db.close();
    }
  });

  test("SDP44 vendor facts: character sell orders are listed by GetCharOrders and 7 days is an allowed duration", () => {
    const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
    assert.ok(found.ok, found.reason);
    const proxy = fs.readFileSync(path.join(found.srcDir, "services", "market", "marketProxyService.js"), "utf8");
    assert.ok(proxy.includes("\"GetCharOrders\""), "GetCharOrders daemon call");
    assert.ok(proxy.includes("{ isCorp: false, id: sellerCharacterID"), "character seller branch");
    const rules = fs.readFileSync(path.join(found.srcDir, "services", "market", "marketRules.js"), "utf8");
    const line = rules.split(/\r?\n/).find((l) => l.includes("const ALLOWED_DURATIONS"));
    assert.ok(line && /\b7\b/.test(line), String(line));
  });

  needsDriver("SDP46 issue: share 1000 opens a MARKET row with the broker fee once, also after a crash before "
    + "the settle; a treasury short of the fee keeps the contract", async () => {
    await withStoreAsync(driver, (opened) => {
      const { S } = CT.planned(opened);
      const clock = createManualClock(H.T0 + 1000);
      const vendor = marketVendor();
      const isk0 = CT.corpOf(opened, 2).isk;
      const { pump, counters } = pumpOf(opened, { clock, vendor, S, market: marketCfg() });
      return pump.runNow().then((r) => {
        assert.strictEqual(r.issued, "issued", JSON.stringify(r));
        const c = CT.ctRows(opened)[0];
        assert.deepStrictEqual([c.channel, c.state, c.vendor_order_id, c.opened_at, c.vendor_contract_id],
          ["MARKET", "OPEN", "1", null, null]);
        assert.deepStrictEqual([c.expires_at, c.next_check_at], [H.T0 + 1000 + S.contractTtlMs, H.T0 + 1000 + S.pollMs]);
        const unit = unitPriceCents(c.price_isk, c.quantity);
        const fee = Math.ceil((unit * c.quantity / 100) * 30 / 1000);
        assert.strictEqual(CT.corpOf(opened, 2).isk, isk0 - fee);
        assert.deepStrictEqual([vendor.creates.length, counters.ctMarketIssued, counters.ctMarketBrokerFeeIsk],
          [0, 1, fee]);
        assert.deepStrictEqual([vendor.orders.get("1").priceCents, vendor.orders.get("1").durationDays], [unit, 7]);
        assert.deepStrictEqual([CT.obRows(opened)[0].state, CT.obRows(opened)[0].result_id], ["DONE", 1]);
      });
    });
    await withStoreAsync(driver, (opened) => {
      const { S } = CT.planned(opened);
      const clock = createManualClock(H.T0 + 1000);
      const vendor = marketVendor();
      const isk0 = CT.corpOf(opened, 2).isk;
      const real = contractModule.createFreeCorpContractRepository();
      const broken = { ...real, openMarketInTx: () => { throw new Error("crash before settle"); } };
      return pumpOf(opened, { clock, vendor, S, market: marketCfg(), contracts: broken }).pump.runNow().then((r1) => {
        assert.strictEqual(r1.issued, "SETTLE_FAILED");
        assert.strictEqual(CT.ctRows(opened)[0].state, "ISSUING");
        assert.strictEqual(CT.corpOf(opened, 2).isk, isk0, "no fee before the open");
        clock.set(H.T0 + 1000 + S.issueSpacingMs);
        return pumpOf(opened, { clock, vendor, S, market: marketCfg() }).pump.runNow();
      }).then((r2) => {
        assert.strictEqual(r2.issued, "issued");
        const c = CT.ctRows(opened)[0];
        assert.deepStrictEqual([c.state, c.vendor_order_id, vendor.orders.size], ["OPEN", "1", 1]);
        const fee = brokerFeeIsk(unitPriceCents(c.price_isk, c.quantity), c.quantity, 30);
        assert.strictEqual(CT.corpOf(opened, 2).isk, isk0 - fee, "the fee is taken once");
      });
    });
    await withStoreAsync(driver, (opened) => {
      const { S } = CT.planned(opened);
      H.exec(opened, "UPDATE world_free_corps SET isk = 0 WHERE corp_id = 2");
      const clock = createManualClock(H.T0 + 1000);
      const vendor = marketVendor();
      const { pump, counters } = pumpOf(opened, { clock, vendor, S, market: marketCfg() });
      return pump.runNow().then((r) => {
        assert.strictEqual(r.issued, "issued");
        const c = CT.ctRows(opened)[0];
        assert.deepStrictEqual([c.channel, c.state, vendor.creates.length, vendor.orders.size],
          ["CONTRACT", "OPEN", 1, 0]);
        assert.deepStrictEqual([counters.ctMarketSkipNoIsk, counters.ctIssued], [1, 1]);
      });
    });
  });

  test("empire-market channel: a type hidden at the station keeps the contract before the share roll", async () => {
    const base = { contractKey: "fcc:2:1", kind: "WTS", lotIsk: 5000000, priceIsk: 4000000, quantity: 1000,
      corpIsk: 100000000, openForCorp: 0, openAtStation: 0, M: marketCfg(), seamOk: true, durationOk: true };
    const today = chooseChannel(base);
    assert.strictEqual(today.reason, "MARKET");
    assert.deepStrictEqual(chooseChannel({ ...base, visibleOk: true }), today);
    assert.deepStrictEqual(chooseChannel({ ...base, visibleOk: () => true }), today);
    assert.deepStrictEqual(chooseChannel({ ...base, visibleOk: () => { throw new Error("rules broke"); } }), today);
    assert.deepStrictEqual(chooseChannel({ ...base, visibleOk: false }),
      { channel: "CONTRACT", reason: "EMPIRE_MARKET" });
    assert.deepStrictEqual(chooseChannel({ ...base, visibleOk: () => false,
      M: marketCfg({ marketSharePermille: 0 }) }), { channel: "CONTRACT", reason: "EMPIRE_MARKET" });
    assert.strictEqual(chooseChannel({ ...base, visibleOk: false, seamOk: false }).reason, "SEAM");
    if (!driver.ok) return;
    await withStoreAsync(driver, (opened) => {
      const { S } = CT.planned(opened);
      const clock = createManualClock(H.T0 + 1000);
      const vendor = marketVendor();
      const asked = [];
      const survival = { marketVisibleAt: (stationId, typeId) => { asked.push([stationId, typeId]); return false; } };
      const { pump, counters } = pumpOf(opened, { clock, vendor, S, market: marketCfg(),
        getSurvival: () => survival });
      return pump.runNow().then((r) => {
        assert.strictEqual(r.issued, "issued", JSON.stringify(r));
        const c = CT.ctRows(opened)[0];
        assert.deepStrictEqual([c.channel, vendor.orders.size, vendor.creates.length], ["CONTRACT", 0, 1]);
        assert.deepStrictEqual(asked, [[c.station_id, c.type_id]]);
        assert.deepStrictEqual([counters.fcMarketEmpireContract, counters.ctMarketSkipShare], [1, undefined]);
      });
    });
  });

  needsDriver("SDP47 progress is credited once per sold amount, a filled order ends SOLD with the net revenue",
    async () => {
      await withStoreAsync(driver, async (opened) => {
        const { S } = CT.planned(opened);
        const clock = createManualClock(H.T0 + 1000);
        const vendor = marketVendor();
        const { pump, counters } = pumpOf(opened, { clock, vendor, S, market: marketCfg() });
        await pump.runNow();
        const c0 = CT.ctRows(opened)[0];
        const q = c0.quantity;
        const part = Math.max(1, Math.floor(q * 0.4));
        const unit = unitPriceCents(c0.price_isk, q);
        const isk1 = CT.corpOf(opened, 2).isk;
        vendor.sell("1", part);
        clock.set(H.T0 + 1000 + S.pollMs);
        await pump.runNow();
        const first = proceedsDelta(unit, 0, part, 45);
        let c = CT.ctRows(opened)[0];
        assert.deepStrictEqual([c.state, c.sold_quantity, c.revenue_isk], ["OPEN", part, first.netIsk]);
        assert.strictEqual(CT.corpOf(opened, 2).isk, isk1 + first.netIsk);
        clock.set(H.T0 + 1000 + 2 * S.pollMs);
        await pump.runNow();
        assert.strictEqual(CT.corpOf(opened, 2).isk, isk1 + first.netIsk, "the same read credits nothing");
        vendor.sell("1", q - part);
        clock.set(H.T0 + 1000 + 3 * S.pollMs);
        await pump.runNow();
        const whole = proceedsDelta(unit, 0, q, 45);
        c = CT.ctRows(opened)[0];
        assert.deepStrictEqual([c.state, c.open, c.end_reason, c.sold_quantity, c.revenue_isk],
          ["SOLD", 0, "SOLD", q, whole.netIsk]);
        assert.strictEqual(CT.corpOf(opened, 2).isk, isk1 + whole.netIsk);
        assert.deepStrictEqual([counters.ctMarketSoldUnits, counters.ctMarketSold, counters.ctMarketRevenueIsk,
          counters.ctMarketSalesTaxIsk], [q, 1, whole.netIsk, whole.taxIsk]);
      });
    });

  needsDriver("SDP48 expiry withdraws, returns and voids the unsold rest once; the orphan scan closes tagged "
    + "escrows without a row within its budget", async () => {
    await withStoreAsync(driver, async (opened) => {
      const { S } = CT.planned(opened);
      const clock = createManualClock(H.T0 + 1000);
      const vendor = marketVendor();
      const { pump, counters } = pumpOf(opened, { clock, vendor, S, market: marketCfg() });
      await pump.runNow();
      const c0 = CT.ctRows(opened)[0];
      const q = c0.quantity;
      const part = Math.max(1, Math.floor(q * 0.3));
      const unit = unitPriceCents(c0.price_isk, q);
      vendor.sell("1", part);
      const isk1 = CT.corpOf(opened, 2).isk;
      clock.set(c0.expires_at);
      await pump.runNow();
      let c = CT.ctRows(opened)[0];
      const net = proceedsDelta(unit, 0, part, 45).netIsk;
      assert.deepStrictEqual([c.state, c.end_reason, c.sold_quantity, c.revenue_isk],
        ["RETURNING", "EXPIRED", part, net]);
      const plan = JSON.parse(c.return_plan);
      assert.deepStrictEqual(plan.map((p) => p.quantity), [q - part]);
      assert.deepStrictEqual([vendor.escrows.size, vendor.orders.get("1").state], [0, "cancelled"]);
      await pump.runNow();
      c = CT.ctRows(opened)[0];
      assert.deepStrictEqual([c.state, c.open], ["CLOSED", 0]);
      assert.strictEqual(vendor.hangar.size, 0, "the unsold rest is voided");
      assert.strictEqual(CT.corpOf(opened, 2).isk, isk1 + net, "the partial sale is credited once");
      assert.deepStrictEqual([counters.ctMarketReturned, counters.ctClosed], [1, 1]);
    });
    await withStoreAsync(driver, async (opened) => {
      const S = { ...H.cfgOf().freeCorps.contracts, enabled: true };
      const clock = createManualClock(H.T0 + 1000);
      const vendor = marketVendor();
      vendor.orphan("777", "fcc:9:9", 50);
      vendor.orphan("778", "fcc:9:10", 20);
      const { pump, counters } = pumpOf(opened, { clock, vendor, S,
        market: marketCfg({ marketMaxOrphansPerScan: 1 }) });
      await pump.runNow();
      assert.deepStrictEqual([counters.ctMarketOrphans, vendor.escrows.size], [1, 1]);
      assert.deepStrictEqual([vendor.orders.get("777").state, vendor.voids], ["cancelled",
        [`fcc:9:9:orphan:777:${vendor.nextItem - 2}`]]);
      await pump.runNow();
      assert.deepStrictEqual([counters.ctMarketOrphans, vendor.escrows.size, vendor.hangar.size], [2, 0, 0]);
      clock.set(H.T0 + 2000);
      const calls = vendor.marketCalls;
      await pump.runNow();
      assert.strictEqual(vendor.marketCalls, calls, "the next scan waits marketOrphanScanMs");
    });
  });

  needsDriver("SDP50 a missing market seam counts the wait and closes an OPEN row through the return plan only "
    + "after expiry plus the daemon duration and grace; a failed orphan void keeps the orphan for the next scan",
  async () => {
    await withStoreAsync(driver, async (opened) => {
      const { S } = CT.planned(opened);
      const clock = createManualClock(H.T0 + 1000);
      const vendor = marketVendor();
      const M = marketCfg();
      await pumpOf(opened, { clock, vendor, S, market: M }).pump.runNow();
      const c0 = CT.ctRows(opened)[0];
      assert.deepStrictEqual([c0.channel, c0.state], ["MARKET", "OPEN"]);
      const counters = {};
      const down = () => pumpOf(opened, { clock, vendor, S, market: M, counters,
        marketSeams: () => ({ ok: false, reason: "SEAM_UNAVAILABLE" }) }).pump;
      const dueAt = c0.expires_at + M.marketDurationDays * 86400000 + M.marketSeamWaitGraceMs;
      clock.set(dueAt - 1);
      await down().runNow();
      let c = CT.ctRows(opened)[0];
      assert.deepStrictEqual([c.state, c.next_check_at, counters.ctMarketSeamWait, counters.ctMarketSeamTimeout],
        ["OPEN", dueAt - 1 + S.pollMs, 1, undefined]);
      const escrow = vendor.escrows.get("1");
      vendor.escrows.delete("1");
      for (const [itemId, it] of escrow.items) vendor.hangar.set(itemId, it);
      clock.set(dueAt + S.pollMs);
      const pump = down();
      await pump.runNow();
      c = CT.ctRows(opened)[0];
      assert.deepStrictEqual([c.state, c.end_reason, JSON.parse(c.return_plan).map((p) => p.quantity)],
        ["RETURNING", "SEAM_TIMEOUT", [c0.quantity]]);
      await pump.runNow();
      c = CT.ctRows(opened)[0];
      assert.deepStrictEqual([c.state, c.open, vendor.hangar.size], ["CLOSED", 0, 0]);
      assert.deepStrictEqual([counters.ctMarketSeamWait, counters.ctMarketSeamTimeout], [2, 1]);
    });
    await withStoreAsync(driver, async (opened) => {
      const S = { ...H.cfgOf().freeCorps.contracts, enabled: true };
      const clock = createManualClock(H.T0 + 1000);
      const vendor = marketVendor();
      vendor.orphan("777", "fcc:9:9", 50);
      const realVoid = vendor.adapter.tradeVoidStack;
      vendor.adapter.tradeVoidStack = (spec) => {
        vendor.voids.push(spec.key);
        return { ok: false, reason: "VOID_FAILED", permanent: false, ambiguous: true };
      };
      const M = marketCfg({ marketMaxOrphansPerScan: 1 });
      const { pump, counters } = pumpOf(opened, { clock, vendor, S, market: M });
      await pump.runNow();
      assert.deepStrictEqual([counters.ctMarketOrphans, counters.ctMarketOrphanVoidRetry, vendor.escrows.size,
        vendor.hangar.size], [undefined, 1, 0, 1]);
      vendor.adapter.tradeVoidStack = realVoid;
      clock.set(H.T0 + 1000 + M.marketOrphanScanMs);
      await pump.runNow();
      assert.deepStrictEqual([counters.ctMarketOrphans, counters.ctMarketOrphanVoidRetry, vendor.hangar.size],
        [1, 1, 0]);
      assert.strictEqual(new Set(vendor.voids).size, 1, "the retry uses the same void key");
    });
    await withStoreAsync(driver, async (opened) => {
      const S = { ...H.cfgOf().freeCorps.contracts, enabled: true };
      const clock = createManualClock(H.T0 + 1000);
      const vendor = marketVendor();
      vendor.orphan("777", "fcc:9:9", 50);
      vendor.orphan("778", "fcc:9:10", 20);
      vendor.adapter.tradeVoidStack = () => ({ ok: false, reason: "VOID_FAILED", permanent: false, ambiguous: true });
      const M = marketCfg({ marketMaxOrphansPerScan: 1, marketOrphanVoidMaxAttempts: 2 });
      const { pump, counters } = pumpOf(opened, { clock, vendor, S, market: M });
      await pump.runNow();
      assert.deepStrictEqual([counters.ctMarketOrphanVoidRetry, vendor.escrows.size], [1, 1], "a full queue waits");
      clock.set(H.T0 + 1000 + M.marketOrphanScanMs);
      await pump.runNow();
      assert.deepStrictEqual([counters.ctMarketOrphanVoidDropped, counters.ctMarketOrphanVoidRetry,
        vendor.escrows.size], [1, 1, 1], "the dropped entry frees the queue");
      clock.set(H.T0 + 1000 + 2 * M.marketOrphanScanMs);
      await pump.runNow();
      assert.deepStrictEqual([counters.ctMarketOrphanVoidRetry, vendor.escrows.size], [2, 0], "the scan moves on");
    });
  });

  needsDriver("SDP51 a missing market seam closes an ISSUING row after created_at + maxIssueAgeMs + the daemon "
    + "duration and grace: no grant receipt -> CANCELLED, a receipt -> return plan and CLOSED", async () => {
    const issuing = async (opened, clock, vendor, M) => {
      const { S } = CT.planned(opened);
      const real = contractModule.createFreeCorpContractRepository();
      const broken = { ...real, openMarketInTx: () => { throw new Error("crash before settle"); } };
      const r = await pumpOf(opened, { clock, vendor, S, market: M, contracts: broken }).pump.runNow();
      assert.strictEqual(r.issued, "SETTLE_FAILED");
      const c = CT.ctRows(opened)[0];
      assert.deepStrictEqual([c.channel, c.state, c.expires_at], ["MARKET", "ISSUING", null]);
      H.exec(opened, `UPDATE world_free_corp_contracts SET next_check_at = ${c.created_at}`);
      clock.set(c.created_at + S.maxIssueAgeMs + M.marketDurationDays * 86400000 + M.marketSeamWaitGraceMs);
      const counters = {};
      const pump = pumpOf(opened, { clock, vendor, S, market: M, counters,
        marketSeams: () => ({ ok: false, reason: "SEAM_UNAVAILABLE" }) }).pump;
      return { c, counters, pump };
    };
    await withStoreAsync(driver, async (opened) => {
      const clock = createManualClock(H.T0 + 1000);
      const vendor = marketVendor();
      const { counters, pump } = await issuing(opened, clock, vendor, marketCfg());
      vendor.receipts.clear();
      vendor.escrows.clear();
      await pump.runNow();
      const c = CT.ctRows(opened)[0];
      assert.deepStrictEqual([c.state, c.open, c.end_reason], ["CANCELLED", 0, "SEAM_TIMEOUT"]);
      assert.deepStrictEqual([counters.ctMarketSeamWait, counters.ctMarketSeamTimeout, counters.ctCancelled],
        [1, 1, 1]);
    });
    await withStoreAsync(driver, async (opened) => {
      const clock = createManualClock(H.T0 + 1000);
      const vendor = marketVendor();
      const { c: c0, counters, pump } = await issuing(opened, clock, vendor, marketCfg());
      for (const [id, e] of [...vendor.escrows]) {
        vendor.escrows.delete(id);
        for (const [itemId, it] of e.items) vendor.hangar.set(itemId, it);
      }
      await pump.runNow();
      let c = CT.ctRows(opened)[0];
      assert.deepStrictEqual([c.state, c.end_reason, JSON.parse(c.return_plan).map((p) => p.quantity)],
        ["RETURNING", "SEAM_TIMEOUT", [c0.quantity]]);
      await pump.runNow();
      c = CT.ctRows(opened)[0];
      assert.deepStrictEqual([c.state, c.open, vendor.hangar.size], ["CLOSED", 0, 0]);
      assert.deepStrictEqual([counters.ctMarketSeamTimeout, counters.ctMarketReturned], [1, 1]);
    });
  });

  needsDriver("SDP49 flag off: no market call, rows and counters as without the market channel, W399-W401",
    async () => {
      const runOnce = (withMarket) => withStoreAsync(driver, async (opened) => {
        const { S } = CT.planned(opened);
        const clock = createManualClock(H.T0 + 1000);
        const vendor = marketVendor();
        const { pump, counters } = pumpOf(opened, { clock, vendor, S, withMarket,
          market: H.cfgOf().freeCorps });
        await pump.runNow();
        clock.set(H.T0 + 1000 + S.pollMs);
        await pump.runNow();
        return { rows: CT.ctRows(opened), counters, calls: vendor.marketCalls, status: pump.status() };
      });
      const off = await runOnce(true);
      const none = await runOnce(false);
      assert.strictEqual(off.calls, 0);
      assert.deepStrictEqual(marketCounters(off.counters), []);
      assert.deepStrictEqual(off.rows, none.rows);
      assert.deepStrictEqual(off.counters, none.counters);
      assert.deepStrictEqual(Object.keys(off.status).sort(), Object.keys(none.status).sort());
      assert.deepStrictEqual([off.rows[0].channel, off.rows[0].vendor_order_id, off.rows[0].sold_quantity],
        ["CONTRACT", null, 0]);

      const resolve = (env) => config.resolveConfig({ modDir: MOD_DIR, env }).warnings;
      const has = (ws, code) => ws.some((w) => w.includes(`(${code})`));
      const def = resolve({});
      assert.ok(!["W399", "W400", "W401"].some((code) => has(def, code)), def.join(" | "));
      const on = { EVEJS_LNE_FREE_CORPS_MARKET_ORDERS_ENABLED: "1" };
      assert.ok(has(resolve(on), "W399"));
      const wired = { ...on, EVEJS_LNE_FREE_CORPS_CONTRACTS_ENABLED: "1" };
      const ok = resolve(wired);
      assert.ok(!["W399", "W400", "W401"].some((code) => has(ok, code)), ok.join(" | "));
      assert.ok(has(resolve({ ...wired, EVEJS_LNE_FREE_CORPS_MARKET_DURATION_DAYS: "3" }), "W400"));
      assert.ok(has(resolve({ ...wired, EVEJS_LNE_FREE_CORPS_MARKET_DURATION_DAYS: "5" }), "W401"));
    });
};
