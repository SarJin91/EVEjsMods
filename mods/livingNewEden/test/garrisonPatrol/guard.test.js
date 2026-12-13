"use strict";

const assert = require("node:assert");

const { GUARD_PHASES, orbitMetersOf, guardPoint, withinLeash, beyondLeash, anchorAttacks, decideGuardStep }
  = require("../../lib/garrisonPatrol/guard");

const PARAMS = Object.freeze({ reacquireGraceMs: 20000, exitGraceMs: 30000, maxLiveMs: 0 });
const TOWER = Object.freeze({ itemId: 9001, position: { x: 3e9, y: 4e9, z: 0 }, radiusMeters: 30000 });
const MARGIN = 5000;
const LEASH = 150000;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const at = (from, dx) => ({ x: from.x + dx, y: from.y, z: from.z });

function entryOf(extra = {}) {
  return { phase: GUARD_PHASES.GUARD_ORBIT, phaseSince: 0, liveSince: 0, absentSince: null, noTargetSince: null,
    spawnConfirmed: true, ...extra };
}
const facts = (now, extra = {}) => ({ now, sceneLoaded: true, present: true, hostilesOnGrid: [], beyondLeash: [],
  ownAlive: [{ entityId: 1, inWarp: false, position: at(TOWER.position, 40000) }], ...extra });

module.exports = ({ test }) => {
  test("GG1 guard orbit point lies outside the force field plus margin, along the sun-tower line", () => {
    const point = guardPoint(TOWER, MARGIN);
    const r = orbitMetersOf(TOWER, MARGIN);
    assert.strictEqual(r, 35000);
    assert.ok(Math.abs(dist(point, TOWER.position) - r) < 1e-3, JSON.stringify(point));
    assert.ok(dist(point, TOWER.position) >= TOWER.radiusMeters + MARGIN - 1e-3);
    assert.ok(dist(point, { x: 0, y: 0, z: 0 }) > dist(TOWER.position, { x: 0, y: 0, z: 0 }), "away from the sun");
    const bare = guardPoint({ position: { x: 0, y: 0, z: 0 }, radiusMeters: null }, MARGIN);
    assert.deepStrictEqual(bare, { x: MARGIN, y: 0, z: 0 }, "no radius, anchor at origin -> margin along X");
    assert.strictEqual(guardPoint({ position: null }, MARGIN), null);
  });

  test("GG2 leash: a ship past leashMeters from the tower is sent back to orbit, no target -> orbit after "
    + "reacquireGraceMs", () => {
    const far = { entityId: 2, inWarp: false, position: at(TOWER.position, LEASH + 1) };
    const near = { entityId: 1, inWarp: false, position: at(TOWER.position, LEASH) };
    assert.deepStrictEqual(beyondLeash([far, near, { ...far, entityId: 3, inWarp: true }], TOWER.position, LEASH), [2]);
    assert.strictEqual(withinLeash(at(TOWER.position, LEASH), TOWER.position, LEASH), true);
    assert.strictEqual(withinLeash(at(TOWER.position, LEASH + 1), TOWER.position, LEASH), false);

    const engaged = entryOf({ phase: GUARD_PHASES.ENGAGED });
    let d = decideGuardStep(engaged, facts(1000, { hostilesOnGrid: [77], beyondLeash: [2] }), PARAMS);
    assert.deepStrictEqual(d.actions, [{ type: "orbit", ids: [2], leash: true }]);
    assert.strictEqual(d.phase, GUARD_PHASES.ENGAGED);

    d = decideGuardStep(engaged, facts(1000), PARAMS);
    assert.deepStrictEqual([d.phase, d.noTargetSince, d.actions], [GUARD_PHASES.ENGAGED, 1000, []]);
    d = decideGuardStep({ ...engaged, noTargetSince: 1000 }, facts(1000 + PARAMS.reacquireGraceMs), PARAMS);
    assert.deepStrictEqual([d.phase, d.actions], [GUARD_PHASES.GUARD_ORBIT, [{ type: "orbit", ids: null,
      leash: false }]]);

    d = decideGuardStep(entryOf(), facts(5000, { hostilesOnGrid: [77, 78] }), PARAMS);
    assert.deepStrictEqual([d.phase, d.actions], [GUARD_PHASES.ENGAGED, [{ type: "attack", targets: [77, 78] }]]);
  });

  test("GG3 guard ends like a patrol: scene gone, wiped, unobserved after exitGraceMs", () => {
    assert.strictEqual(decideGuardStep(entryOf(), facts(1, { sceneLoaded: false }), PARAMS).end.reason, "SCENE_GONE");
    assert.strictEqual(decideGuardStep(entryOf(), facts(1, { ownAlive: [] }), PARAMS).end.reason, "WIPED");
    const gone = decideGuardStep(entryOf({ absentSince: 0 }), facts(PARAMS.exitGraceMs, { present: false }), PARAMS);
    assert.strictEqual(gone.end.reason, "UNOBSERVED");
  });

  test("GG4 anchor gone: the fight goes on until no target is left or anchorGoneMaxMs passed", () => {
    const params = { ...PARAMS, anchorGoneMaxMs: 60000 };
    const engaged = entryOf({ phase: GUARD_PHASES.ENGAGED });
    const step = (now, targets, since) => decideGuardStep(engaged, facts(now, { hostilesOnGrid: targets,
      anchorGoneSince: since }), params).end;
    assert.strictEqual(step(1000, [], null), null, "a standing tower keeps its guard");
    assert.strictEqual(step(60999, [77], 1000), null);
    assert.deepStrictEqual([step(61000, [77], 1000), step(1000, [], 1000)],
      [{ reason: "ANCHOR_GONE" }, { reason: "ANCHOR_GONE" }]);
  });

  test("GG5 anchorAttacks: only a total that changed since the previous read counts, for windowMs after the hit; a "
    + "failed read adds nobody and still ages the old hits", () => {
    const WINDOW = 60000;
    const read = (lastHitAgoMs, rows) => ({ ok: true, lastHitAgoMs,
      attackers: rows.map(([characterId, damage]) => ({ characterId, damage })) });
    const first = anchorAttacks({ totals: null, hitAt: new Map() }, read(0, [[101, 50]]), 1000, WINDOW);
    assert.deepStrictEqual([...first.hitAt], [], "the first read is the baseline");
    const hit = anchorAttacks(first, read(400, [[101, 50], [102, 5]]), 2000, WINDOW);
    assert.deepStrictEqual([...hit.hitAt], [[102, 1600]]);
    const failed = anchorAttacks(hit, null, 61599, WINDOW);
    assert.deepStrictEqual([[...failed.hitAt], failed.totals], [[[102, 1600]], hit.totals]);
    assert.deepStrictEqual([...anchorAttacks(failed, { ok: false }, 61600, WINDOW).hitAt], []);
    assert.deepStrictEqual([...anchorAttacks(hit, read(WINDOW, [[101, 90]]), 90000, WINDOW).hitAt], []);
  });
};
