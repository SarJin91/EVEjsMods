"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const idx = require("../../lib/guardPosts/posted");
const { pickPatrolFleets } = require("../../lib/garrisonPatrol/policy");
const { pickCandidate, pickClaimCandidates } = require("../../lib/playerHunt/policy");

const LIB = path.resolve(__dirname, "..", "..", "lib");
const IDLE_PICK = /state === "IDLE"|state === IDLE/;
const FILTERED = Object.freeze([
  "garrisonPatrol/policy.js",
  "materialization/sortieStep.js",
  "playerHunt/policy.js",
  "strategy/hunt/pinRules.js",
]);
const HARMLESS = Object.freeze([
  "economy/logistics/convoyMachine.js",
  "economy/mining/miningView.js",
  "economy/mining/tripMachine.js",
  "fleets/travelService.js",
  "materialization/huntStep.js",
  "strategy/capsuleers/capsuleerService.js",
  "strategy/capsuleers/salvageRead.js",
  "strategy/capsuleers/tripMachine.js",
  "strategy/expeditions/expeditionRules.js",
  "world/invasions/invasionMachine.js",
  "world/occupation/machine.js",
]);
const FACTION = 7;

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith(".js")) out.push(p);
  }
  return out;
}

const fleet = (fleetId, extra = {}) => ({ fleetId, factionId: FACTION, state: "IDLE", operationId: null,
  refitPending: false, fleetRole: "garrison", shipCount: 5, ...extra });

module.exports = ({ test }) => {
  test("GPP1 every IDLE picker outside strategy/ai either skips posted fleets or is listed as harmless", () => {
    const hits = walk(LIB, []).map((p) => path.relative(LIB, p).split(path.sep).join("/"))
      .filter((rel) => !rel.startsWith("strategy/ai/"))
      .filter((rel) => IDLE_PICK.test(fs.readFileSync(path.join(LIB, rel), "utf8"))).sort();
    assert.deepStrictEqual(hits, [...FILTERED, ...HARMLESS].sort());
    for (const rel of FILTERED) {
      assert.ok(fs.readFileSync(path.join(LIB, rel), "utf8").includes("isPosted("), rel);
    }
  });

  test("GPP2 patrol, hunt and claim pickers skip a posted fleet and take it again once released", () => {
    const opts = { roles: ["garrison"], excludedFactions: [], factionKindOf: () => "empire", maxShips: 50 };
    const fleets = [fleet("a", { shipCount: 9 }), fleet("b")];
    idx.clearPosted();
    try {
      idx.addPosted("a", FACTION);
      const claim = { occupierFactionId: FACTION };
      assert.deepStrictEqual([pickPatrolFleets(fleets, opts).map((f) => f.fleetId), pickCandidate(fleets, opts).fleetId,
        pickClaimCandidates(fleets, claim, opts).map((f) => f.fleetId)], [["b"], "b", ["b"]]);
      idx.removePosted("a");
      assert.deepStrictEqual([pickPatrolFleets(fleets, opts).map((f) => f.fleetId), pickCandidate(fleets, opts).fleetId,
        pickClaimCandidates(fleets, claim, opts).map((f) => f.fleetId)], [["a", "b"], "a", ["a", "b"]]);
    } finally {
      idx.clearPosted();
    }
  });
};
