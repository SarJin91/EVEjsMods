"use strict";

const assert = require("node:assert");

const { createManualClock } = require("../../lib/util/clock");
const { createRng } = require("../../lib/util/rng");
const { createIdGenerator } = require("../../lib/util/ids");
const { harness: H } = require("../battle/settlement.test");
const { harness: R } = require("./review.test");
const { harness: TFP } = require("./ai/tradeFleetPriority.test");

const BUYER = R.CONCORD;
const SELLER = R.AMARR;
const ITEM = "type:34";
const SELLER_STOCK = 30000;
const START_ISK = 1000000000;
const MAX_STEPS = 40;

const TRADE_ENV = Object.freeze({ EVEJS_LNE_STRATEGY_ACTIVE_FACTIONS: `${SELLER},${BUYER}`,
  EVEJS_LNE_STRATEGY_CAMPAIGNS: "none", EVEJS_LNE_STRATEGY_MAX_REVIEWS_PER_PASS: "8",
  EVEJS_LNE_UPKEEP_ENABLED: "0", EVEJS_LNE_TREASURY_ENABLED: "1", EVEJS_LNE_MATERIALS_ENABLED: "1",
  EVEJS_LNE_MATERIALS_TRADE_ENABLED: "1" });
const NO_FACTORY_ENV = Object.freeze({ ...TRADE_ENV, EVEJS_LNE_PRODUCTION_TARGET_STOCK_FLEETS: "0" });

function fakeMaterials() {
  return {
    profileOf: (f) => ({ ok: true, items: f === BUYER ? [{ itemKey: ITEM, extractable: false, minedPerDay: 0,
      inPerDay: 0, usePerDay: 20000, stock: 0, coverPermille: 0, status: "CRITICAL" }] : [] }),
    mixForSystem: () => ({ ok: false, reason: "MATERIALS_OFF" }),
    listSurpluses: () => ({ ok: true, rows: [{ factionId: SELLER, itemKey: ITEM, status: "SURPLUS",
      stock: SELLER_STOCK, usePerDay: 0 }] }),
  };
}

async function tradeRun(reopen, tradeEnv, opts = {}) {
  const clock = createManualClock(R.START_MS);
  const shared = { clock, ids: createIdGenerator({ clock, rng: createRng(41) }), graph: R.graphOf(),
    controllers: new Map(R.THEATRE.map((id) => [id, R.SANSHA])) };
  const materials = fakeMaterials();
  const dispatches = [];
  const sellerNotes = new Set();
  const sellerShips = [];
  const hooks = { beforeEffect: (d, snapshot) => {
    if (d.factionId !== SELLER) return d;
    const mt = snapshot && snapshot.materialTrade;
    if (mt && Array.isArray(mt.ship)) sellerShips.push({ at: snapshot.at, ship: mt.ship.map((s) => ({ ...s })) });
    for (const n of d.notes || []) sellerNotes.add(n);
    for (const i of d.intents) {
      if (i.type === "CONVOY_DISPATCH") dispatches.push({ at: clock.now(), purpose: i.purpose, fleetId: i.fleetId });
    }
    return d;
  } };
  const env = await R.bootAll(reopen(), shared, tradeEnv,
    { treasury: true, logistics: true, production: true, getMaterials: () => materials, hooks });
  const stationOf = (f) => env.q("SELECT station_id, system_id FROM world_stations WHERE owner_faction_id = ? "
    + "AND state = 'ONLINE' AND station_id LIKE 'upw-%' ORDER BY station_id", f)[0];
  const src = stationOf(SELLER);
  const dst = stationOf(BUYER);
  assert.ok(src && dst, JSON.stringify({ src, dst }));
  const t0 = clock.now();
  env.tx((db) => {
    db.prepare("DELETE FROM world_station_stock WHERE item_kind = 'mineral'").run();
    const s = env.stations.repository.applyStockChange(db, { stationId: src.station_id, key: "mtr:seed",
      reason: "TEST", at: t0, deltas: [{ itemKind: "mineral", itemKey: ITEM, delta: SELLER_STOCK }] });
    assert.ok(s.ok, JSON.stringify(s));
    for (const f of [SELLER, BUYER]) {
      const seeded = env.treasury.seedAllianceInTx(db, f, t0);
      assert.ok(seeded.ok, JSON.stringify(seeded));
      const c = env.treasury.creditIncomeInTx(db, { factionId: f, isk: START_ISK, at: t0 }, `mtr:income:${f}`);
      assert.ok(c.ok, JSON.stringify(c));
    }
  });
  const fleet = opts.noFleet ? { ok: true, fleetId: null } : env.fleets.createFleet({ factionId: SELLER,
    currentSystemId: src.system_id, homeSystemId: src.system_id, fleetRole: "logistics",
    composition: [{ hullGroup: "industrial", count: 2 }, { hullGroup: "frigate", count: 2 }] }, "mtr:convoy");
  assert.ok(fleet.ok, JSON.stringify(fleet));
  const balance = (f) => env.tx((db) => env.treasury.readMarketAccountInDb(db, f, clock.now())).balanceIsk;
  const qty = (stationId) => (env.q("SELECT quantity FROM world_station_stock WHERE station_id = ? AND item_key = ?",
    stationId, ITEM)[0] || { quantity: 0 }).quantity;
  const trades = () => env.q("SELECT trade_id, state, quantity, price_isk, settled_isk, delivered_units, "
    + "source_station_id, dest_station_id, created_at FROM world_material_trades ORDER BY trade_id");
  const pointOf = (state) => ({ state, buyer: balance(BUYER), seller: balance(SELLER), src: qty(src.station_id),
    dst: qty(dst.station_id) });
  const seen = [pointOf("NONE")];
  let last = [];
  for (let k = 1; k <= MAX_STEPS; k += 1) {
    await R.passesAt(env, shared, R.START_MS + k * R.I);
    last = trades();
    const state = last.length ? last[0].state : "NONE";
    if (seen[seen.length - 1].state !== state) seen.push(pointOf(state));
    if (state === "DELIVERED" || state === "CANCELLED" || state === opts.stopAt) break;
  }
  const probed = opts.probe ? await opts.probe({ env, shared, clock, trades, sellerShips }) : null;
  const reviewKeys = (f, type) => env.q("SELECT count(*) AS n FROM world_event_journal WHERE idempotency_key LIKE ? "
    + "AND state = 'APPLIED'", `strategy:review:${f}:%:${type}`)[0].n;
  const out = { seen, trades: last, src: src.station_id, dst: dst.station_id, fleetId: fleet.fleetId, dispatches,
    sellerNotes: [...sellerNotes].sort(), trade: env.config.materials.trade, probed,
    applied: [reviewKeys(BUYER, "MATERIAL_TRADE"), reviewKeys(SELLER, "CONVOY_DISPATCH")] };
  env.logistics.stop("test");
  env.production.stop("test");
  env.strategy.stop("test");
  return out;
}

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("MTR1 full review of two factions: the buyer agrees and pays, the seller ships by convoy, delivery "
    + "pays the seller; both balances move by the price and the minerals move between the stations", async () => {
    const r = await H.withStore(driver, (reopen) => tradeRun(reopen, NO_FACTORY_ENV));
    const info = JSON.stringify(r);
    assert.strictEqual(r.trades.length, 1, info);
    const t = r.trades[0];
    assert.deepStrictEqual([t.state, t.source_station_id, t.dest_station_id], ["DELIVERED", r.src, r.dst], info);
    assert.ok(t.quantity > 0 && t.quantity <= SELLER_STOCK && t.price_isk > 0, info);
    assert.deepStrictEqual([t.delivered_units, t.settled_isk], [t.quantity, t.price_isk], info);
    assert.deepStrictEqual(r.applied, [1, 1], info);
    const [none, shipping, delivered] = r.seen;
    assert.deepStrictEqual(r.seen.map((p) => p.state), ["NONE", "SHIPPING", "DELIVERED"], info);
    assert.deepStrictEqual([none.buyer, none.seller, none.src, none.dst], [START_ISK, START_ISK, SELLER_STOCK, 0], info);
    assert.deepStrictEqual([shipping.buyer, shipping.seller, shipping.src, shipping.dst],
      [START_ISK - t.price_isk, START_ISK, SELLER_STOCK - t.quantity, 0], info);
    assert.deepStrictEqual([delivered.buyer, delivered.seller, delivered.src, delivered.dst],
      [START_ISK - t.price_isk, START_ISK + t.price_isk, SELLER_STOCK - t.quantity, t.quantity], info);
  });

  needsDriver("MTR2 default production targets, the seller's factories have no route from its station: the factory "
    + "convoys are skipped with a note, the one seller fleet ships the fresh trade at once and it is delivered",
  async () => {
    const r = await H.withStore(driver, (reopen) => tradeRun(reopen, TRADE_ENV));
    const info = JSON.stringify({ seen: r.seen.map((p) => p.state), trades: r.trades, dispatches: r.dispatches,
      notes: r.sellerNotes });
    assert.strictEqual(r.trades.length, 1, info);
    const t = r.trades[0];
    assert.deepStrictEqual([t.state, t.delivered_units], ["DELIVERED", t.quantity], info);
    const urgentAt = t.created_at + Math.floor((r.trade.agreeTtlMs * r.trade.urgentShipPermille) / 1000);
    assert.ok(r.dispatches.length > 0 && r.dispatches[0].purpose === "TRADE", info);
    assert.ok(r.dispatches[0].fleetId === r.fleetId && r.dispatches[0].at < urgentAt, info);
    assert.ok(r.dispatches.every((d) => d.purpose !== "MINERALS_TO_FACTORY"), info);
    assert.ok(r.sellerNotes.some((n) => /^LOGISTICS_DEST_UNREACHABLE:\d+$/.test(n)), info);
  });

  needsDriver("MTR3 an agreed trade one millisecond before the urgentShipPermille share of agreeTtlMs is not urgent "
    + "and waits behind a factory convoy; at the threshold it is urgent and takes the fleet first", async () => {
    const thresholdOf = (P) => Math.floor((P.agreeTtlMs * P.urgentShipPermille) / 1000);
    const probe = async ({ env, shared, clock, sellerShips }) => {
      const threshold = thresholdOf(env.config.materials.trade);
      const out = {};
      for (const [name, age] of [["before", threshold - 1], ["at", threshold]]) {
        for (let k = 1; k <= MAX_STEPS && !(name in out); k += 1) {
          const T = clock.now() + R.I;
          env.tx((db) => db.prepare("UPDATE world_material_trades SET created_at = ? WHERE state = 'AGREED'")
            .run(T - age));
          const n = sellerShips.length;
          await R.passesAt(env, shared, T);
          const hit = sellerShips.slice(n).find((x) => x.at === T && x.ship.length > 0);
          if (hit) out[name] = hit.ship[0];
        }
      }
      return out;
    };
    const r = await H.withStore(driver, (reopen) => tradeRun(reopen, NO_FACTORY_ENV,
      { noFleet: true, stopAt: "AGREED", probe }));
    const info = JSON.stringify({ seen: r.seen.map((p) => p.state), trades: r.trades, probed: r.probed });
    assert.ok(thresholdOf(r.trade) > 0 && r.trade.urgentShipPermille < 1000, info);
    assert.ok(r.probed.before && r.probed.at, info);
    assert.deepStrictEqual([r.probed.before.urgent, r.probed.at.urgent], [false, true], info);
    const order = (s) => TFP.review([TFP.tradeShip(s.urgent)]).purposes;
    assert.deepStrictEqual(order(r.probed.before), ["MINERALS_TO_FACTORY:lf1"], info);
    assert.deepStrictEqual(order(r.probed.at), ["TRADE:lf1"], info);
  });
};
