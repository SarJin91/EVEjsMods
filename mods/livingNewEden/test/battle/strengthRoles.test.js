"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const MOD_DIR = path.join(__dirname, "..", "..");
const TRIALS = 10;

module.exports = ({ test }) => {
  test("SR1 virtual strength: logistics and ewar raise the strength of a fleet; the resolver does not know "
    + "dangerNPC", () => {
    const config = require("../../config");
    const { createStrengthCatalog } = require("../../lib/battle/strength");
    const { buildResolverParams } = require("../../lib/battle/resolverParams");
    const resolver = require("../../lib/battle/resolverInternalV1");
    const { GROUPS } = require("../../lib/battle/data/strengthCatalog");
    const { makeInput, ships } = require("./scenarios");

    assert.ok(GROUPS.logistics.remoteRepPerSec > GROUPS.cruiser.remoteRepPerSec);
    assert.ok(GROUPS.ewar.ewarFactor > GROUPS.cruiser.ewarFactor);
    assert.ok(GROUPS.ewar.tackleFactor > GROUPS.cruiser.tackleFactor);

    const made = createStrengthCatalog(undefined, { groupConfidence: 0.9, unknownTypeConfidence: 0.6 });
    assert.strictEqual(made.ok, true, JSON.stringify(made));
    const built = buildResolverParams(config.resolveConfig({ modDir: MOD_DIR, env: {} }).config);
    assert.strictEqual(built.ok, true, JSON.stringify(built));
    const lossesOfA = (support) => {
      let lost = 0;
      for (let seed = 1; seed <= TRIALS; seed += 1) {
        const a = [ships("battlecruiser", 10), ...(support ? [ships("logistics", 2), ships("ewar", 2)] : [])];
        const input = makeInput({ seed, sideA: [{ ships: a }], sideB: [{ ships: [ships("battlecruiser", 12)] }] });
        const r = resolver.resolve(input, made.catalog, built.params);
        assert.strictEqual(r.ok, true, JSON.stringify(r));
        lost += r.result.destroyedShips.filter((g) => g.fleetId.startsWith("fleet_a") && g.hullGroup === "battlecruiser")
          .reduce((n, g) => n + g.count, 0);
      }
      return lost;
    };
    const withSupport = lossesOfA(true);
    const without = lossesOfA(false);
    assert.ok(withSupport < without, `battlecruisers lost with support ${withSupport}, without ${without}`);

    const source = fs.readFileSync(path.join(MOD_DIR, "lib", "battle", "resolverInternalV1.js"), "utf8");
    assert.ok(!/dangerNPC|dangerNpc/.test(source));
  });
};
