"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { trafficSettingsOf, miningFleetSettingsOf } = require("../../lib/highsecLife/schema");
const { createTraffic } = require("../../lib/highsecLife/traffic/service");
const CIV = require("../../lib/adapter/data/civilianLiveProfiles");
const { createRng } = require("../../lib/util/rng");
const esc = require("./trafficFleetEscort.test").harness;

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = Date.UTC(2026, 10, 29, 10, 0, 0);
const SYS = 30000144;
const BELT_1 = 40001;
const BELT_X = 3e8;
const SITE = 7;
const SITE_X = 2e8;
const STATION = 60001;
const ORCA = 9001;
const B1 = 9002;
const B2 = 9003;
const P1 = 7001;
const CORP = 777;

const BASE = resolveConfig({ modDir: MOD_DIR, env: {} }).config.highsecLife.traffic;
const ALL_CIV = CIV.civilianDataOf({ fleetHulls: true, escortHulls: true });
const HULLS = ALL_CIV.CIVILIAN_HULLS.map((h) => ({ key: h.key, profileId: CIV.civilianProfileId(h.key),
  shipTypeId: h.shipTypeId, roles: h.roles, weight: h.weight }));
const ANOMALY_KEYS = Object.keys(BASE.miningFleet).filter((k) => k.startsWith("anomaly"));

function T(over) {
  const r = trafficSettingsOf({ highsecLife: { traffic: { ...BASE, ...(over || {}) }, civilianHullsEnabled: true } });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

function F(over, dropAnomalyKeys) {
  const raw = { ...BASE.miningFleet, enabled: true, bargesMin: 2, bargesMax: 2, ...(over || {}) };
  if (dropAnomalyKeys) for (const k of ANOMALY_KEYS) delete raw[k];
  const r = miningFleetSettingsOf({ highsecLife: { traffic: { miningFleet: raw } } }, ALL_CIV.CIVILIAN_HULLS);
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

const ON = (over) => F({ anomalyPermille: 1000, ...(over || {}) });

const node = (itemId, x) => ({ itemId, position: { x, y: 0, z: 0 }, radius: 5000 });
const NODES = Object.freeze({ gates: [node(50001, 0), node(50002, 1e9)], stations: [node(STATION, 5e8)],
  belts: [node(BELT_1, BELT_X), node(40002, 7e8), node(40003, 8e8)] });
const BELT_IDS = NODES.belts.map((b) => b.itemId);
const near = (p, x, meters) => Math.hypot(p.x - x, p.y, p.z) <= meters;
const SITE_ROCKS = [71, 72, 73];
const SITE_INFO = Object.freeze({ instanceId: SITE, family: "ore", position: { x: SITE_X, y: 0, z: 0 }, rockCount: 3 });

function harness(o) {
  const opts = o || {};
  const clock = { t: T0, now() { return clock.t; } };
  const presence = { observedSystems: () => [SYS], getSystemPresence: () => ({ space: 1 }) };
  const alive = new Map();
  const calls = [];
  const engaged = new Map();
  const h = { threat: null, players: opts.players || [{ characterId: 1, entityId: 1e9,
    position: { x: BELT_X, y: 0, z: 0 }, inWarp: false }] };
  let next = 9000;
  const note = (name, args) => calls.push([name, JSON.stringify(args)]);
  const escortsOf = (ids) => ids.map((id) => ({ entityId: id, alive: alive.has(id), ours: engaged.has(id),
    orderTargetId: engaged.get(id) || 0, lastAggressorId: 0, aggressedAt: 0 }));
  const beltX = (id) => NODES.belts.find((b) => b.itemId === id).position.x;
  const scene = {
    readNodes: (...a) => {
      note("readNodes", a);
      return { ok: true, ...NODES };
    },
    readPlayers: (...a) => {
      note("readPlayers", a);
      return { ok: true, ships: h.players.map((p) => ({ ...p })) };
    },
    spawnCivilian: (systemId, spec) => {
      note("spawnCivilian", [systemId, spec]);
      next += 1;
      alive.set(next, { x: 0, y: 0, z: 0 });
      return { ok: true, entityId: next };
    },
    warpTo: (systemId, entityId, point) => {
      note("warpTo", [systemId, entityId, point]);
      alive.set(entityId, point);
      return { ok: true, warped: true };
    },
    readShips: (_id, ids) => ({ ok: true, sceneLoaded: true,
      live: ids.filter((e) => alive.has(e)).map((e) => ({ entityId: e, position: alive.get(e), inWarp: false })),
      gone: ids.filter((e) => !alive.has(e)) }),
    despawn: (systemId, ids) => {
      note("despawn", [systemId, ids]);
      for (const e of ids) alive.delete(e);
      return { ok: true, removed: ids.length, missing: 0 };
    },
    listTrafficIds: () => ({ ok: true, ids: [] }),
    dockPointOf: () => ({ ok: false, reason: "NO_STATION" }),
    presentMiningBeams: (systemId, req) => {
      note("presentMiningBeams", [systemId, req]);
      const started = req.start.map((s) => ({ entityId: s.entityId, rockId: s.rockId || 700 }));
      return { ok: true, started, stopped: req.stop.length, noRock: [], skipped: [], busy: [], approaching: [],
        released: (req.release || []).slice(), fxSent: req.stop.length + started.length, ordersSent: 0, budgetCut: 0,
        refused: 0, ...(req.start.some((s) => s.rockId) ? { preferredMissed: [] } : {}) };
    },
    readBeltRocks: (systemId, beltId, ro) => {
      note("readBeltRocks", [systemId, beltId, ro]);
      const x = beltX(beltId);
      return { ok: true, rocks: [{ itemId: beltId * 10 + 1, position: { x: x + 1000, y: 0, z: 0 }, radius: 500 },
        { itemId: beltId * 10 + 2, position: { x: x - 1000, y: 0, z: 0 }, radius: 500 }] };
    },
    presentPatrolOrbit: (...a) => {
      note("presentPatrolOrbit", a);
      return { ok: true, orbiting: true };
    },
    releasePatrolMotion: (...a) => {
      note("releasePatrolMotion", a);
      return { ok: true, released: true };
    },
    readFleetThreats: (systemId, o2) => {
      note("readFleetThreats", [systemId, o2]);
      const base = { ok: true, hits: [], locks: [], rats: [], escorts: escortsOf(o2.escortIds),
        skipped: { concord: 0, own: 0 } };
      return h.threat ? { ...base, ...h.threat(o2, base) } : base;
    },
    orderEscortAttack: (systemId, orders, o2) => {
      note("orderEscortAttack", [systemId, orders, o2]);
      for (const ord of orders) engaged.set(ord.escortId, ord.targetId);
      return { ok: true, issued: orders.map((ord) => ({ ...ord, cls: "player", borrow: null })), refused: [] };
    },
    releaseEscort: (systemId, releases) => {
      note("releaseEscort", [systemId, releases]);
      for (const r of releases) engaged.delete(r.escortId);
      return { ok: true, released: releases.map((r) => r.escortId), untouched: [], failed: [] };
    },
    readMiningSites: (systemId, so) => {
      note("readMiningSites", [systemId, so]);
      return opts.sites ? opts.sites(so) : { ok: true, sites: [{ ...SITE_INFO, position: { ...SITE_INFO.position } }],
        read: 3, skipped: { owned: 1, mission: 1, bare: 0 } };
    },
    readSiteRocks: (systemId, siteId, ro) => {
      note("readSiteRocks", [systemId, siteId, ro]);
      return { ok: true, rocks: siteId !== SITE || h.siteGone ? [] : SITE_ROCKS.map((itemId, i) => ({ itemId,
        position: { x: SITE_X + (i - 1) * 1000, y: 0, z: 0 }, radius: 500 })) };
    },
  };
  const settings = opts.settings || T({ maxShipsPerSystem: 8 });
  const made = createTraffic({ settings, scene, clock, rng: opts.rng || (() => 0), getPresence: () => presence,
    describeSystem: () => ({ secClass: "highsec" }), wantedOf: () => (opts.wanted === undefined ? 0 : opts.wanted),
    profiles: [{ profileId: "vendor", weight: 1 }], getGovernor: () => ({ admits: () => true }), nowMs: () => 0,
    miningFleet: { settings: opts.fleet || ON(), hulls: HULLS } });
  assert.ok(made.ok, JSON.stringify(made));
  const step = (ms) => {
    clock.t += ms;
    made.traffic.tick();
  };
  const since = (mark, name) => calls.slice(mark).filter(([n]) => n === name).map(([, a]) => JSON.parse(a));
  Object.assign(h, { traffic: made.traffic, clock, step, calls, alive, settings, since,
    mf: () => made.traffic.status().miningFleets });
  return h;
}

function toBelt(h) {
  h.step(0);
  h.step(0);
  h.step(h.settings.departDelayMs);
  h.step(1);
}

function withFleets(fn) {
  const seen = [];
  const orig = Map.prototype.set;
  Map.prototype.set = function set(k, v) {
    if (v && typeof v === "object" && Array.isArray(v.bargeIds) && !seen.includes(v)) seen.push(v);
    return orig.call(this, k, v);
  };
  try {
    return fn(() => seen.slice());
  } finally {
    Map.prototype.set = orig;
  }
}

function counted(seed) {
  const base = createRng(seed).nextFloat;
  const rng = () => {
    rng.n += 1;
    return base();
  };
  rng.n = 0;
  return rng;
}

module.exports = ({ test }) => {
  test("FS1 anomalyPermille 0 = no anomaly keys bit for bit (calls, rng draws, no site read); 1000 lands the fleet on "
    + "the public anomaly, reads its rocks instead of the belt rocks and beams without a belt id; a player near the "
    + "anomaly or a taken anomaly sends the fleet to a belt", () => {
    const run = (fleet) => {
      const rng = counted(7);
      const h = harness({ settings: T({ minerEnabled: true, minerPermille: 500, miningBeamsEnabled: true,
        maxShipsPerSystem: 8 }), fleet, wanted: 3, rng });
      for (let i = 0; i < 12; i += 1) h.step(i === 0 ? 0 : 9000);
      return { h, draws: rng.n };
    };
    const zero = run(F({ anomalyPermille: 0 }));
    const bare = run(F({}, true));
    assert.strictEqual(F({ anomalyPermille: 0 }).anomaly, null);
    assert.ok(zero.h.mf().counters.spawned >= 1);
    assert.strictEqual(JSON.stringify(zero.h.calls), JSON.stringify(bare.h.calls));
    assert.strictEqual(zero.draws, bare.draws);
    assert.strictEqual(zero.h.since(0, "readMiningSites").length, 0);
    assert.strictEqual(zero.h.mf().counters.anomalyRolls, 0);

    withFleets((fleets) => {
      const h = harness();
      toBelt(h);
      const [fleet] = fleets();
      assert.deepStrictEqual([fleet.beltId, fleet.site], [SITE, { instanceId: SITE, family: "ore" }]);
      const warps = h.since(0, "warpTo");
      assert.deepStrictEqual(warps.map((a) => a[1]), [ORCA, B1, B2]);
      assert.ok(warps.every((a) => near(a[2], SITE_X, 20000)), JSON.stringify(warps));
      assert.deepStrictEqual(h.since(0, "readMiningSites"), [[SYS, { families: ["ore", "moon_r4", "moon_r8",
        "moon_r16", "moon_r32", "moon_r64"], maxSites: 8, minRocks: 3 }]]);
      h.players = [{ characterId: 1, entityId: 1e9, position: { x: SITE_X + 5000, y: 0, z: 0 }, inWarp: false }];
      h.step(1);
      assert.strictEqual(h.mf().fleets, 1, "a player arriving later does not move the fleet");
      assert.strictEqual(h.since(0, "readBeltRocks").length, 0);
      const siteReads = h.since(0, "readSiteRocks");
      assert.ok(siteReads.length >= 1 && siteReads.every((a) => a[1] === SITE
        && a[2].maxRocks === BASE.miningFleet.maxRocksRead), JSON.stringify(siteReads));
      const starts = h.since(0, "presentMiningBeams").flatMap((a) => a[1].start);
      assert.ok(starts.length >= 2 && starts.every((s) => s.beltId === null && SITE_ROCKS.includes(s.rockId)),
        JSON.stringify(starts));
      const c = h.mf().counters;
      assert.deepStrictEqual([c.anomalyRolls, c.anomalyFleets, c.anomalyOwned, c.anomalyMission, c.anomalyNone],
        [1, 1, 1, 1, 0]);
      h.siteGone = true;
      h.step(F({}).rockSwapMaxMs + 1);
      assert.ok(h.mf().counters.anomalyEmpty >= 1);
    });

    withFleets((fleets) => {
      const h = harness({ players: [{ characterId: 1, entityId: 1e9, position: { x: SITE_X + 10000, y: 0, z: 0 },
        inWarp: false }] });
      toBelt(h);
      const [fleet] = fleets();
      assert.ok(BELT_IDS.includes(fleet.beltId) && !("site" in fleet), JSON.stringify(fleet.beltId));
      const c = h.mf().counters;
      assert.deepStrictEqual([c.anomalyPlayerNear, c.anomalyNone, c.anomalyFleets], [1, 1, 0]);
      const warped = harness({ fleet: ON(), players: [{ characterId: 1, entityId: 1e9,
        position: { x: SITE_X + 10000, y: 0, z: 0 }, inWarp: true }] });
      toBelt(warped);
      assert.strictEqual(warped.mf().counters.anomalyFleets, 1, "a player in warp does not block");
      const shared = harness({ fleet: ON({ anomalyPlayerClearMeters: 0 }), players: [{ characterId: 1,
        entityId: 1e9, position: { x: SITE_X, y: 0, z: 0 }, inWarp: false }] });
      toBelt(shared);
      assert.strictEqual(shared.mf().counters.anomalyFleets, 1, "0 does not check");
    });

    withFleets((fleets) => {
      const h = harness({ fleet: ON({ maxPerSystem: 2, maxGlobal: 2 }) });
      toBelt(h);
      h.step(F({}).checkIntervalMs);
      const all = fleets();
      assert.strictEqual(all.length, 2);
      assert.deepStrictEqual([all[0].beltId, BELT_IDS.includes(all[1].beltId), "site" in all[1]], [SITE, true, false]);
      const c = h.mf().counters;
      assert.deepStrictEqual([c.anomalyTaken, c.anomalyFleets, c.anomalyNone], [1, 1, 1]);
    });

    const refused = harness({ sites: () => ({ ok: false, reason: "SEAM_UNAVAILABLE" }) });
    toBelt(refused);
    assert.deepStrictEqual([refused.mf().counters.anomalyNone, refused.mf().counters.failed,
      refused.mf().counters.spawned], [1, 1, 1]);
  });

  test("FS2 sortie from an anomaly: the belt hop and the retreat regroup land on belts with fleetSortie unchanged, "
    + "the rocks come from the belt afterwards; the grudge is read while the escorts chase a player and no barge "
    + "mines, a quiet grudge list equals the flag off", () => {
    withFleets((fleets) => {
      const h = harness({ fleet: ON({ beltHopEnabled: true, maxBeltsPerSortie: 2, stayMinMs: 600000,
        stayMaxMs: 600000, beltStayMinMs: 300000, beltStayMaxMs: 300000 }) });
      toBelt(h);
      const [fleet] = fleets();
      assert.strictEqual(fleet.beltId, SITE);
      const mark = h.calls.length;
      h.step(300000);
      const hop = h.since(mark, "warpTo");
      assert.deepStrictEqual(hop.map((a) => a[1]), [ORCA, B1, B2]);
      assert.ok(hop.every((a) => near(a[2], BELT_X, 20000)), JSON.stringify(hop));
      assert.deepStrictEqual([fleet.beltId, fleet.site.instanceId, fleet.visited], [BELT_1, SITE, [SITE, BELT_1]]);
      const arrive = h.calls.length;
      h.step(1);
      assert.deepStrictEqual(h.since(arrive, "readBeltRocks").map((a) => a[1]), [BELT_1]);
      assert.strictEqual(h.since(arrive, "readSiteRocks").length, 0);
      const starts = h.since(arrive, "presentMiningBeams").flatMap((a) => a[1].start);
      assert.ok(starts.length > 0 && starts.every((s) => s.beltId === BELT_1), JSON.stringify(starts));
    });

    withFleets((fleets) => {
      const h = harness({ fleet: ON({ escortEnabled: true, escortMin: 2, escortMax: 2, beltHopEnabled: true,
        regroupEnabled: true, maxBeltsPerSortie: 3, stayMinMs: 900000, stayMaxMs: 900000, beltStayMinMs: 300000,
        beltStayMaxMs: 300000 }) });
      toBelt(h);
      const [fleet] = fleets();
      assert.strictEqual(fleet.beltId, SITE);
      h.threat = () => ({ hits: [{ victimId: B1, aggressorId: P1, aggressedAt: 111, cls: "player", ratKind: null,
        characterId: 501 }] });
      h.step(1);
      h.threat = null;
      assert.strictEqual(h.mf().hop.counters.retreats, 1);
      const fight = h.calls.length;
      for (let i = 0; i < 40 && h.mf().hop.counters.regrouped === 0; i += 1) h.step(10000);
      assert.strictEqual(h.mf().hop.counters.regrouped, 1, JSON.stringify(h.mf().hop.counters));
      const hopWarps = h.since(fight, "warpTo").filter((a) => near(a[2], BELT_X, 20000));
      assert.strictEqual(hopWarps.length, 5, "the whole fleet regroups on the belt");
      assert.ok(BELT_IDS.includes(fleet.beltId), String(fleet.beltId));
    });

    const grudgeRun = (grudgeEnabled, grudgesOf) => withFleets((fleets) => {
      const h = esc.harness({ fleet: esc.ESC({ grudgeEnabled }), feeds: grudgeEnabled ? { grudgesOf } : {} });
      esc.toBelt(h);
      for (const f of fleets()) f.org = { orgId: 5, corporationId: CORP, origin: "free" };
      const mark = h.calls.length;
      h.step(1);
      const left = h.mf().counters.grudgeChecks;
      for (let i = 0; i < 8; i += 1) h.step(10000);
      return { h, fleet: fleets()[0], left, mark };
    });
    const on = grudgeRun(true, () => [{ ownerId: CORP, heat: 80, tier: "HOSTILE" }]);
    assert.ok(on.h.mf().escort.counters.ordered >= 2);
    assert.deepStrictEqual(on.h.since(on.mark, "warpTo").map((a) => a[1]).filter((id) => id !== esc.E1
      && id !== esc.E2).sort(), [esc.ORCA, esc.B1, esc.B2], "the barges and the Orca left the belt");
    assert.ok([...on.fleet.defense.engage.values()].some((e) => e.cls === "player"), "the escorts still chase");
    assert.strictEqual(on.h.mf().escort.counters.holdExpired, 0, JSON.stringify(on.h.mf().escort.counters));
    assert.ok(on.h.mf().counters.grudgeChecks > on.left, "grudges read with no barge mining");
    const quiet = grudgeRun(true, () => []);
    const off = grudgeRun(false, null);
    assert.strictEqual(JSON.stringify(quiet.h.calls), JSON.stringify(off.h.calls));
  });

  test("FS3 config: anomaly defaults, a bad family list is ignored with a warning, permille 0 = no anomaly settings, "
    + "invalid settings name the key, W306 without the fleet", () => {
    const K = "EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_";
    const env0 = { EVEJS_DATA_ROOT: MOD_DIR };
    const def = resolveConfig({ modDir: MOD_DIR, env: env0 });
    const mf = def.config.highsecLife.traffic.miningFleet;
    assert.deepStrictEqual(ANOMALY_KEYS.map((k) => [k, mf[k]]), [["anomalyPermille", 0],
      ["anomalyFamilies", "ore,moon_r4,moon_r8,moon_r16,moon_r32,moon_r64"], ["anomalyMinRocks", 3],
      ["anomalyMaxSites", 8], ["anomalyPlayerClearMeters", 30000]]);
    assert.ok(!def.warnings.some((w) => /anomaly/.test(w)));
    const bad = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [`${K}ANOMALY_FAMILIES`]: "Ore!" } });
    assert.ok(bad.warnings.some((w) => /ANOMALY_FAMILIES.* - ignored/.test(w)), JSON.stringify(bad.warnings));
    assert.strictEqual(bad.config.highsecLife.traffic.miningFleet.anomalyFamilies, mf.anomalyFamilies);
    assert.strictEqual(F({ anomalyPermille: 0 }).anomaly, null);
    assert.deepStrictEqual(F({ anomalyPermille: 500 }).anomaly, { permille: 500, families: ["ore", "moon_r4",
      "moon_r8", "moon_r16", "moon_r32", "moon_r64"], minRocks: 3, maxSites: 8, playerClearMeters: 30000 });
    assert.strictEqual(F({ anomalyPermille: 500, anomalyFamilies: "a,a" }).anomalyInvalid, "anomalyFamilies");
    assert.strictEqual(F({ anomalyPermille: 500, anomalyMinRocks: 0 }).anomalyInvalid, "anomalyMinRocks");
    assert.strictEqual(F({ anomalyPermille: 500, anomalyFamilies: Array.from({ length: 17 }, (_, i) => `f${i}`)
      .join(",") }).anomalyInvalid, "anomalyFamilies");
    const w306 = (extra) => resolveConfig({ modDir: MOD_DIR, env: { ...env0, ...extra } }).warnings
      .filter((w) => /anomalyPermille/.test(w));
    const lone = w306({ [`${K}ANOMALY_PERMILLE`]: "500" });
    assert.ok(lone.length === 1 && /no effect \(W306\)/.test(lone[0]), lone.join(" | "));
    assert.deepStrictEqual(w306({ [`${K}ANOMALY_PERMILLE`]: "500", [`${K}ENABLED`]: "1" }), []);

    const logs = [];
    const { createFleetRunner } = require("../../lib/highsecLife/traffic/fleetRunner");
    const noop = () => undefined;
    const hooks = Object.fromEntries(["call", "bumpTraffic", "metric", "systemOf", "liveIn", "playersOf",
      "spaceOf", "secClassOf", "governorAdmits", "pickName", "jumpInSpec", "arrivalSpec", "gateNodeOf", "noteJumpIn",
      "despawnIds"].map((n) => [n, noop]));
    const scene = Object.fromEntries(["readNodes", "readPlayers", "spawnCivilian", "presentMiningBeams",
      "readBeltRocks"].map((n) => [n, noop]));
    const made = createFleetRunner({ F: ON(), T: T({}), scene, ships: new Map(), rng: () => 0, hulls: HULLS,
      hooks: { ...hooks, log: (line) => logs.push(line), fx: { left: () => 1, spend: noop } } });
    assert.ok(made.ok);
    assert.deepStrictEqual(logs, ["mining fleet anomalies off - MISSING_DEPS:scene.readMiningSites,readSiteRocks"]);
  });
};
