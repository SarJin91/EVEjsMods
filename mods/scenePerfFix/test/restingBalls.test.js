"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { createRestingFilter, createStats, isRestingBall, checkSources } = require("../lib/restingBalls");
const { createState, patchExports, probeMessage } = require("../loader");
const { loadConfig } = require("../config");

function freshModule(file) {
  const prior = require.cache[file];
  delete require.cache[file];
  try {
    return require(file);
  } finally {
    if (prior) require.cache[file] = prior;
    else delete require.cache[file];
  }
}

function lcg(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 8) / 0x1000000;
  };
}

function vec(x, y, z) {
  return { x, y, z };
}

function unitOf(v) {
  const l = Math.sqrt((v.x * v.x) + (v.y * v.y) + (v.z * v.z));
  return vec(v.x / l, v.y / l, v.z / l);
}

function buildScene(engine) {
  const rnd = lcg(20261218);
  const balls = [];
  const point = () => vec((rnd() - 0.5) * 40000, (rnd() - 0.5) * 40000, (rnd() - 0.5) * 40000);
  for (let i = 0; i < 40; i += 1) {
    balls.push({
      itemID: 1000 + i, kind: i % 4 === 0 ? "container" : "wreck", mode: "STOP", radius: 20,
      position: point(), velocity: vec(0, 0, 0), direction: unitOf(vec(rnd() + 0.1, rnd() - 0.5, rnd() - 0.5)),
    });
  }
  for (let i = 0; i < 3; i += 1) {
    balls.push({
      itemID: 2000 + i, kind: "wreck", mode: "STOP", radius: 20,
      position: point(), velocity: vec(0.0004 * (i + 1), -0.0002, 0.0001), direction: vec(1, 0, 0),
    });
  }
  balls.push({ itemID: 2100, kind: "wreck", mode: "STOP", position: vec(-0, 5, 7), velocity: vec(0, 0, 0), direction: vec(0, 1, 0) });
  balls.push({ itemID: 2101, kind: "wreck", mode: "STOP", position: vec(3, 5, 7), velocity: vec(0, -0, 0), direction: vec(0, 0, 1) });
  const ship = (itemID, extra) => ({
    itemID, kind: "ship", mass: 13_000_000, inertia: 0.9, maxVelocity: 250, radius: 40, speedFraction: 1,
    position: point(), velocity: vec(0, 0, 0), direction: vec(1, 0, 0), ...extra,
  });
  balls.push(ship(3000, { mode: "GOTO", targetPoint: vec(50000, 0, 0) }));
  balls.push(ship(3001, { mode: "ORBIT", targetEntityID: 1001, orbitDistance: 2500 }));
  balls.push(ship(3002, { mode: "FOLLOW", targetEntityID: 1004, followRange: 1000 }));
  const struck = balls[2];
  balls.push({
    itemID: 4000, kind: "missile", mode: "MISSILE", targetEntityID: struck.itemID, effectStamp: 0,
    mass: 1000, inertia: 1, maxVelocity: 4000, speedFraction: 1, radius: 1, expiresAtMs: 1e12,
    position: vec(struck.position.x + 12000, struck.position.y, struck.position.z), velocity: vec(0, 0, 0), direction: vec(-1, 0, 0),
  });
  for (const ball of balls) engine.seedBallSlots(ball);
  const byID = new Map(balls.map((ball) => [ball.itemID, ball]));
  const log = [];
  const park = {
    balls: [...balls],
    currentTime: 0,
    endSimTimeMs: 0,
    moribundBalls: [],
    getBall: (id) => byID.get(id) || null,
    isInDeadBubble: () => false,
    rebox: (ball) => log.push(["rebox", park.currentTime, ball.itemID]),
    removeBall: (ball, details) => log.push(["remove", park.currentTime, ball.itemID, details.reason]),
    onMissileHit: (missile, target) => {
      log.push(["hit", park.currentTime, missile.itemID, target.itemID]);
      target.mode = "GOTO";
      target.targetPoint = vec(target.position.x, target.position.y + 5000, target.position.z);
      target.speedFraction = 1;
      target.maxVelocity = 50;
    },
  };
  return { engine, park, balls, byID, log, results: [] };
}

function runTick(scene, tick) {
  const { engine, park, byID } = scene;
  if (tick === 6) {
    const nudged = byID.get(1010);
    nudged.maxVelocity = 100;
    engine.gotoDirection(nudged, vec(0, 0, 1));
  }
  if (tick === 8) {
    const tractored = byID.get(1011);
    engine.setBallVelocity(tractored, vec(30, 0, 0));
  }
  engine.bringOutTheDeads(park, (ball) => {
    park.balls = park.balls.filter((b) => b !== ball);
    byID.delete(ball.itemID);
  }, park.currentTime);
  scene.results.push(engine.evolve(park));
  park.currentTime += 1;
  park.endSimTimeMs += 1000;
}

function snapshotOf(scene) {
  return {
    balls: scene.balls,
    log: scene.log,
    results: scene.results,
    moribund: scene.park.moribundBalls,
    inEvolve: scene.park.inEvolve,
  };
}

module.exports = ({ test, serverSrc }) => {
  const evolveFile = path.join(serverSrc, "space/destiny/simulation/evolve.js");
  const config = loadConfig({ env: {}, settingsPath: path.join(__dirname, "missing.json") });

  test("resting-balls: N ticks on the real evolve.js are bit-identical with and without the filter", () => {
    const vanilla = buildScene(freshModule(evolveFile));
    const patchedEngine = freshModule(evolveFile);
    const stats = createStats();
    patchedEngine.evolve = createRestingFilter(patchedEngine.evolve, stats);
    const patched = buildScene(patchedEngine);
    const nudgedStart = { ...patched.byID.get(1010).position };
    const tractoredStart = { ...patched.byID.get(1011).position };
    const struckStart = { ...patched.byID.get(1002).position };
    for (let tick = 0; tick < 30; tick += 1) {
      runTick(vanilla, tick);
      runTick(patched, tick);
      assert.deepStrictEqual(snapshotOf(patched), snapshotOf(vanilla), `tick ${tick}`);
      assert.strictEqual(patched.park.balls.length, vanilla.park.balls.length);
    }
    assert.ok(stats.skipped > 30 * 20, `resting balls skipped: ${stats.skipped}`);
    assert.strictEqual(stats.errors, 0);
    assert.ok(patched.log.some((entry) => entry[0] === "hit"), "the missile hit its resting target");
    assert.notDeepStrictEqual(patched.byID.get(1010).position, nudgedStart, "a ball given a goto moves");
    assert.notDeepStrictEqual(patched.byID.get(1011).position, tractoredStart, "a ball given a velocity moves");
    assert.notDeepStrictEqual(patched.byID.get(1002).position, struckStart, "the struck ball moves after the hit");
  });

  test("resting-balls: only exact rest qualifies", () => {
    const engine = freshModule(evolveFile);
    const rest = () => engine.seedBallSlots({ itemID: 1, mode: "STOP", position: vec(1, 2, 3), velocity: vec(0, 0, 0), direction: vec(1, 0, 0) });
    assert.strictEqual(isRestingBall(rest()), true);
    assert.strictEqual(isRestingBall({ itemID: 1, mode: "STOP", position: vec(1, 2, 3), velocity: vec(0, 0, 0) }), false, "no slots yet");
    const cases = {
      tiny: (b) => { b.velocity = vec(1e-12, 0, 0); },
      oldTiny: (b) => { b.oldVelocity = vec(0, 0, 1e-12); },
      negativeZeroVelocity: (b) => { b.velocity = vec(0, -0, 0); },
      negativeZeroPosition: (b) => { b.position = vec(-0, 2, 3); b.oldPosition = vec(-0, 2, 3); },
      moved: (b) => { b.oldPosition = vec(1, 2, 3.0000001); },
      turned: (b) => { b.oldDirection = vec(0, 1, 0); },
      target: (b) => { b.targetEntityID = 5; },
      missile: (b) => { b.kind = "missile"; },
      fuse: (b) => { b.proximityFuseRange = 500; },
      goto: (b) => { b.mode = "GOTO"; },
      warp: (b) => { b.mode = "WARP"; },
      moribund: (b) => { b.isMoribund = true; },
      aliased: (b) => { b.oldPosition = b.position; },
      extraKey: (b) => { b.position = { x: 1, y: 2, z: 3, w: 0 }; },
      stringy: (b) => { b.position = { x: "1", y: 2, z: 3 }; },
      noHeading: (b) => { b.direction = vec(0, 0, 0); b.oldDirection = vec(0, 0, 0); },
    };
    for (const [name, change] of Object.entries(cases)) {
      const ball = rest();
      change(ball);
      assert.strictEqual(isRestingBall(ball), false, name);
    }
  });

  test("resting-balls: a followed ball is evolved, park.balls is restored even when Evolve throws", () => {
    const seen = [];
    const stats = createStats();
    const filter = createRestingFilter((park) => { seen.push(park.balls.map((b) => b.itemID)); return { evolved: park.balls.length }; }, stats);
    const engine = freshModule(evolveFile);
    const a = engine.seedBallSlots({ itemID: 1, mode: "STOP", position: vec(1, 0, 0), velocity: vec(0, 0, 0), direction: vec(1, 0, 0) });
    const b = engine.seedBallSlots({ itemID: 2, mode: "STOP", position: vec(9, 0, 0), velocity: vec(0, 0, 0), direction: vec(1, 0, 0) });
    const f = { itemID: 3, mode: "FOLLOW", targetEntityID: 2 };
    const balls = [a, b, f];
    const park = { balls, isInDeadBubble: () => false };
    assert.deepStrictEqual(filter(park), { evolved: 3 });
    assert.deepStrictEqual(seen, [[2, 3]]);
    assert.strictEqual(park.balls, balls);
    const failing = createRestingFilter(() => { throw new Error("boom"); }, createStats());
    assert.throws(() => failing(park), /boom/);
    assert.strictEqual(park.balls, balls);
    seen.length = 0;
    filter({ balls, collide: () => null });
    assert.deepStrictEqual(seen, [[1, 2, 3]], "a collision hook turns the filter off");
  });

  test("resting-balls: carbonengine ballpark cases pass with the filter on", () => {
    const engine = require(evolveFile);
    const original = engine.evolve;
    const stats = createStats();
    engine.evolve = createRestingFilter(original, stats);
    const cases = [];
    try {
      require("./destinyBallpark.test.js")({ test: (name, fn) => cases.push([name, fn]), serverSrc });
      for (const [name, fn] of cases) {
        try {
          fn();
        } catch (error) {
          error.message = `${name}: ${error.message}`;
          throw error;
        }
      }
    } finally {
      engine.evolve = original;
    }
    assert.ok(cases.length >= 5);
    assert.ok(stats.calls > 0);
  });

  test("resting-balls: loader wraps the real evolve.js once; changed vendor source = DRIFT, Evolve untouched", () => {
    assert.deepStrictEqual(checkSources(evolveFile), { ok: true }, "fingerprint matches the vendor evolve.js");
    const engine = freshModule(evolveFile);
    const original = engine.evolve;
    const state = createState(config);
    state.gameSeen = true;
    assert.strictEqual(patchExports("evolve", engine, state, evolveFile), true);
    assert.notStrictEqual(engine.evolve, original);
    const wrapped = engine.evolve;
    patchExports("evolve", engine, state, evolveFile);
    assert.strictEqual(engine.evolve, wrapped, "idempotent");
    assert.strictEqual(state.patched.evolve, true);

    const drifted = freshModule(evolveFile);
    const driftedOriginal = drifted.evolve;
    const driftState = createState(config);
    driftState.gameSeen = true;
    driftState.patched.engine = true;
    driftState.patched.registry = true;
    patchExports("evolve", drifted, driftState, path.join(__dirname, "missing", "evolve.js"));
    assert.strictEqual(drifted.evolve, driftedOriginal);
    assert.strictEqual(driftState.refused.evolve, true);
    assert.ok(/^DRIFT: .*evolve\.js unreadable/.test(probeMessage(driftState)), probeMessage(driftState));

    const off = freshModule(evolveFile);
    const offOriginal = off.evolve;
    const offState = createState({ ...config, skipRestingBalls: false });
    patchExports("evolve", off, offState, evolveFile);
    assert.strictEqual(off.evolve, offOriginal, "flag off leaves Evolve alone");
  });
};
