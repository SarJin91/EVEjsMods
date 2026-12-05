"use strict";

const assert = require("node:assert");

const seams = require("../../lib/adapter/officerSpawn");

const SYSTEM = 30002510;
const CHAR = 90000123;
const SHIP = 140000001;

function defaultPlan(options) {
  const factionKey = options.factionKey;
  if (options.forceSpecialSpawnKind === "commander") {
    return { success: true, data: { specialSpawnKind: "commander", factionKey,
      selectionID: `belt_rat:${factionKey}:nullsec:commander`, selectionName: "c", definitions: [{ c: 1 }],
      profileIDs: [`${factionKey}_commander_1`] } };
  }
  const n = options.minCount;
  return { success: true, data: { specialSpawnKind: "normal", factionKey, selectionID: `belt_rat:${factionKey}:nullsec`,
    selectionName: "g", definitions: Array.from({ length: n }, (_, k) => ({ g: k })),
    profileIDs: Array.from({ length: n }, (_, k) => `${factionKey}_rat_${k}`) } };
}

function fakeGame(plan = defaultPlan) {
  const plans = [];
  const spawns = [];
  const admits = [];
  const session = { characterID: CHAR };
  const ship = { itemID: SHIP, itemName: "Vexor", position: { x: 0, y: 0, z: 0 } };
  const scene = { sessions: new Map([[1, session]]), getShipEntityForSession: (s) => (s === session ? ship : null),
    getEntityByID: () => null };
  const modules = {
    "space/runtime": { isSolarSystemSceneLoaded: (id) => id === SYSTEM, scenes: new Map([[SYSTEM, scene]]) },
    "space/npc/beltRatRuntime": { buildBeltRatSpawnPlan: (systemId, options) => {
      plans.push([systemId, options]);
      return plan(options);
    } },
  };
  const requireGame = (rel) => (modules[rel] ? { ok: true, exports: modules[rel] } : { ok: false, reason: "missing" });
  const getSpawnTools = () => ({ ok: true, spawnNativeDefinitionsInContext: (context, selection, options) => {
    spawns.push({ context, selection, options });
    const spawned = selection.data.definitions.map((_, k) => ({ entity: { itemID: 990000 + k } }));
    return { success: true, data: { spawned } };
  } });
  const admit = (systemId, count, source) => {
    admits.push([systemId, count, source]);
    return { ok: true };
  };
  const seam = seams.createOfficerSpawnSeam({ requireGame, getSpawnTools, admit });
  return { plans, spawns, admits, seam };
}

function input(extra = {}) {
  let reserveCalls = 0;
  const reserve = () => { reserveCalls += 1; return { ok: true }; };
  return { i: { systemId: SYSTEM, characterId: CHAR, factionKey: "angels", count: 4, specialKind: null,
    distanceMeters: 20000, reserve, ...extra }, reserveCalls: () => reserveCalls };
}

module.exports = ({ test }) => {
  test("RGP1 rat group: plain group, commander group, refused commander, faction mismatch, refused reserve", () => {
    const plain = fakeGame();
    const a = input();
    const ra = plain.seam.spawnRatGroupAtPilot(a.i);
    assert.deepStrictEqual(ra, { ok: true, entityIds: [990000, 990001, 990002, 990003],
      profileIds: ["angels_rat_0", "angels_rat_1", "angels_rat_2", "angels_rat_3"], factionKey: "angels",
      commander: false });
    assert.deepStrictEqual(plain.plans, [[SYSTEM, { skipSpecialSpawns: true, minCount: 4, maxCount: 4,
      factionKey: "angels" }]]);
    assert.deepStrictEqual(plain.admits, [[SYSTEM, 4, "siteReinforcements"]]);
    assert.strictEqual(a.reserveCalls(), 1);
    const o = plain.spawns[0].options;
    assert.deepStrictEqual([o.operatorKind, o.selectionKind, o.transient, o.broadcast, o.deferGroupBehaviorTick,
      o.preferredTargetID, o.anchorKind, o.spawnDistanceMeters], ["lneSiteReinf", "lneSiteReinf", true, false, true,
      SHIP, "ship", 20000]);
    assert.ok(o.spawnSiteID.startsWith(`lneSiteReinf:${CHAR}:`), o.spawnSiteID);
    assert.ok(!Object.prototype.hasOwnProperty.call(o, "entityScopeMetadata"));
    assert.strictEqual(seams.SITE_REINF_OPERATOR_KIND, "lneSiteReinf");

    const cmd = fakeGame();
    const rc = cmd.seam.spawnRatGroupAtPilot(input({ count: 3, specialKind: "commander" }).i);
    assert.deepStrictEqual([rc.ok, rc.commander, rc.profileIds], [true, true,
      ["angels_rat_0", "angels_rat_1", "angels_commander_1"]]);
    assert.deepStrictEqual(cmd.plans.map((p) => p[1]), [{ forceSpecialSpawnKind: "commander", factionKey: "angels" },
      { skipSpecialSpawns: true, minCount: 2, maxCount: 2, factionKey: "angels" }]);
    assert.strictEqual(cmd.spawns.length, 1);
    assert.strictEqual(cmd.spawns[0].selection.data.definitions.length, 3);
    assert.deepStrictEqual(cmd.admits, [[SYSTEM, 3, "siteReinforcements"]]);
    const solo = fakeGame();
    const rs = solo.seam.spawnRatGroupAtPilot(input({ count: 1, specialKind: "commander" }).i);
    assert.deepStrictEqual([rs.commander, rs.profileIds, solo.plans.length], [true, ["angels_commander_1"], 1]);

    const noCmd = fakeGame((opts) => (opts.forceSpecialSpawnKind === "commander"
      ? { success: false, errorMsg: "SPECIAL_SPAWN_NOT_ELIGIBLE" } : defaultPlan(opts)));
    const rn = noCmd.seam.spawnRatGroupAtPilot(input({ count: 3, specialKind: "commander" }).i);
    assert.deepStrictEqual([rn.ok, rn.commander, rn.entityIds.length], [true, false, 3]);
    assert.deepStrictEqual(noCmd.plans[1][1], { skipSpecialSpawns: true, minCount: 3, maxCount: 3,
      factionKey: "angels" });

    const other = fakeGame((opts) => defaultPlan({ ...opts, factionKey: "guristas" }));
    const mm = input();
    const rm = other.seam.spawnRatGroupAtPilot(mm.i);
    assert.deepStrictEqual(rm, { ok: false, reason: "NOT_ELIGIBLE", detail: "FACTION_KEY_MISMATCH" });
    assert.deepStrictEqual([mm.reserveCalls(), other.spawns.length, other.admits.length], [0, 0, 0]);

    const refused = fakeGame();
    const rr = refused.seam.spawnRatGroupAtPilot(input({ reserve: () => ({ ok: false, reason: "WAVE_LIMIT" }) }).i);
    assert.deepStrictEqual([rr.reason, rr.detail, refused.spawns.length], ["RESERVE_REFUSED", "WAVE_LIMIT", 0]);

    for (const bad of [{ count: 0 }, { count: 13 }, { factionKey: null }, { specialKind: "officer" }]) {
      assert.strictEqual(fakeGame().seam.spawnRatGroupAtPilot(input(bad).i).reason, "INVALID_INPUT",
        JSON.stringify(bad));
    }
  });
};
