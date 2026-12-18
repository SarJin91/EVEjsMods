"use strict";

// Expected values are taken from carbonengine/destiny python/destiny/test/ballpark
// (MIT, Copyright (c) 2026 CCP Games); source and licence are in CREDITS.md.

const assert = require("node:assert");
const path = require("node:path");

const PLACES = 4;

function spaceBall(itemID, position = { x: 0, y: 0, z: 0 }, velocity = { x: 0, y: 0, z: 0 }) {
  return {
    itemID,
    mass: 13_000_000,
    inertia: 0.9,
    maxVelocity: 10,
    radius: 2,
    speedFraction: 0.95,
    isMassive: true,
    mode: "STOP",
    position: { ...position },
    velocity: { ...velocity },
  };
}

// The CCP park starts at time 0 and its clock advances once per Evolve; the
// EveJS orbit axis reads currentTime, so every case shares this clock.
function createPark(engine, balls) {
  for (const ball of balls) {
    engine.seedBallSlots(ball);
  }
  const byID = new Map(balls.map((ball) => [ball.itemID, ball]));
  return { balls, currentTime: 0, getBall: (id) => byID.get(id) || null };
}

function evolveAndRead(engine, park, read, steps) {
  const samples = [];
  for (let i = 0; i < steps; i += 1) {
    engine.evolve(park);
    park.currentTime += 1;
    const v = read();
    samples.push([v.x, v.y, v.z]);
  }
  return samples;
}

function roundTo(value, places) {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor + 0;
}

function assertPointsAlmostEqual(actual, expected, label) {
  assert.strictEqual(actual.length, expected.length, `${label}: point count`);
  for (let i = 0; i < expected.length; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      assert.strictEqual(
        roundTo(actual[i][j], PLACES),
        roundTo(expected[i][j], PLACES),
        `${label}: point ${i} ${JSON.stringify(actual[i])} != ${JSON.stringify(expected[i])} up to ${PLACES} places`,
      );
    }
  }
}

module.exports = ({ test, serverSrc }) => {
  const engine = require(path.join(serverSrc, "space/destiny/simulation/evolve.js"));

  test("TestGoto.test_goto_direction", () => {
    const ball = spaceBall(1);
    const park = createPark(engine, [ball]);
    engine.gotoDirection(ball, { x: 10, y: 20, z: 30 });
    const locations = evolveAndRead(engine, park, () => ball.position, 10);
    assertPointsAlmostEqual(locations, [
      [0.10547716886968704, 0.21095433773937408, 0.31643150660906116],
      [0.4103055632728434, 0.8206111265456868, 1.2309166898185293],
      [0.8981544513244618, 1.7963089026489236, 2.6944633539733838],
      [1.5540309048233936, 3.108061809646787, 4.662092714470173],
      [2.364170207183284, 4.728340414366568, 7.0925106215498435],
      [3.315935239079564, 6.631870478159128, 9.947805717238685],
      [4.397724106363411, 8.795448212726821, 13.19317231909023],
      [5.598885335041164, 11.197770670082328, 16.796656005123484],
      [6.909640013429747, 13.819280026859493, 20.728920040289236],
      [8.321010312379675, 16.64202062475935, 24.96303093713902],
    ], "test_goto_direction");
  });

  test("TestStop.test_stop_ball_in_goto_mode", () => {
    const ball = spaceBall(1, undefined, { x: 10, y: 20, z: 30 });
    const park = createPark(engine, [ball]);
    engine.stopBall(ball);
    const velocities = evolveAndRead(engine, park, () => ball.velocity, 10);
    assertPointsAlmostEqual(velocities, [
      [9.180806045144438, 15.959158171933325, 27.542418135433316],
      [8.428719963856068, 12.73473647783931, 25.286159891568197],
      [7.738244319699939, 10.161783686386327, 23.21473295909981],
      [7.104332022910581, 8.108675658000553, 21.312996068731735],
      [6.522349438265067, 6.470381869546817, 19.567048314795194],
      [5.9880425151368355, 5.163092384445365, 17.9641275454105],
      [5.497505692155016, 4.119930400983397, 16.49251707646504],
      [5.047153349175273, 3.2875310463325356, 15.141460047525813],
      [4.633693597887935, 2.6233113981781195, 13.901080793663798],
      [4.254104219483663, 2.0932920768880083, 12.762312658450982],
    ], "test_stop_ball_in_goto_mode");
  });

  test("TestFollow.test_follow_stopped_ball", () => {
    const follower = spaceBall(1);
    const leader = spaceBall(2, { x: 100, y: 200, z: 300 });
    const park = createPark(engine, [follower, leader]);
    follower.mode = "FOLLOW";
    follower.targetEntityID = leader.itemID;
    follower.followRange = 1;
    const locations = evolveAndRead(engine, park, () => follower.position, 10);
    assertPointsAlmostEqual(locations, [
      [0.10547716886968704, 0.21095433773937408, 0.3164315066090625],
      [0.41030556327284373, 0.8206111265456875, 1.2309166898185306],
      [0.8981544513244621, 1.7963089026489243, 2.694463353973384],
      [1.5540309048233925, 3.108061809646785, 4.662092714470175],
      [2.364170207183283, 4.728340414366566, 7.092510621549848],
      [3.3159352390795633, 6.631870478159127, 9.94780571723868],
      [4.397724106363411, 8.795448212726821, 13.193172319090223],
      [5.59888533504116, 11.19777067008232, 16.796656005123477],
      [6.909640013429743, 13.819280026859486, 20.72892004028922],
      [8.321010312379672, 16.642020624759343, 24.963030937139006],
    ], "test_follow_stopped_ball");
  });

  test("TestWarp.test_warpto", () => {
    const ball = spaceBall(1, undefined, { x: 1, y: 2, z: 3 });
    const park = createPark(engine, [ball]);
    assert.deepStrictEqual(engine.warpTo(ball, { x: 100000, y: 200000, z: 300000 }), { warp: true });
    const locations = evolveAndRead(engine, park, () => {
      assert.strictEqual(ball.mode, "WARP");
      return ball.position;
    }, 10);
    assertPointsAlmostEqual(locations, [
      [1.0639340706602571, 2.1278681413205143, 3.1918022119807685],
      [2.248703156860341, 4.497406313720682, 6.746109470581021],
      [3.544408527173739, 7.088817054347478, 10.633225581521215],
      [4.941962348268478, 9.883924696536956, 14.825887044805434],
      [6.433021256625409, 12.866042513250818, 19.299063769876224],
      [8.00992537202119, 16.01985074404238, 24.029776116063566],
      [9.665642306989863, 19.331284613979726, 28.99692692096958],
      [11.393715762995505, 22.78743152599101, 34.18114728898651],
      [13.188218337575332, 26.376436675150664, 39.56465501272599],
      [15.043708197493105, 30.08741639498621, 45.13112459247932],
    ], "test_warpto");
  });

  test("TestOldOrbit.test_orbit_ball", () => {
    const orbitee = spaceBall(1);
    const orbiter = spaceBall(2, { x: 5, y: 0, z: 0 });
    const park = createPark(engine, [orbitee, orbiter]);
    orbiter.mode = "ORBIT";
    orbiter.targetEntityID = orbitee.itemID;
    orbiter.followRange = 1;
    const locations = evolveAndRead(engine, park, () => orbiter.position, 10);
    assertPointsAlmostEqual(locations, [
      [5.0, 0.0, 0.3946594280372685],
      [4.968965087530276, -0.014060509698578017, 1.533749375235321],
      [4.7948197558341885, -0.09342506603769896, 3.3353413772468783],
      [4.303462228867957, -0.3182911817228117, 5.664861650309143],
      [3.341010762290748, -0.7601346870799338, 8.325917825178466],
      [1.826888038965309, -1.4570571575293851, 11.103680716692217],
      [-0.25072581197636695, -2.415534207332392, 13.808614450861453],
      [-2.860769892110699, -3.6221094985835713, 16.289471089613752],
      [-5.948838546575331, -5.052297043579673, 18.42935795458875],
      [-9.447930869309866, -6.675507070626672, 20.138672333159825],
    ], "test_orbit_ball");
  });
};
