"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const config = require("../../config");

const { resolveConfig } = config;
const { trafficSettingsOf } = require("../../lib/highsecLife/schema");
const { createTraffic } = require("../../lib/highsecLife/traffic/service");
const { stageOf, planCargo, CARGO_ROLES } = require("../../lib/highsecLife/traffic/cargo");
const { createCargoBudget } = require("../../lib/highsecLife/traffic/cargoBudget");
const { HAULER_CARGO_STAGES, HAULER_CARGO } = require("../../lib/highsecLife/data/haulerCargo");
const { TRAFFIC_HAULER_PROFILES } = require("../../lib/adapter/data/trafficProfiles");
const civ = require("../../lib/adapter/data/civilianLiveProfiles");
const { createRng } = require("../../lib/util/rng");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);
const SYS = 30000144;
const TABLE = Object.freeze({ stages: HAULER_CARGO_STAGES, rows: HAULER_CARGO });
const HAULER_PROFILE = "ore_mining_badger_hauler";
const MINER_PROFILE = "ore_mining_bestower_hauler";
const RATTER_PROFILE = "ore_mining_mammoth_hauler";

function settings(over) {
  const base = resolveConfig({ modDir: MOD_DIR, env: {} }).config.highsecLife.traffic;
  const r = trafficSettingsOf({ highsecLife: { civilianHullsEnabled: true, traffic: { ...base, ...(over || {}) } } });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

const node = (itemId, x) => ({ itemId, position: { x, y: 0, z: 0 }, radius: 5000 });

function harness({ over, fillCargo, withFill = true } = {}) {
  const clock = { t: T0, now() { return clock.t; } };
  const seeded = createRng(20261201).nextFloat;
  const rngCalls = { n: 0 };
  const rng = () => {
    rngCalls.n += 1;
    return seeded();
  };
  const spawns = [];
  const fills = [];
  const despawns = [];
  const profileOf = new Map();
  const alive = new Set();
  let next = 7000;
  const scene = {
    readNodes: () => ({ ok: true, gates: [node(50001, 0), node(50002, 1e9)], stations: [node(60001, 5e8)],
      belts: [node(40001, 2e8)] }),
    readPlayers: () => ({ ok: true, ships: [{ characterId: 1 }] }),
    spawnCivilian: (id, spec) => {
      next += 1;
      alive.add(next);
      profileOf.set(next, spec.profileId);
      spawns.push([spec.profileId, spec.gateId || 0, spec.stationId || 0]);
      return { ok: true, entityId: next };
    },
    warpTo: () => ({ ok: true, warped: true }),
    readShips: (id, ids) => ({ ok: true, sceneLoaded: true,
      live: ids.filter((e) => alive.has(e))
        .map((e) => ({ entityId: e, position: { x: 0, y: 0, z: 0 }, inWarp: false })),
      gone: ids.filter((e) => !alive.has(e)) }),
    despawn: (id, ids) => {
      despawns.push([...ids]);
      for (const e of ids) alive.delete(e);
      return { ok: true, removed: ids.length, missing: 0 };
    },
    listTrafficIds: () => ({ ok: true, ids: [...alive].sort((a, b) => a - b) }),
    dockPointOf: () => ({ ok: false, reason: "NO_DOCK" }),
  };
  if (withFill) {
    scene.fillCargo = (systemId, entityId, spec) => {
      fills.push({ systemId, entityId, spec, profileId: profileOf.get(entityId) });
      return fillCargo ? fillCargo(spec) : { ok: true, typeId: spec.typeId, units: 10, addedUnits: 10,
        addedIsk: 1000, scanned: true };
    };
  }
  const lines = [];
  const presence = { observedSystems: () => [SYS], getSystemPresence: () => ({ space: 1 }) };
  const made = createTraffic({ settings: settings({ maxShipsPerSystem: 30, civiliansPerShip: 1, pairCivilians: 1,
    minCivilians: 1, undockEnabled: false, gateIdleEnabled: false, explorerEnabled: false, minerEnabled: false,
    ratterEnabled: false, ...(over || {}) }),
  scene, clock, rng, getPresence: () => presence, describeSystem: () => ({ secClass: "highsec" }),
  wantedOf: () => 30, profilesByRole: { HAULER: [{ profileId: HAULER_PROFILE, weight: 1 }],
    MINER: [{ profileId: MINER_PROFILE, weight: 1 }], RATTER: [{ profileId: RATTER_PROFILE, weight: 1 }] },
  getGovernor: () => ({ admits: () => true }), logger: { log: (line) => lines.push(line) } });
  assert.ok(made.ok, JSON.stringify(made));
  const run = (passes) => {
    for (let i = 0; i < passes; i += 1) {
      made.traffic.tick();
      clock.t += 60000;
    }
  };
  return { traffic: made.traffic, run, spawns, fills, despawns, rngCalls, lines };
}

function findCompose() {
  let dir = MOD_DIR;
  for (let i = 0; i < 4; i += 1) {
    dir = path.dirname(dir);
    const file = path.join(dir, "compose.yaml");
    if (fs.existsSync(file)) return file;
  }
  return null;
}

module.exports = ({ test, skip }) => {
  const composeFile = findCompose();
  if (!composeFile) {
    skip("hauler-cargo-compose-keys", "compose.yaml not found above the mod (Docker image)");
  } else {
    test("hauler-cargo-compose-keys", () => {
      const text = fs.readFileSync(composeFile, "utf8");
      const rows = config.SCHEMA.filter((row) => row.key.startsWith("highsecLife.traffic.cargo"));
      assert.strictEqual(rows.length, 10);
      for (const row of rows) {
        assert.ok(text.includes(`      ${row.env}: \${${row.env}:-}\n`), row.env);
      }
      const defaults = resolveConfig({ modDir: MOD_DIR, env: {} }).config.highsecLife.traffic;
      assert.deepStrictEqual([defaults.cargoEnabled, defaults.cargoMaxIskPerShip, defaults.cargoWindowMs],
        [false, 2000000, 3600000]);
      const big = resolveConfig({ modDir: MOD_DIR,
        env: { EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_CARGO_MAX_ISK_PER_WINDOW: "90000000000" } });
      assert.strictEqual(big.config.highsecLife.traffic.cargoMaxIskPerWindow, 90000000000);
    });
  }

  test("hauler-cargo-table-stages-and-plan", () => {
    for (const r of HAULER_CARGO) {
      assert.ok(r.holdM3 > 0 && r.goods.length > 0, r.profileId);
      for (const g of r.goods) assert.ok(Number.isSafeInteger(g.typeId) && g.typeId > 0 && g.weight > 0, r.profileId);
    }
    for (const s of Object.values(HAULER_CARGO_STAGES)) {
      assert.ok(s.minPermille >= 0 && s.minPermille <= s.maxPermille && s.maxPermille <= 1000, JSON.stringify(s));
    }
    const ids = new Set(HAULER_CARGO.map((r) => r.profileId));
    assert.strictEqual(ids.size, HAULER_CARGO.length);
    for (const p of TRAFFIC_HAULER_PROFILES) assert.ok(ids.has(p.profileId), p.profileId);
    for (const h of civ.CIVILIAN_HULLS.filter((x) => x.roles.includes("HAULER"))) {
      assert.ok(ids.has(civ.civilianProfileId(h.key)), h.key);
    }
    for (const h of civ.PILOT_HULLS) {
      const r = HAULER_CARGO.find((x) => x.profileId === civ.civilianProfileId(h.key));
      assert.ok(!r || r.freighter === true, h.key);
    }

    assert.strictEqual(stageOf({ startStationId: 60001, target: { kind: "stargate", itemId: 50001 } }), "OUTBOUND");
    assert.strictEqual(stageOf({ startStationId: null, target: { kind: "station", itemId: 60001 } }), "INBOUND");
    assert.strictEqual(stageOf({ startStationId: null, target: { kind: "stargate", itemId: 50002 } }), "TRANSIT");
    assert.strictEqual(stageOf({ startStationId: null, target: null }), null);

    const C = { cargoMaxM3PerShip: 3000 };
    const ship = { entityId: 9001, spawnedAt: T0, role: "HAULER", profileId: "lne_civ_bestower", startStationId: null,
      target: { kind: "station", itemId: 60001 } };
    const a = planCargo(ship, TABLE, C);
    assert.deepStrictEqual(planCargo({ ...ship }, TABLE, C), a);
    assert.ok(a.ok && a.stage === "INBOUND", JSON.stringify(a));
    const range = HAULER_CARGO_STAGES.INBOUND;
    assert.ok(a.fillPermille >= range.minPermille && a.fillPermille <= range.maxPermille);
    const row = HAULER_CARGO.find((r) => r.profileId === "lne_civ_bestower");
    assert.ok(row.goods.some((g) => g.typeId === a.typeId));
    assert.strictEqual(a.maxM3, Math.min(Math.floor((row.holdM3 * a.fillPermille) / 1000), C.cargoMaxM3PerShip));
    const seen = new Set();
    for (let i = 0; i < 200; i += 1) {
      const p = planCargo({ ...ship, entityId: 10000 + i, target: { kind: "stargate", itemId: 50002 } }, TABLE, C);
      assert.ok(p.ok && p.fillPermille >= HAULER_CARGO_STAGES.TRANSIT.minPermille
        && p.fillPermille <= HAULER_CARGO_STAGES.TRANSIT.maxPermille, JSON.stringify(p));
      seen.add(p.typeId);
    }
    assert.ok(seen.size > 1, "goods vary across ships");
    for (const role of ["MINER", "RATTER", "GATE_IDLE"]) {
      assert.deepStrictEqual(planCargo({ ...ship, role }, TABLE, C), { ok: false, reason: "NOT_HAULER" });
    }
    assert.deepStrictEqual(CARGO_ROLES, ["HAULER", "UNDOCK"]);
    assert.deepStrictEqual(planCargo({ ...ship, profileId: "lne_civ_charon" }, TABLE, C),
      { ok: false, reason: "NO_PROFILE" });
    assert.deepStrictEqual(planCargo({ ...ship, target: null }, TABLE, C), { ok: false, reason: "NO_STAGE" });
    assert.deepStrictEqual(planCargo(ship, TABLE, { cargoMaxM3PerShip: 0 }), { ok: false, reason: "ZERO_M3" });
  });

  test("hauler-cargo-budget-window-limits", () => {
    const H = 3600000;
    const b = createCargoBudget({ windowMs: H, perKeyMax: 100, globalMax: 150 });
    assert.strictEqual(b.remaining(1, 0), 100);
    b.commit(1, 70, 10);
    assert.strictEqual(b.remaining(1, 20), 30, "per key");
    assert.strictEqual(b.remaining(2, 20), 80, "global left");
    b.commit(2, 60, 30);
    assert.strictEqual(b.remaining(2, 40), 20, "partial grant from the global cap");
    assert.strictEqual(b.remaining(3, 40), 20);
    b.commit(3, 20, 50);
    assert.strictEqual(b.remaining(4, 60), 0, "global exhausted");
    assert.deepStrictEqual(b.snapshot(), { window: 0, global: 150, keys: 3 });
    assert.strictEqual(b.remaining(1, H), 100, "a new window starts full");
    b.commit(1, 5, H + 1);
    assert.deepStrictEqual(b.snapshot(), { window: 1, global: 5, keys: 1 }, "old window dropped on commit");
    const none = createCargoBudget({ windowMs: H, perKeyMax: 0, globalMax: 150 });
    assert.strictEqual(none.remaining(1, 0), 0);
  });

  test("hauler-cargo-service-flag-off-same-sequence-and-roles", () => {
    const over = { minerEnabled: true, minerPermille: 300, ratterEnabled: true, ratterPermille: 300,
      ratterMaxPerSystem: 30 };
    const off = harness({ over: { ...over, cargoEnabled: false } });
    const on = harness({ over: { ...over, cargoEnabled: true } });
    off.run(12);
    on.run(12);
    assert.strictEqual(off.fills.length, 0);
    assert.deepStrictEqual(on.spawns, off.spawns, "spawn plans do not depend on the flag");
    assert.strictEqual(on.rngCalls.n, off.rngCalls.n, "traffic rng draws do not depend on the flag");
    const kinds = new Set(on.spawns.map((s) => s[0]));
    assert.ok(kinds.has(HAULER_PROFILE) && kinds.has(MINER_PROFILE) && kinds.has(RATTER_PROFILE), [...kinds].join());
    const haulers = on.spawns.filter((s) => s[0] === HAULER_PROFILE).length;
    assert.strictEqual(on.fills.length, haulers, "one call per hauler");
    assert.ok(on.fills.every((f) => f.profileId === HAULER_PROFILE && f.systemId === SYS));
    assert.strictEqual(new Set(on.fills.map((f) => f.entityId)).size, on.fills.length);
    const c = on.traffic.status().counters;
    assert.strictEqual(c.cargoFilled, haulers);
    assert.strictEqual(c.cargoUnits, haulers * 10);
    assert.strictEqual(off.traffic.status().counters.cargoFilled, 0);
  });

  test("hauler-cargo-service-refusal-keeps-ship", () => {
    for (const fillCargo of [() => ({ ok: false, reason: "WRITE_FAILED", detail: "disk" }), () => {
      throw new Error("boom");
    }]) {
      const h = harness({ over: { cargoEnabled: true, maxShipsPerSystem: 1 }, fillCargo });
      h.run(4);
      assert.strictEqual(h.fills.length, 1);
      assert.strictEqual(h.traffic.status().ships, 1);
      assert.deepStrictEqual(h.despawns, []);
      assert.strictEqual(h.traffic.status().counters.cargoRefused, 1);
      assert.ok(h.lines.some((l) => /hauler cargo \d+ refused - (WRITE_FAILED disk|THREW boom)/.test(l)),
        h.lines.join("\n"));
    }
  });

  test("hauler-cargo-service-budget-empty-and-missing-seam", () => {
    const h = harness({ over: { cargoEnabled: true, maxShipsPerSystem: 2, cargoMaxIskPerSystemWindow: 0 } });
    h.run(4);
    assert.strictEqual(h.fills.length, 0);
    assert.ok(h.traffic.status().counters.cargoBudgetEmpty >= 1);
    const cut = harness({ over: { cargoEnabled: true, maxShipsPerSystem: 2, cargoMaxIskPerShip: 2000,
      cargoMaxIskPerSystemWindow: 1500 } });
    cut.run(4);
    assert.strictEqual(cut.fills[0].spec.maxIsk, 1500);
    assert.strictEqual(cut.fills[1].spec.maxIsk, 500);
    assert.strictEqual(cut.traffic.status().counters.cargoBudgetCut, 2);
    const blind = harness({ over: { cargoEnabled: true, maxShipsPerSystem: 1 }, withFill: false });
    blind.run(4);
    assert.strictEqual(blind.traffic.status().ships, 1);
    assert.strictEqual(blind.traffic.status().counters.cargoSeamMissing, 1);
    assert.ok(blind.lines.some((l) => l.includes("hauler cargo off - scene.fillCargo unavailable")));
  });
};
