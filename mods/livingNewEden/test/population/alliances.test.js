"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../_support/configCache");
const { findCompose } = require("../config/composeKeys.test");
const { loadDriver } = require("../notices/storeHelper");
const { createAlliancesService } = require("../../lib/population/alliances/service");
const { alliancesSettingsOf, ALLIANCE_STATE, RELATION, ALLIANCE_DEFAULTS } = require("../../lib/population/alliances/schema");
const rules = require("../../lib/population/alliances/rules");
const popRules = require("../../lib/population/rules");
const { STATE, INTENT, ARCHETYPE } = require("../../lib/population/schema");
const { createPopulationService } = require("../../lib/population/service");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { openStore } = require("../../lib/persistence/store");
const { seedDbFile } = require("../_support/dbTemplate");
const { generateName } = require("../../lib/freeCorps/names");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const { createRng, deriveSeed } = require("../../lib/util/rng");
const F = require("./fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");

const SEED = 4711;
const T0 = 1700000000000;
const MIN = 60000;
const REGIONS = Object.freeze([10, 20, 30, 40]);
const homeOfRegion = (region) => region / 10;

const GRAPH = Object.freeze({
  getSystemIds: () => [1, 2, 3, 4],
  getSystem: (id) => ({ regionId: id * 10 }),
  getNeighbors: (id) => [id - 1, id + 1].filter((n) => n >= 1 && n <= REGIONS.length),
});

const BASE = Object.freeze({ maxAlliances: 1, corpsPerAllianceMax: 4, minCorps: 2, founderMinMembers: 10,
  foundingIntervalMs: MIN, foundScanPerPass: 64, reviewMs: MIN, maxAlliancesPerPass: 8, scanPerReview: 64,
  recruitsPerReview: 2, leavePermille: 0, joinMaxDistance: 40, leaveMinDistance: 60, nearRegionHops: 1,
  dissolveAfterMs: 5 * MIN, relationsMax: 6, warsMax: 2, relationDwellMs: 0, relationChangesPerReview: 0,
  napMaxDistance: 30, napPermille: 0, warMinDistance: 70, warPermille: 0, warSizeRatioPermille: 3000,
  warMinMs: 5 * MIN, warMaxMs: 1000 * MIN, peacePermille: 0, upkeepIskPerCorp: 0 });

function corpOf(corpId, region, profile, members = 30, allianceId = 0) {
  return { corpId, regionId: region, homeId: homeOfRegion(region), profile, members, allianceId, state: 1 };
}

function fakeCorps(list) {
  const recs = new Map(list.map((c) => [c.corpId, { ...c }]));
  const dirty = new Set();
  const openIds = () => [...recs.keys()].filter((id) => recs.get(id).state === 1).sort((a, b) => a - b);
  return {
    recs,
    dirty,
    allianceOf: (id) => {
      const r = recs.get(id);
      return r && r.state === 1 ? r.allianceId : 0;
    },
    setAlliance(id, allianceId) {
      const r = recs.get(id);
      if (!r || r.state !== 1) return { ok: false, reason: "NOT_ACTIVE" };
      if (allianceId > 0 && r.allianceId > 0) return { ok: false, reason: "HAS_ALLIANCE" };
      r.allianceId = allianceId;
      dirty.add(id);
      return { ok: true };
    },
    scanOpen(cursor, limit, visit) {
      const ids = openIds();
      if (ids.length === 0) return { next: 0, scanned: 0 };
      let i = ids.findIndex((id) => id >= cursor);
      if (i < 0) i = 0;
      const view = {};
      let scanned = 0;
      while (scanned < Math.min(limit, ids.length)) {
        const r = recs.get(ids[i]);
        Object.assign(view, { corpId: r.corpId, members: r.members, profile: r.profile, regionId: r.regionId,
          homeId: r.homeId, allianceId: r.allianceId });
        visit(view);
        scanned += 1;
        i = (i + 1) % ids.length;
      }
      return { next: ids[i], scanned };
    },
    isDirty: (id) => dirty.has(id),
    corp: (id) => {
      const r = recs.get(id);
      return r ? Object.freeze({ ...r }) : null;
    },
    size: () => recs.size,
  };
}

function allianceRow(allianceId, over = {}) {
  return { allianceId, name: `Test Alliance ${allianceId}`, ticker: `TA${allianceId}`, state: ALLIANCE_STATE.ACTIVE,
    executorCorpId: 0, profile: 0, corps: 0, pilots: 0, seq: 0, foundedAt: T0, nextAt: T0, lowSince: 0, endedAt: 0,
    relChangedAt: 0, isk: 0, iskReceived: 0, iskSpent: 0, version: 1, ...over };
}

function harness(over, corpList, rows = [], rels = [], now = T0) {
  const S = Object.freeze({ alliances: alliancesSettingsOf({ alliances: { enabled: true, ...BASE, ...over } }) });
  const corps = fakeCorps(corpList);
  const counters = {};
  const svc = createAlliancesService({ S, worldSeed: SEED, corps,
    standings: { distance: (a, b) => Math.abs(a - b) }, getGraph: () => GRAPH,
    bump: (name, n = 1) => { counters[name] = (counters[name] || 0) + n; }, metric: () => {}, nowMs: () => 0 });
  const loaded = svc.load(rows, rels, now);
  return { S, svc, corps, counters, loaded };
}

function lifecycleCorps() {
  return [corpOf(1, 10, 0), corpOf(2, 10, 5), corpOf(3, 10, 10), corpOf(4, 20, 15), corpOf(5, 20, 20),
    corpOf(6, 40, 0), corpOf(7, 10, 150), corpOf(8, 10, 0, 5)];
}

function manyAlliances(seedOver) {
  const list = [];
  for (let id = 1; id <= 14; id += 1) list.push(corpOf(id, id % 2 === 0 ? 10 : 20, (id * 3) % 30));
  const h = harness({ maxAlliances: 3, recruitsPerReview: 1, ...seedOver }, list);
  const open = [];
  for (let k = 0; k < 20; k += 1) {
    h.svc.step(T0 + k * MIN);
    open.push(h.svc.getStatus().open);
  }
  const views = [];
  for (let id = 1; id <= h.svc.getStatus().maxIdSeen; id += 1) views.push(h.svc.view(id));
  return { h, open, views };
}

function pairsOf(svc, n) {
  const out = [];
  for (let x = 1; x <= n; x += 1) {
    let rel = 0;
    let wars = 0;
    for (let y = 1; y <= n; y += 1) {
      if (y === x) continue;
      const s = svc.relationOf(x, y);
      if (s !== RELATION.NEUTRAL) rel += 1;
      if (s === RELATION.WAR) wars += 1;
    }
    out.push({ rel, wars });
  }
  return out;
}

function relationScene(over, profiles, rels = []) {
  const list = [];
  const rows = [];
  profiles.forEach((p, k) => {
    const id = k + 1;
    list.push(corpOf(2 * id - 1, 10, p, 30, id), corpOf(2 * id, 10, p, 30, id));
    rows.push(allianceRow(id));
  });
  return harness({ maxAlliances: profiles.length, minCorps: 1, leaveMinDistance: 200, relationChangesPerReview: 1,
    ...over }, list, rows, rels);
}

function setProfile(h, allianceId, profile) {
  for (const r of h.corps.recs.values()) if (r.allianceId === allianceId) r.profile = profile;
}

const CX = Object.freeze({ hasBelts: () => true, dangerOf: () => 0, attractList: () => [], attracts: () => false,
  hourPermille: () => 1000 });
const ST = Object.freeze({ profileOf: () => 0, dangerForProfile: () => 0, weightForProfile: () => 1000,
  hostileOnRoute: () => 0 });

function rollMany(systemId, state, homeId, war, attractTo) {
  const S = F.settings({ context: { enabled: true }, standings: { enabled: true }, maxTripJumps: 12 });
  const T = F.table(S);
  const graph = F.fakeGraph();
  const route = (from, to) => graph.findRoute(from, to, { maxJumps: 12 });
  const out = [];
  for (let seq = 0; seq < 200; seq += 1) {
    const notes = [];
    const p = { pilotId: 7, systemId, prevId: 0, destId: 0, homeId, shipTypeId: 16240, archetype: ARCHETYPE.RATTER,
      intent: INTENT.RAT, state, seq, sinceAt: T0, dueAt: T0, flags: 0 };
    const r = popRules.rollIntent(p, T, S, createRng(deriveSeed(SEED, "pop", 7, seq)), route, T0, { context: CX,
      standing: ST, note: (n) => notes.push(n), warOf: () => war, attract: () => attractTo });
    out.push({ r, notes });
  }
  return out;
}

const seqsWhere = (list, pred) => list.map((x, k) => (pred(x) ? k : -1)).filter((k) => k >= 0);
const travelsTo = (dest) => (x) => x.r.ok && x.r.next.state === STATE.TRAVEL && x.r.next.destId === dest;
const warRefused = (x) => !x.r.ok && x.r.reason === "NO_ROUTE" && x.notes.includes("alliances.war.routeRefused");

const CORPS_RUN = Object.freeze({ enabled: true, targetCorps: 8, foundPerPass: 2, foundingIntervalMs: 1000,
  maxCorpsPerPass: 8, reviewMs: 10 * MIN, scanPerReview: 64, recruitsPerReview: 10, leavePermille: 50, membersMin: 1,
  membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
  dissolveAfterMs: 3 * MIN, retentionMs: 31536000000, flushRowsPerSlice: 100, maxNameAttempts: 8,
  economy: { enabled: true, upkeepIskPerMember: 200 } });

const CORPS_SLOW_FLUSH = Object.freeze({ ...CORPS_RUN, flushRowsPerSlice: 2 });

const ALLY_RUN = Object.freeze({ enabled: true, maxAlliances: 3, minCorps: 2, founderMinMembers: 1,
  foundingIntervalMs: MIN, reviewMs: 10 * MIN, joinMaxDistance: 200, leaveMinDistance: 200, nearRegionHops: 3,
  retentionMs: 31536000000, taxPermille: 300, upkeepIskPerCorp: 500, relationDwellMs: 0, napMaxDistance: 200,
  napPermille: 500, warMinDistance: 0, warPermille: 500, warMinMs: 20 * MIN, peacePermille: 200 });

function withRowsStore(driver, maxRows, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-pally-"));
  const file = path.join(tmp, "world.sqlite");
  let store = null;
  const open = () => {
    if (store) store.close("test_reopen");
    const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
      busyTimeoutMs: 0, maxRowsPerTransaction: maxRows, maxWriteMsPerPass: 5, randomSeed: () => 1,
      migrations: MIGRATIONS });
    assert.ok(opened.ok, JSON.stringify(opened));
    store = opened.store;
    return store;
  };
  return (async () => {
    try {
      seedDbFile(driver, file, { migrations: MIGRATIONS, seed: 1 });
      return await fn(open(), open);
    } finally {
      if (store) store.close("test_cleanup");
      try {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch (_err) {
      }
    }
  })();
}

function makeService(store, alliances, t = T0, corps = CORPS_RUN) {
  const clock = { t, now() { return this.t; } };
  const settings = F.settings({ enabled: true, size: 200, seedRowsPerSlice: 400, flushRowsPerSlice: 400,
    maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 5000, standings: { enabled: true }, corps,
    ...(alliances ? { alliances } : {}) });
  const svc = createPopulationService({ store, worldSeed: SEED, clock, settings,
    getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph: F.fakeGraph() }) }),
    listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0,
    generateName });
  return { svc, clock };
}

function readAll(store, sql) {
  const r = store.transaction("test.read", (tx) => tx.prepare(sql).all()
    .map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v]))));
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

async function simulate(store, alliances, hours = 4, corps = CORPS_RUN) {
  const { svc, clock } = makeService(store, alliances, T0, corps);
  assert.strictEqual(await svc.boot(), "running", JSON.stringify(svc.getStatus()));
  for (let t = T0; t <= T0 + hours * 3600000; t += 5 * MIN) {
    clock.t = t;
    assert.strictEqual(svc.runPass(t).ok, true);
  }
  const status = svc.getStatus();
  svc.stop();
  const after = svc.getStatus();
  return { clock, status, after, counters: after.counters };
}

const SNAPSHOT_SQL = Object.freeze({
  alliances: "SELECT alliance_id, name, ticker, state, corps, seq, founded_at, next_at, low_since, ended_at, "
    + "rel_changed_at, isk, isk_received, isk_spent FROM world_npc_alliances ORDER BY alliance_id",
  relations: "SELECT * FROM world_npc_alliance_relations ORDER BY a, b",
  members: "SELECT corp_id, alliance_id, isk, isk_to_alliance FROM world_npc_corps ORDER BY corp_id",
});

const snapshotOf = (store) => Object.fromEntries(Object.entries(SNAPSHOT_SQL).map(([k, sql]) => [k, readAll(store, sql)]));

function iskBalance(store) {
  const c = readAll(store, "SELECT coalesce(sum(isk), 0) AS isk, coalesce(sum(isk_earned), 0) AS earned, "
    + "coalesce(sum(isk_spent), 0) AS spent, coalesce(sum(isk_to_alliance), 0) AS taxed FROM world_npc_corps")[0];
  const a = readAll(store, "SELECT coalesce(sum(isk), 0) AS isk, coalesce(sum(isk_spent), 0) AS spent, "
    + "coalesce(sum(isk_received), 0) AS received FROM world_npc_alliances")[0];
  return { c, a };
}

module.exports = ({ test, skip }) => {
  test("AL1 population alliances lifecycle: founding, recruiting caps, leaving, dissolving, unique names "
    + "and determinism", () => {
    const h = harness({}, lifecycleCorps());
    assert.deepStrictEqual(h.loaded, { ok: true, orphans: 0 });
    h.svc.step(T0);
    assert.deepStrictEqual(h.svc.view(1).members, [1, 2]);
    assert.strictEqual(h.counters["alliances.founded"], 1);
    let prev = 2;
    for (let k = 1; k <= 8; k += 1) {
      h.svc.step(T0 + k * MIN);
      const size = h.svc.view(1).members.length;
      assert.ok(size <= 4 && size - prev <= 2, `members ${size} after ${prev}`);
      prev = size;
    }
    assert.deepStrictEqual(h.svc.view(1).members, [1, 2, 3, 4]);
    assert.strictEqual(h.svc.getStatus().open, 1);
    for (const id of [5, 6, 7, 8]) assert.strictEqual(h.corps.allianceOf(id), 0);
    assert.strictEqual(h.svc.view(1).pilots, 120);
    assert.strictEqual(h.svc.view(1).executorCorpId, 1);

    h.corps.recs.get(2).profile = 200;
    h.svc.step(T0 + 10 * MIN);
    assert.strictEqual(h.corps.allianceOf(2), 0);
    assert.ok(h.counters["alliances.left"] >= 1);
    assert.deepStrictEqual(h.svc.view(1).members, [1, 3, 4, 5]);

    for (const id of [3, 4, 5, 8]) h.corps.recs.get(id).profile = 200;
    let t = T0 + 11 * MIN;
    h.svc.step(t);
    assert.deepStrictEqual(h.svc.view(1).members, [1]);
    assert.strictEqual(h.svc.view(1).lowSince, t);
    for (; h.svc.view(1).state === ALLIANCE_STATE.ACTIVE && t < T0 + 30 * MIN; t += MIN) h.svc.step(t);
    assert.strictEqual(h.svc.view(1).state, ALLIANCE_STATE.DISSOLVED);
    assert.ok(t - MIN - (T0 + 11 * MIN) >= 5 * MIN);
    assert.strictEqual(h.corps.allianceOf(1), 0);
    assert.strictEqual(h.counters["alliances.dissolved"], 1);

    const a = manyAlliances({});
    assert.ok(a.open.every((n) => n <= 3));
    assert.strictEqual(a.h.svc.getStatus().open, 3);
    const names = a.views.map((v) => v.name.toLowerCase());
    assert.strictEqual(new Set(names).size, names.length);
    for (const v of a.views) assert.ok(v.members.length <= 4 && v.members.length >= 2);
    const b = manyAlliances({});
    assert.deepStrictEqual(b.views, a.views);
    assert.deepStrictEqual(b.h.counters, a.h.counters);

    const member = a.views[0].members[0];
    assert.strictEqual(a.h.svc.credit(a.views[0].allianceId, member, 1000), true);
    assert.strictEqual(a.h.svc.credit(999, member, 1000), false);
    const held = a.h.svc.takeDirty(100, (id) => id === member);
    assert.ok(!held.alliances.some((r) => r.allianceId === a.views[0].allianceId));
    assert.strictEqual(a.h.counters["alliances.flushDeferred"], 1);
    const batch = a.h.svc.takeDirty(100, () => false);
    const row = batch.alliances.find((r) => r.allianceId === a.views[0].allianceId);
    assert.strictEqual(row.isk, 1000);
    assert.strictEqual(row.iskReceived, 1000);
    a.h.svc.written(batch);
    assert.strictEqual(a.h.svc.takeDirty(100, () => true).alliances.length, 0);
  });

  test("AL2 population alliances relations: transitions, no direct NAP to WAR, dwell, caps and dissolve "
    + "removes relations", () => {
    const A = alliancesSettingsOf({ alliances: { ...BASE, napPermille: 1000, warPermille: 1000 } });
    const napNear = { state: RELATION.NAP, since: T0, now: T0, distance: 150, near: true, commonEnemy: false,
      xRelations: 1, yRelations: 1, xWars: 0, yWars: 0, xPilots: 60, yPilots: 60 };
    assert.deepStrictEqual(rules.relationStep(napNear, 0, A), { next: RELATION.NEUTRAL, event: "napBroken" });

    const h = relationScene({ napPermille: 1000, warPermille: 1000, maxAlliancesPerPass: 1 }, [0, 10]);
    h.svc.step(T0);
    assert.strictEqual(h.svc.relationOf(1, 2), RELATION.NAP);
    assert.strictEqual(h.counters["alliances.relation.nap"], 1);
    setProfile(h, 2, 150);
    const seq = [RELATION.NAP];
    for (let k = 1; k <= 6; k += 1) {
      h.svc.step(T0 + k * MIN);
      seq.push(h.svc.relationOf(1, 2));
    }
    for (let k = 1; k < seq.length; k += 1) {
      assert.ok(!(seq[k - 1] === RELATION.NAP && seq[k] === RELATION.WAR), `NAP to WAR at ${k}: ${seq}`);
    }
    assert.ok(seq.includes(RELATION.WAR), `${seq}`);

    const d = relationScene({ napPermille: 1000, relationDwellMs: 10 * MIN }, [0, 10]);
    d.svc.step(T0);
    assert.strictEqual(d.svc.relationOf(1, 2), RELATION.NAP);
    setProfile(d, 2, 150);
    let brokeAt = 0;
    for (let k = 1; k <= 12 && brokeAt === 0; k += 1) {
      d.svc.step(T0 + k * MIN);
      if (d.svc.relationOf(1, 2) === RELATION.NEUTRAL) brokeAt = T0 + k * MIN;
    }
    assert.strictEqual(brokeAt, T0 + 10 * MIN);

    const forced = relationScene({ relationDwellMs: 1000 * MIN }, [0, 150],
      [{ a: 1, b: 2, state: RELATION.WAR, since: T0 - 1000 * MIN, version: 1 }]);
    forced.svc.step(T0);
    assert.strictEqual(forced.svc.relationOf(1, 2), RELATION.NEUTRAL);
    assert.strictEqual(forced.counters["alliances.relation.peace"], 1);

    const aged = relationScene({ peacePermille: 1000 }, [0, 150],
      [{ a: 1, b: 2, state: RELATION.WAR, since: T0, version: 1 }]);
    aged.svc.step(T0);
    assert.strictEqual(aged.svc.relationOf(1, 2), RELATION.WAR);
    aged.svc.step(T0 + 5 * MIN);
    assert.strictEqual(aged.svc.relationOf(1, 2), RELATION.NEUTRAL);

    const rng = createRng(SEED);
    const profiles = Array.from({ length: 10 }, () => rng.nextInt(0, 200));
    const big = relationScene({ napPermille: 300, warPermille: 300, peacePermille: 300, warMinMs: 0,
      relationsMax: 3, warsMax: 1, relationChangesPerReview: 2, maxAlliancesPerPass: 10 }, profiles);
    for (let k = 0; k < 200; k += 1) {
      big.svc.step(T0 + k * MIN);
      for (const p of pairsOf(big.svc, 10)) assert.ok(p.rel <= 3 && p.wars <= 1, `step ${k}: ${JSON.stringify(p)}`);
      for (let id = 1; id <= 10; id += 1) setProfile(big, id, rng.nextInt(0, 200));
    }
    assert.strictEqual(big.svc.view(1).seq, 200);
    assert.ok(big.counters["alliances.relation.nap"] > 0 && big.counters["alliances.relation.war"] > 0);
    assert.ok(big.counters["alliances.relation.capRefused"] > 0);

    let victim = 0;
    for (let id = 1; id <= 10 && victim === 0; id += 1) if (big.svc.view(id).naps + big.svc.view(id).wars > 0) victim = id;
    assert.ok(victim > 0);
    const partners = [];
    for (let y = 1; y <= 10; y += 1) if (y !== victim && big.svc.relationOf(victim, y) !== RELATION.NEUTRAL) partners.push(y);
    for (const r of big.corps.recs.values()) if (r.allianceId === victim) r.state = 2;
    big.svc.step(T0 + 200 * MIN);
    assert.strictEqual(big.svc.view(victim).state, ALLIANCE_STATE.DISSOLVED);
    for (let y = 1; y <= 10; y += 1) assert.strictEqual(big.svc.relationOf(victim, y), RELATION.NEUTRAL);
    const ops = big.svc.takeDirty(1000, () => false).relations;
    for (const y of partners) {
      const op = ops.find((o) => o.a === Math.min(victim, y) && o.b === Math.max(victim, y));
      assert.ok(op && op.state === 0, `pair ${victim}:${y}`);
    }
    assert.ok(big.svc.view(victim).naps === 0 && big.svc.view(victim).wars === 0);
  });

  test("AL3 population alliances war routes: enemy home as destination or on the route refused, danger raised in an "
    + "enemy home, accepted after peace, own home exempt", () => {
    const home = F.sid(6);
    const enemyHome = F.sid(9);
    const war = new Set([enemyHome]);
    for (const dest of [F.sid(11), enemyHome]) {
      const atWar = rollMany(home, STATE.DOCKED, home, war, dest);
      const atPeace = rollMany(home, STATE.DOCKED, home, null, dest);
      const travelled = seqsWhere(atPeace, travelsTo(dest));
      assert.ok(travelled.length > 10, `peace trips to ${dest}: ${travelled.length}`);
      assert.deepStrictEqual(seqsWhere(atWar, warRefused), travelled, `war refusals to ${dest}`);
      assert.deepStrictEqual(seqsWhere(atWar, travelsTo(dest)), []);
      assert.ok(!atPeace.some((x) => x.notes.includes("alliances.war.routeRefused")));
    }

    const retreats = (w) => rollMany(enemyHome, STATE.ACTIVE, home, w, 0)
      .filter((x) => x.notes.includes("context.retreats")).length;
    const [inWar, inPeace] = [retreats(war), retreats(null)];
    assert.ok(inWar > 20 && inPeace === 0, `${inWar} / ${inPeace}`);

    const own = new Set([home]);
    const awayWar = rollMany(F.sid(11), STATE.DOCKED, home, own, home);
    const awayPeace = rollMany(F.sid(11), STATE.DOCKED, home, null, home);
    assert.ok(seqsWhere(awayPeace, travelsTo(home)).length > 10);
    assert.deepStrictEqual(seqsWhere(awayWar, travelsTo(home)), seqsWhere(awayPeace, travelsTo(home)));
    assert.ok(!awayWar.some((x) => x.notes.includes("alliances.war.routeRefused")));
    assert.strictEqual(popRules.warBlocks(own, home, home), false);
    assert.strictEqual(popRules.warBlocks(null, enemyHome, home), false);
  });

  const driver = loadDriver();
  if (!driver.ok) {
    for (const id of ["AL4", "AL5"]) skip(`${id} population alliances`, `no sqlite driver: ${driver.detail || driver.reason}`);
    return;
  }

  test("AL4 population alliances run: tax keeps the ISK sum, migration CHECKs, restart round trip, owed corps flushed "
    + "first, 40 rows per transaction without a failed flush", async () => {
    const m = MIGRATIONS.find((x) => x.name === "population-alliances");
    assert.ok(m && m.version === 140, JSON.stringify(m && m.version));
    await withRowsStore(driver, 40, async (store, reopen) => {
      const a = await simulate(store, ALLY_RUN, 4, CORPS_SLOW_FLUSH);
      const c = a.counters;
      assert.ok(c["alliances.founded"] > 0 && c["alliances.econ.tax"] > 0, JSON.stringify(a.status.alliances));
      assert.ok(c["alliances.relation.nap"] + c["alliances.relation.war"] > 0);
      assert.deepStrictEqual([c.flushFailed, a.after.dirty], [0, 0]);
      assert.ok(c["alliances.flushDeferred"] > 0, "an alliance waited for its owed corporation");

      const { c: corps, a: ally } = iskBalance(store);
      assert.strictEqual(corps.isk + corps.spent + corps.taxed, corps.earned);
      assert.strictEqual(corps.taxed, ally.received);
      assert.strictEqual(ally.isk + ally.spent, ally.received);
      assert.strictEqual(corps.isk + corps.spent + ally.isk + ally.spent, corps.earned);
      assert.strictEqual(ally.received, c["alliances.econ.tax"]);
      assert.strictEqual(ally.spent, c["alliances.econ.upkeep"]);

      const before = snapshotOf(store);
      assert.ok(before.alliances.length > 0 && before.members.some((r) => r.alliance_id > 0));
      const fresh = reopen();
      const { svc } = makeService(fresh, ALLY_RUN, a.clock.t, CORPS_SLOW_FLUSH);
      assert.strictEqual(await svc.boot(), "running");
      const pick = (s) => [s.open, s.corps, s.isk, s.naps, s.wars,
        s.top.map((x) => [x.allianceId, x.name, x.ticker, x.corps, x.isk, x.naps, x.wars]).sort((p, q) => p[0] - q[0])];
      assert.deepStrictEqual(pick(svc.getStatus().alliances), pick(a.status.alliances));
      svc.stop();
      assert.deepStrictEqual(snapshotOf(fresh), before);

      const refused = fresh.transaction("test.checks", (tx) => {
        const out = [];
        for (const sql of ["UPDATE world_npc_alliances SET isk = -1", "UPDATE world_npc_corps SET isk_to_alliance = -1",
          "INSERT INTO world_npc_alliance_relations (a, b, state, since, version) VALUES (5, 5, 1, 0, 1)",
          "INSERT INTO world_npc_alliance_relations (a, b, state, since, version) VALUES (5, 4, 2, 0, 1)"]) {
          try {
            tx.prepare(sql).run();
            out.push(false);
          } catch (_err) {
            out.push(true);
          }
        }
        return out;
      });
      assert.deepStrictEqual(refused.value, [true, true, true, true]);
    });
  });

  test("AL5 population alliances flag: off = no rows, no counters, zero corporation columns and pilot rows bit for bit "
    + "with maxAlliances 0; defaults, warnings, compose and .env.example", async () => {
    let onPilots = null;
    await withRowsStore(driver, 500, async (store) => {
      const r = await simulate(store, { ...ALLY_RUN, maxAlliances: 0 }, 2);
      assert.strictEqual(r.counters["alliances.founded"], 0);
      onPilots = readAll(store, "SELECT * FROM world_npc_pilots ORDER BY pilot_id");
    });
    await withRowsStore(driver, 500, async (store) => {
      const r = await simulate(store, null, 2);
      assert.ok(!("alliances" in r.status));
      assert.deepStrictEqual(Object.keys(r.counters).filter((k) => k.startsWith("alliances.") && r.counters[k] > 0), []);
      assert.deepStrictEqual(readAll(store, "SELECT count(*) AS n FROM world_npc_alliances"), [{ n: 0 }]);
      assert.deepStrictEqual(readAll(store, "SELECT count(*) AS n FROM world_npc_corps WHERE alliance_id + "
        + "isk_to_alliance > 0"), [{ n: 0 }]);
      assert.ok(readAll(store, "SELECT count(*) AS n FROM world_npc_corps")[0].n > 0);
      assert.deepStrictEqual(readAll(store, "SELECT * FROM world_npc_pilots ORDER BY pilot_id"), onPilots);
    });

    const env0 = { EVEJS_DATA_ROOT: os.tmpdir() };
    const def = resolveConfig({ modDir: MOD_DIR, env: env0 });
    const A = def.config.population.alliances;
    assert.deepStrictEqual(Object.keys(A).filter((k) => k !== "identity").sort(),
      ["enabled", ...Object.keys(ALLIANCE_DEFAULTS)].sort());
    assert.strictEqual(A.enabled, false);
    for (const [k, v] of Object.entries(ALLIANCE_DEFAULTS)) assert.strictEqual(A[k], v, k);
    const codes = ["W355", "W356", "W357", "W360", "W361"];
    assert.deepStrictEqual(codes.filter((w) => def.warnings.some((x) => x.includes(`(${w})`))), []);
    const P = "EVEJS_LNE_POPULATION_";
    const bad = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [`${P}ALLIANCES_ENABLED`]: "1",
      [`${P}ALLIANCES_FLUSH_ROWS_PER_SLICE`]: "200", [`${P}ALLIANCES_LEAVE_MIN_DISTANCE`]: "10" } });
    assert.deepStrictEqual(codes.filter((w) => !bad.warnings.some((x) => x.includes(`(${w})`))), [],
      bad.warnings.join(" | "));
    const good = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [`${P}ALLIANCES_ENABLED`]: "1",
      [`${P}ENABLED`]: "1", [`${P}CORPS_ENABLED`]: "1", [`${P}STANDINGS_ENABLED`]: "1", [`${P}CONTEXT_ENABLED`]: "1",
      [`${P}CORPS_ECONOMY_ENABLED`]: "1" } });
    assert.deepStrictEqual(codes.filter((w) => good.warnings.some((x) => x.includes(`(${w})`))), [],
      good.warnings.join(" | "));

    const keys = Object.keys(ALLIANCE_DEFAULTS).concat("enabled")
      .map((k) => `${P}ALLIANCES_${k.replace(/[A-Z]/g, (ch) => `_${ch}`).toUpperCase()}`);
    const modEnv = fs.readFileSync(path.join(MOD_DIR, ".env.example"), "utf8");
    assert.deepStrictEqual(keys.filter((k) => !modEnv.includes(`# ${k}=`)), []);
    const composeFile = findCompose();
    if (composeFile) {
      const compose = fs.readFileSync(composeFile, "utf8");
      const flag = `${P}ALLIANCES_ENABLED`;
      assert.ok(compose.includes(`${flag}: \${${flag}:-0}`));
      assert.deepStrictEqual(keys.filter((k) => k !== flag && !compose.includes(`${k}: \${${k}:-}`)), []);
      const rootEnv = fs.readFileSync(path.join(path.dirname(composeFile), ".env.example"), "utf8");
      assert.deepStrictEqual(keys.filter((k) => !rootEnv.includes(`# ${k}=`)), []);
    }
  });
};
