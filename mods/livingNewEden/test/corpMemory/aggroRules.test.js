"use strict";

const assert = require("node:assert");

const { aggroSettingsOf, planScene, parseOperatorKinds } = require("../../lib/corpMemory/aggroRules");

const CORP_A = 1000125;
const CORP_B = 1000126;
const NOW = 1760000000000;
const SHIP = 9007;

const pos = (x) => ({ x, y: 0, z: 0 });

function settings(over = {}) {
  const parsed = aggroSettingsOf({ corpMemory: { aggroEnabled: true, aggroHighsecEnabled: true, aggroMinTier: "HOSTILE",
    aggroEveryMs: 3000, aggroMaxPlayersPerPass: 16, aggroMaxOwnersPerPlayer: 16, aggroMaxOrdersPerPass: 32,
    aggroMaxScan: 128, aggroRangeMeters: 300000, aggroYieldMs: 600000, aggroMaxTracked: 512,
    aggroExcludeOperatorKinds: "lneTraffic,lneBounty", ...over } });
  assert.ok(parsed.ok, JSON.stringify(parsed));
  return parsed.settings;
}

function npc(entityId, over = {}) {
  return { entityId, ownerId: CORP_A, operatorKind: null, npcEntityType: "npc", paused: false, position: pos(0),
    currentTargetId: 0, grudgeTargetId: 0, foreignOrder: false, ...over };
}

function player(characterId, entityId, x, over = {}) {
  return { characterId, entityId, position: pos(x), capsule: false, cloaked: false, ...over };
}

function grudgesOf(entries) {
  return new Map(entries.map(([cid, owners]) => [cid, new Map(owners)]));
}

function plan(over) {
  return planScene({ npcs: [], players: [player(7, SHIP, 1000)], grudges: grudgesOf([[7, [[CORP_A, 50]]]]),
    tracked: new Map(), yieldedUntil: new Map(), now: NOW, settings: settings(), ordersLeft: 32, ...over });
}

const attack = (entityId, targetShipId = SHIP, characterId = 7, ownerId = CORP_A) => ({ entityId, targetShipId,
  characterId, ownerId });

module.exports = ({ test }) => {
  test("CPM20 planScene: owner match attacks; other owner, concord, excluded kind, paused, foreign order and busy "
    + "NPCs get no order; capsule and cloak are no target; range; budget puts releases first", () => {
    const p = plan({ npcs: [npc(1), npc(2, { ownerId: CORP_B }), npc(3, { npcEntityType: "concord" }),
      npc(4, { operatorKind: "lneBounty" }), npc(5, { paused: true }), npc(6, { foreignOrder: true }),
      npc(7, { currentTargetId: 5555 })] });
    assert.deepStrictEqual(p.attacks, [attack(1)]);
    assert.deepStrictEqual(p.releases, []);
    assert.deepStrictEqual(p.skipped, { excluded: 1, concord: 1, paused: 1, foreign: 1, busy: 1, yielded: 0,
      noTarget: 1, budget: 0 });

    const hidden = plan({ npcs: [npc(1)], players: [player(7, SHIP, 1000, { capsule: true }),
      player(8, 9008, 1000, { cloaked: true })], grudges: grudgesOf([[7, [[CORP_A, 50]]], [8, [[CORP_A, 50]]]]) });
    assert.deepStrictEqual(hidden.attacks, []);
    assert.strictEqual(hidden.skipped.noTarget, 1);

    const far = { npcs: [npc(1)], players: [player(7, SHIP, 400000)] };
    assert.deepStrictEqual(plan(far).attacks, []);
    assert.deepStrictEqual(plan({ ...far, settings: settings({ aggroRangeMeters: 0 }) }).attacks, [attack(1)]);

    const hot = plan({ npcs: [npc(1)], players: [player(7, SHIP, 1000), player(8, 9008, 2000)],
      grudges: grudgesOf([[7, [[CORP_A, 40]]], [8, [[CORP_A, 80]]]]) });
    assert.deepStrictEqual(hot.attacks, [attack(1, 9008, 8)], "the hottest player first");

    const budget = plan({ npcs: [npc(1), npc(2), npc(3)], ordersLeft: 2 });
    assert.deepStrictEqual(budget.attacks, [attack(1), attack(2)]);
    assert.strictEqual(budget.skipped.budget, 1);
    const mixed = plan({ npcs: [npc(1), npc(2), npc(3, { ownerId: CORP_B, grudgeTargetId: 9999 })], ordersLeft: 2,
      tracked: new Map([[3, { targetShipId: 9999 }]]) });
    assert.deepStrictEqual(mixed.releases, [{ entityId: 3, targetShipId: 9999 }]);
    assert.deepStrictEqual(mixed.attacks, [attack(1)]);
    assert.strictEqual(mixed.skipped.budget, 1);
  });

  test("CPM21 planScene: release when the player is gone, yield on a foreign resume, release when the vendor "
    + "dropped the order, orphan marker released, yielded NPC skipped, kept target", () => {
    const tracked = new Map([[1, { targetShipId: SHIP }]]);
    const gone = plan({ npcs: [npc(1, { grudgeTargetId: SHIP })], players: [], tracked });
    assert.deepStrictEqual(gone.releases, [{ entityId: 1, targetShipId: SHIP }]);

    const resumed = plan({ npcs: [npc(1)], tracked });
    assert.deepStrictEqual([resumed.yields, resumed.releases, resumed.attacks],
      [[1], [{ entityId: 1, targetShipId: SHIP }], []]);

    const dropped = plan({ npcs: [npc(1)], players: [player(9, 9009, 1000)], tracked });
    assert.deepStrictEqual([dropped.yields, dropped.releases], [[], [{ entityId: 1, targetShipId: SHIP }]]);

    const foreign = plan({ npcs: [npc(1, { foreignOrder: true })], tracked });
    assert.deepStrictEqual([foreign.yields, foreign.releases], [[1], []]);

    const orphan = plan({ npcs: [npc(1, { grudgeTargetId: SHIP })], grudges: new Map() });
    assert.deepStrictEqual(orphan.releases, [{ entityId: 1, targetShipId: SHIP }]);

    const waiting = plan({ npcs: [npc(1)], yieldedUntil: new Map([[1, NOW + 1]]) });
    assert.deepStrictEqual([waiting.attacks, waiting.skipped.yielded], [[], 1]);

    const kept = plan({ npcs: [npc(1, { grudgeTargetId: SHIP })], tracked });
    assert.deepStrictEqual([kept.keep, kept.attacks, kept.releases], [[1], [], []]);

    assert.deepStrictEqual(parseOperatorKinds("lneTraffic, lne-duel").kinds, new Set(["lneTraffic", "lne-duel"]));
    assert.strictEqual(parseOperatorKinds("lne bounty").ok, false);
  });

  test("CPM26 planScene: a foreign resume releases the target fields before the yield; without budget the NPC "
    + "stays tracked and gets no yield", () => {
    const tracked = new Map([[1, { targetShipId: SHIP }], [2, { targetShipId: 9999 }]]);
    const npcs = [npc(1, { currentTargetId: SHIP }), npc(2, { ownerId: CORP_B, grudgeTargetId: 9999 })];
    const full = plan({ npcs, tracked });
    assert.deepStrictEqual(full.releases, [{ entityId: 1, targetShipId: SHIP }, { entityId: 2, targetShipId: 9999 }]);
    assert.deepStrictEqual([full.yields, full.skipped.busy, full.skipped.budget], [[1], 0, 0]);

    const none = plan({ npcs, tracked, ordersLeft: 0 });
    assert.deepStrictEqual([none.releases, none.yields, none.skipped.budget], [[], [], 2]);
  });

  test("CPM27 planScene: a noncombat NPC gets no attack and loses an old grudge order; an armed hunt NPC still "
    + "attacks", () => {
    const p = plan({ npcs: [npc(1, { noncombat: true }), npc(2, { operatorKind: "lneHunt" })] });
    assert.deepStrictEqual([p.attacks, p.skipped.excluded], [[attack(2)], 1]);

    const tracked = new Map([[1, { targetShipId: SHIP }]]);
    const held = plan({ npcs: [npc(1, { noncombat: true, grudgeTargetId: SHIP })], tracked });
    assert.deepStrictEqual([held.attacks, held.releases], [[], [{ entityId: 1, targetShipId: SHIP }]]);
  });
};
