"use strict";

const assert = require("node:assert");
const path = require("node:path");

const config = require("../../../config");
const { createJournal } = require("../../../lib/persistence/journal");
const { createBudgetRepository } = require("../../../lib/economy/trade/budgetRepository");
const { createOfferRepository } = require("../../../lib/economy/trade/offerRepository");
const { stepAccepted, stepIntake } = require("../../../lib/economy/trade/intake");
const { createStationRepository } = require("../../../lib/stations/stationRepository");
const { EVENT_STATION_STOCK_CHANGED } = require("../../../lib/stations/schema");
const { createLedger } = require("../../../lib/economy/materials/ledger");
const { classOfReason, FLOW_CLASS } = require("../../../lib/economy/materials/reasonClass");
const { HULL_GROUPS } = require("../../../lib/fleets/schema");
const S = require("../../../lib/economy/trade/schema");
const { harness: H } = require("../../battle/settlement.test");
const { createFakeTradeAdapter } = require("../../_support/fakeTradeAdapter");

const driver = H.loadDriver();
const MOD_DIR = path.join(__dirname, "..", "..", "..");
const DEFAULTS = config.resolveConfig({ modDir: MOD_DIR, env: {} }).config;
const F = 500019;
const CORP = 999999;
const SYSTEM = 30000001;
const NPC_ID = 61000009;
const REF_NPC_ID = 61000010;
const GRACE = 600000;
const CAP = 1200;
const SEED = 500;
const QUANTITY = 1000;
const LEDGER_SETTINGS = Object.freeze({ maxEntriesPerPass: 512, scanWindow: 20000, retentionDays: 30, windowDays: 7,
  viewMaxRows: 500 });

function previousDirectWrite(db, stationId, deltas, at) {
  const sel = db.prepare("SELECT quantity FROM world_station_stock WHERE station_id = ? AND item_kind = ? AND item_key = ?");
  for (const d of deltas) {
    const cur = sel.get(stationId, d.itemKind, d.itemKey);
    const next = (cur ? cur.quantity : 0) + d.delta;
    if (cur) {
      db.prepare("UPDATE world_station_stock SET quantity = ?, updated_at = ? WHERE station_id = ? AND item_kind = ?"
        + " AND item_key = ?").run(next, at, stationId, d.itemKind, d.itemKey);
    } else {
      db.prepare("INSERT INTO world_station_stock (station_id, item_kind, item_key, quantity, updated_at)"
        + " VALUES (?, ?, ?, ?, ?)").run(stationId, d.itemKind, d.itemKey, next, at);
    }
  }
  db.prepare("UPDATE world_stations SET updated_at = ?, version = version + 1 WHERE station_id = ?").run(at, stationId);
}

module.exports = ({ test, skip }) => {
  const NAME = "WSL1 WTB intake goes through station stock: same stock as the direct write, journal TRADE_WTB_IN, "
    + "ledger TRADE row, replay credits nothing";
  if (!driver.ok) {
    skip(NAME, `better-sqlite3 unavailable (${driver.detail})`);
    return;
  }
  test(NAME, () => H.withStore(driver, async (reopen) => {
    const opened = reopen();
    const shared = H.sharedOf();
    const clock = shared.clock;
    const at = clock.now();
    const journal = createJournal({ clock, maxPayloadBytes: 16384, maxRows: 500 });
    const budgets = createBudgetRepository({ journal, clock });
    const offers = createOfferRepository({ journal, budgets, ids: shared.ids, clock });
    const stations = createStationRepository({ journal, isKnownFaction: () => true, hullGroups: HULL_GROUPS,
      limits: { ...DEFAULTS.stations, maxStockQuantity: CAP } });
    const tx = (fn) => { const r = opened.store.transaction("test", fn); assert.ok(r.ok, JSON.stringify(r)); return r.value; };
    for (const [stationId, npcStationId] of [["st-w", NPC_ID], ["st-ref", REF_NPC_ID]]) {
      const made = tx((db) => stations.createStation(db, { stationId, kind: "npc", npcStationId, systemId: SYSTEM,
        ownerFactionId: F, ownerCorporationId: CORP, origin: "seed", at }, `wsl:${stationId}`));
      assert.ok(made.ok, JSON.stringify(made));
      const seeded = tx((db) => stations.applyStockChange(db, { stationId, key: `wsl:${stationId}:seed`, reason: "SEED",
        at, deltas: [{ itemKind: "mineral", itemKey: "type:34", delta: SEED }] }));
      assert.ok(seeded.ok, JSON.stringify(seeded));
    }
    assert.ok(tx((db) => budgets.fundInTx(db, { factionId: F, units: 100000, paidUntilTo: at, iskPerUnit: 1000,
      capIsk: 1000000000, at }, `fund:${at}`)).ok);

    const made = tx((db) => offers.createOfferInTx(db, { factionId: F, stationId: "st-w", systemId: SYSTEM,
      issuerCorporationId: CORP, itemKind: "mineral", itemKey: "type:34", typeId: 34, quantity: QUANTITY,
      unitPriceMilli: 1100, iskTotal: QUANTITY * 1100, refPriceMilli: 1000, capPriceMilli: 1960, priceSource: "bid",
      expiresAt: at + 259200000, at }, "wsl:offer"));
    assert.ok(made.ok, JSON.stringify(made));
    const id = made.offer.offerId;
    const step = (v, from, to, dt, patch) => assert.ok(tx((db) => offers.transitionOfferInTx(db, { offerId: id,
      expectedVersion: v, from, to, reason: "", at: at + dt, patch }, S.transitionKey(id, v, to))).ok);
    step(1, S.PLANNED, S.ISSUING, 0, { expiresAt: at + 259200000 });
    step(2, S.ISSUING, S.OPEN, 1000, { contractId: 790101 });
    step(3, S.OPEN, S.ACCEPTED, 2000, { acceptorCharacterId: 999 });

    const adapter = createFakeTradeAdapter();
    adapter._addHangarStack(CORP, NPC_ID, 8101, 34, 600);
    adapter._addHangarStack(CORP, NPC_ID, 8102, 34, 400);
    const deps = { store: opened.store, journal, offers, adapter, clock, telemetry: null, logger: { log() {} },
      stockRepository: stations,
      config: { ...DEFAULTS, trade: { ...DEFAULTS.trade, enabled: true, intakeGraceMs: GRACE },
        stations: { ...DEFAULTS.stations, maxStockQuantity: CAP } } };
    const offerOf = () => tx((db) => offers.getOffer(db, id)).offer;
    const rows = (stationId) => tx((db) => db.prepare("SELECT item_kind, item_key, quantity FROM world_station_stock"
      + " WHERE station_id = ? ORDER BY item_kind, item_key").all(stationId)).map((r) => [r.item_kind, r.item_key,
      Number(r.quantity)]);
    const versionOf = (stationId) => tx((db) => db.prepare("SELECT version FROM world_stations WHERE station_id = ?")
      .get(stationId)).version;
    const ledger = createLedger({ store: opened.store, journal, settings: LEDGER_SETTINGS, telemetry: null,
      getStationRepository: () => stations, elapsedNow: () => 0, logger: { log() {} } });
    assert.ok(ledger.runLedgerPass(at).init);
    const flows = () => tx((db) => db.prepare("SELECT faction_id, item_key, flow_class, in_units, out_units FROM "
      + "world_material_flow_days ORDER BY flow_class").all()).map((r) => [Number(r.faction_id), r.item_key,
      r.flow_class, Number(r.in_units), Number(r.out_units)]);

    clock.advance(2000 + GRACE + 1);
    const acc = await stepAccepted(deps, offerOf(), { stationId: NPC_ID, kind: "npc", ownerCorporationId: CORP,
      systemId: SYSTEM, destroyed: false });
    assert.strictEqual(acc.action, "PLAN", JSON.stringify(acc));
    const wVersion = versionOf("st-w");
    const del = await stepIntake(deps, offerOf());
    const expectedQ = Math.min(QUANTITY, CAP - SEED);
    assert.deepStrictEqual(del, { action: "DELIVERED", deliveredQuantity: expectedQ, short: true });

    const refVersion = versionOf("st-ref");
    tx((db) => { previousDirectWrite(db, "st-ref", [{ itemKind: "mineral", itemKey: "type:34", delta: expectedQ }],
      clock.now()); return { ok: true }; });
    assert.deepStrictEqual(rows("st-w"), rows("st-ref"), "same stock as the previous direct write");
    assert.deepStrictEqual(rows("st-w"), [["mineral", "type:34", CAP]]);
    assert.strictEqual(versionOf("st-w") - wVersion, versionOf("st-ref") - refVersion, "same version bump");

    const stockKey = `${S.intakeOutboxKey(id)}:stock`;
    const entry = tx((db) => journal.findByKey(db, stockKey));
    assert.ok(entry.found, "stock change journaled");
    assert.strictEqual(entry.entry.eventType, EVENT_STATION_STOCK_CHANGED);
    assert.deepStrictEqual(entry.entry.payload, { stationId: "st-w", reason: S.STOCK_REASON_BUY_IN,
      deltas: [{ itemKind: "mineral", itemKey: "type:34", delta: expectedQ }] });
    assert.deepStrictEqual(classOfReason(S.STOCK_REASON_BUY_IN), { flowClass: FLOW_CLASS.TRADE, known: true });
    assert.strictEqual(ledger.runLedgerPass(clock.now()).applied, 1);
    assert.deepStrictEqual(flows(), [[F, "type:34", FLOW_CLASS.TRADE, expectedQ, 0]]);

    const again = await stepIntake(deps, offerOf());
    assert.strictEqual(again.action, "STALE");
    assert.deepStrictEqual(rows("st-w"), [["mineral", "type:34", CAP]], "replay: no second credit");
    assert.strictEqual(tx((db) => ({ ok: true, n: db.prepare("SELECT COUNT(*) AS n FROM world_event_journal WHERE "
      + "idempotency_key = ?").get(stockKey).n })).n, 1, "one journal entry");
    assert.strictEqual(ledger.runLedgerPass(clock.now()).applied, 0);
    assert.deepStrictEqual(flows(), [[F, "type:34", FLOW_CLASS.TRADE, expectedQ, 0]]);
  }));
};
