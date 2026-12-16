"use strict";

const assert = require("node:assert");

const { createNpcHostilityScene, checkNpcHostilitySceneFrom, readNpcStandingRowsFrom } =
  require("../../lib/adapter/npcHostilityScene");
const { ENGAGED } = require("../../lib/adapter/engagementMark");

const SYSTEM = 30000142;
const NAVY = 101;
const RAT = 201;
const BOUNTY_RAT = 202;

function fakeVendor() {
  const controllers = new Map();
  const entities = new Map();
  const writes = [];
  const vendor = { failOrder: false };
  const normalizeOrder = (order) => {
    const type = String((order && order.type) || "").toLowerCase();
    return !type || type === "resume" ? null : { ...order, targetID: Number(order.targetID) || 0 };
  };
  const npc = {
    getControllerByEntityID: (id) => controllers.get(id) || null,
    setBehaviorOverrides(id, overrides) {
      const c = controllers.get(id);
      if (!c) return { success: false, errorMsg: "NPC_NOT_FOUND" };
      writes.push(["overrides", id]);
      c.behaviorOverrides = { ...overrides };
      return { success: true, data: c };
    },
    issueManualOrder(id, order) {
      const c = controllers.get(id);
      if (!c) return { success: false, errorMsg: "NPC_NOT_FOUND" };
      writes.push(["order", id]);
      if (vendor.failOrder) return { success: false, errorMsg: "BROKEN" };
      c.manualOrder = normalizeOrder(order);
      if (c.manualOrder && c.manualOrder.targetID > 0) {
        c.currentTargetID = c.manualOrder.targetID;
        c.preferredTargetID = c.manualOrder.targetID;
      }
      return { success: true, data: c };
    },
    wakeNpcController: () => ({ success: true }),
  };
  const scene = { getEntityByID: (id) => entities.get(id) || null, dynamicEntities: entities };
  const mods = {
    "space/runtime": { isSolarSystemSceneLoaded: (id) => id === SYSTEM, scenes: new Map([[SYSTEM, scene]]) },
    "space/npc/npcService": npc,
    "space/destiny/identity/interactionScope": { canEntitiesInteractLocally: (a, b) => a.scope === b.scope },
    "services/character/factionKillStandingRuntime": { resolveVictimFactionID: (e) => e.warFactionID || 0 },
    "services/character/standingRuntime": { listNpcStandings: () => [
      { fromID: 500001, toID: 500010, standing: -9 }, { fromID: 0, toID: 500010, standing: 1 }] },
  };
  const requireGame = (rel) => (mods[rel] ? { ok: true, exports: mods[rel] } : { ok: false });
  const add = (id, entity, controller) => {
    entities.set(id, { itemID: id, nativeNpc: true, position: { x: id, y: 0, z: 0 }, scope: "main", ...entity });
    if (controller !== null) controllers.set(id, { entityID: id, behaviorOverrides: {}, manualOrder: null, ...controller });
  };
  return { vendor, controllers, entities, writes, requireGame, add, mods };
}

function fakeGuard() {
  const ids = new Set();
  return { ids, protect: (id) => ids.add(id), release: (id) => ids.delete(id), isProtected: (id) => ids.has(id) };
}

module.exports = ({ test }) => {
  test("NH4b attack order: a real fit pilot with its own fighting distance gets no orbit distance", () => {
    const v = fakeVendor();
    const scene = createNpcHostilityScene({ requireGame: v.requireGame, attackLock: null, dormancyGuard: fakeGuard() });
    v.add(RAT, { warFactionID: 500010 }, { operatorKind: "lneBounty", [ENGAGED]: true });
    v.add(NAVY, { warFactionID: 500001 }, { operatorKind: "lneBounty" });
    assert.strictEqual(scene.engage(SYSTEM, { attackerId: RAT, targetId: NAVY, engagementKind: "lneBounty",
      targetEngaged: false, orbitMeters: 2500 }).ok, true);
    const order = v.controllers.get(RAT).manualOrder;
    assert.deepStrictEqual([order.type, order.targetID, order.orbitDistanceMeters], ["attack", NAVY, undefined]);
  });

  test("NH4 adapter engage, rollback, foreign flag, candidate filters and release on a fake vendor", () => {
    const v = fakeVendor();
    const guard = fakeGuard();
    const scene = createNpcHostilityScene({ requireGame: v.requireGame, attackLock: null, dormancyGuard: guard });
    v.add(NAVY, { warFactionID: 500001 }, { operatorKind: "beltNavy" });
    v.add(BOUNTY_RAT, { warFactionID: 500010 }, { operatorKind: "lneBounty" });

    const withKind = scene.engage(SYSTEM, { attackerId: NAVY, targetId: BOUNTY_RAT, engagementKind: "lneBounty",
      targetEngaged: false, orbitMeters: 2500 });
    assert.strictEqual(withKind.ok, true);
    const navy = v.controllers.get(NAVY);
    const bountyRat = v.controllers.get(BOUNTY_RAT);
    assert.deepStrictEqual([navy.operatorKind, bountyRat.operatorKind], ["lneBounty", "lneBounty"]);
    assert.deepStrictEqual([navy.behaviorOverrides.allowFriendlyNpcTargets,
      bountyRat.behaviorOverrides.allowFriendlyNpcTargets], [true, true]);
    assert.deepStrictEqual([navy.manualOrder.type, navy.manualOrder.targetID, navy.manualOrder.lneHostility,
      navy.manualOrder.orbitDistanceMeters], ["attack", BOUNTY_RAT, true, 2500]);
    assert.deepStrictEqual(withKind.borrow, { attackerKindBefore: "beltNavy", attackerHadFlag: false,
      attackerGuarded: false, target: { kindBefore: "lneBounty", hadFlag: false, retagged: false, guarded: false } });
    assert.strictEqual(guard.ids.size, 0, "kinds were never empty");

    v.add(RAT, { warFactionID: 500010 }, {});
    v.add(102, { warFactionID: 500001 }, {});
    const empty = scene.engage(SYSTEM, { attackerId: 102, targetId: RAT, engagementKind: "lneHostility",
      targetEngaged: false });
    assert.strictEqual(empty.ok, true);
    assert.deepStrictEqual([v.controllers.get(102).operatorKind, v.controllers.get(RAT).operatorKind],
      ["lneHostility", "lneHostility"]);
    assert.deepStrictEqual([...guard.ids].sort(), [102, RAT], "both borrowed from an empty kind are protected");

    const released = scene.releaseAttacker(SYSTEM, { attackerId: 102, targetId: RAT, borrow: empty.borrow });
    assert.deepStrictEqual(released, { ok: true, state: "released" });
    const relTarget = scene.releaseTarget(SYSTEM, { targetId: RAT, borrow: empty.borrow.target });
    assert.deepStrictEqual(relTarget, { ok: true, state: "released" });
    for (const id of [102, RAT]) {
      const c = v.controllers.get(id);
      assert.strictEqual(c.operatorKind, null, `kind of ${id} back to empty`);
      assert.strictEqual(Object.prototype.hasOwnProperty.call(c.behaviorOverrides, "allowFriendlyNpcTargets"), false);
      assert.strictEqual(v.entities.get(id).operatorKind, undefined, "the entity is never touched");
    }
    assert.strictEqual(v.controllers.get(102).manualOrder, null, "resume");
    assert.strictEqual(v.controllers.get(102).preferredTargetID, 0);
    assert.strictEqual(guard.ids.size, 0, "guards released");

    v.add(103, {}, {});
    v.add(203, {}, {});
    v.vendor.failOrder = true;
    const failed = scene.engage(SYSTEM, { attackerId: 103, targetId: 203, engagementKind: "lneHostility",
      targetEngaged: false });
    v.vendor.failOrder = false;
    assert.strictEqual(failed.ok, false);
    assert.strictEqual(failed.reason, "ORDER_FAILED");
    for (const id of [103, 203]) {
      const c = v.controllers.get(id);
      assert.strictEqual(c.operatorKind, null, `kind of ${id} rolled back`);
      assert.deepStrictEqual(c.behaviorOverrides, {}, `overrides of ${id} rolled back`);
    }
    assert.strictEqual(guard.ids.size, 0, "rollback releases the guard");

    v.add(204, {}, { behaviorOverrides: { allowFriendlyNpcTargets: true } });
    assert.strictEqual(scene.engage(SYSTEM, { attackerId: 103, targetId: 204, engagementKind: "x",
      targetEngaged: false }).reason, "FOREIGN_FLAG");
    v.add(104, {}, { manualOrder: { type: "attack", targetID: 9, lneEscort: true } });
    assert.strictEqual(scene.engage(SYSTEM, { attackerId: 104, targetId: 203, engagementKind: "x",
      targetEngaged: false }).reason, "FOREIGN_ORDER");

    v.add(301, { npcEntityType: "concord" }, {});
    v.add(302, { capitalNpc: true }, {});
    v.add(303, { mode: "WARP" }, {});
    v.add(304, {}, { operatorKind: "lneTraffic" });
    v.add(305, { scope: "abyss" }, {});
    v.add(306, { position: { x: 900000, y: 0, z: 0 } }, {});
    const read = scene.readCandidates(SYSTEM, { center: { x: 0, y: 0, z: 0 }, rangeMeters: 150000,
      probeEntityId: NAVY, excludeIds: [NAVY, 102, 103, 104], excludeKinds: ["lneTraffic", "lne-duel"],
      maxScanEntities: 2000, maxCandidates: 16 });
    assert.strictEqual(read.ok, true);
    const ids = read.candidates.map((c) => c.entityId);
    for (const skipped of [301, 302, 303, 304, 305, 306, NAVY]) assert.ok(!ids.includes(skipped), `${skipped} skipped`);
    assert.deepStrictEqual(ids, [RAT, BOUNTY_RAT, 203, 204], "by distance");
    assert.deepStrictEqual([read.skipped.concord, read.skipped.capital, read.skipped.warp, read.skipped.kind,
      read.skipped.scope, read.skipped.far, read.skipped.own], [1, 1, 1, 1, 1, 1, 4]);
    const first = read.candidates.find((c) => c.entityId === BOUNTY_RAT);
    assert.deepStrictEqual([first.liveKind, first.hasFlag, first.vendorFactionId], ["lneBounty", true, 500010]);
    assert.deepStrictEqual(scene.readCandidates(SYSTEM, { center: { x: 0, y: 0, z: 0 }, rangeMeters: 150000,
      probeEntityId: NAVY, excludeIds: [], excludeKinds: [], maxScanEntities: 2, maxCandidates: 16 }).skipped.cap, 1);

    assert.deepStrictEqual(checkNpcHostilitySceneFrom(v.requireGame), { ok: true });
    assert.deepStrictEqual(readNpcStandingRowsFrom(v.requireGame),
      { ok: true, rows: [{ fromId: 500001, toId: 500010, standing: -9 }] });
    delete v.mods["services/character/standingRuntime"];
    assert.deepStrictEqual(checkNpcHostilitySceneFrom(v.requireGame).missing, ["services/character/standingRuntime"]);
  });

  test("NH9 responders: eligibility, nearest attacker order, owned, busy with a player, release, kind before flag", () => {
    const v = fakeVendor();
    const guard = fakeGuard();
    const scene = createNpcHostilityScene({ requireGame: v.requireGame, attackLock: null, dormancyGuard: guard });
    const combat = (extra) => ({ runtimeKind: "nativeCombat", ...extra });
    v.add(NAVY, { position: { x: 400, y: 0, z: 0 } }, { operatorKind: "beltNavy" });
    v.add(102, { position: { x: 500, y: 0, z: 0 } }, { operatorKind: "beltNavy" });
    v.add(401, {}, combat({ operatorKind: "asteroidBeltRat" }));
    v.add(402, {}, combat({ operatorKind: "gateRats", currentTargetID: 900 }));
    v.add(403, { dungeonMaterializedSiteContent: true }, combat({}));
    v.add(404, {}, { runtimeKind: "nativeAmbient", operatorKind: "asteroidBeltRat" });
    v.add(405, {}, combat({ operatorKind: "asteroidBeltRat", manualOrder: { type: "attack", targetID: 9 } }));
    v.add(406, {}, combat({ operatorKind: "lneBounty" }));
    v.add(407, {}, combat({ operatorKind: "asteroidBeltRat", behaviorOverrides: { allowFriendlyNpcTargets: true } }));
    v.add(900, { nativeNpc: false, session: { characterID: 90000001 } }, null);
    const read = (siteContent) => Object.fromEntries(scene.readCandidates(SYSTEM, { center: { x: 0, y: 0, z: 0 },
      rangeMeters: 150000, probeEntityId: NAVY, excludeIds: [NAVY, 102], excludeKinds: [], maxScanEntities: 2000,
      responderKinds: ["asteroidBeltRat", "gateRats"], responderSiteContent: siteContent })
      .candidates.map((c) => [c.entityId, c.responderEligible]));
    assert.deepStrictEqual(read(true), { 401: true, 402: true, 403: true, 404: false, 405: false, 406: false,
      407: false });
    assert.strictEqual(read(false)[403], false, "site content only with responderSiteContent");

    const engaged = scene.engage(SYSTEM, { attackerId: NAVY, targetId: 401, engagementKind: "asteroidBeltRat",
      targetEngaged: false });
    assert.strictEqual(engaged.ok, true);
    const responded = scene.respond(SYSTEM, { responderId: 401, attackerIds: [102, NAVY], priority: "attackerFirst" });
    assert.deepStrictEqual(responded, { ok: true, attackerId: NAVY, unchanged: false }, "the nearest attacker");
    const rat = v.controllers.get(401);
    assert.deepStrictEqual([rat.manualOrder.type, rat.manualOrder.targetID, rat.manualOrder.lneHostility],
      ["attack", NAVY, true]);
    const writes = v.writes.length;
    assert.deepStrictEqual(scene.respond(SYSTEM, { responderId: 401, attackerIds: [NAVY], priority: "attackerFirst" }),
      { ok: true, attackerId: NAVY, unchanged: true });
    assert.strictEqual(v.writes.length, writes, "unchanged writes nothing");
    assert.deepStrictEqual(scene.readResponder(SYSTEM, { responderId: 401 }),
      { ok: true, state: "own", orderTargetId: NAVY });
    assert.strictEqual(scene.readResponder(SYSTEM, { responderId: 405 }).state, "foreign");
    assert.strictEqual(scene.readResponder(SYSTEM, { responderId: 406 }).state, "none");
    assert.strictEqual(scene.readResponder(SYSTEM, { responderId: 999 }).state, "gone");
    assert.strictEqual(scene.respond(SYSTEM, { responderId: 405, attackerIds: [NAVY], priority: "attackerFirst" })
      .reason, "OWNED");
    assert.strictEqual(scene.respond(SYSTEM, { responderId: 402, attackerIds: [NAVY], priority: "playerFirst" })
      .reason, "BUSY_PLAYER");
    assert.strictEqual(scene.respond(SYSTEM, { responderId: 402, attackerIds: [999], priority: "attackerFirst" })
      .reason, "NO_ATTACKER");
    assert.strictEqual(scene.respond(SYSTEM, { responderId: 402, attackerIds: [NAVY], priority: "attackerFirst" })
      .attackerId, NAVY, "attackerFirst takes the rat off the player");
    assert.deepStrictEqual(scene.releaseResponder(SYSTEM, { responderId: 402, clearIds: [] }),
      { ok: true, state: "released" });
    assert.deepStrictEqual([v.controllers.get(402).manualOrder, v.controllers.get(402).preferredTargetID], [null, 0]);
    assert.deepStrictEqual(scene.releaseResponder(SYSTEM, { responderId: 405, clearIds: [NAVY] }),
      { ok: true, state: "untouched" });
    assert.strictEqual(v.controllers.get(405).manualOrder.targetID, 9);

    const released = scene.releaseTarget(SYSTEM, { targetId: 401,
      borrow: { ...engaged.borrow.target, responded: true, clearIds: [NAVY] } });
    assert.deepStrictEqual(released, { ok: true, state: "released" });
    assert.deepStrictEqual([rat.manualOrder, rat.preferredTargetID, rat.currentTargetID, rat.operatorKind,
      Object.prototype.hasOwnProperty.call(rat.behaviorOverrides, "allowFriendlyNpcTargets")],
    [null, 0, 0, "asteroidBeltRat", false], "resumed, targets cleared, vendor kind untouched");

    const site = scene.engage(SYSTEM, { attackerId: 102, targetId: 403, engagementKind: "lneHostility",
      targetEngaged: false });
    assert.deepStrictEqual([site.ok, v.controllers.get(403).operatorKind, guard.isProtected(403)],
      [true, "lneHostility", true]);
    const setOverrides = v.mods["space/npc/npcService"].setBehaviorOverrides;
    v.mods["space/npc/npcService"].setBehaviorOverrides = () => {
      throw new Error("overrides broken");
    };
    const broken = scene.releaseTarget(SYSTEM, { targetId: 403, borrow: { ...site.borrow.target, responded: false,
      clearIds: [] } });
    v.mods["space/npc/npcService"].setBehaviorOverrides = setOverrides;
    assert.deepStrictEqual([broken.ok, broken.kindRestored], [false, true]);
    assert.deepStrictEqual([v.controllers.get(403).operatorKind, guard.isProtected(403)], [null, false],
      "the kind comes back even when the flag write throws");
  });

  test("NH17 profile flag target keeps its overrides, replaceOrder skips foreign orders in engage and respond", () => {
    const v = fakeVendor();
    const guard = fakeGuard();
    const scene = createNpcHostilityScene({ requireGame: v.requireGame, attackLock: null, dormancyGuard: guard });
    const hunterOverrides = { allowFriendlyNpcTargets: true, preferredTargetOnly: true };
    v.add(NAVY, { position: { x: 400, y: 0, z: 0 } }, { operatorKind: "beltNavy" });
    v.add(501, {}, { runtimeKind: "nativeCombat", behaviorOverrides: { ...hunterOverrides },
      manualOrder: { type: "attack", targetID: 900 } });
    v.add(502, {}, { runtimeKind: "nativeCombat", behaviorOverrides: { ...hunterOverrides } });
    v.add(900, { nativeNpc: false, session: { characterID: 90000001 } }, null);

    const engaged = scene.engage(SYSTEM, { attackerId: NAVY, targetId: 501, engagementKind: "lneHostility",
      targetEngaged: false, targetProfileFlag: true });
    assert.strictEqual(engaged.ok, true);
    const hunter = v.controllers.get(501);
    assert.deepStrictEqual(hunter.behaviorOverrides, hunterOverrides, "the target overrides are untouched");
    assert.ok(!v.writes.some((w) => w[0] === "overrides" && w[1] === 501));
    assert.deepStrictEqual(engaged.borrow.target, { kindBefore: null, hadFlag: true, retagged: true, guarded: true });
    assert.strictEqual(scene.engage(SYSTEM, { attackerId: NAVY, targetId: 502, engagementKind: "lneHostility",
      targetEngaged: false }).reason, "FOREIGN_FLAG", "without the profile flag the target is foreign");

    v.add(105, {}, { manualOrder: { type: "stop" } });
    v.add(205, {}, {});
    assert.strictEqual(scene.engage(SYSTEM, { attackerId: 105, targetId: 205, engagementKind: "lneHostility",
      targetEngaged: false }).reason, "FOREIGN_ORDER");
    const replaced = scene.engage(SYSTEM, { attackerId: 105, targetId: 205, engagementKind: "lneHostility",
      targetEngaged: false, replaceOrder: true });
    assert.deepStrictEqual([replaced.ok, v.controllers.get(105).manualOrder.targetID], [true, 205]);

    assert.strictEqual(scene.respond(SYSTEM, { responderId: 501, attackerIds: [NAVY], priority: "attackerFirst" })
      .reason, "OWNED", "the hunter order is foreign");
    assert.deepStrictEqual(scene.respond(SYSTEM, { responderId: 501, attackerIds: [NAVY], priority: "attackerFirst",
      replaceOrder: true }), { ok: true, attackerId: NAVY, unchanged: false });
    assert.deepStrictEqual([hunter.manualOrder.targetID, hunter.manualOrder.lneHostility], [NAVY, true]);

    const released = scene.releaseTarget(SYSTEM, { targetId: 501, borrow: { ...engaged.borrow.target,
      responded: true, clearIds: [NAVY] } });
    assert.deepStrictEqual(released, { ok: true, state: "released" });
    assert.deepStrictEqual([hunter.manualOrder, hunter.preferredTargetID, hunter.currentTargetID, hunter.operatorKind,
      hunter.behaviorOverrides.allowFriendlyNpcTargets, guard.isProtected(501)], [null, 0, 0, null, true, false],
    "resumed, targets cleared, kind back, the profile flag stays");
  });

  test("NH21 candidates by ids: no scene iteration, no range filter, CONCORD, warp and own skipped", () => {
    const v = fakeVendor();
    const scene = createNpcHostilityScene({ requireGame: v.requireGame, attackLock: null, dormancyGuard: fakeGuard() });
    v.add(NAVY, {}, { operatorKind: "beltNavy" });
    v.add(601, { position: { x: 900000, y: 0, z: 0 } }, {});
    v.add(602, { npcEntityType: "concord" }, {});
    v.add(603, { mode: "WARP" }, {});
    v.add(604, {}, { operatorKind: "lneTraffic" });
    const vendorScene = v.mods["space/runtime"].scenes.get(SYSTEM);
    const throwing = new Map();
    throwing.values = () => {
      throw new Error("the scene must not be iterated");
    };
    throwing[Symbol.iterator] = throwing.values;
    vendorScene.dynamicEntities = throwing;
    const read = scene.readCandidates(SYSTEM, { onlyIds: [601, 602, 603, 604, NAVY, 699], probeEntityId: NAVY,
      excludeIds: [NAVY], excludeKinds: ["lneTraffic"], maxScanEntities: 2000 });
    assert.strictEqual(read.ok, true);
    assert.deepStrictEqual(read.candidates.map((c) => [c.entityId, c.distanceMeters]), [[601, 900000 - NAVY]]);
    assert.deepStrictEqual([read.skipped.concord, read.skipped.warp, read.skipped.kind, read.skipped.own,
      read.skipped.far], [1, 1, 1, 1, 0]);
    const base = { probeEntityId: NAVY, excludeIds: [], excludeKinds: [], maxScanEntities: 2000 };
    assert.strictEqual(scene.readCandidates(SYSTEM, base).reason, "INVALID_INPUT", "no center without ids");
    assert.strictEqual(scene.readCandidates(SYSTEM, { ...base, onlyIds: [] }).reason, "INVALID_INPUT");
  });
};
