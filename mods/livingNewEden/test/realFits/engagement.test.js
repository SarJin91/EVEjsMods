"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");

const { planEngagement } = require("../../lib/realFits/engagement");
const { createRealFits } = require("../../lib/realFits/runtime");
const { createFitPilotSeam } = require("../../lib/adapter/fitPilots");
const { createNpcSpawn } = require("../../lib/adapter/npcSpawn");
const { createHuntScene } = require("../../lib/adapter/huntScene");
const { createAmbientRatSeam } =require("../../lib/adapter/ambientRats");
const liveProfiles = require("../../lib/adapter/data/liveProfiles");
const { SRC, runChase, effectiveProfile } = require("./vendorCombatScene");

const CFG = Object.freeze({ enabled: true, rangePermille: 700, lockPermille: 900, minMeters: 500, maxMeters: 40000,
  afterburnerSpeedPermille: 2500, microwarpSpeedPermille: 5000, microwarpSignaturePermille: 6000 });
const FRIGATE = Object.freeze({ lockMeters: 45000, speed: 360, mass: 1.1e6, inertia: 3.2, prop: 2 });
const VENDOR_PROFILE = Object.freeze({ movementMode: "orbit", orbitDistanceMeters: 5000, followRangeMeters: 5000,
  useChasePropulsion: false, useSdeChaseVelocity: false, cruiseSpeedMetersPerSecond: 500,
  chaseMaxVelocityMetersPerSecond: 2500, chaseMaxDistanceMeters: 15000, autoAggro: true });
const SYSTEM = 30000142;
const PILOT = 2001;
const TARGET = 1001;

const weapon = (rangeMeters, dps = 100, key = "w") => ({ key, dps, rangeMeters });
const planOf = (weapons, ship = {}, cfg = {}) => planEngagement({ ...FRIGATE, weapons, ...ship }, { ...CFG, ...cfg });

function gameWith(controller) {
  const entity = { itemID: PILOT, maxTargetRange: 45000, maxVelocity: 360, mass: 1.1e6, inertia: 3.2 };
  const snapshot = (kinetic) => ({ rawShotDamage: { em: 0, thermal: 0, kinetic, explosive: 0 }, durationMs: 2000 });
  const modules = [{ itemID: 1, typeID: 10, range: 9000, shot: 60 }, { itemID: 2, typeID: 20, range: 2600, shot: 50 },
    { itemID: 3, typeID: 20, range: 2600, shot: 50 }];
  const npc = {
    getControllerByEntityID: (id) => (id === PILOT ? controller : null),
    setBehaviorOverrides(id, overrides) {
      if (id === PILOT) controller.behaviorOverrides = { ...overrides };
      return { success: true };
    },
    issueManualOrder(id, order) {
      if (id === PILOT) controller.manualOrder = order;
      return { success: true };
    },
    wakeNpcController: () => ({ success: true }),
    destroyNpcControllerByEntityID: () => ({ success: true }),
  };
  const scene = { getEntityByID: (id) => ({ ...entity, itemID: id, kind: "ship" }) };
  const table = {
    "space/npc/npcEquipment": { getNpcWeaponModules: () => modules, getNpcLoadedChargeForModule: () => null,
      estimateNpcWeaponEffectiveRange: (_e, m) => m.range },
    "space/runtime/weaponSnapshot": { buildWeaponSnapshotForEntity: (_e, m) => snapshot(m.shot) },
    "space/npc/npcRegistry": npc,
    "space/npc/npcService": npc,
    "space/runtime": { isSolarSystemSceneLoaded: () => true, scenes: new Map([[SYSTEM, scene]]) },
  };
  return { entity, requireGame: (rel) => (table[rel] ? { ok: true, exports: table[rel] } : { ok: false }) };
}

function engagedController(overrides) {
  const controller = { behaviorProfile: { ...VENDOR_PROFILE }, behaviorOverrides: overrides };
  const game = gameWith(controller);
  const seam = createFitPilotSeam({ requireGame: game.requireGame });
  const measured = seam.measureEngagement(game.entity);
  assert.strictEqual(measured.ok, true);
  const plan = planEngagement({ ...measured.ship, prop: 2 }, CFG);
  assert.deepStrictEqual(seam.applyEngagement(PILOT, plan), { ok: true });
  return { controller, game, plan, measured };
}

module.exports = ({ test }) => {
  test("ENG1 plan: the weapon with the highest total dps decides, a tie takes the shorter range; the orbit stays "
    + "between the limits and inside the weapon and lock range; propulsion decides the chase speed", () => {
    const pair = [weapon(9000, 60, "long"), weapon(2600, 50, "short"), weapon(2600, 50, "short")];
    assert.strictEqual(planOf(pair).rangeMeters, 2600);
    assert.strictEqual(planOf([weapon(9000, 50, "a"), weapon(2600, 50, "b")]).rangeMeters, 2600);
    const short = planOf([weapon(2600)]);
    assert.ok(short.orbitMeters >= CFG.minMeters && short.orbitMeters < 2600);
    assert.strictEqual(planOf([weapon(1000)]).orbitMeters, 500, "lower limit");
    assert.strictEqual(planOf([weapon(300)]).orbitMeters, 300, "never above the weapon range");
    assert.strictEqual(planOf([weapon(150000)], { lockMeters: 200000 }).orbitMeters, 40000, "upper limit");
    const sniper = planOf([weapon(150000)], { lockMeters: 30000 }, { rangePermille: 1000 });
    assert.ok(sniper.orbitMeters <= 27000, "orbits inside its lock range");
    assert.strictEqual(short.chaseSpeed, 1800);
    assert.strictEqual(planOf([weapon(2600)], { prop: 1 }).chaseSpeed, 900);
    assert.strictEqual(planOf([weapon(2600)], { prop: 0 }).chaseSpeed, 900);
    assert.strictEqual(planOf([weapon(2600)], {}, { microwarpSpeedPermille: 1000 }).chaseSpeed, 360);
    assert.deepStrictEqual(planOf([]), { ok: false, reason: "NO_WEAPON" });
    assert.deepStrictEqual(planOf([weapon(0)]), { ok: false, reason: "NO_WEAPON" });
    assert.deepStrictEqual(planOf([weapon(2600)], { speed: 0 }), { ok: false, reason: "NO_SPEED" });
    assert.strictEqual(short.chaseSignaturePermille, 6000);
    assert.strictEqual(planOf([weapon(2600)], { prop: 1 }).chaseSignaturePermille, 1000);
    assert.strictEqual(planOf([weapon(2600)], { prop: 0 }).chaseSignaturePermille, 1000);
  });

  test("ENG2 the game's own NPC loop: a 2600 m weapon never fires from the vendor orbit of 5000 m; with the plan the "
    + "pilot comes from 55 km in under 50 s, fires, and then flies at its own hull speed inside its range", () => {
    const bare = runChase({ profile: VENDOR_PROFILE, weaponRange: 2600, startMeters: 55000, lockMeters: 45000,
      seconds: 240 });
    assert.strictEqual(bare.firstShotAt, null);
    assert.ok(bare.samples[60].distance > 30000, "still far away after a minute");
    assert.ok(Math.min(...bare.samples.map((s) => s.distance)) > 2600);

    const { controller } = engagedController({});
    const fixed = runChase({ profile: effectiveProfile(controller), weaponRange: 2600, startMeters: 55000,
      lockMeters: 45000, seconds: 120 });
    assert.ok(fixed.firstShotAt !== null && fixed.firstShotAt < 50, `first shot at ${fixed.firstShotAt}`);
    assert.ok(Math.max(...fixed.samples.map((s) => s.speed)) > 1700, "chases with propulsion speed");
    const settled = fixed.samples.slice(80);
    assert.ok(settled.every((s) => s.inRange), "stays in weapon range");
    assert.ok(settled.every((s) => s.speed < 400), "slows down near its orbit");
  });

  test("ENG3 the game's own NPC loop: weapon ranges from 1650 m to 30 km on a frigate, a cruiser and a battleship "
    + "with a microwarpdrive all end inside the weapon range", () => {
    const hulls = [{ speed: 360, mass: 1.1e6, inertia: 3.2 }, { speed: 250, mass: 1.2e7, inertia: 0.5 },
      { speed: 130, mass: 1e8, inertia: 0.12 }];
    for (const hull of hulls) {
      for (const range of [1650, 5000, 12000, 30000]) {
        const controller = { behaviorProfile: { ...VENDOR_PROFILE } };
        const seam = createFitPilotSeam({ requireGame: gameWith(controller).requireGame });
        assert.deepStrictEqual(seam.applyEngagement(PILOT, planOf([weapon(range)], hull)), { ok: true });
        const run = runChase({ profile: effectiveProfile(controller), weaponRange: range, startMeters: 55000,
          lockMeters: 45000, seconds: 240, pilot: { maxVelocity: hull.speed, mass: hull.mass, inertia: hull.inertia } });
        assert.notStrictEqual(run.firstShotAt, null, `${hull.speed} m/s, ${range} m`);
        const late = run.samples.slice(120);
        assert.ok(late.filter((s) => s.inRange).length > late.length * 0.8, `${hull.speed} m/s, ${range} m`);
      }
    }
  });

  test("ENG4 measure groups equal weapons; the plan replaces the spawn overrides that fix distance and speed and "
    + "keeps the others", () => {
    const { controller, plan, measured } = engagedController({ autoAggro: false, useChasePropulsion: true,
      syntheticChasePropulsionTier: "small", orbitDistanceMeters: 7500 });
    assert.deepStrictEqual(measured.ship.weapons.map((w) => [w.dps, w.rangeMeters]), [[30, 9000], [50, 2600]]);
    assert.deepStrictEqual(controller.behaviorOverrides, { autoAggro: false });
    const p = effectiveProfile(controller);
    assert.deepStrictEqual([p.orbitDistanceMeters, p.followRangeMeters, p.useChasePropulsion, p.useSdeChaseVelocity,
      p.chaseMaxVelocityMetersPerSecond], [plan.orbitMeters, plan.orbitMeters, false, true, 1800]);
    const seam = createFitPilotSeam({ requireGame: gameWith(null).requireGame });
    assert.deepStrictEqual(seam.applyEngagement(PILOT, plan), { ok: false, reason: "NO_CONTROLLER" });
  });

  test("ENG5 later behaviour keeps the distance: ambient aggro on and off, live battle, hunt attack; "
    + "a ship without a plan still gets the battle orbit", () => {
    const { controller, game, plan } = engagedController({});
    const keeps = (label) => {
      const p = effectiveProfile(controller);
      assert.deepStrictEqual([p.orbitDistanceMeters, p.useChasePropulsion, p.useSdeChaseVelocity],
        [plan.orbitMeters, false, true], label);
    };
    const { requireGame } = game;
    const rats = createAmbientRatSeam({ requireGame });
    assert.strictEqual(rats.setAggro(SYSTEM, [PILOT], true, 50000).changed, 1);
    keeps("ambient armed");
    assert.strictEqual(rats.setAggro(SYSTEM, [PILOT], false, 0).changed, 1);
    keeps("ambient passive");
    const spawn = createNpcSpawn({ requireGame, navyProfiles: {}, invaderProfiles: {}, data: liveProfiles });
    for (const targetMode of ["manual", "vendor"]) {
      assert.deepStrictEqual(spawn.engage(SYSTEM, [PILOT], [TARGET], { targetMode }), { ok: true });
      keeps(`battle ${targetMode}`);
      assert.strictEqual(controller.behaviorOverrides.autoAggro, true);
    }
    const hunt = createHuntScene({ requireGame, data: liveProfiles });
    assert.deepStrictEqual(hunt.attackTargets(SYSTEM, [PILOT], [TARGET]), { ok: true, failed: [] });
    keeps("hunt");

    const plain = { behaviorProfile: { ...VENDOR_PROFILE }, behaviorOverrides: {} };
    const other = createNpcSpawn({ requireGame: gameWith(plain).requireGame, navyProfiles: {}, invaderProfiles: {},
      data: liveProfiles });
    assert.deepStrictEqual(other.engage(SYSTEM, [PILOT], [TARGET]), { ok: true });
    assert.strictEqual(plain.behaviorOverrides.orbitDistanceMeters, 7500);
  });

  test("ENG6 runtime: one measure per spawn of a fitted pilot, counted and logged; off by config and a throwing seam "
    + "leave the pilot alone", () => {
    const build = (engagement) => {
      const lines = [];
      const applied = [];
      let measures = 0;
      let hooks = null;
      const rf = createRealFits({
        config: { enabled: true, profiles: { enabled: true, factions: "500010" },
          skills: { enabled: true, verifyPermille: 0, tolerancePermille: 50, maxCheckLogs: 1 }, engagement },
        logger: { log: (l) => lines.push(l) },
        loadCatalog: () => ({ ok: true, catalog: { get: (key) => (key === "f1" ? { prop: 1 } : null) } }),
        loadReference: () => ({ ok: true, reference: { get: () => null } }),
        doctrines: require("../../lib/realFits/data/doctrines"),
      });
      const seam = {
        checkBehaviorProfiles: () => ({ ok: true, missing: [] }), checkLootTables: () => ({ ok: true, missing: [] }),
        skillRecord: () => null, entityLoadout: (id) => ({ ok: true, loadoutId: id === 9 ? "other" : "lne_fit_f1" }),
        wrapSpawn: (h) => {
          hooks = h;
          return { ok: true, unwrap: () => {}, stats: () => ({}) };
        },
        measureEngagement: (entity) => {
          measures += 1;
          if (entity.broken) throw new Error("no weapons table");
          return { ok: true, ship: { ...FRIGATE, weapons: [weapon(2600)] } };
        },
        applyEngagement: (id, plan) => {
          applied.push([id, plan.chaseSpeed]);
          return id === 7 ? { ok: true, signature: "SIGNATURE_LOCKED" } : { ok: true };
        },
      };
      assert.deepStrictEqual(rf.startPilots({ ok: true, seam }), { ok: true, skills: "wrapped" });
      hooks.onSpawned({ itemID: 7 }, { itemID: 7 });
      hooks.onSpawned({ itemID: 8 }, { itemID: 8 });
      hooks.onSpawned({ itemID: 9 }, { itemID: 9 });
      hooks.onSpawned({ itemID: 10, broken: true }, { itemID: 10 });
      const s = rf.stats();
      return { lines: lines.filter((l) => l.startsWith("realFits engagement")), applied, measures,
        counts: [s["engagement.set"], s["engagement.skipped"], s["engagement.errors"]],
        signatureSkipped: s["engagement.signatureSkipped"] };
    };
    const on = build(CFG);
    assert.deepStrictEqual(on.applied, [[7, 900], [8, 900]]);
    assert.strictEqual(on.measures, 3);
    assert.deepStrictEqual(on.counts, [2, 1, 1]);
    assert.strictEqual(on.lines.length, 2, on.lines.join("\n"));
    assert.ok(on.lines[0].includes("fitKey=f1 range=2600"));
    assert.ok(on.lines[0].endsWith(" signatureSkipped=SIGNATURE_LOCKED"), on.lines[0]);
    assert.strictEqual(on.signatureSkipped, 1);
    const off = build({ ...CFG, enabled: false });
    assert.deepStrictEqual([off.applied, off.measures, off.counts], [[], 0, [0, 0, 0]]);
  });

  test("ENG7 vendor facts: the weapon range and controller lookups exist, each controller has its own base profile",
    () => {
      const read = (...rel) => fs.readFileSync(path.join(SRC, ...rel), "utf8");
      assert.ok(/module\.exports = \{[\s\S]*estimateNpcWeaponEffectiveRange,/.test(read("space", "npc",
        "npcEquipment.js")));
      assert.ok(/module\.exports = \{[\s\S]*getControllerByEntityID,/.test(read("space", "npc", "npcRegistry.js")));
      assert.ok(read("space", "runtime", "shipMotionKinematics.js").includes("_npcSdeChaseMaxVelocityMetersPerSecond"));
    });

  test("ENG8 signature of a microwarpdrive fit: own value outside chase, 6x in chase, recalculated values become the "
    + "new base, a copy of the read value is no new base, a second plan changes only the factor", () => {
    const { game, plan } = engagedController({});
    const seam = createFitPilotSeam({ requireGame: game.requireGame });
    const ship = { itemID: PILOT, signatureRadius: 40, _npcSdeChaseVelocityMode: "cruise" };
    assert.deepStrictEqual(seam.applyEngagement(PILOT, plan, ship), { ok: true });
    assert.strictEqual(ship.signatureRadius, 40);
    ship._npcSdeChaseVelocityMode = "chase";
    assert.strictEqual(ship.signatureRadius, 240);
    ship.signatureRadius = 50;
    assert.strictEqual(ship.signatureRadius, 300);
    const seen = ship.signatureRadius;
    ship.signatureRadius = seen;
    assert.strictEqual(ship.signatureRadius, 300);
    assert.strictEqual({ ...ship }.signatureRadius, 300);
    const getter = Object.getOwnPropertyDescriptor(ship, "signatureRadius").get;
    assert.deepStrictEqual(seam.applyEngagement(PILOT, plan, ship), { ok: true });
    assert.strictEqual(Object.getOwnPropertyDescriptor(ship, "signatureRadius").get, getter);
    assert.strictEqual(ship.signatureRadius, 300);
    assert.deepStrictEqual(seam.applyEngagement(PILOT, { ...plan, chaseSignaturePermille: 1000 }, ship), { ok: true });
    assert.strictEqual(ship.signatureRadius, 50);
    ship._npcSdeChaseVelocityMode = "cruise";
    assert.strictEqual(ship.signatureRadius, 50);

    const afterburner = { itemID: PILOT, signatureRadius: 40, _npcSdeChaseVelocityMode: "chase" };
    assert.deepStrictEqual(seam.applyEngagement(PILOT, planOf([weapon(2600)], { prop: 1 }), afterburner), { ok: true });
    assert.strictEqual(Object.getOwnPropertyDescriptor(afterburner, "signatureRadius").value, 40);
  });

  test("ENG9 vendor facts: the NPC loop switches the entity between chase and cruise, and the game's own turret "
    + "formula hits a chasing microwarpdrive pilot more often with the bloom than without", () => {
    const loop = fs.readFileSync(path.join(SRC, "space", "npc", "npcBehaviorLoop.js"), "utf8");
    assert.ok(loop.includes("entity._npcSdeChaseVelocityMode = normalizedMode;"));
    assert.ok(loop.includes('const normalizedMode = mode === "chase" ? "chase" : "cruise";'));
    const { resolveTurretShot } = loadTurrets();
    const { game, plan } = engagedController({});
    const seam = createFitPilotSeam({ requireGame: game.requireGame });
    const pirate = { itemID: PILOT, signatureRadius: 40, radius: 20, _npcSdeChaseVelocityMode: "chase",
      position: { x: 10000, y: 0, z: 0 }, velocity: { x: 0, y: 1800, z: 0 } };
    const player = { itemID: TARGET, radius: 20, position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } };
    const shot = () => resolveTurretShot({ attackerEntity: player, targetEntity: pirate, randomValue: 0.5,
      weaponSnapshot: { rawShotDamage: { em: 0, thermal: 0, kinetic: 10, explosive: 0 }, trackingSpeed: 0.05,
        optimalSigRadius: 40, optimalRange: 20000, falloff: 5000 } }).chanceToHit;
    assert.deepStrictEqual(seam.applyEngagement(PILOT, { ...plan, chaseSignaturePermille: 1000 }, pirate), { ok: true });
    const plain = shot();
    assert.deepStrictEqual(seam.applyEngagement(PILOT, plan, pirate), { ok: true });
    const bloomed = shot();
    assert.ok(bloomed > plain && bloomed > 0.5 && plain < 0.01, `${plain} -> ${bloomed}`);
  });
};

function loadTurrets() {
  const file = path.join(SRC, "space", "combat", "laserTurrets.js");
  const native = createRequire(file);
  const standIns = {
    "common/random.js": { random: () => 0.5 },
    "space/combat/weaponDogma.js": { DEFAULT_TURRET_OPTIMAL_SIG_RADIUS: 40000 },
    "space/combat/damage.js": {
      normalizeDamageVector: (v) => ({ em: 0, thermal: 0, kinetic: 0, explosive: 0, ...v }),
      sumDamageVector: (v) => v.em + v.thermal + v.kinetic + v.explosive,
    },
  };
  const localRequire = (request) => {
    if (request === "path") return path;
    const rel = path.relative(SRC, native.resolve(request)).split(path.sep).join("/");
    return standIns[rel] || native(request);
  };
  const mod = { exports: {} };
  vm.compileFunction(fs.readFileSync(file, "utf8"), ["exports", "require", "module", "__filename", "__dirname"],
    { filename: file })(mod.exports, localRequire, mod, file, path.dirname(file));
  return mod.exports;
}
