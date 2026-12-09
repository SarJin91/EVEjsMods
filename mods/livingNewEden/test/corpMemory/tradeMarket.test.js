"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const config = require("../../config");
const loader = require("../../loader");
const { applyMarketModifier } = require("../../lib/fame/market");
const { surchargeOf, createMarketSlot, marketSettingsOf } = require("../../lib/corpMemory/market");
const { tradeStanceOf } = require("../../lib/corpMemory/trade");
const { TIER } = require("../../lib/corpMemory/schema");
const { createJournal } = require("../../lib/persistence/journal");
const { createBudgetRepository } = require("../../lib/economy/trade/budgetRepository");
const { createOfferRepository } = require("../../lib/economy/trade/offerRepository");
const { createTradeService } = require("../../lib/economy/trade/tradeService");
const S = require("../../lib/economy/trade/schema");
const { cfg, withFile, open, boot, loadDriver, T0 } = require("./service.test").harness;

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const PROBE = path.resolve(__dirname, "..", "_support", "marketContextProbe.js");
const HOOK_FILE = require.resolve("../../lib/adapter/fameMarketHook");
const FACTION = 500001;
const CORP_A = 1000125;
const SUP_OK = 111;
const SUP_GRUDGE = 222;
const FAVORED = 444;
const SYS = 30000142;
const STATION = { stationId: "npc-1", systemId: 30000001, kind: "npc", ownerCorporationId: 1000001 };

const DEFAULTS = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } }).config;
const TRADE_ON = Object.freeze({ ...DEFAULTS.corpMemory.trade, enabled: true });
const MARKET_ON = Object.freeze({ ...DEFAULTS.corpMemory.market, enabled: true });

function freshHook() {
  const kept = require.cache[HOOK_FILE];
  delete require.cache[HOOK_FILE];
  try {
    return require(HOOK_FILE);
  } finally {
    require.cache[HOOK_FILE] = kept;
  }
}

function station(ownerID, extra = {}) {
  return { isStation: true, characterID: SUP_GRUDGE, station: { ownerID, factionID: FACTION },
    limits: { acc: 0.08, cnt: 5 }, brokerCommissionRate: 0.03, ...extra };
}

const near = (a, b) => Math.abs(a - b) < 1e-12;

let victim = 900000;
const kill = (characterId) => {
  victim += 1;
  return { characterId, ownerId: CORP_A, ownerSource: "owner", victimFactionId: FACTION, victimId: victim,
    victimTypeId: 621, systemId: SYS, atMs: T0 + victim, kind: "npc" };
};
let helpSeq = 0;
const help = (characterId) => {
  helpSeq += 1;
  return { characterId, ownerId: FACTION, kind: "job", key: `job:${helpSeq}`, systemId: SYS, atMs: T0 + 2 };
};

let idCounter = 0;
const IDS = { next: (p) => `${p}_cpm_${++idCounter}` };

function seedSupplier(tx, offers, characterId, typeId, contractId) {
  const at = T0 - 1000;
  const created = tx((db) => offers.createOfferInTx(db, {
    factionId: FACTION, stationId: STATION.stationId, systemId: STATION.systemId,
    issuerCorporationId: STATION.ownerCorporationId, itemKind: "mineral", itemKey: `type:${typeId}`, typeId,
    quantity: 1000, unitPriceMilli: 1100, iskTotal: 1100, refPriceMilli: 1000, capPriceMilli: 1960,
    priceSource: "bid", expiresAt: at + 86400000, at,
  }, `ik:cpm:${characterId}:offer`));
  assert.ok(created.ok && created.offer, JSON.stringify(created));
  let offer = created.offer;
  for (const [from, to, patch] of [[S.PLANNED, S.ISSUING, { expiresAt: at + 86400000 }],
    [S.ISSUING, S.OPEN, { contractId }], [S.OPEN, S.ACCEPTED, { acceptorCharacterId: characterId }]]) {
    const r = tx((db) => offers.transitionOfferInTx(db, { offerId: offer.offerId, expectedVersion: offer.version,
      from, to, reason: "", at, patch }, S.transitionKey(offer.offerId, offer.stateSeq + 1, to)));
    assert.ok(r.ok, `${from}->${to} ${JSON.stringify(r)}`);
    offer = r.offer;
  }
}

module.exports = ({ test, skip }) => {
  test("CPM40 fameMarketHook chain: fame then corpMemory, composed result, a throwing slot fails open alone, "
    + "setSlot(fn) without a name is the fame slot", () => {
    const hook = freshHook();
    const vendorOut = Object.freeze({ isStation: true, limits: Object.freeze({ acc: 0.1 }), brokerCommissionRate: 0.03,
      trail: Object.freeze([]) });
    const e = { getMarketContext: () => vendorOut, computeSalesTaxAmount: () => 0 };
    assert.deepStrictEqual(hook.install(e), { ok: true, installed: true });
    const tag = (name) => (c) => ({ ...c, trail: [...c.trail, name] });
    assert.deepStrictEqual(hook.setSlot(tag("corpMemory"), "corpMemory"), { ok: true });
    assert.deepStrictEqual(hook.setSlot(tag("fame")), { ok: true });
    assert.deepStrictEqual(e.getMarketContext().trail, ["fame", "corpMemory"], "fixed order, not registration order");
    assert.deepStrictEqual([hook.getStatus().slot, hook.getStatus().slots], [true, ["fame", "corpMemory"]]);

    hook.setSlot((c) => applyMarketModifier(c, { taxPermille: 100, brokerPermille: 100 },
      { maxSurchargePermille: 500 }), "fame");
    hook.setSlot(createMarketSlot({ heatOf: () => ({ tier: TIER.VENDETTA }), settings: MARKET_ON }), "corpMemory");
    const ctx = { ...station(CORP_A), limits: { acc: 0.1 } };
    const e2 = { getMarketContext: () => ctx, computeSalesTaxAmount: () => 0 };
    hook.install(e2);
    const both = e2.getMarketContext();
    assert.ok(near(both.limits.acc, 0.1 * 1.1 * 1.25), String(both.limits.acc));
    assert.ok(near(both.brokerCommissionRate, 0.03 * 1.1 * 1.25), String(both.brokerCommissionRate));

    hook.setSlot(() => { throw new Error("boom"); }, "fame");
    const failed = e2.getMarketContext();
    assert.ok(near(failed.limits.acc, 0.1 * 1.25), "the corpMemory slot still runs");
    const st = hook.getStatus();
    assert.deepStrictEqual([st.failOpen, st.failOpenBySlot], [1, { fame: 1, corpMemory: 0 }]);
    assert.deepStrictEqual(hook.setSlot(() => null, "other"), { ok: false, reason: "SLOT_NAME_INVALID" });
    assert.deepStrictEqual(hook.setSlot("x", "corpMemory"), { ok: false, reason: "SLOT_INVALID" });
    hook.setSlot(null);
    assert.deepStrictEqual([hook.getStatus().slot, hook.getStatus().slots], [false, ["corpMemory"]]);
    hook.setSlot(null, "corpMemory");
    assert.strictEqual(e2.getMarketContext(), ctx, "no slot -> the vendor object");
    assert.deepStrictEqual(ctx.limits, { acc: 0.1 }, "vendor result untouched");
  });

  test("CPM41 loader: fameMarket wrap installs with fame off and corpMemory.market on, stays off without it", () => {
    const logger = { log() {}, logError() {}, debug() {} };
    const run = (conf) => {
      const ctx = { state: {}, logger, loadConfig: () => ({ ok: true, config: { enabled: true, debug: false,
        dataDir: "/x", ...conf }, sources: {}, warnings: [], errors: [] }) };
      const h = loader.buildHooks(ctx).find((x) => x.name === "fameMarket");
      const exportsObj = { getMarketContext: () => ({}), computeSalesTaxAmount: () => 0 };
      const original = exportsObj.getMarketContext;
      assert.strictEqual(h.match(path.join("x", "services", "market", "marketRules"), exportsObj), true);
      h.run(exportsObj);
      return [ctx.state.fameMarket, exportsObj.getMarketContext !== original];
    };
    const fameOff = { enabled: true, marketTaxEnabled: false, marketBrokerEnabled: false };
    assert.deepStrictEqual(run({ fame: fameOff, corpMemory: { enabled: true, market: { enabled: true } } }),
      ["installed", true]);
    assert.deepStrictEqual(run({ fame: fameOff, corpMemory: { enabled: true, market: { enabled: false } } }),
      ["disabled", false]);
    assert.deepStrictEqual(run({ fame: fameOff, corpMemory: { enabled: false, market: { enabled: true } } }),
      ["disabled", false]);
    assert.deepStrictEqual(run({ corpMemory: { enabled: true, market: { enabled: true } },
      modules: { world: { enabled: false } } }), ["disabled", false]);
    assert.deepStrictEqual(run({ fame: { enabled: true, marketTaxEnabled: true } }), ["installed", true]);

    const P = "EVEJS_LNE_CORP_MEMORY_";
    const warn = (env) => config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(), ...env } })
      .warnings.filter((w) => w.includes("(W384)") || w.includes("(W385)"));
    assert.deepStrictEqual(warn({}), []);
    assert.deepStrictEqual(warn({ [`${P}MARKET_ENABLED`]: "1", [`${P}TRADE_ENABLED`]: "1" }),
      ["corpMemory.trade.enabled and corpMemory.market.enabled without corpMemory.enabled - no effect (W384)"]);
    assert.deepStrictEqual(warn({ [`${P}ENABLED`]: "1", [`${P}TRADE_ENABLED`]: "1",
      EVEJS_LNE_TRADE_PRIVATE_OFFERS_ENABLED: "1" }), ["corpMemory.trade.enabled without corpMemory.favorEnabled - "
      + "no favored supplier, only the grudge refusal works (W385)"]);
    assert.deepStrictEqual(warn({ [`${P}ENABLED`]: "1", [`${P}TRADE_ENABLED`]: "1",
      EVEJS_LNE_TRADE_PRIVATE_OFFERS_ENABLED: "1", EVEJS_LNE_TRADE_PRIVATE_CONTRACTS_ENABLED: "0" }),
    ["corpMemory.trade.enabled with trade.privateContractsEnabled false - private offers are off, no effect (W385)"]);
    assert.deepStrictEqual(warn({ [`${P}ENABLED`]: "1", [`${P}TRADE_ENABLED`]: "1" }),
      ["corpMemory.trade.enabled without trade.privateOffersEnabled - no effect (W385)"]);
  });

  test("CPM42 createMarketSlot: VENDETTA station corporation raises tax and broker by 250 permille, capped at "
    + "300; NONE or no station owner -> the same context", () => {
    const tiers = new Map([[CORP_A, TIER.VENDETTA]]);
    const counts = {};
    const bump = (name) => { counts[name] = (counts[name] || 0) + 1; };
    const slot = createMarketSlot({ heatOf: (characterId, ownerId) => ({ tier: characterId === SUP_GRUDGE
      ? tiers.get(ownerId) || TIER.NONE : TIER.NONE }), settings: MARKET_ON, bump });
    const ctx = station(CORP_A);
    const out = slot(ctx);
    assert.ok(near(out.limits.acc, 0.08 * 1.25) && near(out.brokerCommissionRate, 0.03 * 1.25), JSON.stringify(out));
    assert.strictEqual(out.limits.cnt, 5);
    assert.deepStrictEqual(ctx.limits, { acc: 0.08, cnt: 5 }, "the input is not mutated");
    const capped = createMarketSlot({ heatOf: () => ({ tier: TIER.VENDETTA }),
      settings: { ...MARKET_ON, vendettaPermille: 400 } })(station(CORP_A));
    assert.ok(near(capped.limits.acc, 0.08 * 1.3), String(capped.limits.acc));
    tiers.set(CORP_A, TIER.HOSTILE);
    assert.ok(near(slot(station(CORP_A)).limits.acc, 0.08 * 1.1));
    tiers.set(CORP_A, TIER.WARY);
    const wary = station(CORP_A);
    assert.strictEqual(slot(wary), wary, "below minTier");
    const other = station(1000999);
    assert.strictEqual(slot(other), other, "NONE");
    const noOwner = station(0, { station: { factionID: FACTION } });
    assert.strictEqual(slot(noOwner), noOwner, "no station.ownerID");
    const inSpace = station(CORP_A, { isStation: false });
    assert.strictEqual(slot(inSpace), inSpace);
    assert.deepStrictEqual(counts, { marketCalls: 6, marketModified: 2, marketNoStation: 2 });
    assert.deepStrictEqual(surchargeOf(TIER.NONE, MARKET_ON), { taxPermille: 0, brokerPermille: 0 });
    assert.deepStrictEqual(surchargeOf(TIER.VENDETTA, MARKET_ON), { taxPermille: 250, brokerPermille: 250 });
    assert.deepStrictEqual(marketSettingsOf({ corpMemory: { market: { ...MARKET_ON, minTier: "NONE" } } }).ok, false);
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("CPM43 corp memory trade on SQLite", `no SQLite driver: ${driver.detail}`);
  } else {
    test("CPM43 tradeService: HOSTILE supplier refused, TRUSTED player added with bonus 50, trade.enabled=false "
      + "-> the same list as without corpMemory; the market slot mounts and unmounts", () => {
      assert.deepStrictEqual(DEFAULTS.corpMemory.trade, { enabled: false, favoredMinTier: "TRUSTED",
        refuseMinTier: "HOSTILE", trustedBonusPermille: 50, honoredBonusPermille: 100, maxFavoredPerReview: 8 });
      assert.deepStrictEqual(DEFAULTS.corpMemory.market, { enabled: false, minTier: "HOSTILE", hostilePermille: 100,
        vendettaPermille: 250, maxSurchargePermille: 300 });
      assert.deepStrictEqual(tradeStanceOf({ grudgeTier: TIER.HOSTILE, favorTier: "HONORED" }, TRADE_ON),
        { refuse: true, favored: false, bonusPermille: 0 });
      assert.deepStrictEqual(tradeStanceOf({ grudgeTier: TIER.WARY, favorTier: "HONORED" }, TRADE_ON),
        { refuse: false, favored: true, bonusPermille: 100 });
      withFile((file) => {
        const opened = open(driver, file);
        try {
          const clock = { t: T0, now() { return this.t; } };
          const slots = [];
          const adapter = { setCorpMemoryMarketSlot: (fn) => {
            slots.push(fn);
            return { ok: true };
          } };
          const cm = boot(opened, cfg({ favorEnabled: true, trade: TRADE_ON, market: MARKET_ON }), clock, { adapter });
          for (let i = 0; i < 3; i += 1) assert.strictEqual(cm.onNpcKill(kill(SUP_GRUDGE)).outcome, "RECORDED");
          for (const characterId of [FAVORED, FAVORED, SUP_GRUDGE, SUP_GRUDGE]) {
            assert.strictEqual(cm.onHelp(help(characterId)).outcome, "RECORDED");
          }
          assert.strictEqual(cm.regardOf(SUP_GRUDGE, FACTION).grudgeTier, TIER.HOSTILE);
          assert.strictEqual(cm.favorOf(FAVORED, FACTION).tier, "TRUSTED");

          const tx = (fn) => {
            const r = opened.store.transaction("test", fn);
            assert.ok(r.ok, JSON.stringify(r));
            return r.value;
          };
          const journal = createJournal({ clock, maxPayloadBytes: 16384, maxRows: 500 });
          const budgets = createBudgetRepository({ journal, clock });
          const offers = createOfferRepository({ journal, budgets, ids: IDS, clock });
          tx((db) => budgets.fundInTx(db, { factionId: FACTION, units: 1000, paidUntilTo: T0, iskPerUnit: 1000,
            capIsk: 1000000, at: T0 }, "fund:cpm"));
          seedSupplier(tx, offers, SUP_OK, 35, 720001);
          seedSupplier(tx, offers, SUP_GRUDGE, 36, 720002);
          const readStanding = (characterId) => ([SUP_OK, SUP_GRUDGE].includes(characterId)
            ? { ok: true, found: true, standing: 5.5 } : { ok: true, found: false });
          const listOf = (tradeOn, withMemory) => {
            const conf = { ...DEFAULTS, trade: { ...DEFAULTS.trade, privateOffersEnabled: true },
              corpMemory: { ...DEFAULTS.corpMemory, enabled: true, trade: { ...TRADE_ON, enabled: tradeOn } } };
            const trade = createTradeService({ budgets, offers, config: conf, clock, telemetry: null,
              logger: { log() {} }, readStanding, ...(withMemory ? { getCorpMemory: () => cm } : {}) });
            const snap = tx((db) => trade.readForReview(db, FACTION, { stations: [STATION], at: T0, limit: 10 }));
            assert.ok(snap.ok, JSON.stringify(snap));
            return snap.trade.suppliers;
          };
          const plain = listOf(false, false);
          assert.deepStrictEqual(plain.map((s) => [s.characterId, s.bonusPermille]), [[SUP_OK, 60], [SUP_GRUDGE, 60]]);
          assert.deepStrictEqual(listOf(false, true), plain, "trade.enabled=false -> unchanged list");
          assert.deepStrictEqual(listOf(true, true), [{ characterId: SUP_OK, standingMilli: 5500, bonusPermille: 60 },
            { characterId: FAVORED, standingMilli: 0, bonusPermille: 50 }]);
          const counters = cm.getStatus().counters;
          assert.deepStrictEqual([counters.suppliersRefusedGrudge, counters.suppliersFavored], [2, 2],
            "the grudging supplier is refused on the list and again when favored");

          assert.strictEqual(cm.getStatus().market, "on");
          assert.strictEqual(typeof slots[0], "function");
          const ctx = station(CORP_A);
          assert.ok(near(slots[0](ctx).limits.acc, 0.08 * 1.1), "HOSTILE corporation -> 100 permille");
          cm.stop("test");
          assert.deepStrictEqual(slots.slice(1), [null], "stop unmounts the slot");
          assert.strictEqual(slots[0](ctx), ctx, "a stale slot after stop passes the context");
        } finally {
          opened.store.close("test");
        }
      });
    });
  }

  test("CPM44 vendor fact: the real marketRules.getMarketContext returns station.ownerID, characterID, isStation, "
    + "limits.acc and brokerCommissionRate", () => {
    const r = spawnSync(process.execPath, [PROBE, path.join(SERVER_SRC, "services", "market", "marketRules.js"),
      "60003760"], { encoding: "utf8", timeout: 60000 });
    const out = String(r.stdout || "");
    const line = out.split(/\r?\n/).find((l) => l.startsWith("LNE_SHAPE"));
    assert.ok(line && line.startsWith("LNE_SHAPE:"), `${line || ""}\n${String(r.stderr || "").slice(0, 500)}`);
    const shape = JSON.parse(line.slice("LNE_SHAPE:".length));
    for (const key of ["characterID", "stationID", "station", "isStation", "brokerCommissionRate", "limits"]) {
      assert.ok(shape.keys.includes(key), key);
    }
    assert.deepStrictEqual({ exported: shape.exported, characterID: shape.characterID,
      stationOwnerID: shape.stationOwnerID, isStation: shape.isStation, acc: shape.acc,
      brokerCommissionRate: shape.brokerCommissionRate }, { exported: "function", characterID: "number",
      stationOwnerID: "number", isStation: "boolean", acc: "number", brokerCommissionRate: "number" });
  });
};
