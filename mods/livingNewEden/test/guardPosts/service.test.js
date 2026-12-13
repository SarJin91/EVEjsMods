"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { openStore } = require("../../lib/persistence/store");
const { MIGRATIONS, LATEST_SCHEMA_VERSION } = require("../../lib/persistence/migrations");
const { TABLE_POLICY, ACTION } = require("../../lib/persistence/worldReset");
const { createJournal } = require("../../lib/persistence/journal");
const { startScheduler } = require("../../lib/scheduler");
const { createTreasuryRepository } = require("../../lib/economy/treasury/treasuryRepository");
const { createTreasuryService } = require("../../lib/economy/treasury/treasuryService");
const { createFactionPosRepository } = require("../../lib/factionPos/repo");
const { createFactionPosService } = require("../../lib/factionPos/service");
const FS = require("../../lib/factionPos/schema");
const { startGuardPosts } = require("../../lib/guardPosts");
const { createGuardPostsRepository } = require("../../lib/guardPosts/repo");
const { createGuardPostsService } = require("../../lib/guardPosts/service");
const GS = require("../../lib/guardPosts/schema");
const GP = require("../../lib/guardPosts/policy");
const idx = require("../../lib/guardPosts/posted");
const R = require("../../lib/strategy/reviewRows");
const { harness: H } = require("../battle/settlement.test");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const DEFAULTS = config.resolveConfig({ modDir: MOD_DIR, env: {} }).config;
const FACTION = 500001;
const CORP = 1000127;
const SYS = 30002100;
const MOON = 40000001;
const COST = 1000;
const CAPITAL_ISK = 700;
const SEED_ISK = 5000;
const MIGRATION_VERSION = 157;
const HOUR_MS = 3600000;
const SPEC = Object.freeze({ template: { battleship: 3, cruiser: 2 }, capitals: ["carrier", "dreadnought"],
  prepaid: ["dreadnought"] });

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needs = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  function rig(reopen, extra = {}, tower = {}) {
    idx.clearPosted();
    const opened = reopen();
    const shared = H.sharedOf();
    const clock = shared.clock;
    const cfg = { ...H.CONFIG, factionPos: { ...DEFAULTS.factionPos, enabled: true, buildCostIsk: COST, ...tower },
      guardPosts: { ...DEFAULTS.guardPosts, enabled: true, ...extra } };
    const journal = createJournal({ clock, maxPayloadBytes: 16384, maxRows: 500 });
    const sr = startScheduler({ config: cfg, persistence: { ok: true, store: opened.store }, clock, ids: shared.ids,
      nowMs: () => 0 });
    assert.ok(sr.ok, JSON.stringify(sr));
    const tx = (fn) => {
      const r = opened.store.transaction("test", fn);
      assert.ok(r.ok, JSON.stringify(r));
      return r.value;
    };
    const tRepo = createTreasuryRepository({ journal, clock });
    const treasury = createTreasuryService({ store: opened.store, repository: tRepo, clock, hullValues: { version: 1 },
      config: { treasury: { ...DEFAULTS.treasury, enabled: true }, strategy: {} } });
    tx((db) => assert.ok(tRepo.seedInTx(db, { factionId: FACTION, kind: "empire", initialIsk: SEED_ISK,
      at: clock.now() }, `test:seed:${FACTION}`).ok));
    const towers = createFactionPosService({ store: opened.store, repository: createFactionPosRepository({ journal }),
      seam: { readFuelNeeds: () => ({ ok: true, fuelPerHour: 10, strontiumPerHour: 100 }),
        deployTower: () => ({ ok: false, reason: "CHARTER_UNAVAILABLE" }) },
      scheduler: sr.scheduler, config: cfg, clock, getTreasury: () => links.treasury,
      getGuardPosts: () => (links.guardPosts ? service : null) });
    const lines = [];
    const links = { treasury, guardPosts: true, factionPos: towers };
    const fleets = new Map();
    const getFleets = () => ({ repository: { getFleets: (_db, ids) => ({ ok: true,
      fleets: ids.filter((id) => fleets.has(id)).map((id) => ({ fleetId: id, ...fleets.get(id) })),
      missing: ids.filter((id) => !fleets.has(id)) }) } });
    const repository = createGuardPostsRepository({ journal });
    const service = createGuardPostsService({ store: opened.store, repository, config: cfg, clock, getFleets,
      getFactionPos: () => links.factionPos, logger: { log: (line) => lines.push(line) } });
    const rows = (db) => Number(db.prepare("SELECT total_changes() AS n").get().n);
    const balance = () => tx((db) => tRepo.getInDb(db, FACTION)).treasury.balanceIsk;
    const count = (sql) => Number(tx((db) => db.prepare(sql).get()).n);
    const buildWithPost = (ik, escortIsk, systemId = SYS, spec = SPEC) => tx((db) => {
      const before = rows(db);
      const r = towers.requestBuildInTx(db, { factionId: FACTION, ownerCorpId: CORP, systemId,
        anchorKind: "moon", anchorId: MOON + systemId - SYS, position: { x: 1e6, y: 0, z: -2e6 }, size: "M", elite: false,
        at: clock.now(), escortIsk }, ik);
      if (!r.ok || r.duplicate) return { r, written: rows(db) - before };
      const post = service.openPostInTx(db, { anchorKind: GS.TOWER, anchorRef: r.towerId, factionId: FACTION,
        systemId, spec, at: clock.now() });
      return { r, post, written: rows(db) - before };
    });
    const post = (id) => tx((db) => repository.getById(db, id)).post;
    const deployOf = (towerId) => towers.onDeploy({ payload: JSON.parse(tx((db) => db.prepare("SELECT payload AS p "
      + "FROM world_scheduled_events WHERE idempotency_key = ?").get(FS.deployKey(towerId))).p) }, { now: clock.now() });
    return { opened, cfg, clock, journal, tx, treasury, towers, service, repository, fleets, getFleets, rows, balance,
      count, buildWithPost, post, deployOf, links, lines };
  }

  const setSpec = (env, postId, text) => env.tx((db) => db.prepare(`UPDATE ${GS.POSTS_TABLE} SET spec_json = ?
    WHERE post_id = ?`).run(text, postId));
  const specOf = (env, postId) => env.tx((db) => db.prepare(`SELECT spec_json AS s FROM ${GS.POSTS_TABLE}
    WHERE post_id = ?`).get(postId)).s;

  const PAID_SPEC = Object.freeze({ ...SPEC, prepaidIsk: CAPITAL_ISK });
  const escortKey = (towerId) => `${FS.refundKey(towerId)}:escort`;

  function cancelWithGuardPostsOff(env, towerId) {
    env.links.guardPosts = false;
    const out = env.deployOf(towerId);
    const value = env.tx((db) => out.effect(db));
    out.onCommitted(value);
    env.links.guardPosts = true;
    assert.deepStrictEqual([value.cancelled, value.guardPost], [true, null]);
  }

  needs("GPV1 migration guard-posts: one table, partial unique anchor and fleet indexes, wiped on world reset", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-gpost-"));
    const file = path.join(tmp, "world.sqlite");
    const open = (migrations) => {
      const o = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
        busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5, randomSeed: () => 1, migrations });
      assert.ok(o.ok, JSON.stringify(o));
      return o;
    };
    try {
      assert.strictEqual(MIGRATIONS.find((m) => m.version === MIGRATION_VERSION).name, "guard-posts");
      assert.strictEqual(TABLE_POLICY[GS.POSTS_TABLE], ACTION.WIPE);
      open(MIGRATIONS.filter((m) => m.version < MIGRATION_VERSION)).store.close("upgrade");
      const up = open(MIGRATIONS);
      assert.deepStrictEqual([up.schemaVersion, up.applied],
        [LATEST_SCHEMA_VERSION, LATEST_SCHEMA_VERSION - MIGRATION_VERSION + 1]);
      const tx = (fn) => up.store.transaction("test", fn);
      const names = tx((db) => db.prepare("SELECT name FROM sqlite_master WHERE tbl_name = ? "
        + "AND name NOT LIKE 'sqlite_%' ORDER BY name").all(GS.POSTS_TABLE).map((r) => r.name)).value;
      assert.deepStrictEqual(names, [GS.POSTS_TABLE, `${GS.POSTS_TABLE}_anchor`, `${GS.POSTS_TABLE}_fleet`,
        `${GS.POSTS_TABLE}_system`]);
      const insert = (ref, state, fleetId) => tx((db) => db.prepare(`INSERT INTO ${GS.POSTS_TABLE}
        (anchor_kind, anchor_ref, faction_id, system_id, fleet_id, state, spec_json, refill_after, created_at,
         updated_at, version) VALUES ('tower', ?, ?, ?, ?, ?, '{}', NULL, 0, 0, 1)`)
        .run(ref, FACTION, SYS, fleetId, state));
      assert.strictEqual(insert(1, GS.CLOSED, "f-1").ok, true);
      assert.strictEqual(insert(1, GS.FORMING, "f-1").ok, true, "a closed post frees its anchor and fleet");
      assert.strictEqual(insert(1, GS.HELD, null).ok, false, "one open post per anchor");
      assert.strictEqual(insert(2, GS.HELD, "f-1").ok, false, "one open post per fleet");
      assert.strictEqual(insert(3, "LOST", null).ok, false, "state check");
      up.store.close("test");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  needs("GPV2 nullsec tower with a missing capital pays tower and capital once and opens one FORMING post within "
    + "the tower row allowance; no funds -> neither tower nor post", () => H.withStore(driver, async (reopen) => {
    const env = rig(reopen);
    const first = env.buildWithPost("strategy:review:1:1:0:TOWER_BUILD", CAPITAL_ISK);
    const again = env.buildWithPost("strategy:review:1:1:0:TOWER_BUILD", CAPITAL_ISK);
    const p = env.post(first.post.postId);
    assert.deepStrictEqual([first.r.ok, first.post.ok, again.r.duplicate, env.balance(), p.state, p.fleetId,
      p.spec.prepaid, env.count(`SELECT count(*) AS n FROM ${GS.POSTS_TABLE}`)],
    [true, true, true, SEED_ISK - COST - CAPITAL_ISK, GS.FORMING, null, ["dreadnought"], 1]);
    assert.ok(first.written <= R.TOWER_BUILD_ROWS + R.GUARD_POST_OPEN_ROWS - 1, `wrote ${first.written} rows`);
    const broke = env.buildWithPost("strategy:review:1:2:0:TOWER_BUILD", SEED_ISK, SYS + 1);
    assert.deepStrictEqual([broke.r.ok, broke.r.reason, broke.post, broke.written,
      env.count(`SELECT count(*) AS n FROM ${FS.TOWERS_TABLE}`), env.count(`SELECT count(*) AS n FROM ${GS.POSTS_TABLE}`)],
    [false, "TREASURY_INSUFFICIENT", undefined, 0, 1, 1]);
  }));

  needs("GPV3 attach once per version, reconcile HELD then UNDERSTRENGTH, refill not before refillHours, close "
    + "releases the fleet", () => H.withStore(driver, async (reopen) => {
    const env = rig(reopen);
    const { post } = env.buildWithPost("strategy:review:1:3:0:TOWER_BUILD", 0);
    const t0 = env.clock.now();
    const attach = (fleetId, version, at) => env.tx((db) => {
      const before = env.rows(db);
      const r = env.service.attachFleetInTx(db, { postId: post.postId, expectedVersion: version, fleetId, at });
      return { r, written: env.rows(db) - before };
    });
    const a = attach("fleet-a", 1, t0);
    const twice = attach("fleet-b", 1, t0);
    env.service.noteAttached(a.r);
    assert.deepStrictEqual([a.r.ok, a.r.released, twice.r.reason, idx.isPosted("fleet-a"), idx.isPosted("fleet-b")],
      [true, null, "VERSION_CONFLICT", true, false]);
    assert.ok(a.written <= R.GUARD_ATTACH_ROWS, `attach wrote ${a.written} rows`);

    const ships = GP.shipsOf(env.post(post.postId).spec);
    env.fleets.set("fleet-a", { state: "IDLE", shipCount: ships, currentSystemId: SYS });
    const held = env.service.reconcile(t0);
    env.fleets.set("fleet-a", { state: "IDLE", shipCount: 1, currentSystemId: SYS });
    const t1 = t0 + 1000;
    const weak = env.service.reconcile(t1);
    const p = env.post(post.postId);
    const refillAt = t1 + env.cfg.guardPosts.refillHours * HOUR_MS;
    assert.deepStrictEqual([held.held, weak.understrength, p.state, p.fleetId, p.refillAfter,
      GP.needsFleet(p, refillAt - 1), GP.needsFleet(p, refillAt)], [1, 1, GS.UNDERSTRENGTH, "fleet-a", refillAt, false,
      true]);
    const early = attach("fleet-c", p.version, refillAt - 1);
    const refill = attach("fleet-c", p.version, refillAt);
    env.service.noteAttached(refill.r);
    assert.deepStrictEqual([early.r.reason, refill.r.released, idx.isPosted("fleet-a"), idx.isPosted("fleet-c")],
      ["GPOST_NOT_DUE", "fleet-a", false, true]);

    const towerId = env.post(post.postId).anchorRef;
    const closed = env.tx((db) => env.service.closeForAnchorInTx(db, GS.TOWER, towerId, refillAt));
    env.service.noteClosed(closed);
    const again = env.tx((db) => env.service.closeForAnchorInTx(db, GS.TOWER, towerId, refillAt));
    assert.deepStrictEqual([closed.closed, closed.released, idx.isPosted("fleet-c"), env.post(post.postId).state,
      again.closed], [true, "fleet-c", false, GS.CLOSED, false]);

    const buy = env.tx((db) => {
      const before = env.rows(db);
      const r = env.treasury.chargeWarSpendInTx(db, { factionId: FACTION, isk: CAPITAL_ISK, at: refillAt },
        GS.buyKey("strategy:review:1:4:0:MOBILIZE"));
      return { r, written: env.rows(db) - before };
    });
    assert.ok(buy.r.ok && buy.written <= R.GUARD_BUY_ROWS, `buy wrote ${buy.written} rows`);
  }));

  needs("GPV4 a lost fleet is released at once; a restart rebuilds the posted index from the table",
    () => H.withStore(driver, async (reopen) => {
    const env = rig(reopen);
    const { post } = env.buildWithPost("strategy:review:1:5:0:TOWER_BUILD", 0);
    const t0 = env.clock.now();
    env.service.noteAttached(env.tx((db) => env.service.attachFleetInTx(db, { postId: post.postId,
      expectedVersion: 1, fleetId: "fleet-a", at: t0 })));
    idx.clearPosted();
    const timers = [];
    const started = startGuardPosts({ config: env.cfg, persistence: { ok: true, store: env.opened.store,
      journal: env.journal }, clock: env.clock, getFleets: env.getFleets, setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return { cancel() {} };
    } });
    assert.ok(started.ok, JSON.stringify(started));
    assert.deepStrictEqual([idx.isPosted("fleet-a"), idx.postedFactionOf("fleet-a"), timers.length,
      timers[0].ms], [true, FACTION, 1, env.cfg.guardPosts.reconcileIntervalMs]);
    const lost = started.guardPosts.reconcile(t0);
    const p = env.post(post.postId);
    assert.deepStrictEqual([lost.lost, p.state, p.fleetId, idx.isPosted("fleet-a")],
      [1, GS.UNDERSTRENGTH, null, false]);
    started.guardPosts.stop();
  }));

  needs("GPV6 a cancelled tower deploy closes its post in the same transaction: no fleet -> the prepaid capitals "
    + "are refunded once; a mobilized fleet is released and its capitals are not refunded", () => H.withStore(driver,
    async (reopen) => {
    const env = rig(reopen);
    const paidSpec = { ...SPEC, prepaidIsk: CAPITAL_ISK };
    const empty = env.buildWithPost("strategy:review:1:7:0:TOWER_BUILD", CAPITAL_ISK, SYS, paidSpec);
    const manned = env.buildWithPost("strategy:review:1:8:0:TOWER_BUILD", CAPITAL_ISK, SYS + 1, paidSpec);
    env.service.noteAttached(env.tx((db) => env.service.attachFleetInTx(db, { postId: manned.post.postId,
      expectedVersion: 1, fleetId: "fleet-m", at: env.clock.now() })));
    assert.deepStrictEqual([env.balance(), idx.isPosted("fleet-m")], [SEED_ISK - 2 * (COST + CAPITAL_ISK), true]);
    const commit = (out) => {
      const value = env.tx((db) => out.effect(db));
      out.onCommitted(value);
      return value;
    };
    const first = env.deployOf(empty.r.towerId);
    const v1 = commit(first);
    const replay = commit(first);
    const v2 = commit(env.deployOf(manned.r.towerId));
    const a = env.post(empty.post.postId);
    const b = env.post(manned.post.postId);
    assert.deepStrictEqual([first.outcome, v1.cancelled, v1.escortRefunded, v1.guardPost.closed, replay.skipped,
      v2.escortRefunded, v2.guardPost.released, a.state, b.state, idx.isPosted("fleet-m"), env.balance()],
    ["DEPLOY_FAILED", true, CAPITAL_ISK, true, true, 0, "fleet-m", GS.CLOSED, GS.CLOSED,
      false, SEED_ISK - CAPITAL_ISK]);
    assert.strictEqual(env.towers.getStatus().counters.escortRefunded, 1);
  }));

  needs("GPO1 towers cancelled while guardPosts was off: no review and no attach for their posts, the next reconcile "
    + "closes both, refunds the unused prepaid capitals once and releases the mobilized fleet without a refund",
  () => H.withStore(driver, async (reopen) => {
    const env = rig(reopen);
    const empty = env.buildWithPost("strategy:review:1:9:0:TOWER_BUILD", CAPITAL_ISK, SYS, PAID_SPEC);
    const manned = env.buildWithPost("strategy:review:1:10:0:TOWER_BUILD", CAPITAL_ISK, SYS + 1, PAID_SPEC);
    const standing = env.buildWithPost("strategy:review:1:11:0:TOWER_BUILD", 0, SYS + 2);
    env.service.noteAttached(env.tx((db) => env.service.attachFleetInTx(db, { postId: manned.post.postId,
      expectedVersion: 1, fleetId: "fleet-m", at: env.clock.now() })));
    cancelWithGuardPostsOff(env, empty.r.towerId);
    cancelWithGuardPostsOff(env, manned.r.towerId);
    assert.deepStrictEqual([env.post(empty.post.postId).state, env.post(manned.post.postId).state, env.balance()],
      [GS.FORMING, GS.FORMING, SEED_ISK - COST - 2 * CAPITAL_ISK]);

    const read = env.tx((db) => env.service.readForReview(db, FACTION));
    const attach = env.tx((db) => env.service.attachFleetInTx(db, { postId: empty.post.postId, expectedVersion: 1,
      fleetId: "fleet-e", at: env.clock.now() }));
    assert.deepStrictEqual([read.posts.map((p) => p.postId), attach.reason, env.post(empty.post.postId).version],
      [[standing.post.postId], "GPOST_ANCHOR_ENDED", 1]);

    const first = env.service.reconcile(env.clock.now());
    const after = env.balance();
    assert.deepStrictEqual([first.orphansClosed, first.orphansHeld, env.post(empty.post.postId).state,
      env.post(manned.post.postId).state, env.post(standing.post.postId).state, idx.isPosted("fleet-m"), after,
      env.towers.getStatus().counters.escortRefunded, env.service.getStatus().counters.closed],
    [2, 0, GS.CLOSED, GS.CLOSED, GS.FORMING, false, SEED_ISK - COST - CAPITAL_ISK, 1, 2]);

    const second = env.service.reconcile(env.clock.now());
    const late = env.towers.closeEndedGuard(empty.r.towerId, env.clock.now());
    const paidTwice = env.tx((db) => env.treasury.creditIncomeInTx(db, { factionId: FACTION, isk: CAPITAL_ISK,
      at: env.clock.now() }, escortKey(empty.r.towerId)));
    assert.deepStrictEqual([second.orphansClosed, late, paidTwice.duplicate, env.balance()],
      [0, { ok: true, closed: false }, true, after]);

    env.tx((db) => db.prepare(`UPDATE ${FS.TOWERS_TABLE} SET state = ?, item_id = 77 WHERE id = ?`)
      .run(FS.DESTROYED, standing.r.towerId));
    assert.deepStrictEqual([env.service.reconcile(env.clock.now()).orphansClosed,
      env.post(standing.post.postId).state, env.balance()], [1, GS.CLOSED, after], "a destroyed tower too");
  }));

  needs("GPO2 a refused or throwing refund rolls the closing back with it, other posts still close, a later pass of a "
    + "new service pays once", () => H.withStore(driver, async (reopen) => {
    const env = rig(reopen);
    const a = env.buildWithPost("strategy:review:1:12:0:TOWER_BUILD", CAPITAL_ISK, SYS, PAID_SPEC);
    const b = env.buildWithPost("strategy:review:1:13:0:TOWER_BUILD", CAPITAL_ISK, SYS + 1, PAID_SPEC);
    cancelWithGuardPostsOff(env, a.r.towerId);
    cancelWithGuardPostsOff(env, b.r.towerId);
    const before = env.balance();
    const broken = (fail) => ({ ...env.treasury, creditIncomeInTx: (db, spec, key) => (
      key === escortKey(a.r.towerId) ? fail() : env.treasury.creditIncomeInTx(db, spec, key)) });
    env.links.treasury = broken(() => ({ ok: false, reason: "TREASURY_OFF" }));
    const refused = env.service.reconcile(env.clock.now());
    const keep = env.post(a.post.postId);
    assert.deepStrictEqual([refused.orphansClosed, refused.orphansHeld, keep.state, keep.version,
      env.post(b.post.postId).state, env.balance(), env.service.getStatus().lastRefusal],
    [1, 1, GS.FORMING, 1, GS.CLOSED, before + CAPITAL_ISK, "closeEndedGuard:TREASURY_OFF"]);
    env.links.treasury = broken(() => {
      throw new Error("crash after the closing");
    });
    assert.strictEqual(env.service.reconcile(env.clock.now()).orphansHeld, 1);
    assert.deepStrictEqual([env.post(a.post.postId).state, env.balance()], [GS.FORMING, before + CAPITAL_ISK]);

    env.links.treasury = env.treasury;
    const restarted = startGuardPosts({ config: env.cfg, persistence: { ok: true, store: env.opened.store,
      journal: env.journal }, clock: env.clock, getFleets: env.getFleets, getFactionPos: () => env.towers,
    setTimer: () => ({ cancel() {} }) });
    assert.ok(restarted.ok, JSON.stringify(restarted));
    const done = restarted.guardPosts.reconcile(env.clock.now());
    restarted.guardPosts.stop();
    assert.deepStrictEqual([done.orphansClosed, env.post(a.post.postId).state, env.balance()],
      [1, GS.CLOSED, before + 2 * CAPITAL_ISK]);
  }));

  needs("GPO3 a failed tower read never closes a post: reconcile leaves it, the review only skips a tower post that "
    + "never had a fleet, a working read shows it again", () => H.withStore(driver, async (reopen) => {
    const env = rig(reopen);
    const empty = env.buildWithPost("strategy:review:1:14:0:TOWER_BUILD", CAPITAL_ISK, SYS, PAID_SPEC);
    const manned = env.buildWithPost("strategy:review:1:15:0:TOWER_BUILD", 0, SYS + 1);
    env.tx((db) => env.service.attachFleetInTx(db, { postId: manned.post.postId, expectedVersion: 1,
      fleetId: "fleet-m", at: env.clock.now() }));
    env.fleets.set("fleet-m", { state: "IN_TRANSIT", shipCount: 1, currentSystemId: SYS });
    const listed = () => env.tx((db) => env.service.readForReview(db, FACTION)).posts.map((p) => p.postId);
    const closer = () => assert.fail("a post was closed on a failed read");
    const failing = [null, { readGuardAnchorEndedInTx: () => ({ ok: false, reason: "FPOS_OFF" }),
      closeEndedGuard: closer }, { readGuardAnchorEndedInTx: () => {
      throw new Error("boom");
    }, closeEndedGuard: closer }];
    for (const factionPos of failing) {
      env.links.factionPos = factionPos;
      const r = env.service.reconcile(env.clock.now());
      assert.deepStrictEqual([r.ok, r.orphansClosed, r.orphansHeld, env.post(empty.post.postId).state, listed()],
        [true, 0, 0, GS.FORMING, [manned.post.postId]]);
    }
    env.links.factionPos = env.towers;
    assert.deepStrictEqual(listed(), [empty.post.postId, manned.post.postId]);
  }));

  needs("GPO4 an unreadable spec never closes a FORMING post without its refund: the tower cancel and its own refund "
    + "commit, reconcile keeps the post and reports it once, a repaired row pays once; a manned post still closes",
  () => H.withStore(driver, async (reopen) => {
    const env = rig(reopen);
    const empty = env.buildWithPost("strategy:review:1:16:0:TOWER_BUILD", CAPITAL_ISK, SYS, PAID_SPEC);
    const manned = env.buildWithPost("strategy:review:1:17:0:TOWER_BUILD", CAPITAL_ISK, SYS + 1, PAID_SPEC);
    const standing = env.buildWithPost("strategy:review:1:18:0:TOWER_BUILD", 0, SYS + 2);
    env.tx((db) => env.service.attachFleetInTx(db, { postId: manned.post.postId, expectedVersion: 1,
      fleetId: "fleet-m", at: env.clock.now() }));
    const good = specOf(env, empty.post.postId);
    for (const p of [empty, manned, standing]) setSpec(env, p.post.postId, "{broken");
    const before = env.balance();
    const cancel = (towerId) => {
      const out = env.deployOf(towerId);
      const value = env.tx((db) => out.effect(db));
      out.onCommitted(value);
      return value;
    };
    const v = cancel(empty.r.towerId);
    const m = cancel(manned.r.towerId);
    const towerState = env.tx((db) => db.prepare(`SELECT state FROM ${FS.TOWERS_TABLE} WHERE id = ?`)
      .get(empty.r.towerId)).state;
    assert.deepStrictEqual([v.cancelled, v.refunded, v.guardPost, v.guardLeftOpen, v.escortRefunded, towerState,
      env.post(empty.post.postId).state, m.guardPost.released, env.post(manned.post.postId).state, env.balance()],
    [true, true, null, String(empty.post.postId), 0, FS.CANCELLED, GS.FORMING, "fleet-m", GS.CLOSED,
      before + 2 * COST]);

    const passes = [1, 2, 3].map(() => env.service.reconcile(env.clock.now()));
    const status = env.service.getStatus();
    const kept = env.post(empty.post.postId);
    assert.deepStrictEqual([passes.map((r) => [r.orphansClosed, r.orphansHeld]), kept.state, kept.version,
      status.lastRefusal, status.counters.specUnreadable, env.balance()],
    [[[0, 1], [0, 1], [0, 1]], GS.FORMING, 1, "closeEndedGuard:GPOST_SPEC_UNREADABLE", 2, before + 2 * COST]);
    assert.deepStrictEqual(env.lines.map((l) => Number(/post (\d+) of tower \d+ has an unreadable spec/.exec(l)[1]))
      .sort((a, b) => a - b), [empty.post.postId, standing.post.postId], "one line per post, none on later passes");

    setSpec(env, empty.post.postId, good);
    const done = [env.service.reconcile(env.clock.now()), env.service.reconcile(env.clock.now())];
    assert.deepStrictEqual([done.map((r) => r.orphansClosed), env.post(empty.post.postId).state, env.balance()],
      [[1, 0], GS.CLOSED, before + 2 * COST + CAPITAL_ISK]);
  }));

  needs("GPO5 closeEndedGuard rechecks the tower: a tower still waiting for its deploy keeps its FORMING post and the "
    + "prepaid capitals", () => H.withStore(driver, async (reopen) => {
    const env = rig(reopen);
    const { r, post } = env.buildWithPost("strategy:review:1:19:0:TOWER_BUILD", CAPITAL_ISK, SYS, PAID_SPEC);
    const before = env.balance();
    const closed = env.towers.closeEndedGuard(r.towerId, env.clock.now());
    const kept = env.post(post.postId);
    assert.deepStrictEqual([closed, kept.state, kept.version, env.balance()],
      [{ ok: true, closed: false }, GS.FORMING, 1, before]);
  }));

  needs("GPO6 more unreadable and orphaned posts than reviewBatch do not push a healthy post out of the review or "
    + "the reconcile", () => H.withStore(driver, async (reopen) => {
    const env = rig(reopen, { reviewBatch: 2 });
    const build = (i) => env.buildWithPost(`strategy:review:1:${20 + i}:0:TOWER_BUILD`, 0, SYS + i);
    const bad = [0, 1, 2].map(build);
    const healthy = [3, 4].map(build);
    for (const p of bad) setSpec(env, p.post.postId, "{broken");
    cancelWithGuardPostsOff(env, bad[0].r.towerId);
    const read = () => env.tx((db) => env.service.readForReview(db, FACTION)).posts.map((p) => p.postId);
    const ids = healthy.map((p) => p.post.postId);
    assert.deepStrictEqual(read(), ids);
    assert.ok(build(5).post.ok);
    assert.deepStrictEqual(read(), ids, "at most reviewBatch posts to plan");

    env.tx((db) => env.service.attachFleetInTx(db, { postId: ids[1], expectedVersion: 1, fleetId: "fleet-h",
      at: env.clock.now() }));
    env.fleets.set("fleet-h", { state: "IDLE", shipCount: GP.shipsOf(env.post(ids[1]).spec),
      currentSystemId: SYS + 4 });
    const passes = [1, 2, 3].map(() => env.service.reconcile(env.clock.now()));
    assert.deepStrictEqual([passes.reduce((n, r) => n + r.held, 0), env.post(ids[1]).state, passes[2].next],
      [1, GS.HELD, null]);
  }));

  needs("GPO7 the review lists a manned post with an unreadable spec without a spec, on top of reviewBatch; an unmanned "
    + "one stays out", () => H.withStore(driver, async (reopen) => {
    const env = rig(reopen, { reviewBatch: 1 });
    const build = (i) => env.buildWithPost(`strategy:review:1:${30 + i}:0:TOWER_BUILD`, 0, SYS + i).post.postId;
    const [manned, healthy, unmanned] = [0, 1, 2].map(build);
    env.tx((db) => env.service.attachFleetInTx(db, { postId: manned, expectedVersion: 1, fleetId: "fleet-m",
      at: env.clock.now() }));
    for (const id of [manned, unmanned]) setSpec(env, id, "{broken");
    const posts = env.tx((db) => env.service.readForReview(db, FACTION)).posts;
    assert.deepStrictEqual(posts.map((p) => [p.postId, p.fleetId, p.spec === null]),
      [[manned, "fleet-m", true], [healthy, null, false]]);
  }));

  needs("GPO8 a cancel whose escort refund is refused is refused as a whole: the tower keeps waiting, the post stays "
    + "open; with a working treasury the next cancel refunds once", () => H.withStore(driver, async (reopen) => {
    const env = rig(reopen, {}, { buildCostIsk: 0 });
    const { r, post } = env.buildWithPost("strategy:review:1:40:0:TOWER_BUILD", CAPITAL_ISK, SYS, PAID_SPEC);
    const before = env.balance();
    env.links.treasury = { ...env.treasury, creditIncomeInTx: (db, spec, key) => (key === escortKey(r.towerId)
      ? { ok: false, reason: "TREASURY_OFF" } : env.treasury.creditIncomeInTx(db, spec, key)) };
    const cancel = () => {
      const out = env.deployOf(r.towerId);
      const value = env.tx((db) => out.effect(db));
      const row = env.tx((db) => db.prepare(`SELECT state FROM ${FS.TOWERS_TABLE} WHERE id = ?`).get(r.towerId));
      return [value.ok, value.reason, row.state, env.post(post.postId).state, env.balance()];
    };
    assert.deepStrictEqual(cancel(), [false, "TREASURY_OFF", FS.PENDING_DEPLOY, GS.FORMING, before]);
    env.links.treasury = env.treasury;
    assert.deepStrictEqual(cancel(), [true, undefined, FS.CANCELLED, GS.CLOSED, before + CAPITAL_ISK]);
    assert.strictEqual(env.deployOf(r.towerId).outcome, "STALE");
  }));

  needs("GPV5 guardPosts.enabled=false -> no reconcile and no timer, rows stay frozen, posted fleets return to "
    + "the pool", () => H.withStore(driver, async (reopen) => {
    const env = rig(reopen);
    const { post } = env.buildWithPost("strategy:review:1:6:0:TOWER_BUILD", 0);
    env.service.noteAttached(env.tx((db) => env.service.attachFleetInTx(db, { postId: post.postId,
      expectedVersion: 1, fleetId: "fleet-a", at: env.clock.now() })));
    const before = env.post(post.postId);
    const off = { ...env.cfg, guardPosts: { ...env.cfg.guardPosts, enabled: false } };
    const timers = [];
    const started = startGuardPosts({ config: off, persistence: { ok: true, store: env.opened.store,
      journal: env.journal }, clock: env.clock, getFleets: env.getFleets, setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return { cancel() {} };
    } });
    const service = createGuardPostsService({ store: env.opened.store, repository: env.repository, config: off,
      clock: env.clock, getFleets: env.getFleets });
    env.fleets.set("fleet-a", { state: "DESTROYED", shipCount: 0, currentSystemId: SYS });
    const rec = service.reconcile(env.clock.now());
    const read = env.tx((db) => service.readForReview(db, FACTION));
    assert.deepStrictEqual([started.reason, timers.length, rec.reason, read.mode, idx.isPosted("fleet-a"),
      env.post(post.postId)], ["disabled_by_config", 0, "GPOST_OFF", "off", false, before]);
  }));
};
