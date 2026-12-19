"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { planUpkeep } = require("../../lib/strategy/ai/upkeep");
const { rowBoundsOfConfig } = require("../../lib/strategy/reviewBound");
const { STOCK_CHANGE_FIXED_ROWS } = require("../../lib/strategy/reviewRows");
const { createReviewService } = require("../../lib/strategy/reviewService");
const { UPKEEP_MATERIALS } = require("../../lib/economy/data/upkeepMaterials");
const { upkeepDrawKey } = require("../../lib/economy/materials/upkeepDraw");
const { createManualClock } = require("../../lib/util/clock");
const { createRng } = require("../../lib/util/rng");
const { createIdGenerator } = require("../../lib/util/ids");
const { createViewRegistry } = require("../../lib/observer/views");
const { harness: H } = require("../battle/settlement.test");
const { harness: R } = require("./review.test");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const REVIEW = "FACTION_STRATEGY_REVIEW";
const SHIPS = 50;
const BASKET = Object.freeze(Object.fromEntries(UPKEEP_MATERIALS.map((m) => [m.itemKey, m.perShipPerPeriod])));

const DRAW_ENV = Object.freeze({ EVEJS_LNE_STRATEGY_ACTIVE_FACTIONS: String(R.AMARR),
  EVEJS_LNE_STRATEGY_CAMPAIGNS: "none", EVEJS_LNE_STRATEGY_MAX_REVIEWS_PER_PASS: "8",
  EVEJS_LNE_UPKEEP_PERIOD_MS: String(R.I), EVEJS_LNE_MATERIALS_ENABLED: "1",
  EVEJS_LNE_MATERIALS_UPKEEP_DRAW_ENABLED: "1", EVEJS_LNE_MATERIALS_UPKEEP_DRAW_MAX_STATIONS_PER_PERIOD: "1" });

function resolve(env) {
  const r = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(), ...env } });
  assert.deepStrictEqual(r.errors, []);
  return r;
}

function serviceOf(cfg) {
  return createReviewService({ store: {}, journal: {}, strategyRepository: { limits: { maxResourceUnits: 1 } },
    intelRepository: {}, registry: {}, kinds: { list: [], get: () => null }, powerTable: {}, scoring: {},
    scheduler: {}, fleets: {}, clock: { now: () => 0 }, worldSeed: 1, config: cfg, hostility: () => true,
    isCampaignOk: () => true, industryCatalog: {} });
}

async function bootDraw(reopen, seed, stationsMode) {
  const clock = createManualClock(R.START_MS);
  const shared = { clock, ids: createIdGenerator({ clock, rng: createRng(seed) }), graph: R.graphOf(),
    controllers: new Map(R.THEATRE.map((id) => [id, R.SANSHA])) };
  for (const id of [30001721, 30001954, 30001955]) shared.controllers.set(id, R.AMARR);
  const hold = { effect: null, armed: false };
  const hooks = { beforeEffect: (d) => {
    if (d.factionId !== R.AMARR) return d;
    const charged = (i) => i.type === "UPKEEP" && i.charged > 0;
    if (!d.intents.some(charged)) return d;
    if (stationsMode && stationsMode.atEffect) stationsMode.value = stationsMode.atEffect;
    hold.armed = true;
    return { ...d, intents: d.intents.map((i) => (charged(i) ? { ...i, ships: SHIPS } : i)) };
  } };
  const wrapScheduler = (sch) => ({ ...sch, registerHandler: (type, h, o) => sch.registerHandler(type, (ev, hctx) => {
    const r = h(ev, hctx);
    if (type === REVIEW && hold.armed && r && r.effect && ev.payload.factionId === R.AMARR) {
      hold.effect = r.effect;
      hold.armed = false;
    }
    return r;
  }, o) });
  const strategyViews = createViewRegistry();
  const env = await R.bootAll(reopen(), shared, DRAW_ENV,
    { world: R.upkeepWorld(shared.controllers, new Map()), hooks, wrapScheduler, strategyViews,
      getStations: (s) => (stationsMode && stationsMode.value ? { ...s, getMode: () => stationsMode.value } : s) });
  const station = env.q("SELECT station_id FROM world_stations WHERE owner_faction_id = ? AND state = 'ONLINE' "
    + "ORDER BY station_id", R.AMARR)[0].station_id;
  env.tx((db) => db.prepare("DELETE FROM world_station_stock WHERE item_kind = 'mineral' AND station_id IN "
    + "(SELECT station_id FROM world_stations WHERE owner_faction_id = ?)").run(R.AMARR));
  let seq = 0;
  const seedStock = (qty) => {
    seq += 1;
    const r = env.tx((db) => env.stations.repository.applyStockChange(db, { stationId: station, key: `ud:seed:${seq}`,
      reason: "TEST", at: clock.now(), deltas: Object.entries(qty).map(([itemKey, delta]) => ({ itemKind: "mineral",
        itemKey, delta })) }));
    assert.ok(r.ok, JSON.stringify(r));
  };
  const stock = () => Object.fromEntries(env.q("SELECT item_key AS k, quantity AS q FROM world_station_stock "
    + "WHERE station_id = ? AND item_kind = 'mineral' ORDER BY item_key", station).map((x) => [x.k, x.q]));
  const faction = () => env.q("SELECT * FROM world_factions WHERE faction_id = ?", R.AMARR)[0];
  const notes = () => strategyViews.getView("factions").getData().factions.find((x) => x.factionId === R.AMARR)
    .lastReview.notes;
  return { env, shared, hold, station, seedStock, stock, faction, notes };
}

module.exports = ({ test, skip }) => {
  test("UD3 upkeepDraw off: params null, the UPKEEP intent has no ships, the review row bound is unchanged; on: "
    + "+maxStationsPerPeriod x (stock rows + basket) and a warning without materials.enabled", () => {
    const off = resolve({});
    const d = off.config.materials.upkeepDraw;
    assert.deepStrictEqual([d.enabled, d.maxStationsPerPeriod, d.tritaniumPerShipPerPeriod, d.pyeritePerShipPerPeriod,
      d.mexallonPerShipPerPeriod], [false, 2, 100, 30, 10]);
    assert.strictEqual(serviceOf(off.config).params.upkeepDraw, null);
    const snap = { at: 3 * R.I, faction: { resourceUnits: 1000, reserveUnits: 0 }, doctrine: null,
      upkeep: { mode: "ready", paidUntil: R.I, unpaidPeriods: 0, controlledCount: 2, captured: [], liveShips: SHIPS,
        stationCount: 1 } };
    const P = serviceOf(resolve({ EVEJS_LNE_UPKEEP_PERIOD_MS: String(R.I) }).config).params;
    const plain = planUpkeep(snap, null, P);
    assert.strictEqual(plain.intents[0].charged, 2);
    assert.strictEqual("ships" in plain.intents[0], false);
    const on = resolve({ EVEJS_LNE_UPKEEP_PERIOD_MS: String(R.I), EVEJS_LNE_MATERIALS_ENABLED: "1",
      EVEJS_LNE_MATERIALS_UPKEEP_DRAW_ENABLED: "1" });
    const P2 = serviceOf(on.config).params;
    assert.deepStrictEqual(P2.upkeepDraw.basket.map((b) => [b.itemKey, b.perShipPerPeriod]),
      [["type:34", 100], ["type:35", 30], ["type:36", 10]]);
    const drawn = planUpkeep(snap, null, P2);
    assert.deepStrictEqual(drawn.intents[0], { ...plain.intents[0], ships: SHIPS });
    const base = resolve({ EVEJS_LNE_MATERIALS_ENABLED: "1" });
    assert.strictEqual(rowBoundsOfConfig(on.config).review - rowBoundsOfConfig(base.config).review,
      2 * (STOCK_CHANGE_FIXED_ROWS + UPKEEP_MATERIALS.length));
    const warned = resolve({ EVEJS_LNE_MATERIALS_UPKEEP_DRAW_ENABLED: "1" }).warnings;
    assert.ok(warned.some((w) => w.startsWith("materials.upkeepDraw.enabled without materials.enabled")),
      warned.join("; "));
    assert.ok(!on.warnings.some((w) => w.startsWith("materials.upkeepDraw")), on.warnings.join("; "));
  });

  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("UD1 50 ships with stock: one charged period takes 50 x basket from the largest station; the replayed "
    + "effect and the same period key are duplicates", () => H.withStore(driver, async (reopen) => {
    const t = await bootDraw(reopen, 61);
    await R.passesAt(t.env, t.shared, R.START_MS + R.I);
    t.seedStock({ "type:34": 20000, "type:35": 20000, "type:36": 20000 });
    const before = t.stock();
    const paid0 = t.faction().upkeep_paid_until;
    assert.ok(paid0 !== null, "anchor period set");
    await R.passesAt(t.env, t.shared, R.START_MS + 2 * R.I);
    const paid1 = t.faction().upkeep_paid_until;
    assert.strictEqual(paid1, paid0 + R.I);
    const after = t.stock();
    assert.deepStrictEqual(Object.keys(BASKET).map((k) => before[k] - after[k]),
      Object.values(BASKET).map((q) => SHIPS * q));
    assert.ok(!t.notes().some((n) => n.startsWith("UPKEEP_MATERIAL_SHORT")), JSON.stringify(t.notes()));
    assert.strictEqual(typeof t.hold.effect, "function");
    const replay = t.env.tx((db) => t.hold.effect(db));
    assert.ok(replay.ok && replay.applied.UPKEEP === undefined, JSON.stringify(replay));
    assert.deepStrictEqual(t.stock(), after);
    const again = t.env.tx((db) => t.env.stations.repository.applyStockChange(db, { stationId: t.station,
      key: upkeepDrawKey(R.AMARR, paid1 / R.I, t.station), reason: "UPKEEP_DRAW", at: t.shared.clock.now(),
      deltas: Object.entries(BASKET).map(([itemKey, q]) => ({ itemKind: "mineral", itemKey, delta: -SHIPS * q })) }));
    assert.deepStrictEqual(again, { ok: true, duplicate: true });
    assert.deepStrictEqual(t.stock(), after);
    t.env.strategy.stop("test");
  }));

  needsDriver("UD2 stock below the due amount: the station is emptied of that mineral, note UPKEEP_MATERIAL_SHORT, "
    + "faction stays ACTIVE and its upkeep is paid", () => H.withStore(driver, async (reopen) => {
    const t = await bootDraw(reopen, 67);
    await R.passesAt(t.env, t.shared, R.START_MS + R.I);
    t.seedStock({ "type:34": 1000, "type:35": 20000 });
    const paid0 = t.faction().upkeep_paid_until;
    await R.passesAt(t.env, t.shared, R.START_MS + 2 * R.I);
    const after = t.stock();
    assert.deepStrictEqual(after, { "type:35": 20000 - SHIPS * BASKET["type:35"] });
    const notes = t.notes();
    assert.ok(notes.includes("UPKEEP_MATERIAL_SHORT:type:34"), JSON.stringify(notes));
    assert.ok(notes.includes("UPKEEP_MATERIAL_SHORT:type:36"), JSON.stringify(notes));
    const row = t.faction();
    assert.deepStrictEqual([row.status, row.upkeep_paid_until], ["ACTIVE", paid0 + R.I]);
    t.env.strategy.stop("test");
  }));

  needsDriver("UD4 stations module off: upkeep is paid without a draw and without UPKEEP_MATERIAL_STATIONS_NOT_READY; "
    + "stations going back to loading before the effect: the note is there", () => H.withStore(driver, async (reopen) => {
    const mode = { value: null, atEffect: null };
    const t = await bootDraw(reopen, 71, mode);
    await R.passesAt(t.env, t.shared, R.START_MS + R.I);
    t.seedStock({ "type:34": 20000, "type:35": 20000, "type:36": 20000 });
    const before = t.stock();
    const runs = [];
    for (const [k, value] of [[2, "off"], [3, "pending"]]) {
      mode.value = value === "off" ? value : null;
      mode.atEffect = value;
      const paid0 = t.faction().upkeep_paid_until;
      await R.passesAt(t.env, t.shared, R.START_MS + k * R.I);
      runs.push([value, t.faction().upkeep_paid_until - paid0,
        t.notes().includes("UPKEEP_MATERIAL_STATIONS_NOT_READY")]);
    }
    assert.deepStrictEqual(runs, [["off", R.I, false], ["pending", R.I, true]], JSON.stringify(t.notes()));
    assert.deepStrictEqual(t.stock(), before);
    t.env.strategy.stop("test");
  }));
};
