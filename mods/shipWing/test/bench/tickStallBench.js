"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { resolveConfig } = require("../../config");
const { createWingService } = require("../../lib/core/wingService");
const { createMineEngine } = require("../../lib/core/miningTask");
const { createActiveSidecar } = require("../../lib/core/activeTask");
const { createAttackEngine } = require("../../lib/core/combatTask");
const { createSalvageEngine } = require("../../lib/core/salvageTask");
const { createWingStore } = require("../../lib/store/wingStore");
const { createPerfStats } = require("../../lib/core/perfStats");

const MOD_DIR = path.join(__dirname, "..", "..");
const CHAR = 90000001;
const HOST = 1000000400;
const SYSTEM = 30000142;
const SCENE_KEY = `system:${SYSTEM}`;
const LASER_TYPE = 17482;
const LASERS_PER_COPY = 3;
const ROCK_COUNT = 24;
const ROCK_DISTANCE_M = 3000;
const WORK_RANGE_M = 10000;
const ORE = 1230;
const FIRST_SHIP = 501;
const FIRST_ROCK = 7000001;
const MAX_LAUNCH_TICKS = 40;
const NPC = 9000001;
const FIRST_WRECK = 8000001;
const WRECK_COUNT = 12;
const WEAPONS_PER_COPY = 3;
const SALVAGERS_PER_COPY = 3;
const VOLLEY_MS = 2000;
const SALVAGE_CYCLE_MS = 3000;
const COST_KEYS = Object.freeze(["activate", "snapshot", "resourceState", "plan", "spawn", "volley", "lock",
  "cargo"]);
const CALL_KEYS = Object.freeze([...COST_KEYS, "fsync"]);

function argValue(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 || at + 1 >= process.argv.length ? fallback : process.argv[at + 1];
}

function parseCosts(text) {
  const costs = Object.fromEntries(COST_KEYS.map((k) => [k, 0]));
  for (const part of String(text || "").split(",").filter(Boolean)) {
    const [key, raw] = part.split("=");
    const ms = Number(raw);
    if (!COST_KEYS.includes(key) || !Number.isFinite(ms) || ms < 0) throw new Error(`bad --cost entry: ${part}`);
    costs[key] = ms;
  }
  return costs;
}

const hrNow = () => Number(process.hrtime.bigint()) / 1e6;

function busyWait(ms) {
  if (!(ms > 0)) return 0;
  const until = hrNow() + ms;
  let spins = 0;
  while (hrNow() < until) spins += 1;
  return spins;
}

function createMeter(costs) {
  const calls = Object.fromEntries(CALL_KEYS.map((k) => [k, 0]));
  return {
    calls,
    hit(key) {
      calls[key] += 1;
      busyWait(costs[key] || 0);
    },
    take() {
      const out = { ...calls };
      for (const k of CALL_KEYS) calls[k] = 0;
      return out;
    },
  };
}

function benchConfig(copies) {
  const base = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_SHIPWING_ENABLED: "1", EVEJS_SHIPWING_PRESET: "none" } })
    .config;
  return { ...base, maxWingPerPilot: copies, miningEnabled: true, activeModulesEnabled: true,
    combatEnabled: true, salvageEnabled: true, formationEnabled: false, wingWarpEnabled: false, boardEnabled: false,
    combatAssistOnLaunch: false, miningRealCargoEnabled: false, dronesEnabled: false };
}

function at(x, y = 0, z = 0) {
  return { x, y, z };
}

function distance(a, b) {
  return Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y, a.position.z - b.position.z)
    - (a.radius || 0) - (b.radius || 0);
}

function createWorld(copies, meter) {
  const scene = { key: SCENE_KEY, entities: new Map() };
  const host = { itemID: HOST, kind: "ship", position: at(0), direction: at(1), radius: 500, mode: "STOP",
    pilotCharacterID: CHAR };
  scene.entities.set(HOST, host);
  for (let i = 0; i < ROCK_COUNT; i += 1) {
    const angle = (2 * Math.PI * i) / ROCK_COUNT;
    scene.entities.set(FIRST_ROCK + i, { itemID: FIRST_ROCK + i, kind: "asteroid",
      position: at(Math.cos(angle) * ROCK_DISTANCE_M, Math.sin(angle) * ROCK_DISTANCE_M), radius: 100 });
  }
  scene.entities.set(NPC, { itemID: NPC, kind: "npc", position: at(0, 5000), radius: 100 });
  for (let i = 0; i < WRECK_COUNT; i += 1) {
    const angle = (2 * Math.PI * i) / WRECK_COUNT;
    scene.entities.set(FIRST_WRECK + i, { itemID: FIRST_WRECK + i, kind: "wreck",
      position: at(Math.cos(angle) * ROCK_DISTANCE_M, 0, Math.sin(angle) * ROCK_DISTANCE_M), radius: 50 });
  }
  const bay = [];
  for (let i = 0; i < copies; i += 1) {
    bay.push({ itemID: FIRST_SHIP + i, typeID: 22544, groupID: 543, categoryID: 6, ownerID: CHAR, singleton: 1,
      itemName: `Hulk ${FIRST_SHIP + i}` });
  }
  const session = { charId: CHAR, space: { systemId: SYSTEM, sceneKey: SCENE_KEY, shipId: HOST } };
  let nextId = 4.2e15;
  const adapter = {
    findSession: (id) => (id === CHAR ? session : null),
    spaceOf: (s) => s.space,
    sceneOf: () => scene,
    isSceneLoaded: (key, sc) => key === SCENE_KEY && sc === scene,
    hostEntity: (sc, id) => sc.entities.get(id) || null,
    hostStatus: (_sc, e) => ({ warping: e.mode === "WARP", docking: false,
      pilotId: e.pilotCharacterID === undefined ? null : e.pilotCharacterID, cloaked: false }),
    activeShipId: () => HOST,
    dockedAt: () => 0,
    listBayShips: (id) => (id === HOST ? bay : []),
    readFit: (id) => Array.from({ length: LASERS_PER_COPY }, (_v, k) => ({ itemID: id * 10 + k, typeID: LASER_TYPE,
      flagID: 27 + k, categoryID: 7 })),
    isCharge: (item) => item.categoryID === 8,
    missingSkills: () => [],
    skillMap: () => new Map(),
    ownerIdentity: () => ({ characterId: CHAR, corporationId: 98000001, allianceId: 0, warFactionId: 0 }),
    allocId: () => {
      nextId += 1;
      return nextId;
    },
    typeName: () => "Hulk",
    spawn: (sc, _systemId, spec) => {
      meter.hit("spawn");
      const entity = { itemID: spec.itemID, kind: "ship", typeID: spec.typeID, pilotCharacterID: CHAR,
        position: { ...spec.position }, radius: 50, mode: "FOLLOW", effects: new Map(), spec };
      sc.entities.set(spec.itemID, entity);
      return { ok: true, entity };
    },
    follow: () => true,
    remove: (sc, id) => sc.entities.delete(id),
    entity: (sc, id) => sc.entities.get(id) || null,
    surfaceDistance: (_sc, a, b) => distance(a, b),
    conditionOf: () => ({ shieldCharge: 1, armorDamage: 0, damage: 0 }),
    writeCondition: () => ({ ok: true, changes: [] }),
    emitItemChanges: () => true,
  };
  return { scene, host, bay, adapter };
}

function createVendorFakes(world, meter, clock) {
  const modulesByTwin = new Map();
  let nextModuleId = 1;
  const miningModules = (twin) => {
    if (!twin) return [];
    let mods = modulesByTwin.get(twin.itemID);
    if (!mods) {
      mods = Array.from({ length: LASERS_PER_COPY }, () => {
        nextModuleId += 1;
        return { module: { itemID: nextModuleId, typeID: LASER_TYPE }, effectName: "miningLaser", effectRecord: {},
          family: "ore" };
      });
      modulesByTwin.set(twin.itemID, mods);
    }
    return mods;
  };
  const rockIds = [...world.scene.entities.values()].filter((e) => e.kind === "asteroid").map((e) => e.itemID);
  const access = {
    miningModules,
    checkTarget: () => ({ ok: true }),
    pickRock: (_scene, o) => {
      let best = null;
      for (const id of rockIds) {
        const load = o.claims.get(id) || 0;
        if (!best || load < best.load) best = { rockId: id, load };
      }
      return best ? { rockId: best.rockId, ordered: false } : null;
    },
    rockDistanceM: () => ({ ok: true, distanceM: ROCK_DISTANCE_M }),
    rockState: () => ({ remaining: 1e9, yieldTypeID: ORE, unitVolume: 10 }),
    workRangeM: (_scene, _twin, _owner, mods) => {
      for (let i = 0; i < mods.length; i += 1) meter.hit("snapshot");
      return WORK_RANGE_M;
    },
    holdFill: () => ({ pct: 0, freeForType: () => Infinity }),
    unload: (hold) => {
      meter.hit("resourceState");
      return { ok: true, movedM3: 0, leftM3: hold ? hold.usedM3 : 0, changes: [], grantFailed: 0 };
    },
  };
  const ts = {
    entity: (scene, id) => scene.entities.get(Number(id)) || null,
    surfaceDistance: (_scene, a, b) => distance(a, b),
    lock: (_scene, twin, target) => {
      meter.hit("lock");
      if (twin && target) twin.locked = Number(target.itemID);
      return { ok: true };
    },
    approach: () => true,
    orbit: (_scene, twin, rockId) => {
      twin.mode = "ORBIT";
      twin.targetEntityID = rockId;
      return true;
    },
    followHost: () => true,
    stop: () => true,
    activate: (_scene, twin, module, effectName, rockId) => {
      meter.hit("activate");
      const untilMs = effectName === "salvaging" ? clock.now() + SALVAGE_CYCLE_MS : Infinity;
      twin.effects.set(Number(module.itemID), { targetID: rockId, untilMs });
      return { ok: true };
    },
    deactivate: (_scene, twin, moduleId) => twin.effects.delete(Number(moduleId)),
    activeEffect: (twin, moduleId) => {
      const effect = twin && twin.effects ? twin.effects.get(Number(moduleId)) || null : null;
      return effect && clock.now() < effect.untilMs ? effect : null;
    },
    targetsOf: (_scene, entity) => (entity && entity.locked ? [entity.locked] : []),
    simNow: () => clock.now(),
    lockRange: () => WORK_RANGE_M,
  };
  const planActive = () => {
    meter.hit("plan");
    return { ok: true, plan: { summary: {}, localRep: [], remote: [], prop: [] } };
  };
  const wreckIds = [...world.scene.entities.values()].filter((e) => e.kind === "wreck").map((e) => e.itemID);
  const salvage = {
    salvagerModules: (twin) => (twin ? Array.from({ length: SALVAGERS_PER_COPY }, (_v, k) => {
      const id = Number(twin.itemID) * 10 + k;
      return { moduleId: id, module: { itemID: id, typeID: 25861 }, effectName: "salvaging" };
    }) : []),
    workRangeM: () => WORK_RANGE_M,
    candidates: () => wreckIds.map((id) => ({ wreckId: id, distanceM: ROCK_DISTANCE_M })),
    isSalvageable: (_scene, id) => wreckIds.includes(Number(id)),
    wreckDistanceM: (_scene, _host, id) => (wreckIds.includes(Number(id))
      ? { ok: true, distanceM: ROCK_DISTANCE_M } : { ok: false, reason: "NO_WRECK" }),
    hostCargoFreeM3: () => {
      meter.hit("cargo");
      return { ok: true, freeM3: 1e6 };
    },
  };
  const combat = {
    listWeapons: (twin) => (twin ? Array.from({ length: WEAPONS_PER_COPY }, (_v, k) => ({
      moduleId: Number(twin.itemID) * 10 + 5 + k, chargeItemId: 0, needsAmmo: false, needsLock: true })) : []),
    checkTarget: (_scene, _twin, _host, target) => (target ? { ok: true } : { ok: false, reason: "TARGET_NOT_FOUND" }),
    hostWeaponTargets: () => [NPC],
    threatsOf: () => [],
    autoAvailable: () => false,
    autoCandidates: () => ({ ok: true, candidates: [] }),
    weaponRange: () => ({ ok: true, optimalM: 20000, falloffM: 5000 }),
    fireVolley: () => {
      meter.hit("volley");
      return { ok: true, durationMs: VOLLEY_MS, data: {} };
    },
    isGone: () => false,
  };
  return { access, ts, planActive, salvage, combat };
}

function countingFs(meter) {
  return { ...fs, fsyncSync: (fd) => {
    meter.calls.fsync += 1;
    return fs.fsyncSync(fd);
  } };
}

function p95(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(0.95 * sorted.length) - 1)];
}

function fmt(ms) {
  return (Math.round(ms * 10) / 10).toFixed(1);
}

function main() {
  const copies = Math.max(1, Math.trunc(Number(argValue("copies", 16))));
  const ticks = Math.max(1, Math.trunc(Number(argValue("ticks", 40))));
  const costs = parseCosts(argValue("cost", ""));
  const config = benchConfig(copies);
  const meter = createMeter(costs);
  const world = createWorld(copies, meter);
  const clock = { t: 1000000, now() { return this.t; } };
  const fakes = createVendorFakes(world, meter, clock);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shipwing-bench-"));
  const store = createWingStore({ filePath: path.join(dir, "wings.json"), fs: countingFs(meter),
    writeBehind: config.storeWriteBehind === true });
  store.load();
  const perf = createPerfStats({ windowSamples: 4096, now: () => clock.now() });
  const mine = createMineEngine({ access: fakes.access, scene: fakes.ts, config, hookReady: () => true,
    isBlocked: () => false });
  const active = createActiveSidecar({ access: { isGone: () => false, stats: () => ({ counters: {} }) }, scene: fakes.ts,
    config, isTwin: () => true });
  const attack = createAttackEngine({ access: fakes.combat, scene: fakes.ts, config, isTwin: () => true });
  const salvage = createSalvageEngine({ access: fakes.salvage, scene: fakes.ts, config, hookReady: () => true,
    isBlocked: () => false });
  const svc = createWingService({
    adapter: world.adapter, store, config, clock, perf,
    guardsReady: () => true, lossReady: () => true, derivedReady: () => true, tickReady: () => true,
    taskReady: () => true, taskEngines: { mine, attack, salvage }, taskSidecars: [active],
    planActive: fakes.planActive,
  });
  const ids = world.bay.map((s) => s.itemID);
  let commandSeq = 0;

  function command(verb) {
    commandSeq += 1;
    const commandId = `ui-${commandSeq}`;
    meter.take();
    const started = hrNow();
    let ok = 0;
    for (const [k, id] of ids.entries()) {
      const shipVerb = Array.isArray(verb) ? verb[k % verb.length] : verb;
      const out = svc.orderCopy(CHAR, id, shipVerb, { commandId, targetId: null, source: "window", origin: "window",
        queue: config.launchQueueEnabled === true });
      if (out && out.ok === true) ok += 1;
    }
    return { ms: hrNow() - started, ok, calls: meter.take() };
  }

  function runTicks(count, until) {
    const times = [];
    const maxCalls = Object.fromEntries(CALL_KEYS.map((k) => [k, 0]));
    for (let i = 0; i < count; i += 1) {
      clock.t += config.tickIntervalMs;
      meter.take();
      const started = hrNow();
      svc.tick(clock.t);
      times.push(hrNow() - started);
      const calls = meter.take();
      for (const k of CALL_KEYS) maxCalls[k] = Math.max(maxCalls[k], calls[k]);
      if (until && until()) break;
    }
    return { times, maxCalls };
  }

  function activeCount() {
    return store.list().filter((r) => r.state === "ACTIVE").length;
  }

  function report(scenario, run, cmd) {
    const snap = perf.snapshot({ reset: true }).counters;
    const parts = [`BENCH scenario=${scenario}`, `copies=${copies}`, `ticks=${run.times.length}`,
      `tick.maxMs=${fmt(Math.max(0, ...run.times))}`, `tick.p95Ms=${fmt(p95(run.times))}`,
      `tick.meanMs=${fmt(run.times.reduce((sum, ms) => sum + ms, 0) / Math.max(1, run.times.length))}`,
      `perf.tick.twins.maxMs=${snap["perf.tick.twins.maxMs"] || 0}`];
    for (const k of COST_KEYS) parts.push(`calls.${k}.maxPerTick=${run.maxCalls[k]}`);
    parts.push(`store.fsync.maxPerTick=${run.maxCalls.fsync}`);
    if (cmd) {
      parts.push(`command.ms=${fmt(cmd.ms)}`, `command.ok=${cmd.ok}`, `command.plan=${cmd.calls.plan}`,
        `command.fsync=${cmd.calls.fsync}`, `command.spawn=${cmd.calls.spawn}`);
    }
    console.log(parts.join(" "));
  }

  try {
    console.log(`BENCH cost ${COST_KEYS.map((k) => `${k}=${costs[k]}`).join(",")} tickWorkBudgetMs=`
      + `${config.tickWorkBudgetMs} launchesPerTick=${config.launchesPerTick} storeWriteBehind=`
      + `${config.storeWriteBehind} launchQueueEnabled=${config.launchQueueEnabled} `
      + `miningMaxActivationsPerTick=${config.miningMaxActivationsPerTick} tickStepBudgetMs=${config.tickStepBudgetMs} `
      + `tickWorkRestAfterOverrun=${config.tickWorkRestAfterOverrun}`);
    perf.snapshot({ reset: true });
    const launchCmd = command("launch");
    const launched = runTicks(MAX_LAUNCH_TICKS, () => activeCount() >= copies);
    report("launch", launched, launchCmd);
    report("idle", runTicks(ticks), null);
    const mineCmd = command("mine");
    report("mine", runTicks(ticks), mineCmd);
    const fightCmd = command(["attack", "salvage"]);
    report("salvageAttack", runTicks(ticks), fightCmd);
    world.host.mode = "WARP";
    report("warpEnd", runTicks(1), null);
    const left = store.list().length;
    console.log(`BENCH done records.left=${left} live=${svc.stats().live}`);
    svc.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main();
