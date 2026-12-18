"use strict";

const assert = require("node:assert");
const path = require("node:path");

const config = require("../../config");
const { createJournal } = require("../../lib/persistence/journal");
const { createBudgetRepository } = require("../../lib/economy/trade/budgetRepository");
const { createOfferRepository } = require("../../lib/economy/trade/offerRepository");
const { buildTradeCatalog } = require("../../lib/economy/trade/tradeCatalog");
const { stepAccepted, stepIntake } = require("../../lib/economy/trade/intake");
const S = require("../../lib/economy/trade/schema");
const { createFuelRepository } = require("../../lib/economy/fuel/fuelRepository");
const { createFuelService } = require("../../lib/economy/fuel/fuelService");
const { isotopesFromIce, withholdIce } = require("../../lib/economy/fuel/iceYield");
const FS = require("../../lib/economy/fuel/schema");
const { harness: H } = require("../battle/settlement.test");
const { createFakeTradeAdapter } = require("../_support/fakeTradeAdapter");

const driver = H.loadDriver();
const MOD_DIR = path.join(__dirname, "..", "..");
const DEFAULTS = config.resolveConfig({ modDir: MOD_DIR, env: {} }).config;
const F = 500003;
const CORP = 1000035;
const SYSTEM = 30000001;
const GRACE = 600000;
const FUEL_TYPES = Object.freeze([16274, 17887, 17888, 17889]);
const PRICE = 10;
const NEED_PER_JUMP = 100;
const STATIONS = Object.freeze([
  { stationId: "st-1", npcStationId: 61000001 },
  { stationId: "st-2", npcStationId: 61000002 },
  { stationId: "st-3", npcStationId: 61000003 },
]);

function fuelEnv(opened, shared) {
  const clock = shared.clock;
  const at = clock.now();
  const journal = createJournal({ clock, maxPayloadBytes: 16384, maxRows: 500 });
  const budgets = createBudgetRepository({ journal, clock });
  const holder = { fuel: null };
  const offers = createOfferRepository({ journal, budgets, ids: shared.ids, clock, catalog: buildTradeCatalog({}),
    isFuelType: (typeId) => holder.fuel.isFuelType(typeId) });
  const tx = (fn) => {
    const r = opened.store.transaction("test", fn);
    assert.ok(r.ok, JSON.stringify(r));
    return r.value;
  };
  const funded = tx((db) => budgets.fundInTx(db, { factionId: F, units: 100000, paidUntilTo: at, iskPerUnit: 1000,
    capIsk: 1000000000, at }, `fund:${at}`));
  assert.ok(funded.ok, JSON.stringify(funded));
  tx((db) => {
    for (const s of STATIONS) {
      db.prepare(`INSERT INTO world_stations (station_id, kind, npc_station_id, type_id, structure_family,
        system_id, owner_faction_id, owner_corporation_id, state, state_until_at, name, position_json, origin,
        evejs_item_id, destroyed_at, created_at, updated_at, version) VALUES (?, 'npc', ?, 35834, 'Amarr', ?,
        ?, ?, 'ONLINE', NULL, 'Test Station', '{"x":0,"y":0,"z":0}', 'seed', NULL, NULL, ?, ?, 1)`)
        .run(s.stationId, s.npcStationId, SYSTEM, F, CORP, at, at);
    }
  });
  const records = STATIONS.map((s) => ({ stationId: s.stationId, kind: "npc", npcStationId: s.npcStationId,
    systemId: SYSTEM, ownerFactionId: F, ownerCorporationId: CORP, state: "ONLINE" }));
  const stations = { getMode: () => "ready", repository: { listStationsOfFaction: () => ({ ok: true, records }) } };
  const trade = { getMode: () => "run", offers,
    planOfferInTx: (db, spec, ik) => offers.createOfferInTx(db, spec, `${ik}:offer`) };
  const survival = { fuelOn: () => true, fuelTypeIds: () => FUEL_TYPES, isotopeUnitIsk: () => PRICE,
    unitsPerJumpForComposition: () => NEED_PER_JUMP };
  const repository = createFuelRepository({ journal });
  const fuel = createFuelService({ survival, journal, repository, scheduler: null,
    fleetRepository: { listFleetsByFaction: () => ({ ok: true, fleets: [{ composition: [] }] }) },
    config: { survival: DEFAULTS.survival, fleets: DEFAULTS.fleets, trade: DEFAULTS.trade },
    getTrade: () => trade, getStations: () => stations });
  holder.fuel = fuel;
  const seeded = tx((db) => repository.seedIfMissingInTx(db, { factionId: F, units: 100, at }, FS.seedKey(F)));
  assert.ok(seeded.ok, JSON.stringify(seeded));
  const purchase = (dueAt) => tx((db) => fuel.onPurchase({ eventType: FS.PURCHASE_EVENT, dueAt,
    payload: { factionId: F } }, { anchorAt: dueAt }).effect(db));
  const isotopeOffers = () => tx((db) => db.prepare("SELECT station_id, type_id, quantity, unit_price_milli, state "
    + "FROM world_trade_offers WHERE item_kind = 'pi' ORDER BY station_id").all());
  const reserve = () => tx((db) => repository.getInTx(db, F)).reserve;
  const stockRows = () => tx((db) => db.prepare("SELECT count(*) AS n FROM world_station_stock").get().n);
  return { at, clock, store: opened.store, journal, offers, repository, fuel, tx, purchase, isotopeOffers, reserve,
    stockRows };
}

function sellSpec(at) {
  return { side: S.SIDE_SELL, factionId: F, stationId: "st-1", systemId: SYSTEM, issuerCorporationId: CORP,
    itemKind: "pi", itemKey: `type:${FUEL_TYPES[0]}`, typeId: FUEL_TYPES[0], quantity: 10, unitPriceMilli: 12000,
    iskTotal: 120, refPriceMilli: 12000, capPriceMilli: null, priceSource: S.PRICE_SOURCE_ASK,
    expiresAt: at + 86400000, at };
}

module.exports = ({ test, skip }) => {
  test("FUS1 isotopesFromIce counts only fuel materials, scales with the yield; withholdIce takes the exact amount", () => {
    const materials = new Map([[1, [{ typeId: 16272, quantity: 50 }, { typeId: 16274, quantity: 300 },
      { typeId: 16273, quantity: 150 }]], [2, [{ typeId: 17888, quantity: 500 }]]]);
    const base = { iceTypeIds: [1], materialsOf: (id) => materials.get(id), fuelTypeIds: FUEL_TYPES, units: 10000 };
    assert.deepStrictEqual(isotopesFromIce({ ...base, yieldPermille: 100 }), { iceUnits: 1000, isotopes: 600 });
    assert.deepStrictEqual(isotopesFromIce({ ...base, yieldPermille: 200 }), { iceUnits: 2000, isotopes: 1200 });
    assert.deepStrictEqual(isotopesFromIce({ ...base, iceTypeIds: [1, 2], yieldPermille: 100 }),
      { iceUnits: 1000, isotopes: 800 });
    assert.deepStrictEqual(isotopesFromIce({ ...base, fuelTypeIds: [16273], yieldPermille: 100 }),
      { iceUnits: 1000, isotopes: 300 });
    for (const off of [{ fuelTypeIds: [] }, { yieldPermille: 0 }, { iceTypeIds: [] }, { fuelTypeIds: [16275] }]) {
      assert.deepStrictEqual(isotopesFromIce({ ...base, yieldPermille: 100, ...off }), { iceUnits: 0, isotopes: 0 },
        JSON.stringify(off));
    }
    const haul = { "type:34": 700, "type:35": 200, "type:36": 101 };
    const keep = withholdIce(haul, 100);
    assert.strictEqual(Object.values(keep).reduce((a, b) => a + b, 0), 901);
    assert.ok(Object.keys(keep).every((k) => keep[k] <= haul[k]), JSON.stringify(keep));
    assert.deepStrictEqual(withholdIce(haul, 0), haul);
    assert.deepStrictEqual(withholdIce(haul, 5000), {});
  });

  test("FUS4 a failed ice read is not remembered as a system without ice: counted, retried, then bounded", () => {
    const ICE = 16264;
    const counts = {};
    const reads = [];
    const failing = (id) => ({ ok: true, drift: [], issues: [{ source: "ice", systemId: id, detail: "authority busy" }],
      systems: new Map([[id, { systemId: id, ice: null }]]) });
    const good = (id) => ({ ok: true, drift: [], issues: [],
      systems: new Map([[id, { systemId: id, ice: { typeIds: [ICE], names: ["Ice"] } }]]) });
    const plan = [failing, good];
    const adapter = {
      readLocalResources: (ids) => {
        reads.push(ids[0]);
        return (plan.shift() || failing)(ids[0]);
      },
      readTypeMaterials: (ids) => ({ ok: true, materials: new Map(ids.map((id) => [id,
        [{ typeId: FUEL_TYPES[0], quantity: 300 }]])) }),
    };
    const make = (maxFailures) => createFuelService({ survival: { fuelOn: () => true, fuelTypeIds: () => FUEL_TYPES,
      isotopeUnitIsk: () => PRICE, unitsPerJumpForComposition: () => 0 }, journal: null, repository: null,
    fleetRepository: null, scheduler: null, adapter, telemetry: { count: (n, k) => { counts[n] = (counts[n] || 0) + k; } },
    config: { survival: DEFAULTS.survival, fleets: DEFAULTS.fleets,
      trade: { ...DEFAULTS.trade, localResourcesMaxFailures: maxFailures } } });
    const fuel = make(DEFAULTS.trade.localResourcesMaxFailures);
    assert.strictEqual(fuel.iceYieldOf(SYSTEM, 10000), null);
    assert.strictEqual(counts["survival.fuel.iceReadFailed"], 1);
    assert.ok(fuel.getStatus().lastError.startsWith("ICE_READ_FAILED: authority busy"), fuel.getStatus().lastError);
    const second = fuel.iceYieldOf(SYSTEM, 10000);
    assert.ok(second && second.isotopes > 0, JSON.stringify(second));
    fuel.iceYieldOf(SYSTEM, 10000);
    assert.deepStrictEqual(reads, [SYSTEM, SYSTEM], "a good read is cached");

    reads.length = 0;
    const bounded = make(2);
    for (let i = 0; i < 4; i += 1) assert.strictEqual(bounded.iceYieldOf(SYSTEM + 1, 10000), null);
    assert.deepStrictEqual(reads, [SYSTEM + 1, SYSTEM + 1], "no reads past localResourcesMaxFailures");
  });

  if (!driver.ok) {
    for (const name of ["FUS2", "FUS3"]) skip(name, `better-sqlite3 unavailable (${driver.detail})`);
    return;
  }

  test("FUS2 below target a purchase keeps at most maxOpenBuyOffers isotope offers instead of a treasury buy, "
    + "above target none, and LNE never offers isotopes for sale", () => H.withStore(driver, async (reopen) => {
    const env = fuelEnv(reopen(), H.sharedOf());
    const max = DEFAULTS.survival.fuel.maxOpenBuyOffers;
    assert.strictEqual(max, 2);
    const target = DEFAULTS.survival.fuel.reserveTargetJumps * NEED_PER_JUMP;
    const quantity = Math.min(DEFAULTS.survival.fuel.buyOfferQuantity, target - 100);
    const milli = PRICE * DEFAULTS.survival.fuel.buyPremiumPermille;

    const first = env.purchase(env.at);
    assert.deepStrictEqual([first.ok, first.units, first.offered, first.noTreasury], [true, 0, 2, undefined],
      JSON.stringify(first));
    assert.deepStrictEqual(env.isotopeOffers(), [
      { station_id: "st-1", type_id: FUEL_TYPES[0], quantity, unit_price_milli: milli, state: S.PLANNED },
      { station_id: "st-2", type_id: FUEL_TYPES[1], quantity, unit_price_milli: milli, state: S.PLANNED },
    ]);
    const second = env.purchase(env.at + 1);
    assert.deepStrictEqual([second.ok, second.offered], [true, 0], JSON.stringify(second));
    assert.strictEqual(env.isotopeOffers().length, max);
    assert.strictEqual(env.reserve().units, 100, "no treasury buy while the offers are open");

    env.tx((db) => env.repository.creditInTx(db, { factionId: F, units: target, at: env.at, cap: target * 10 }, "fus2:fill"));
    const above = env.purchase(env.at + 2);
    assert.deepStrictEqual([above.ok, above.units, above.offered], [true, 0, undefined], JSON.stringify(above));
    assert.strictEqual(env.isotopeOffers().length, max);

    const sold = env.tx((db) => env.offers.createOfferInTx(db, sellSpec(env.at), "fus2:sell"));
    assert.deepStrictEqual(sold, { ok: false, reason: "TRADE_INVALID_INPUT", detail: "sell:fuel" });
  }));

  test("FUS3 a player delivery on an isotope offer raises the fuel reserve and leaves the station stock alone", () =>
    H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const env = fuelEnv(reopen(), shared);
      env.purchase(env.at);
      const offer = env.tx((db) => env.offers.listOpenBuysOfTypes(db, F, "pi", [...FUEL_TYPES], 8)).offers[0];
      const id = offer.offerId;
      const step = (v, from, to, dt, patch) => {
        const t = env.tx((db) => env.offers.transitionOfferInTx(db, { offerId: id, expectedVersion: v, from, to,
          reason: "", at: env.at + dt, patch }, S.transitionKey(id, v, to)));
        assert.ok(t.ok, JSON.stringify(t));
      };
      step(1, S.PLANNED, S.ISSUING, 0, { expiresAt: env.at + 259200000 });
      step(2, S.ISSUING, S.OPEN, 1000, { contractId: 790001 });
      step(3, S.OPEN, S.ACCEPTED, 2000, { acceptorCharacterId: 999 });

      const adapter = createFakeTradeAdapter();
      adapter._addHangarStack(CORP, STATIONS[0].npcStationId, 8001, offer.typeId, offer.quantity);
      const deps = { store: env.store, journal: env.journal, offers: env.offers, adapter, clock: env.clock,
        telemetry: null, logger: { log() {} }, catalog: buildTradeCatalog({}),
        config: { ...DEFAULTS, trade: { ...DEFAULTS.trade, enabled: true, intakeGraceMs: GRACE } } };
      const offerOf = () => env.tx((db) => env.offers.getOffer(db, id)).offer;
      const stockBefore = env.stockRows();
      const before = env.reserve().units;
      shared.clock.advance(2000 + GRACE + 1);
      const acc = await stepAccepted({ ...deps, fuel: true }, offerOf(), { stationId: STATIONS[0].npcStationId,
        kind: "npc", ownerCorporationId: CORP, systemId: SYSTEM, destroyed: false });
      assert.strictEqual(acc.action, "PLAN", JSON.stringify(acc));
      const del = await stepIntake({ ...deps, fuelSink: env.fuel }, offerOf());
      assert.deepStrictEqual(del, { action: "DELIVERED", deliveredQuantity: offer.quantity });
      assert.strictEqual(env.reserve().units, before + offer.quantity);
      assert.strictEqual(env.stockRows(), stockBefore, "world_station_stock unchanged");
      assert.strictEqual(offerOf().state, S.DELIVERED);
      const again = await stepIntake({ ...deps, fuelSink: env.fuel }, offerOf());
      assert.strictEqual(again.action, "STALE");
      assert.strictEqual(env.reserve().units, before + offer.quantity);
    }));
};
