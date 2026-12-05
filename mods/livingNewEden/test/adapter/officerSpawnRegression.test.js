"use strict";

const assert = require("node:assert");

const seams = require("../../lib/adapter/officerSpawn");

const SYSTEM = 30002510;
const CHAR = 90000123;
const SHIP = 140000001;

function fakeGame() {
  const calls = [];
  const session = { characterID: CHAR };
  const ship = { itemID: SHIP, itemName: "Rifter", position: { x: 0, y: 0, z: 0 } };
  const scene = { sessions: new Map([[1, session]]), getShipEntityForSession: (s) => (s === session ? ship : null),
    getEntityByID: () => null };
  const definitions = [{ d: 1 }];
  const modules = {
    "space/runtime": { isSolarSystemSceneLoaded: (id) => id === SYSTEM, scenes: new Map([[SYSTEM, scene]]) },
    "space/npc/beltRatRuntime": {
      buildBeltRatSpawnPlan: (systemId, options) => {
        calls.push(["plan", systemId, options]);
        return { success: true, data: { specialSpawnKind: "officer", factionKey: "angels",
          selectionID: "belt_rat:angels:nullsec:officer", selectionName: "angels officer belt spawn (nullsec)",
          definitions, profileIDs: ["parity_angels_officer_1"] } };
      },
    },
  };
  const requireGame = (rel) => (modules[rel] ? { ok: true, exports: modules[rel] } : { ok: false, reason: "missing" });
  const getSpawnTools = () => ({ ok: true, spawnNativeDefinitionsInContext: (context, selection, options) => {
    calls.push(["spawn", context, selection, options]);
    return { success: true, data: { spawned: [{ entity: { itemID: 990001 } }] } };
  } });
  const admit = (systemId, count, source) => {
    calls.push(["admit", systemId, count, source]);
    return { ok: true };
  };
  return { calls, scene, ship, definitions, requireGame, getSpawnTools, admit };
}

module.exports = ({ test }) => {
  test("OSR1 officer spawn keeps the plan, admit, reserve and spawn arguments of the single-plan seam", () => {
    const g = fakeGame();
    const seam = seams.createOfficerSpawnSeam({ requireGame: g.requireGame, getSpawnTools: g.getSpawnTools,
      admit: g.admit });
    const r = seam.spawnOfficer({ systemId: SYSTEM, characterId: CHAR, factionKey: "angels", distanceMeters: 25000,
      reserve: () => { g.calls.push(["reserve"]); return { ok: true }; } });
    assert.deepStrictEqual(r, { ok: true, entityIds: [990001], profileIds: ["parity_angels_officer_1"],
      factionKey: "angels" });
    const selectionID = "lneOfficer:belt_rat:angels:nullsec:officer";
    const selectionName = "angels officer belt spawn (nullsec)";
    assert.deepStrictEqual(g.calls, [
      ["plan", SYSTEM, { skipSpecialSpawns: true, forceSpecialSpawnKind: "officer", factionKey: "angels" }],
      ["admit", SYSTEM, 1, "officerSpawn"],
      ["reserve"],
      ["spawn",
        { systemID: SYSTEM, scene: g.scene, anchorEntity: g.ship, preferredTargetID: SHIP, anchorKind: "ship",
          anchorLabel: "Rifter" },
        { success: true, data: { selectionKind: "lneOfficer", selectionID, selectionName,
          definitions: g.definitions } },
        { entityType: "npc", transient: true, broadcast: false, deferGroupBehaviorTick: true, preferredTargetID: SHIP,
          spawnDistanceMeters: 25000, spreadMeters: 0, selectionKind: "lneOfficer", selectionID, selectionName,
          operatorKind: "lneOfficer", anchorKind: "ship", anchorID: SHIP, anchorName: "Rifter",
          spawnSiteID: `lneOfficer:${CHAR}:1` }],
    ]);
    assert.strictEqual(g.calls[3][2].data.definitions, g.definitions);
    assert.ok(!Object.prototype.hasOwnProperty.call(g.calls[3][3], "entityScopeMetadata"));
    seam.spawnOfficer({ systemId: SYSTEM, characterId: CHAR, factionKey: null, distanceMeters: 25000,
      reserve: () => ({ ok: true }) });
    assert.deepStrictEqual(g.calls[4], ["plan", SYSTEM, { skipSpecialSpawns: true, forceSpecialSpawnKind: "officer" }]);
    assert.strictEqual(g.calls[6][3].spawnSiteID, `lneOfficer:${CHAR}:2`);
  });
};
