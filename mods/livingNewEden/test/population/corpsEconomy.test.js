"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { resolveConfig } = config;
const { findCompose } = require("../config/composeKeys.test");
const { loadDriver } = require("../notices/storeHelper");
const { STATE, INTENT, ARCHETYPE } = require("../../lib/population/schema");
const { createCorpsService } = require("../../lib/population/corps/service");
const { createPopulationService } = require("../../lib/population/service");
const { CORP_STATE, FOCUS, ECON_DEFAULTS } = require("../../lib/population/corps/schema");
const { loadAllCorps, upsertCorpsInTx } = require("../../lib/population/corps/repository");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { openStore } = require("../../lib/persistence/store");
const { seedDbFile } = require("../_support/dbTemplate");
const { generateName } = require("../../lib/freeCorps/names");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const F = require("./fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SEED = 7311;
const T0 = 1700000000000;
const MIN = 60000;
const N = 300;
const FRIGATE_TYPE = 603;
const KEYS = ["ENABLED", "ORE_PER_ACTIVITY", "ISK_PER_ACTIVITY", "ISK_PER_TRADE", "CORP_TAX_PERMILLE",
  "UPKEEP_ISK_PER_MEMBER", "HULL_ISK_COST"].map((k) => `EVEJS_LNE_POPULATION_CORPS_ECONOMY_${k}`);
const SOURCES = ["corps.econ.rat", "corps.econ.explore", "corps.econ.trade"];
const SINKS = ["corps.econ.reshipIsk", "corps.econ.upkeep"];

const corpsBase = (over) => ({ enabled: true, targetCorps: 0, foundPerPass: 0, foundingIntervalMs: 1000,
  maxCorpsPerPass: 16, reviewMs: MIN, scanPerReview: 64, recruitsPerReview: 0, leavePermille: 0, membersMin: 1,
  membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
  dissolveAfterMs: 3 * MIN, retentionMs: 31536000000, flushRowsPerSlice: 100, maxNameAttempts: 8, ...over });

const unitEconomy = (over) => ({ enabled: true, orePerActivity: "10,20,30", iskPerActivity: "1000,2000,3000",
  iskPerTrade: 500, corpTaxPermille: 100, upkeepIskPerMember: 50,
  hullIskCost: "100,0,0,0,0,0,0,0,0,0,0,0", ...over });

const corpRow = (corpId, over) => ({ corpId, name: `Econ ${corpId}`, ticker: `E${corpId}`, focus: FOCUS.PVE,
  state: CORP_STATE.ACTIVE, homeId: F.sid(1), regionId: 10, profile: 0, ceoPilotId: 1, members: 6, seq: 0,
  foundedAt: T0 - MIN, nextAt: T0, lowSince: 0, endedAt: 0, version: 1, ...over });

function unitHarness(economy, rows) {
  const S = F.settings({ enabled: true, standings: { enabled: true }, corps: corpsBase({ economy }) });
  const graph = F.fakeGraph();
  const table = F.table(S, graph);
  const corp = new Int32Array(9);
  for (let id = 1; id <= 6; id += 1) corp[id] = 1;
  const counters = {};
  const pilots = { capacity: 8, size: () => 8, has: (id) => id >= 1 && id <= 8, homeOf: () => F.sid(1),
    corpOf: (id) => corp[id], setCorp: (id, c) => { corp[id] = c; }, archetypeOf: () => ARCHETYPE.RATTER,
    systemOf: () => F.sid(1), stateOf: () => STATE.DOCKED };
  const svc = createCorpsService({ S: S, worldSeed: SEED, pilots, getTable: () => table, getGraph: () => graph,
    standings: { profileOfPilot: () => 0, distance: () => 0 },
    generateName: ({ corpId }) => ({ name: `Corp ${corpId}`, ticker: `C${corpId % 1000}` }),
    bump: (name, k = 1) => { counters[name] = (counters[name] || 0) + k; } });
  assert.strictEqual(svc.load(rows, T0).ok, true);
  return { svc, counters };
}

const sum = (counters, names) => names.reduce((a, n) => a + (counters[n] || 0), 0);

function feed(svc) {
  const rat = { pilotId: 1, state: STATE.ACTIVE, intent: INTENT.RAT, systemId: F.sid(1), archetype: ARCHETYPE.RATTER,
    shipTypeId: FRIGATE_TYPE };
  svc.noteEvent(rat, { state: STATE.TRAVEL }, false);
  svc.noteEvent({ ...rat, pilotId: 2, intent: INTENT.EXPLORE, systemId: F.sid(11) }, { state: STATE.DOCKED }, false);
  svc.noteEvent({ ...rat, pilotId: 3, intent: INTENT.MINE, systemId: F.sid(8) }, { state: STATE.DOCKED }, false);
  svc.noteEvent({ ...rat, pilotId: 3, intent: INTENT.MINE, systemId: F.sid(2) }, { state: STATE.DOCKED }, false);
  svc.noteEvent({ ...rat, pilotId: 3, intent: INTENT.MINE, systemId: F.sid(2) }, { state: STATE.DOCKED }, false);
  const trader = { pilotId: 4, state: STATE.TRAVEL, intent: INTENT.TRAVEL, systemId: F.sid(3),
    archetype: ARCHETYPE.TRADER, shipTypeId: FRIGATE_TYPE };
  svc.noteEvent(trader, { state: STATE.DOCKED }, true);
  svc.noteEvent(trader, { state: STATE.DOCKED }, false);
  svc.noteEvent({ ...rat, pilotId: 5 }, { state: STATE.POD }, false);
  for (let k = 0; k < 3; k += 1) {
    svc.noteEvent({ ...rat, pilotId: 5, state: STATE.POD }, { intent: INTENT.RESHIP, state: STATE.DOCKED,
      shipTypeId: FRIGATE_TYPE }, false);
  }
  svc.noteEvent({ ...rat, pilotId: 7 }, { state: STATE.TRAVEL }, false);
}

function withRowsStore(driver, maxRows, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-pecon-"));
  const file = path.join(tmp, "world.sqlite");
  let store = null;
  return (async () => {
    try {
      seedDbFile(driver, file, { migrations: MIGRATIONS, seed: 1 });
      const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
        busyTimeoutMs: 0, maxRowsPerTransaction: maxRows, maxWriteMsPerPass: 5, randomSeed: () => 1,
        migrations: MIGRATIONS });
      assert.ok(opened.ok, JSON.stringify(opened));
      store = opened.store;
      return await fn(store);
    } finally {
      if (store) store.close("test_cleanup");
      try {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch (_err) {
      }
    }
  })();
}

function makeService(store, corps, o = {}) {
  const clock = { t: o.t || T0, now() { return this.t; } };
  const settings = F.settings({ enabled: true, size: o.size || N, seedRowsPerSlice: 400,
    flushRowsPerSlice: o.flushRowsPerSlice || 400, maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 5000,
    standings: { enabled: true }, corps });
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

const integrationCorps = (economyOn) => corpsBase({ targetCorps: 6, foundPerPass: 2, recruitsPerReview: 10,
  reviewMs: 10 * MIN, membersMin: 1, maxCorpsPerPass: 8, leavePermille: 50,
  economy: { enabled: economyOn, upkeepIskPerMember: 2000 } });

async function simulate(store, economyOn) {
  const { svc, clock } = makeService(store, integrationCorps(economyOn));
  assert.strictEqual(await svc.boot(), "running", JSON.stringify(svc.getStatus()));
  for (let t = T0; t <= T0 + 6 * 3600000; t += 5 * MIN) {
    clock.t = t;
    assert.strictEqual(svc.runPass(t).ok, true);
  }
  const c = svc.corps();
  const status = c.getStatus();
  svc.stop();
  const ids = Array.from({ length: c.size() }, (_, i) => i + 1);
  return { svc, clock, status, counters: svc.getStatus().counters, corps: ids.map((id) => c.corp(id)) };
}

module.exports = ({ test, skip }) => {
  test("CE1 corporation balance: taxed ISK and ore per band from member events, reship from stock then ISK, upkeep; "
    + "ISK never below zero; the balance equals the sources minus the sinks", () => {
    const h = unitHarness(unitEconomy(), [corpRow(1, { hulls: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] })]);
    feed(h.svc);
    assert.strictEqual(h.svc.getStatus().economy.pendingCorps, 1);
    h.svc.step(T0);
    const c = h.svc.corp(1);
    assert.deepStrictEqual([c.isk, c.iskEarned, c.iskSpent, c.oreHs, c.oreLs, c.oreNs, c.minerals, c.hulls[0]],
      [0, 450, 450, 20, 20, 0, 0, 0]);
    assert.deepStrictEqual(Object.fromEntries(Object.entries(h.counters).filter(([k]) => k.startsWith("corps.econ."))),
      { "corps.econ.rat": 100, "corps.econ.explore": 300, "corps.econ.trade": 50, "corps.econ.oreHighsec": 20,
        "corps.econ.oreLowsec": 20, "corps.econ.oreNullsec": 0, "corps.econ.hullLost": 1,
        "corps.econ.reshipHull": 1, "corps.econ.reshipIsk": 200, "corps.econ.reshipUnpaid": 0,
        "corps.econ.upkeep": 250, "corps.econ.upkeepUnpaid": 50 });
    assert.strictEqual(c.isk, sum(h.counters, SOURCES) - sum(h.counters, SINKS));
    assert.strictEqual(h.svc.getStatus().economy.pendingCorps, 0);

    const poor = unitHarness(unitEconomy({ hullIskCost: "1000,0,0,0,0,0,0,0,0,0,0,0", upkeepIskPerMember: 0 }),
      [corpRow(1, { isk: 999 })]);
    feed(poor.svc);
    poor.svc.step(T0);
    const p = poor.svc.corp(1);
    assert.deepStrictEqual([p.isk, p.iskSpent, poor.counters["corps.econ.reshipUnpaid"],
      poor.counters["corps.econ.reshipIsk"]], [449, 1000, 2, 1000]);
    assert.strictEqual(p.isk - 999, sum(poor.counters, SOURCES) - sum(poor.counters, SINKS));

    const off = unitHarness(undefined, [corpRow(1)]);
    const ref = unitHarness(undefined, [corpRow(1)]);
    feed(off.svc);
    off.svc.step(T0);
    ref.svc.step(T0);
    assert.deepStrictEqual(off.svc.corp(1), ref.svc.corp(1));
    assert.deepStrictEqual([off.svc.approxBytes(), "economy" in off.svc.getStatus()], [ref.svc.approxBytes(), false]);
    assert.deepStrictEqual(Object.keys(off.counters).filter((k) => k.startsWith("corps.econ.")), []);
  });

  const driver = loadDriver();
  if (!driver.ok) {
    for (const id of ["CE2", "CE3", "CE4"]) skip(`${id} population corps economy`, `no sqlite driver: ${driver.detail || driver.reason}`);
    return;
  }

  test("CE2 migration 139: balance columns with defaults, round trip, CHECK refuses ISK below zero and a bad hull list",
    async () => {
      await F.withStore(driver, async (store) => {
        assert.strictEqual(MIGRATIONS[138].name, "population-corps-economy");
        const r = store.transaction("test.econ", (tx) => {
          const cols = tx.prepare("PRAGMA table_info(world_npc_corps)").all()
            .filter((c) => ["isk", "isk_earned", "isk_spent", "ore_hs", "ore_ls", "ore_ns", "minerals", "hulls"]
              .includes(c.name)).map((c) => [c.name, Number(c.notnull)]);
          const row = { ...corpRow(3), opsSystemId: 0, opsState: 0, opsSince: 0, opsProgress: 0, isk: 12, iskEarned: 40, iskSpent: 28, oreHs: 1, oreLs: 2, oreNs: 3, minerals: 4,
            hulls: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], allianceId: 0, iskToAlliance: 0, goal: 1, goalSince: 0,
            insUntil: 0, insPremiums: 0, insPayouts: 0, brokeReviews: 0, endReason: 0 };
          upsertCorpsInTx(tx, [row]);
          const first = loadAllCorps(tx);
          const refused = [];
          for (const bad of [{ isk: -1 }, { iskSpent: -5 }]) {
            try {
              upsertCorpsInTx(tx, [{ ...row, ...bad }]);
              refused.push(false);
            } catch (_err) {
              refused.push(true);
            }
          }
          let csvRefused = false;
          try {
            tx.prepare("UPDATE world_npc_corps SET hulls = '1,2,3' WHERE corp_id = 3").run();
          } catch (_err) {
            csvRefused = true;
          }
          return { cols, first, refused, csvRefused, row };
        });
        assert.ok(r.ok, JSON.stringify(r));
        assert.strictEqual(r.value.cols.length, 8);
        assert.ok(r.value.cols.every(([, nn]) => nn === 1));
        assert.deepStrictEqual(r.value.first, [r.value.row]);
        assert.deepStrictEqual([r.value.refused, r.value.csvRefused], [[true, true], true]);
      });
    });

  test("CE3 population run: no creation (sum of balances = sources - sinks), restart keeps the balance, flag off = "
    + "pilot rows bit for bit and zero balance columns", async () => {
    let onPilots = null;
    await F.withStore(driver, async (store, reopen) => {
      const a = await simulate(store, true);
      assert.ok(sum(a.counters, SOURCES) > 0 && a.counters["corps.econ.upkeep"] > 0, JSON.stringify(a.counters));
      assert.ok(a.counters["corps.econ.oreHighsec"] + a.counters["corps.econ.oreLowsec"] > 0);
      const db = readAll(store, "SELECT sum(isk) AS isk, sum(isk_earned) AS earned, sum(isk_spent) AS spent, "
        + "sum(ore_hs) AS hs, sum(ore_ls) AS ls, sum(ore_ns) AS ns, min(isk) AS low FROM world_npc_corps")[0];
      assert.deepStrictEqual(db, { isk: sum(a.counters, SOURCES) - sum(a.counters, SINKS),
        earned: sum(a.counters, SOURCES), spent: sum(a.counters, SINKS), hs: a.counters["corps.econ.oreHighsec"],
        ls: a.counters["corps.econ.oreLowsec"], ns: a.counters["corps.econ.oreNullsec"], low: db.low });
      assert.ok(db.low >= 0);
      onPilots = readAll(store, "SELECT * FROM world_npc_pilots ORDER BY pilot_id");
      const fresh = reopen();
      const { svc } = makeService(fresh, integrationCorps(true), { t: a.clock.t });
      assert.strictEqual(await svc.boot(), "running");
      const pick = (c) => c && [c.corpId, c.isk, c.iskEarned, c.iskSpent, c.oreHs, c.oreLs, c.oreNs, [...c.hulls]];
      assert.deepStrictEqual(a.corps.map((c) => pick(svc.corps().corp(c.corpId))), a.corps.map(pick));
      svc.stop();
    });
    await F.withStore(driver, async (store) => {
      const b = await simulate(store, false);
      assert.ok(!("economy" in b.status));
      assert.deepStrictEqual(Object.keys(b.counters).filter((k) => k.startsWith("corps.econ.") && b.counters[k] > 0),
        []);
      assert.deepStrictEqual(readAll(store, "SELECT * FROM world_npc_pilots ORDER BY pilot_id"), onPilots);
      assert.deepStrictEqual(readAll(store, "SELECT count(*) AS n FROM world_npc_corps WHERE isk + isk_earned + "
        + "isk_spent + ore_hs + ore_ls + ore_ns + minerals > 0 OR hulls <> '0,0,0,0,0,0,0,0,0,0,0,0'"), [{ n: 0 }]);
    });
  });

  test("CE4 row bound: corps.flushRowsPerSlice above (maxRowsPerTransaction - 2) / 2 is capped, the flush never fails; "
    + "config defaults, W353, compose and .env.example", async () => {
    await withRowsStore(driver, 40, async (store) => {
      const corps = corpsBase({ targetCorps: 30, foundPerPass: 16, membersMin: 1, recruitsPerReview: 2,
        flushRowsPerSlice: 100, economy: { enabled: true } });
      const { svc, clock } = makeService(store, corps, { size: 200, flushRowsPerSlice: 400 });
      assert.strictEqual(await svc.boot(), "running", JSON.stringify(svc.getStatus()));
      for (let t = T0; t <= T0 + 2 * 3600000; t += 5 * MIN) {
        clock.t = t;
        svc.runPass(t);
      }
      svc.stop();
      const counters = svc.getStatus().counters;
      assert.deepStrictEqual([counters.flushFailed, svc.getStatus().dirty], [0, 0]);
      assert.ok(svc.corps().size() > 19, String(svc.corps().size()));
      assert.strictEqual(readAll(store, "SELECT count(*) AS n FROM world_npc_corps")[0].n, svc.corps().size());
    });

    const env0 = { EVEJS_DATA_ROOT: os.tmpdir() };
    const def = resolveConfig({ modDir: MOD_DIR, env: env0 });
    const E = def.config.population.corps.economy;
    assert.deepStrictEqual([E.enabled, E.iskPerTrade, E.corpTaxPermille, E.upkeepIskPerMember], [false, 400000, 100,
      5000]);
    const S = F.settings({ enabled: true, standings: { enabled: true }, corps: corpsBase({}) }).corps.economy;
    assert.deepStrictEqual([S.enabled, S.orePerActivity, S.iskPerActivity, S.hullIskCost],
      [false, ECON_DEFAULTS.orePerActivity, ECON_DEFAULTS.iskPerActivity, ECON_DEFAULTS.hullIskCost]);
    assert.ok(!def.warnings.some((x) => /W353/.test(x)));
    const w = resolveConfig({ modDir: MOD_DIR, env: { ...env0, EVEJS_LNE_POPULATION_CORPS_ECONOMY_ENABLED: "1" } });
    assert.ok(w.warnings.some((x) => /\(W353\)/.test(x)), w.warnings.join(" | "));
    const bad = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [KEYS[6]]: "1,2", [KEYS[1]]: "1,2,x" } });
    for (const k of [KEYS[1], KEYS[6]]) {
      assert.ok(bad.warnings.some((x) => x.startsWith(`${k}=`) && x.endsWith("- ignored")), bad.warnings.join(" | "));
    }

    const modEnv = fs.readFileSync(path.join(MOD_DIR, ".env.example"), "utf8");
    assert.deepStrictEqual(KEYS.filter((k) => !modEnv.includes(`# ${k}=`)), []);
    const composeFile = findCompose();
    if (composeFile) {
      const compose = fs.readFileSync(composeFile, "utf8");
      assert.ok(compose.includes(`${KEYS[0]}: \${${KEYS[0]}:-0}`));
      assert.deepStrictEqual(KEYS.slice(1).filter((k) => !compose.includes(`${k}: \${${k}:-}`)), []);
      const rootEnv = fs.readFileSync(path.join(path.dirname(composeFile), ".env.example"), "utf8");
      assert.deepStrictEqual(KEYS.filter((k) => !rootEnv.includes(`# ${k}=`)), []);
    }
  });
};
