"use strict";

const assert = require("node:assert");

const { createManualClock } = require("../../lib/util/clock");
const { createRng } = require("../../lib/util/rng");
const { createIdGenerator } = require("../../lib/util/ids");
const { createTreasuryRepository } = require("../../lib/economy/treasury/treasuryRepository");
const TS = require("../../lib/economy/treasury/schema");
const { createFactionPosRepository } = require("../../lib/factionPos/repo");
const { createFactionPosService } = require("../../lib/factionPos/service");
const FS = require("../../lib/factionPos/schema");
const { createGuardPostsRepository } = require("../../lib/guardPosts/repo");
const { createGuardPostsService } = require("../../lib/guardPosts/service");
const GS = require("../../lib/guardPosts/schema");
const idx = require("../../lib/guardPosts/posted");
const { markPostHolders } = require("../../lib/strategy/ai/guardPosts");
const { JOURNAL_TABLE } = require("../../lib/persistence/migrations");
const { harness: H } = require("../battle/settlement.test");
const { harness: R } = require("../strategy/review.test");

const REVIEW = "FACTION_STRATEGY_REVIEW";
const NULL_A = 30001954;
const NULL_B = 30001955;
const SEED_ISK = 1000000000000;
const STOCK_FACTOR = 4;
const CAPITALS = ["carrier", "dreadnought"];

const guardIntent = (i) => i.type === "TOWER_BUILD" || (i.type === "MOBILIZE" && i.guardPost !== undefined)
  || (i.type === "LAUNCH" && i.purpose === "GUARD_POST");

function worldOf(controllers, states) {
  return { repository: { limits: { maxBatchReadIds: 8 }, getChangeCount: () => 0,
    getSystem: (_tx, id) => ({ ok: true, system: controllers.has(id)
      ? { systemId: id, controllerFactionId: controllers.get(id) } : null }),
    getSystems: (_tx, ids) => ({ ok: true, systems: ids.filter((id) => controllers.has(id)).map((id) => ({
      systemId: id, controllerFactionId: controllers.get(id), occupationState: states.get(id) || "STABLE",
      influence: [] })), missing: [] }) } };
}

async function boot(reopen, states, env = {}) {
  idx.clearPosted();
  const opened = reopen();
  const clock = createManualClock(R.START_MS);
  const shared = { clock, ids: createIdGenerator({ clock, rng: createRng(61) }), graph: R.graphOf(),
    controllers: new Map(R.THEATRE.map((id) => [id, R.SANSHA])) };
  for (const id of [NULL_A, NULL_B]) shared.controllers.set(id, R.AMARR);
  const holder = { fp: null, gp: null, planned: [], armed: false, effect: null };
  const hooks = { beforeEffect: (d, snapshot) => {
    const intents = d.factionId === R.AMARR ? d.intents.filter(guardIntent) : [];
    holder.planned.push(intents);
    if (d.factionId === R.AMARR) holder.snapshot = snapshot;
    holder.notes = (d.notes || []).filter((n) => /^(FPOS|GPOST)_/.test(n));
    holder.armed = intents.some((i) => i.type === "MOBILIZE");
    return { ...d, intents };
  } };
  const wrapScheduler = (sch) => ({ ...sch, registerHandler: (type, h, o) => sch.registerHandler(type, (ev, hctx) => {
    const r = h(ev, hctx);
    if (type === REVIEW && holder.armed && r && r.effect) {
      holder.effect = r.effect;
      holder.armed = false;
    }
    return r;
  }, o) });
  const e = await R.bootAll(opened, shared, { EVEJS_LNE_STRATEGY_MAX_REVIEWS_PER_PASS: "8",
    EVEJS_LNE_UPKEEP_ENABLED: "0", EVEJS_LNE_TREASURY_ENABLED: "1", EVEJS_LNE_FACTION_POS_ENABLED: "1",
    EVEJS_LNE_GUARD_POSTS_ENABLED: "1", EVEJS_LNE_FACTION_POS_ELITE_PCT: "0",
    EVEJS_LNE_FACTION_POS_MAX_PER_FACTION: "1", EVEJS_LNE_PERSISTENCE_MAX_ROWS_PER_TRANSACTION: "1300", ...env },
  { world: worldOf(shared.controllers, states), treasury: true, production: true, hooks, wrapScheduler,
    getFactionPos: () => holder.fp, getGuardPosts: () => holder.gp });
  const gpRepo = createGuardPostsRepository({ journal: e.journal });
  holder.gp = createGuardPostsService({ store: opened.store, repository: gpRepo, config: e.config, clock,
    getFleets: () => e.fleets });
  holder.fp = createFactionPosService({ store: opened.store, repository: createFactionPosRepository({
    journal: e.journal }), scheduler: e.scheduler, config: e.config, clock, getTreasury: () => e.treasury,
  getGuardPosts: () => holder.gp,
  seam: { readFuelNeeds: () => ({ ok: true, fuelPerHour: 10, strontiumPerHour: 100 }),
    readAnchors: (systemId) => ({ ok: true, anchors: [{ kind: "moon", anchorId: 40000000 + systemId - 30000000,
      position: { x: 1e7, y: 0, z: 0 }, radius: 1000 }] }) } });
  assert.ok(e.scheduler.registerHandler(FS.DEPLOY_EVENT_TYPE, () => ({ ok: true, outcome: "STALE" }),
    { maxPerPass: 1 }).ok);
  e.tx((db) => assert.ok(createTreasuryRepository({ journal: e.journal, clock }).seedInTx(db, { factionId: R.AMARR,
    kind: "empire", initialIsk: SEED_ISK, at: clock.now() }, TS.seedKey(R.AMARR)).ok));
  const station = e.q("SELECT station_id, system_id FROM world_stations WHERE owner_faction_id = ? AND state = 'ONLINE' "
    + "ORDER BY station_id", R.AMARR)[0];
  assert.ok(station, "Amarr owns a station");
  const template = e.config.factionPos.escortTemplate;
  const groups = typeof template === "string"
    ? template.split(",").map((p) => p.split(":")).map(([g, n]) => [g, Number(n)]) : Object.entries(template);
  assert.ok(e.tx((db) => e.stations.repository.applyStockChange(db, { stationId: station.station_id,
    key: "gpost-review:seed", reason: "TEST", at: clock.now(), deltas: groups.map(([g, n]) => ({ itemKind: "hull",
      itemKey: `group:${g}`, delta: n * STOCK_FACTOR })) })).ok);
  const stockOf = (g) => (e.q("SELECT quantity FROM world_station_stock WHERE station_id = ? AND item_key = ?",
    station.station_id, `group:${g}`)[0] || { quantity: 0 }).quantity;
  const balance = () => e.q("SELECT isk_balance AS b FROM world_faction_treasury WHERE faction_id = ?", R.AMARR)[0].b;
  const towers = () => e.q(`SELECT id, system_id, state, cost_isk FROM ${FS.TOWERS_TABLE} WHERE faction_id = ?`,
    R.AMARR);
  const posts = () => e.tx((db) => gpRepo.listOpenForFaction(db, R.AMARR, { afterId: 0, limit: 10 })).posts;
  const at = (k) => R.passesAt(e, shared, R.START_MS + k * R.I);
  const stop = () => {
    e.strategy.stop("test");
    e.production.stop("test");
    idx.clearPosted();
  };
  return { env: e, opened, clock, holder, gpRepo, station, groups, stockOf, balance, towers, posts, at, stop };
}

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needs = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needs("GPR1 real review: a nullsec tower opens a FORMING post paid once, the next review mobilizes it with the "
    + "prepaid capitals credited, a third review plans no mobilize, an UNDERSTRENGTH refill buys the capitals once",
  () => H.withStore(driver, async (reopen) => {
    const b = await boot(reopen, new Map());
    const why = () => JSON.stringify([b.env.strategy.getStatus().ai.review.lastRefusal, b.holder.notes,
      b.holder.planned]);
    await b.at(1);
    const built = b.towers();
    const [post] = b.posts();
    assert.deepStrictEqual([built.length, built[0] && built[0].state, post && post.state, post && post.fleetId,
      post && post.spec.prepaid], [1, FS.PENDING_DEPLOY, GS.FORMING, null, CAPITALS], why());
    assert.ok(post.spec.prepaidIsk > 0, why());
    const cost = b.env.config.factionPos.buildCostIsk;
    assert.deepStrictEqual([built[0].cost_isk, b.balance()], [cost, SEED_ISK - cost - post.spec.prepaidIsk]);

    const subcaps = Object.fromEntries(b.groups.map(([g]) => [g, b.stockOf(g)]));
    await b.at(2);
    const [held] = b.posts();
    assert.ok(typeof held.fleetId === "string", why());
    assert.deepStrictEqual([held.postId, held.version, idx.isPosted(held.fleetId), CAPITALS.map(b.stockOf),
      b.groups.map(([g, n]) => subcaps[g] - b.stockOf(g) === n)], [post.postId, post.version + 1, true, [0, 0],
      b.groups.map(() => true)], why());
    const fleet = b.env.q("SELECT fleet_role, composition_json AS c FROM virtual_fleets WHERE fleet_id = ?",
      held.fleetId)[0];
    assert.deepStrictEqual([fleet.fleet_role, JSON.parse(fleet.c).filter((x) => CAPITALS.includes(x.hullGroup))
      .map((x) => x.hullGroup)], ["garrison", CAPITALS]);
    const paid = b.balance();

    await b.at(3);
    const third = b.holder.planned[b.holder.planned.length - 1];
    assert.deepStrictEqual([third.filter((i) => i.type === "MOBILIZE").length, b.posts()[0].fleetId, b.balance()],
      [0, held.fleetId, paid], why());

    const now = b.clock.now();
    const current = b.posts()[0];
    b.env.tx((db) => assert.ok(b.gpRepo.transition(db, { post: current, to: GS.UNDERSTRENGTH,
      fleetId: held.fleetId, refillAfter: now, at: now }).ok));
    b.holder.effect = null;
    await b.at(4);
    const [refilled] = b.posts();
    const buys = () => b.env.q(`SELECT count(*) AS n FROM ${JOURNAL_TABLE} WHERE idempotency_key LIKE ?`,
      "%:gpost:buy")[0].n;
    const refill = b.holder.planned.flat().filter((i) => i.type === "MOBILIZE" && i.guardPost.buyIsk > 0);
    assert.deepStrictEqual([refill.length, refilled.fleetId !== held.fleetId, idx.isPosted(refilled.fleetId),
      idx.isPosted(held.fleetId), buys(), b.balance()], [1, true, true, false, 1, paid - refill[0].guardPost.buyIsk],
    why());
    assert.ok(typeof b.holder.effect === "function", "the refill effect was captured");
    const before = b.balance();
    b.opened.store.transaction("replay", (db) => b.holder.effect(db));
    assert.deepStrictEqual([buys(), b.balance(), b.posts()[0].fleetId], [1, before, refilled.fleetId]);
    b.stop();
  }));

  needs("GPR3 real review: the fleet of a post whose spec became unreadable stays held, the post is not refilled, "
    + "credited or bought for", () => H.withStore(driver, async (reopen) => {
    const b = await boot(reopen, new Map());
    for (const k of [1, 2, 3]) await b.at(k);
    const heldFleets = () => {
      const pseudo = new Map();
      markPostHolders(b.holder.snapshot, { guardPosts: {} }, pseudo);
      return [...pseudo.keys()];
    };
    const [post] = b.posts();
    assert.ok(typeof post.fleetId === "string");
    assert.deepStrictEqual(heldFleets(), [post.fleetId]);
    const now = b.clock.now();
    b.env.tx((db) => {
      assert.ok(b.gpRepo.transition(db, { post, to: GS.UNDERSTRENGTH, fleetId: post.fleetId, refillAfter: now,
        at: now }).ok);
      db.prepare(`UPDATE ${GS.POSTS_TABLE} SET spec_json = '{broken' WHERE post_id = ?`).run(post.postId);
    });
    const paid = b.balance();
    const reviews = b.holder.planned.length;
    await b.at(4);
    const [kept] = b.posts();
    assert.deepStrictEqual([b.holder.planned.length > reviews, heldFleets(), b.holder.planned.slice(reviews).flat(),
      kept.fleetId, kept.version, b.balance()], [true, [post.fleetId], [], post.fleetId, post.version + 1, paid]);
    b.stop();
  }));

  needs("GPR2 the first ranked own system is CONTESTED and maxCandidateSystems=1 -> the tower goes to the next "
    + "open system instead of FPOS_NO_SITE", () => H.withStore(driver, async (reopen) => {
    const b = await boot(reopen, new Map([[NULL_A, "CONTESTED"]]), { EVEJS_LNE_GUARD_POSTS_ENABLED: "0",
      EVEJS_LNE_FACTION_POS_MAX_CANDIDATE_SYSTEMS: "1" });
    await b.at(1);
    assert.deepStrictEqual(b.towers().map((t) => t.system_id), [NULL_B],
      JSON.stringify([b.env.strategy.getStatus().ai.review.lastRefusal, b.holder.notes, b.holder.planned]));
    b.stop();
  }));
};
