"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const hs = require("../../lib/adapter/huntScene");
const liveProfiles = require("../../lib/adapter/data/liveProfiles");
const { scrambledOf } = require("../../lib/adapter/warpScramble");

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const SYSTEM = 30000142;

function readSource(rel) {
  return fs.readFileSync(path.join(SERVER_SRC, rel), "utf8").replace(/\r\n/g, "\n");
}

function methodBody(source, name) {
  const start = source.indexOf(`\n    ${name}(runtime,`);
  assert.ok(start >= 0, `method ${name} not found`);
  const end = source.indexOf("\n    },", start);
  assert.ok(end > start, `end of method ${name} not found`);
  return source.slice(start, end);
}

function makeSeam(scrambled) {
  const entities = new Map([[7001, { itemID: 7001, position: { x: 0, y: 0, z: 0 } }],
    [7002, { itemID: 7002, position: { x: 10, y: 0, z: 0 } }]]);
  const scene = { getEntityByID: (id) => entities.get(id) || null };
  if (scrambled instanceof Set) scene.isShipWarpScrambled = (entity) => scrambled.has(entity.itemID);
  else if (scrambled === "throws") scene.isShipWarpScrambled = () => { throw new Error("boom"); };
  const runtime = { scenes: new Map([[SYSTEM, scene]]), isSolarSystemSceneLoaded: (id) => id === SYSTEM };
  const npc = { setBehaviorOverrides: () => ({}), issueManualOrder: () => ({}), wakeNpcController: () => ({}),
    getControllerByEntityID: () => null };
  const byPath = { [hs.MODULE_PATHS.runtime]: runtime, [hs.MODULE_PATHS.npc]: npc,
    [hs.MODULE_PATHS.npcRuntime]: { warpToPoint: () => ({}) }, [hs.MODULE_PATHS.worldData]: {} };
  return hs.createHuntScene({ requireGame: (rel) => (byPath[rel] ? { ok: true, exports: byPath[rel] } : { ok: false }),
    data: liveProfiles });
}

module.exports = ({ test }) => {
  test("HST1 readShips tackle: a scene without isShipWarpScrambled gives null, with it the value; no option = the "
    + "old shape", () => {
    const bare = makeSeam(null).readShips(SYSTEM, [7001], { tackle: true });
    assert.deepStrictEqual(bare.ships.map((s) => s.scrambled), [null]);

    const seam = makeSeam(new Set([7002]));
    const r = seam.readShips(SYSTEM, [7001, 7002], { tackle: true });
    assert.deepStrictEqual(r.ships.map((s) => [s.entityId, s.scrambled]), [[7001, false], [7002, true]]);

    const plain = seam.readShips(SYSTEM, [7001, 7002]);
    assert.ok(plain.ok);
    assert.ok(plain.ships.every((s) => !Object.prototype.hasOwnProperty.call(s, "scrambled")));
    assert.deepStrictEqual(Object.keys(plain.ships[0]).sort(), ["entityId", "inWarp", "position"]);

    assert.deepStrictEqual(makeSeam("throws").readShips(SYSTEM, [7001], { tackle: true }).ships[0].scrambled, null);
    assert.strictEqual(scrambledOf(null, {}), null);
  });

  test("HST2 vendor fact: the scene has isShipWarpScrambled and the NPC warp ingress has no scramble gate", () => {
    assert.ok(readSource("space/runtime/scene/pilotCommands.js").includes("isShipWarpScrambled("));
    const ingress = methodBody(readSource("space/destiny/commands/warpCommands.js"), "startSessionlessWarpIngress");
    assert.ok(ingress.includes("applyWarpSpheres("), "ingress block found");
    assert.ok(!ingress.includes("isWarpBlockedByScramble"), "the vendor gates the NPC ingress on a scramble now");
  });
};
