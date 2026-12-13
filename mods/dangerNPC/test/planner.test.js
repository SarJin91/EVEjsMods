"use strict";

const assert = require("node:assert/strict");

const { planFleet, emptyState } = require("../lib/fleet/planner");

const PARAMS = Object.freeze({
  primaryMaxRangeMeters: 150000, tackleLeashMeters: 30000, neutMinCapPermille: 100, logiMinNeedPermille: 50,
  logiFollowRangeMeters: 15000, roles: Object.freeze({ focusFire: true, tackle: true, neut: true, logistics: true }),
});

const at = (x) => ({ x, y: 0, z: 0 });

function fleetA(overrides = {}) {
  const base = [
    { entityId: 101, role: "dps", alive: true, pos: at(0), radius: 100, armorDamage: 0.2, kind: "ship" },
    { entityId: 102, role: "dps", alive: true, pos: at(1000), radius: 100, armorDamage: 0.4, kind: "ship" },
    { entityId: 103, role: "tackle", alive: true, pos: at(2000), radius: 50, kind: "ship" },
    { entityId: 104, role: "neut", alive: true, pos: at(1500), radius: 50, kind: "ship" },
    { entityId: 105, role: "logistics", alive: true, pos: at(500), radius: 100, repFamily: "remoteArmor",
      repRangeMeters: 10000, armorDamage: 0.9, kind: "ship" },
  ];
  return base.map((member) => ({ ...member, ...(overrides[member.entityId] || {}) }));
}

function fleetB(overrides = {}) {
  const base = [
    { entityId: 201, alive: true, pos: at(20000), radius: 100, kind: "ship", hpRatio: 0.9, capRatio: 0.5 },
    { entityId: 202, alive: true, pos: at(21000), radius: 100, kind: "ship", hpRatio: 0.3, capRatio: 0, armorDamage: 0.95 },
    { entityId: 203, alive: true, pos: at(22000), radius: 100, kind: "ship", hpRatio: 0.8, capRatio: 0.9 },
  ];
  return base.map((enemy) => ({ ...enemy, ...(overrides[enemy.entityId] || {}) }));
}

const targetOf = (orders, entityId) => (orders.find((order) => order.entityId === entityId) || {}).targetId;

module.exports = ({ test }) => {
  test("dps focus the most damaged enemy and switch when it dies", () => {
    const first = planFleet({ members: fleetA(), enemies: fleetB() }, emptyState(), PARAMS);
    assert.equal(first.state.primaryId, 202);
    assert.equal(targetOf(first.attack, 101), 202);
    assert.equal(targetOf(first.attack, 102), 202);
    const second = planFleet({ members: fleetA(), enemies: fleetB({ 202: { alive: false } }) }, first.state, PARAMS);
    assert.equal(second.state.primaryId, 203);
    assert.equal(targetOf(second.attack, 101), 203);
    assert.equal(targetOf(second.attack, 102), 203);
  });

  test("enemy logistics outranks a more damaged enemy", () => {
    const result = planFleet({ members: fleetA(), enemies: fleetB({ 201: { role: "logistics" } }) }, emptyState(), PARAMS);
    assert.equal(result.state.primaryId, 201);
  });

  test("tackle holds its target after the primary changes until it leaves the leash", () => {
    const first = planFleet({ members: fleetA(), enemies: fleetB() }, emptyState(), PARAMS);
    assert.equal(targetOf(first.attack, 103), 202);
    const fled = fleetB({ 202: { pos: at(160000) } });
    const second = planFleet({ members: fleetA({ 103: { pos: at(150000) } }), enemies: fled }, first.state, PARAMS);
    assert.equal(second.state.primaryId, 203);
    assert.equal(second.state.tackleHold.get(103), 202);
    assert.equal(targetOf(second.attack, 103), undefined);
    assert.equal(targetOf(second.attack, 101), 203);
    const gone = fleetB({ 202: { pos: at(200000) } });
    const third = planFleet({ members: fleetA({ 103: { pos: at(150000) } }), enemies: gone }, second.state, PARAMS);
    assert.equal(third.state.tackleHold.get(103), 203);
    assert.equal(targetOf(third.attack, 103), 203);
  });

  test("neut leaves a dry primary for the enemy with the most capacitor", () => {
    const result = planFleet({ members: fleetA(), enemies: fleetB() }, emptyState(), PARAMS);
    assert.equal(result.state.primaryId, 202);
    assert.equal(targetOf(result.attack, 104), 203);
    const charged = planFleet({ members: fleetA(), enemies: fleetB({ 202: { capRatio: 0.4 } }) }, emptyState(), PARAMS);
    assert.equal(targetOf(charged.attack, 104), 202);
  });

  test("logistics repairs the most damaged own member, never an enemy or itself", () => {
    const result = planFleet({ members: fleetA(), enemies: fleetB() }, emptyState(), PARAMS);
    assert.equal(targetOf(result.reps, 105), 102);
    assert.equal(targetOf(result.follow, 105), 101);
    const healthy = { 101: { armorDamage: 0 }, 102: { armorDamage: 0.01 } };
    const idle = planFleet({ members: fleetA(healthy), enemies: fleetB() }, result.state, PARAMS);
    assert.equal(targetOf(idle.reps, 105), 0);
  });

  test("a second plan on the first result yields no changes", () => {
    const view = { members: fleetA(), enemies: fleetB() };
    const first = planFleet(view, emptyState(), PARAMS);
    assert.ok(first.attack.length > 0);
    const again = planFleet(view, first.state, PARAMS);
    assert.deepEqual(again.attack, []);
    assert.deepEqual(again.follow, []);
    assert.deepEqual(again.reps, []);
  });

  test("focusFire off gives dps no orders", () => {
    const params = { ...PARAMS, roles: { ...PARAMS.roles, focusFire: false } };
    const result = planFleet({ members: fleetA(), enemies: fleetB() }, emptyState(), params);
    assert.equal(targetOf(result.attack, 101), undefined);
    assert.equal(targetOf(result.attack, 103), 202);
  });
};
