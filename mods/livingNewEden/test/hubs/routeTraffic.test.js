"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig, SCHEMA } = require("../../config");
const { trafficSettingsOf, gankSettingsOf } = require("../../lib/highsecLife/schema");
const { planCargo, routeTypeOf, strongestRouteGood, createHaulerCargo } = require("../../lib/highsecLife/traffic/cargo");
const { HAULER_CARGO_STAGES, HAULER_CARGO } = require("../../lib/highsecLife/data/haulerCargo");
const { ROLL, planGank } = require("../../lib/highsecLife/gank/plan");
const { createGank } = require("../../lib/highsecLife/gank/service");
const { createUnavailableHubs } = require("../../lib/economy/hubs");
const { startWrecks } = require("../../lib/world/wrecks");
const { createViewRegistry } = require("../../lib/observer/views");
const H = require("../battle/settlement.test").harness;

const MOD_DIR = path.resolve(__dirname, "..", "..");
const REPO_DIR = path.resolve(MOD_DIR, "..", "..");
const ENV0 = Object.freeze({ EVEJS_DATA_ROOT: os.tmpdir() });
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);
const SYS = 30002768;
const SEED = 424242;
const REF = 2000000000;
const FLAT = Object.freeze(Array.from({ length: 24 }, () => 1000));
const TABLE = Object.freeze({ stages: HAULER_CARGO_STAGES, rows: HAULER_CARGO });
const ORE_PROFILE = "ore_mining_badger_hauler";
const TRADE_PROFILE = "lne_civ_bustard";

let defaultConfig = null;

function defaults() {
  if (defaultConfig === null) defaultConfig = resolveConfig({ modDir: MOD_DIR, env: ENV0 }).config;
  return defaultConfig;
}

function traffic(over, life) {
  const base = defaults().highsecLife;
  const r = trafficSettingsOf({ highsecLife: { ...base, ...(life || {}),
    traffic: { ...base.traffic, cargoEnabled: true, ...(over || {}) } } });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

function gank(over) {
  const base = defaults().highsecLife;
  const r = gankSettingsOf({ highsecLife: { ...base, gank: { ...base.gank, enabled: true, chancePermille: 1000,
    systemIds: String(SYS), fieldTtlMs: 3600000, ...(over || {}) } } });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

const ship = (entityId, profileId) => ({ role: "HAULER", profileId, entityId, spawnedAt: T0, systemId: SYS,
  target: { kind: "station" } });

const route = (routeId, systems, flowIsk, items) => Object.freeze({ routeId, systems, flowIsk,
  items: items.map(([commodity, f]) => Object.freeze({ commodity, flowIsk: f, toward: systems[0] })) });

function fakeHubs(routes) {
  const at = (id) => routes.filter((r) => r.systems.includes(id));
  return {
    calls: { routesAt: 0, systemFlowIsk: 0, listRoutes: 0 },
    listRoutes() {
      this.calls.listRoutes += 1;
      return { ok: true, routes };
    },
    routesAt(id) {
      this.calls.routesAt += 1;
      return { ok: true, routes: at(id) };
    },
    systemFlowIsk(id) {
      this.calls.systemFlowIsk += 1;
      return { ok: true, flowIsk: at(id).reduce((s, r) => s + r.flowIsk, 0) };
    },
  };
}

function cargoHarness(C, getHubs) {
  const fills = [];
  const counters = {};
  const made = createHaulerCargo({ settings: C, getHubs,
    scene: { fillCargo: (systemId, entityId, spec) => {
      fills.push([entityId, spec.typeId, spec.maxM3]);
      return { ok: true, addedUnits: 10, addedIsk: 1000 };
    } },
    bump: (name, n = 1) => {
      counters[name] = (counters[name] || 0) + n;
    },
    logLimited: () => {} });
  assert.ok(made.ok, JSON.stringify(made));
  return { cargo: made, fills, counters };
}

function gankHarness(settings, hubs, secOf) {
  const calls = [];
  const made = createGank({ settings, worldSeed: SEED, hourCurvePermille: FLAT,
    describeSystem: (id) => ({ secClass: secOf ? secOf(id) : "highsec" }),
    empireFactionOf: () => ({ ok: true, factionId: 500001 }),
    getWrecks: () => ({ placeGankField: (p) => {
      calls.push(p.systemId);
      return { ok: true, duplicate: false, fieldId: `wf:hg:${p.systemId}:${p.bucket}` };
    } }),
    onRumour: () => true, nowMs: () => 0, ...(hubs !== undefined ? { getHubs: () => hubs } : {}) });
  assert.ok(made.ok, JSON.stringify(made));
  return { gank: made.gank, calls };
}

function bootWrecks(env, shared) {
  const config = { ...H.CONFIG, modules: { ...H.CONFIG.modules, world: { enabled: true } },
    wrecks: { enabled: true, fieldTtlMs: 604800000, decayFloor: 0.25, maxFieldsPerSystem: 3, maxFieldsGlobal: 2000,
      minShipsLost: 1, maxCompositionEntries: 64, salvageYieldFactor: 1, lootYieldFactor: 1 },
    observer: { galaxyEnabled: false, galaxyWrecksEnabled: false, galaxyWrecksMaxSystems: 1000,
      galaxyWrecksMaxLines: 6, galaxyWrecksRefreshMs: 60000, galaxyWrecksTierMediumUnits: 50,
      galaxyWrecksTierLargeUnits: 400 } };
  const r = startWrecks({ config, persistence: { ok: true, store: env.store, journal: env.journal },
    clock: shared.clock, scheduler: env.scheduler, views: createViewRegistry(), nowMs: () => 0 });
  assert.ok(r.ok, JSON.stringify(r));
  return r.wrecks;
}

module.exports = ({ test, skip }) => {
  test("THR12 route cargo (pure): min:N -> type N, ore band -> first ore of the band in the profile goods, hull and "
    + "missing band -> profile good; route chance and fill bonus scaled by flow; strongest good over the routes; "
    + "the cargo hook fills the route good and counts it", () => {
    const goods = HAULER_CARGO.find((r) => r.profileId === ORE_PROFILE).goods;
    assert.deepStrictEqual([routeTypeOf("min:37", goods), routeTypeOf("ore:highsec", goods),
      routeTypeOf("ore:lowsec", goods), routeTypeOf("hull:freighter", goods), routeTypeOf("ore:moon", goods),
      routeTypeOf("ammo", goods), routeTypeOf(null, goods)], [37, 1230, null, null, null, null, null]);

    const off = traffic();
    const always = traffic({ routeCargoEnabled: true, routeCargoPermille: 1000, routeFillBonusPermille: 200 });
    const never = traffic({ routeCargoEnabled: true, routeCargoPermille: 0, routeFillBonusPermille: 200 });
    const max = HAULER_CARGO_STAGES.INBOUND.maxPermille;
    for (let id = 1; id <= 40; id += 1) {
      const s = ship(9000 + id, ORE_PROFILE);
      const base = planCargo(s, TABLE, off);
      assert.ok(base.ok, JSON.stringify(base));
      const full = planCargo(s, TABLE, always, { commodity: "min:37", flowIsk: REF * 3 });
      assert.deepStrictEqual([full.typeId, full.routed, full.fillPermille], [37, true,
        Math.min(max, base.fillPermille + 200)]);
      const half = planCargo(s, TABLE, always, { commodity: "ore:highsec", flowIsk: REF / 2 });
      assert.deepStrictEqual([half.typeId, half.fillPermille], [1230, Math.min(max, base.fillPermille + 100)]);
      for (const commodity of ["hull:freighter", "ore:lowsec"]) {
        const kept = planCargo(s, TABLE, always, { commodity, flowIsk: 0 });
        assert.deepStrictEqual(kept, base, commodity);
      }
      const skipped = planCargo(s, TABLE, never, { commodity: "min:37", flowIsk: 0 });
      assert.deepStrictEqual(skipped, base);
    }
    const mid = traffic({ routeCargoEnabled: true, routeCargoPermille: 600 });
    let routed = 0;
    const N = 400;
    for (let id = 1; id <= N; id += 1) {
      const p = planCargo(ship(20000 + id, TRADE_PROFILE), TABLE, mid, { commodity: "min:34", flowIsk: 1 });
      if (p.routed === true) routed += 1;
    }
    assert.ok(routed > N * 0.5 && routed < N * 0.7, `routed ${routed} of ${N}`);

    assert.strictEqual(strongestRouteGood([]), null);
    assert.deepStrictEqual(strongestRouteGood([route("a", [SYS], 900, [["min:35", 500], ["ore:highsec", 400]]),
      route("b", [SYS], 700, [["min:34", 700]]), route("c", [SYS], 0, [["min:36", 9000]])]),
    { commodity: "min:34", flowIsk: 1600 });
    assert.deepStrictEqual(strongestRouteGood([route("a", [SYS], 10, [["min:35", 5], ["min:34", 5]])]),
      { commodity: "min:34", flowIsk: 10 });

    const hubs = fakeHubs([route("tr:1:2", [SYS, 1], REF, [["min:38", REF]])]);
    const h = cargoHarness(always, () => hubs);
    h.cargo.onSpawned(ship(9001, ORE_PROFILE), T0);
    assert.deepStrictEqual([h.fills.length, h.fills[0][1], h.counters.routeCargo, h.counters.cargoFilled],
      [1, 38, 1, 1]);
    assert.strictEqual(hubs.calls.routesAt, 1);
  });

  test("THR13 without hubs or routes (off, loading, unavailable, throwing) the cargo is the same as with the flag off "
    + "and routeCargoSkipped counts; flag off never reads hubs", () => {
    const off = traffic();
    const on = traffic({ routeCargoEnabled: true, routeCargoPermille: 1000 });
    assert.strictEqual(off.routeCargoEnabled, false);
    for (let id = 1; id <= 20; id += 1) {
      const s = ship(30000 + id, ORE_PROFILE);
      assert.deepStrictEqual(planCargo(s, TABLE, off, { commodity: "min:37", flowIsk: REF }), planCargo(s, TABLE, off));
      assert.deepStrictEqual(planCargo(s, TABLE, on, null), planCargo(s, TABLE, off));
    }
    const baseline = cargoHarness(off, () => {
      throw new Error("flag off must not read hubs");
    });
    for (let id = 1; id <= 5; id += 1) baseline.cargo.onSpawned(ship(40000 + id, ORE_PROFILE), T0);
    assert.strictEqual(baseline.counters.routeCargoSkipped, undefined);
    const notReady = { routesAt: () => ({ ok: false, reason: "ROUTES_NOT_READY" }) };
    const sources = [() => null, () => createUnavailableHubs("HUBS_DISABLED"), () => notReady, () => {
      throw new Error("boom");
    }, null];
    for (const getHubs of sources) {
      const h = cargoHarness(on, getHubs);
      for (let id = 1; id <= 5; id += 1) h.cargo.onSpawned(ship(40000 + id, ORE_PROFILE), T0);
      assert.deepStrictEqual(h.fills, baseline.fills);
      assert.deepStrictEqual([h.counters.routeCargoSkipped, h.counters.routeCargo], [5, undefined]);
    }
    const empty = cargoHarness(on, () => fakeHubs([]));
    for (let id = 1; id <= 5; id += 1) empty.cargo.onSpawned(ship(40000 + id, ORE_PROFILE), T0);
    assert.deepStrictEqual([empty.fills, empty.counters.routeCargoSkipped], [baseline.fills, undefined]);
  });

  const driver = H.loadDriver();
  const valueCase = "THR14 gank chance bonus: bonus 0 = the roll of today, a bonus only adds hits and keeps at, "
    + "victim kind and gankers, capped at 1000; v2 victim value x (1000 + bonus x flow share) / 1000, journal "
    + "payload unchanged, routeBonusApplied counted";
  test(`${valueCase} (pure)`, () => {
    const S = gank({ chancePermille: 300 });
    let base = 0;
    let boosted = 0;
    for (let b = 1000; b < 1400; b += 1) {
      const p0 = planGank(SYS, b, SEED, FLAT, S);
      assert.deepStrictEqual(planGank(SYS, b, SEED, FLAT, S, null, 0), p0);
      const p1 = planGank(SYS, b, SEED, FLAT, S, null, 1000);
      if (p0.roll === ROLL.GANK) {
        base += 1;
        assert.deepStrictEqual(p1, p0);
      }
      if (p1.roll === ROLL.GANK) {
        boosted += 1;
        assert.strictEqual(p1.at, p0.at);
      }
      const capped = planGank(SYS, b, SEED, FLAT, gank({ chancePermille: 900 }), null, 5000);
      assert.strictEqual(capped.roll, ROLL.GANK);
    }
    assert.ok(base > 80 && base < 160, `base ${base}`);
    assert.ok(boosted > 200 && boosted < 280 && boosted > base, `boosted ${boosted}`);
  });
  if (!driver.ok) {
    skip(`${valueCase} (store)`, `better-sqlite3 unavailable (${driver.detail})`);
  } else {
    test(`${valueCase} (store)`, () => H.withStore(driver, async (reopen) => {
      const shared = H.sharedOf();
      const env = H.boot(reopen(), shared);
      const real = bootWrecks(env, shared);
      const payloads = [];
      const wrecks = { placeGankFieldWith: (spec, effect) => {
        payloads.push(spec.payload);
        return real.placeGankFieldWith(spec, effect);
      } };
      const pop = { getStatus: () => ({ state: "running" }),
        gankCandidatesIn: () => [{ pilotId: 9001, seq: 1, identityKey: 0, shipTypeId: 20185, hullClass: "FREIGHTER",
          escorts: 0, standing: 0 }],
        killVirtual: () => ({ ok: true, applied: true, state: "POD" }) };
      const facts = (ids) => ({ ok: true, facts: new Map(ids.map((id) => [id, { basePrice: 1000, volume: 1 }])) });
      const hubs = fakeHubs([route("tr:1:2", [SYS, 1], REF, [["min:34", REF]])]);
      const service = (S) => createGank({ settings: S, worldSeed: SEED, hourCurvePermille: FLAT,
        describeSystem: () => ({ secClass: "highsec" }), empireFactionOf: () => ({ ok: true, factionId: 500001 }),
        getWrecks: () => wrecks, onRumour: () => true, nowMs: () => 0, getPopulation: () => pop,
        getStore: () => env.store, systemSecMilliOf: () => 500, concordResponseDelayMs: () => ({ ok: true, ms: 19000 }),
        readItemTypeFacts: facts, getHubs: () => hubs });
      const offS = gank({ v2Enabled: true, gankerDps: 10000 });
      const onS = gank({ v2Enabled: true, gankerDps: 10000, routeBonusEnabled: true, routeValueBonusPermille: 300 });
      const B = offS.bucketMs;
      const b1 = Math.floor(shared.clock.now() / B) + 1;
      const p1 = planGank(SYS, b1, SEED, FLAT, offS);
      const offMade = service(offS);
      assert.ok(offMade.ok, JSON.stringify(offMade));
      offMade.gank.runPass(p1.at);
      assert.strictEqual(hubs.calls.systemFlowIsk, 0, "flag off never reads hubs");
      const b2 = b1 + 1;
      const p2 = planGank(SYS, b2, SEED, FLAT, onS);
      const onMade = service(onS);
      onMade.gank.runPass(p2.at);
      const rows = env.tx((db) => db.prepare("SELECT bucket, value_isk FROM hs_gank_events ORDER BY bucket").all());
      assert.deepStrictEqual(rows.map((r) => Number(r.bucket)), [b1, b2]);
      const v1 = Number(rows[0].value_isk);
      assert.ok(v1 > 0, String(v1));
      assert.strictEqual(Number(rows[1].value_isk), Math.floor((v1 * 1300) / 1000));
      assert.deepStrictEqual(payloads, [{ systemId: SYS, bucket: b1, at: p1.at, v: 2 },
        { systemId: SYS, bucket: b2, at: p2.at, v: 2 }]);
      assert.deepStrictEqual([offMade.gank.getStatus().counters.routeBonusApplied,
        onMade.gank.getStatus().counters.routeBonusApplied], [0, 1]);
    }));
  }

  test("THR15 routeSystemsMax: top N high security route systems by flow join the gank systems on each pass, no "
    + "duplicates, flag off or hubs missing -> the configured systems only", () => {
    const routes = [route("a", [100, 200, 300, 400, 500], 10, [["min:34", 10]]),
      route("b", [300, 400, 300], 5, [["min:34", 5]]), route("c", [600], 0, [])];
    const secOf = (id) => (id === 500 ? "lowsec" : "highsec");
    const over = { systemIds: "100", bucketMs: 1000000, fieldTtlMs: 10000000, maxPerPass: 16 };
    const B = over.bucketMs;
    const now = (bucket) => (bucket + 1) * B - 1;
    const onSettings = { ...gank({ ...over, routeBonusEnabled: true, routeSystemsMax: 2 }), routeFlowRefIsk: 1 };
    const on = gankHarness(onSettings, fakeHubs(routes), secOf);
    on.gank.runPass(now(50));
    assert.deepStrictEqual(on.calls, [100, 300, 400]);
    assert.strictEqual(on.gank.getStatus().counters.routeBonusApplied, 3);
    const wide = gankHarness(gank({ ...over, routeBonusEnabled: true, routeSystemsMax: 16 }), fakeHubs(routes), secOf);
    wide.gank.runPass(now(50));
    assert.deepStrictEqual(wide.calls, [100, 300, 400, 200]);
    const hubs = fakeHubs(routes);
    const cached = gankHarness(gank({ ...over, routeBonusEnabled: true, routeSystemsMax: 2 }), hubs, secOf);
    cached.gank.runPass(now(51));
    cached.gank.runPass(now(52));
    assert.deepStrictEqual(cached.calls, [100, 300, 400, 100, 300, 400]);
    assert.strictEqual(hubs.calls.listRoutes, 2);
    const offFlag = gankHarness(gank({ ...over, routeSystemsMax: 2 }), fakeHubs(routes), secOf);
    offFlag.gank.runPass(now(50));
    assert.deepStrictEqual(offFlag.calls, [100]);
    for (const hubsOff of [null, createUnavailableHubs("HUBS_DISABLED")]) {
      const missing = gankHarness(gank({ ...over, routeBonusEnabled: true, routeSystemsMax: 2 }), hubsOff, secOf);
      missing.gank.runPass(now(50));
      assert.deepStrictEqual(missing.calls, [100]);
      assert.strictEqual(missing.gank.getStatus().counters.routeBonusApplied, 0);
    }
  });

  test("THR16 config: route keys default off with default values, bad values refused, W409 without hubs routes, env "
    + "and compose rows", () => {
    const d = defaults().highsecLife;
    assert.deepStrictEqual([d.traffic.routeCargoEnabled, d.traffic.routeCargoPermille, d.traffic.routeFillBonusPermille,
      d.gank.routeBonusEnabled, d.gank.routeGankBonusPermille, d.gank.routeValueBonusPermille, d.gank.routeSystemsMax,
      d.routeFlowRefIsk], [false, 600, 200, false, 500, 300, 0, 2000000000]);
    const t = traffic({ routeCargoEnabled: true });
    assert.deepStrictEqual([t.routeCargoPermille, t.routeFillBonusPermille, t.routeFlowRefIsk], [600, 200, REF]);
    const g = gank({ routeBonusEnabled: true });
    assert.deepStrictEqual([g.routeGankBonusPermille, g.routeValueBonusPermille, g.routeSystemsMax, g.routeFlowRefIsk],
      [500, 300, 0, REF]);
    const base = defaults().highsecLife;
    assert.deepStrictEqual(gankSettingsOf({ highsecLife: { ...base, gank: { ...base.gank, routeBonusEnabled: true,
      routeSystemsMax: 17 } } }), { ok: false, reason: "INVALID_SETTINGS", detail: "gank.routeSystemsMax" });
    assert.deepStrictEqual(trafficSettingsOf({ highsecLife: { ...base, routeFlowRefIsk: 0, traffic: { ...base.traffic,
      routeCargoEnabled: true } } }), { ok: false, reason: "INVALID_SETTINGS", detail: "highsecLife.routeFlowRefIsk" });
    assert.strictEqual(trafficSettingsOf({ highsecLife: { ...base, traffic: { ...base.traffic,
      routeCargoEnabled: "yes" } } }).detail, "traffic.routeCargoEnabled");

    const codes = (r) => r.warnings.filter((w) => w.includes("(W409)"));
    const resolve = (env) => resolveConfig({ modDir: MOD_DIR, env: { ...ENV0, ...env } });
    assert.deepStrictEqual(codes(resolve({})), []);
    const lonely = codes(resolve({ EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_ROUTE_CARGO_ENABLED: "1",
      EVEJS_LNE_HIGHSEC_LIFE_GANK_ROUTE_BONUS_ENABLED: "1", EVEJS_LNE_HUBS_ENABLED: "1" }));
    assert.strictEqual(lonely.length, 1);
    assert.ok(lonely[0].startsWith("highsecLife.traffic.routeCargoEnabled, highsecLife.gank.routeBonusEnabled"),
      lonely[0]);
    assert.deepStrictEqual(codes(resolve({ EVEJS_LNE_HIGHSEC_LIFE_GANK_ROUTE_BONUS_ENABLED: "1",
      EVEJS_LNE_HUBS_ENABLED: "1", EVEJS_LNE_HUBS_ROUTES_ENABLED: "1" })), []);

    const envText = fs.readFileSync(path.join(MOD_DIR, ".env.example"), "utf8");
    const compose = fs.readFileSync(path.join(REPO_DIR, "compose.yaml"), "utf8");
    const keys = ["highsecLife.traffic.routeCargoEnabled", "highsecLife.traffic.routeCargoPermille",
      "highsecLife.traffic.routeFillBonusPermille", "highsecLife.routeFlowRefIsk", "highsecLife.gank.routeBonusEnabled",
      "highsecLife.gank.routeGankBonusPermille", "highsecLife.gank.routeValueBonusPermille",
      "highsecLife.gank.routeSystemsMax"];
    for (const key of keys) {
      const row = SCHEMA.find((r) => r.key === key);
      assert.ok(row, key);
      assert.ok(envText.includes(`# ${row.env}=`), row.env);
      assert.ok(compose.includes(`${row.env}: \${${row.env}:-`), row.env);
    }
    for (const flag of ["EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_ROUTE_CARGO_ENABLED",
      "EVEJS_LNE_HIGHSEC_LIFE_GANK_ROUTE_BONUS_ENABLED"]) {
      assert.ok(compose.includes(`${flag}: \${${flag}:-0}`), flag);
    }
  });
};
