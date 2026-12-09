"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { createSentryStep, COUNTER_NAMES, FIRE_COUNTER_NAMES } = require("../../lib/materialization/sentryStep");
const combat = require("../../lib/adapter/sentryCombat");
const { createSentrySeam, PATHS } = require("../../lib/adapter/sentrySeams");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");
const { resolveConfig, SCHEMA } = require("../../config");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const ENV = "EVEJS_LNE_SENTRIES_LIVE_";

const SYS = 30002000;
const CHAR = 90000001;
const CORP = 98000001;
const SENTRY = 7001;
const SENTRY_B = 7002;
const RAT = 301;
const RAT_B = 302;
const OWNER_SHIP = 900;
const CHARGE_FLAG = 27;
const CYCLE_MS = 6000;
const DMG = 100;
const LAYER_HP = 1000;
const LIVE = Object.freeze({ maxEngagesPerPass: 32, maxStandingReadsPerPass: 32, proxyDpsPerShip: 0,
  proxyRangeM: 50000, maxProxyHitsPerPass: 16, defendEnabled: true, defendMaxSceneScan: 512,
  defendMaxCandidates: 64 });
const FIRE_LIVE = Object.freeze({ ...LIVE, fireTelemetryEnabled: true, fireProbeMaxPerPass: 64 });
const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");

const at = (x) => Object.freeze({ x, y: 0, z: 0 });

const damage = Object.freeze({
  getEntityMaxHealthLayers: (e) => ({ shield: e.shieldCapacity, armor: e.armorHP, structure: e.structureHP }),
  getEntityCurrentHealthLayers: (e, max) => ({ shield: max.shield * e.conditionState.shieldCharge,
    armor: max.armor * (1 - e.conditionState.armorDamage), structure: max.structure * (1 - e.conditionState.damage) }),
});

const ratOf = (itemID, x) => ({ itemID, kind: "ship", nativeNpc: true, npcEntityType: "npc", position: at(x),
  shieldCapacity: LAYER_HP, armorHP: LAYER_HP, structureHP: LAYER_HP,
  conditionState: { shieldCharge: 1, armorDamage: 0, damage: 0 } });

function fireWorld({ charge = true, sentryIds = [SENTRY] } = {}) {
  const w = { now: 1000, locks: new Map(), charges: new Map() };
  const dynamic = new Map();
  for (const id of sentryIds) {
    dynamic.set(id, { itemID: id, kind: "starbase", position: at(0), activeModuleEffects: new Map() });
    w.locks.set(id, new Set());
    w.charges.set(id, charge ? [{ itemID: id + 100000, typeID: 254, flagID: CHARGE_FLAG }] : []);
  }
  for (const r of [ratOf(RAT, 10000), ratOf(RAT_B, 12000)]) dynamic.set(r.itemID, r);
  const owner = { itemID: OWNER_SHIP, kind: "ship", session: { characterID: CHAR }, position: at(1000),
    lockedTargets: new Map(), groupID: 25 };
  dynamic.set(OWNER_SHIP, owner);
  const scene = {
    dynamicEntities: dynamic,
    sessions: new Map([[0, { characterID: CHAR, corporationID: CORP }]]),
    getShipEntityForSession: () => owner,
    getEntityByID: (id) => dynamic.get(id) || null,
    validateTargetLockRequest: () => ({ success: true }),
    addTarget: (session, targetId) => {
      const locks = w.locks.get(session.sentryId);
      if (locks.has(targetId)) return { success: true, data: { pending: false } };
      locks.add(targetId);
      return { success: true, data: { pending: true } };
    },
    activateGenericModule: (session, moduleView, effectName, opts) => {
      if (!w.charges.get(session.sentryId).some((c) => c.flagID === CHARGE_FLAG)) {
        return { success: false, errorMsg: "NO_AMMO" };
      }
      if (!w.locks.get(session.sentryId).has(opts.targetID)) return { success: false, errorMsg: "TARGET_NOT_LOCKED" };
      const effectState = { startedAtMs: w.now, durationMs: CYCLE_MS, nextCycleAtMs: w.now + CYCLE_MS,
        targetID: opts.targetID };
      dynamic.get(session.sentryId).activeModuleEffects.set(session.sentryId, effectState);
      return { success: true, data: { effectState } };
    },
  };
  w.scene = scene;
  w.vendor = Object.freeze({
    itemStore: Object.freeze({ findItemById: (id) => (sentryIds.includes(id)
      ? Object.freeze({ itemID: id, typeID: 340501, conditionState: Object.freeze({}) }) : null) }),
    gm: Object.freeze({ applyPosDamage: () => ({ success: true }) }),
    defense: Object.freeze({ getBatteryProfile: () => ({ passive: false, effectName: "targetAttack",
      attributes: { 76: 100000 } }), hasUnavailableHealth: () => false, hydrateBatteryActor() {},
    getBatterySession: (sc, entity) => ({ sentryId: entity.itemID }), getBatteryModuleView: (id) => ({ itemID: id }),
    stopBattery: () => ({ success: true, data: { stopped: true } }), isBatteryManuallyControlled: () => false,
    validateBatteryOperation: () => ({ success: true }) }),
    runtime: Object.freeze({ isSolarSystemSceneLoaded: () => true, scenes: new Map([[SYS, scene]]) }),
    registry: Object.freeze({ getControllerByEntityID: () => ({ behaviorProfile: {} }) }),
    damage,
  });
  w.tick = () => {
    w.now += CYCLE_MS;
    for (const id of sentryIds) {
      const effect = dynamic.get(id).activeModuleEffects.get(id);
      if (!effect) continue;
      effect.startedAtMs += effect.durationMs;
      const target = dynamic.get(effect.targetID);
      target.conditionState.shieldCharge -= DMG / LAYER_HP;
    }
  };
  return w;
}

function rig(world, live) {
  const env = { opts: [], calls: [] };
  const seam = Object.freeze({
    readSentryScene(systemId, ids, lneIds, opts) {
      env.opts.push(opts);
      return combat.readSentrySceneFrom(world.vendor, systemId, ids, lneIds, opts);
    },
    engage: (systemId, itemId, targetId) => {
      const r = combat.engageFrom(world.vendor, systemId, itemId, targetId);
      env.calls.push(["engage", targetId, r.ok === true ? (r.pending ? "pending" : "ok") : r.reason]);
      return r;
    },
    release: (systemId, itemId, reason) => {
      env.calls.push(["release", itemId, reason]);
      return combat.releaseFrom(world.vendor, systemId, itemId, reason);
    },
    applySentryDamage: () => ({ ok: true, destroyed: false }),
    isNpcCorporation: (corpId) => ({ ok: true, npc: corpId !== CORP }),
  });
  const ref = Object.freeze({ sentryId: `sp-${SENTRY}`, itemId: SENTRY, ownerKind: "player", factionId: null,
    characterId: CHAR, ownerCorpId: CORP, typeId: 340501, systemId: SYS });
  const sentries = Object.freeze({ getMode: () => "ready", listLiveInSystem: () => [ref],
    markEnded: () => ({ ok: true }), isArmed: () => true });
  env.step = createSentryStep({ getSentries: () => sentries, getSeam: () => seam,
    readStanding: () => ({ ok: true, standing: 0 }), getFactionKind: () => "empire",
    thresholds: Object.freeze({ hostileMax: -5, friendlyMin: 5 }), neutralPolicy: Object.freeze({ empire: "ignore" }),
    relationGroups: () => [], lneEntityIdsAll: () => new Set(), settings: live, pumpMs: 2000 });
  env.run = () => {
    env.step.step(world.now, Object.freeze({ observedSystems: () => [SYS] }), {});
    return env;
  };
  env.counters = () => env.step.stats().counters;
  return env;
}

function functionBody(source, name) {
  const start = source.indexOf(`\nfunction ${name}(`);
  assert.ok(start >= 0, `${name} not found`);
  const end = source.indexOf("\nfunction ", start + 1);
  return source.slice(start, end < 0 ? source.length : end);
}

module.exports = ({ test }) => {
  test("SF1 adapter: active effect gets fire fields only with fireProbeMax; probe budget caps per call", () => {
    const w = fireWorld({ sentryIds: [SENTRY, SENTRY_B] });
    for (const id of [SENTRY, SENTRY_B]) {
      w.scene.getEntityByID(id).activeModuleEffects.set(id, { startedAtMs: 7000, durationMs: CYCLE_MS, targetID: RAT });
    }
    w.scene.getEntityByID(RAT).conditionState.shieldCharge = 0.5;
    const plain = combat.readSentrySceneFrom(w.vendor, SYS, [SENTRY, SENTRY_B], []);
    assert.deepStrictEqual([plain.sentries.map((v) => "fire" in v), "fireProbed" in plain], [[false, false], false]);
    const one = combat.readSentrySceneFrom(w.vendor, SYS, [SENTRY, SENTRY_B], [], { fireProbeMax: 1 });
    assert.deepStrictEqual([one.fireProbed, one.sentries[0].fire, "fire" in one.sentries[1]],
      [1, { cycleAtMs: 7000, cycleMs: CYCLE_MS, targetHp: 2500 }, false]);

    const modules = { ...Object.fromEntries(Object.entries(PATHS).map(([key, rel]) => [rel, w.vendor[key] || {}])),
      "space/combat/damage": damage };
    const seamOf = (withDamage, drift = false) => createSentrySeam({ fireDisabled: () => drift,
      requireGame: (rel) => ((withDamage || rel !== "space/combat/damage")
      && modules[rel] ? { ok: true, exports: modules[rel] } : { ok: false, reason: "not_in_game_modules" }) });
    const viaSeam = seamOf(true).readSentryScene(SYS, [SENTRY], [], { fireProbeMax: 4 });
    const blind = seamOf(false).readSentryScene(SYS, [SENTRY], [], { fireProbeMax: 4 });
    const drifted = seamOf(true, true).readSentryScene(SYS, [SENTRY], [], { fireProbeMax: 4, defendScanMax: 8 });
    assert.deepStrictEqual([viaSeam.fireProbed, viaSeam.sentries[0].fire.targetHp, blind.sentries[0].fire.targetHp],
      [1, 2500, null]);
    assert.deepStrictEqual([drifted.ok, "fire" in drifted.sentries[0], "fireProbed" in drifted, drifted.npcs.length],
      [true, false, false, 2]);
  });

  test("SF2 fire chain on an EveJS-shaped stub: pending lock, activation, N cycles, target HP drop", () => {
    const N = 4;
    const w = fireWorld();
    const env = rig(w, FIRE_LIVE);
    env.run();
    env.run();
    env.run();
    for (let i = 0; i < N; i += 1) {
      w.tick();
      env.run();
    }
    const c = env.counters();
    assert.deepStrictEqual(env.calls, [["engage", RAT, "pending"], ["engage", RAT, "ok"]]);
    assert.deepStrictEqual([c.engaged, c.engagePending, c.activated, c.engageNoAmmo, c.cycles, c.targetHpDrop],
      [1, 1, 1, 0, N, N * DMG]);
    assert.ok(env.opts.every((o) => o.fireProbeMax === 64 && o.defendScanMax === 512), JSON.stringify(env.opts));

    const offWorld = fireWorld();
    const off = rig(offWorld, LIVE);
    off.run();
    off.run();
    off.run();
    offWorld.tick();
    off.run();
    assert.deepStrictEqual(Object.keys(off.counters()), [...COUNTER_NAMES]);
    assert.strictEqual(off.counters().engaged, 1);
    assert.ok(off.opts.every((o) => !("fireProbeMax" in o)), JSON.stringify(off.opts));
    assert.ok(FIRE_COUNTER_NAMES.every((n) => !COUNTER_NAMES.includes(n)));
  });

  test("SF3 no ammo counts engageNoAmmo; target change and restart start a new baseline", () => {
    const dry = rig(fireWorld({ charge: false }), FIRE_LIVE);
    dry.run();
    dry.run();
    const d = dry.counters();
    assert.deepStrictEqual([d.engagePending, d.activated, d.engageNoAmmo, d.engageFailed], [1, 0, 1, 1]);

    const w = fireWorld();
    const env = rig(w, FIRE_LIVE);
    env.run();
    env.run();
    env.run();
    w.tick();
    env.run();
    assert.strictEqual(env.counters().cycles, 1);
    const sentry = w.scene.getEntityByID(SENTRY);
    sentry.activeModuleEffects.get(SENTRY).targetID = RAT_B;
    sentry.starbaseAutomaticTargetID = RAT_B;
    w.tick();
    env.run();
    assert.deepStrictEqual([env.counters().cycles, env.counters().targetHpDrop], [1, DMG]);
    w.tick();
    env.run();
    assert.deepStrictEqual([env.counters().cycles, env.counters().targetHpDrop], [2, 2 * DMG]);

    const restarted = rig(w, FIRE_LIVE);
    restarted.run();
    assert.strictEqual(restarted.counters().cycles, 0);
    w.tick();
    restarted.run();
    assert.deepStrictEqual([restarted.counters().cycles, restarted.counters().targetHpDrop], [1, DMG]);
  });

  test("SF4 vendor facts: battery gates via module object, NO_AMMO, cycle boundary, charge flag, damage exports", () => {
    const src = (rel) => fs.readFileSync(path.join(SERVER_SRC, rel), "utf8").replace(/\r\n/g, "\n");
    const modules = src("space/runtime/scene/modules.js");
    assert.ok(modules.includes("starbaseDefenseRuntime.validateBatteryOperation(entity.itemID)"));
    assert.ok(modules.includes('errorMsg: "NO_AMMO"'));
    for (const field of ["startedAtMs: now,", "durationMs: finalRuntimeAttrs.durationMs,", "targetID: targetEntity ?"]) {
      assert.ok(modules.includes(field), field);
    }
    const tick = src("space/runtime/scene/tick.js");
    assert.ok(tick.includes("starbaseDefenseRuntime.validateBatteryOperation(entity.itemID)"));
    assert.ok(tick.includes("effectState.startedAtMs = cycleBoundaryMs;"));
    assert.ok(src("services/starbase/starbaseDefenseRuntime.js").includes("const FLAG_CHARGES = 27;"));
    assert.ok(functionBody(src("space/runtime/weaponCycle.js"), "queueAutomaticNpcTurretReload")
      .includes("attackerEntity.nativeNpc !== true"));
    const dmg = src("space/combat/damage.js");
    for (const n of ["getEntityMaxHealthLayers", "getEntityCurrentHealthLayers"]) {
      assert.ok(dmg.includes(`\n  ${n},\n`), n);
      const sym = GAME_MODULES.find((e) => e.path === "space/combat/damage").symbols.find((s) => s.name === n);
      assert.ok(sym && sym.consumers.includes("sentryFire"), n);
    }
  });

  test("SF5 config: fire telemetry off and 64 probes by default; probe limit clamps to 1..512", () => {
    const liveOf = (env) => resolveConfig({ modDir: MOD_DIR, env }).config.sentries.live;
    const D = liveOf({});
    const low = liveOf({ [`${ENV}FIRE_TELEMETRY_ENABLED`]: "1", [`${ENV}FIRE_PROBE_MAX_PER_PASS`]: "0" });
    const high = liveOf({ [`${ENV}FIRE_PROBE_MAX_PER_PASS`]: "9999" });
    assert.deepStrictEqual([D.fireTelemetryEnabled, D.fireProbeMaxPerPass, low.fireTelemetryEnabled,
      low.fireProbeMaxPerPass, high.fireProbeMaxPerPass], [false, 64, true, 1, 512]);
    const fires = createSentryStep({ settings: D }).stats().counters;
    assert.ok(FIRE_COUNTER_NAMES.every((n) => !(n in fires)));
    assert.deepStrictEqual(Object.keys(createSentryStep({ settings: low }).stats().counters),
      [...COUNTER_NAMES, ...FIRE_COUNTER_NAMES]);
  });

  test("SF6 a lock that stays pending counts once per sentry and target", () => {
    const w = fireWorld();
    w.scene.addTarget = () => ({ success: true, data: { pending: true } });
    const env = rig(w, FIRE_LIVE);
    env.run();
    env.run();
    env.run();
    assert.deepStrictEqual(env.calls.map((c) => c[2]), ["pending", "pending", "pending"]);
    assert.strictEqual(env.counters().engagePending, 1);
    w.scene.dynamicEntities.delete(RAT);
    env.run();
    env.run();
    assert.deepStrictEqual(env.calls.slice(3).map((c) => c[0] === "engage" ? c[1] : c[0]), ["release", RAT_B, RAT_B]);
    assert.strictEqual(env.counters().engagePending, 2);
  });

  test("SF7 probe limit below the active sentries rotates the probed system each pass", () => {
    const systemIds = [30002001, 30002002, 30002003];
    const probed = [];
    const seam = Object.freeze({
      readSentryScene(systemId, ids, lneIds, opts) {
        const max = opts && opts.fireProbeMax > 0 ? opts.fireProbeMax : 0;
        if (max > 0) probed.push(systemId);
        return { ok: true, loaded: true, sentries: [], players: [], positions: new Map(), npcs: [],
          ...(max > 0 ? { fireProbed: Math.min(max, ids.length) } : {}) };
      },
    });
    const refOf = (systemId) => Object.freeze({ sentryId: `sp-${systemId}`, itemId: systemId - 30000000,
      ownerKind: "player", characterId: CHAR, ownerCorpId: CORP, systemId });
    const sentries = Object.freeze({ getMode: () => "ready", listLiveInSystem: (id) => [refOf(id)],
      markEnded: () => ({ ok: true }), isArmed: () => false });
    const step = createSentryStep({ getSentries: () => sentries, getSeam: () => seam, relationGroups: () => [],
      settings: { ...FIRE_LIVE, fireProbeMaxPerPass: 1 }, pumpMs: 2000 });
    const presence = Object.freeze({ observedSystems: () => [...systemIds].reverse() });
    for (let i = 0; i < 4; i += 1) step.step(1000 + i, presence, {});
    assert.deepStrictEqual(probed, [...systemIds, systemIds[0]]);
  });

  test("SF8 adapter wires the sentry seam fire switch to the sentryFire drift consumer", () => {
    const src = fs.readFileSync(path.join(MOD_DIR, "lib", "adapter", "index.js"), "utf8").replace(/\r\n/g, "\n");
    const start = src.indexOf("sentrySeamsModule.createSentrySeam({");
    assert.ok(start >= 0, "createSentrySeam call not found");
    const call = src.slice(start, src.indexOf("} });", start));
    assert.ok(/fireDisabled: \(\) => \{/.test(call), call);
    assert.ok(call.includes("state.report ? state.report.disabledModules : null"), call);
    assert.ok(call.includes('hasOwn(d, "sentryFire")'), call);
    const consumers = new Set(GAME_MODULES.flatMap((m) => m.symbols.flatMap((s) => s.consumers || [])));
    assert.ok(consumers.has("sentryFire"));
  });

  test("SF9 probe default and ceiling follow the config schema row", () => {
    const row = SCHEMA.find((r) => r.key === "sentries.live.fireProbeMaxPerPass");
    const seen = [];
    const seam = Object.freeze({ readSentryScene(systemId, ids, lneIds, opts) {
      seen.push(opts.fireProbeMax);
      return { ok: true, loaded: false };
    } });
    const ids = Array.from({ length: row.max + 8 }, (_v, i) => i + 1);
    const sentries = Object.freeze({ getMode: () => "ready",
      listLiveInSystem: () => ids.map((itemId) => Object.freeze({ sentryId: `s${itemId}`, itemId })) });
    const presence = Object.freeze({ observedSystems: () => [SYS] });
    for (const probe of [undefined, row.max + 1]) {
      const settings = { ...FIRE_LIVE, fireProbeMaxPerPass: probe };
      createSentryStep({ getSentries: () => sentries, getSeam: () => seam, settings }).step(1000, presence, {});
    }
    assert.deepStrictEqual(seen, [row.default, row.max]);
  });
};
