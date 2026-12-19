"use strict";

const assert = require("node:assert/strict");
const { labInputsFor, parseLabOverrides } = require("../../lib/core/lab");
const { computeCoverage } = require("../../lib/core/coverage");
const F = require("./fixture");

function rates(map) {
  return Object.fromEntries([...map].sort((a, b) => a[0] - b[0])
    .map(([typeId, input]) => [typeId, `${input.rule}:${Math.round(input.pointsPerUnit * 1000) / 1000}`]));
}

module.exports = ({ test }) => {
  test("lab inputs follow recipe, invention and group rules; overrides add and replace", () => {
    const world = F.labWorld();
    const entry = world.catalog.byProduct(F.TARGET.productTypeId);
    const sources = { graph: world.graph, typeFacts: F.typeFacts, groupTypes: F.groupTypes, overrides: {} };
    assert.deepEqual(rates(labInputsFor(entry, sources, world.cfg)), {
      [F.MAT_A]: "recipe:3",
      [F.MAT_B]: "recipe:10",
      [F.CHEAP]: "related:10",
      [F.DEAR]: "related:20",
      [F.DATACORE]: "datacore:5",
    });

    const add = parseLabOverrides({ [F.TARGET.productTypeId]: { mode: "add",
      inputs: [{ typeId: F.MAT_A, pointsPerUnit: 1 }, { typeId: F.EXTRA, pointsPerUnit: 4 }] } });
    assert.equal(add.ok, true);
    const added = rates(labInputsFor(entry, { ...sources, overrides: add.overrides }, world.cfg));
    assert.equal(added[F.MAT_A], "override:1");
    assert.equal(added[F.EXTRA], "override:4");
    assert.equal(added[F.MAT_B], "recipe:10");

    const replace = parseLabOverrides({ [F.TARGET.productTypeId]: { mode: "replace",
      inputs: [{ typeId: F.EXTRA, pointsPerUnit: 4 }] } });
    assert.deepEqual(rates(labInputsFor(entry, { ...sources, overrides: replace.overrides }, world.cfg)),
      { [F.EXTRA]: "override:4" });
    assert.equal(parseLabOverrides({ x: { mode: "add", inputs: [] } }).ok, false);

    const off = F.labWorld({ labRelatedEfficiency: 0, labDatacorePoints: 0 });
    assert.deepEqual(Object.keys(rates(labInputsFor(entry, sources, off.cfg))), [String(F.MAT_A), String(F.MAT_B)]);

    const covered = (cfg) => computeCoverage({ entries: world.catalog.sortedByName(), graph: world.graph, cfg,
      labInputs: (item) => labInputsFor(item, sources, cfg) }).pathsOf(F.TARGET.productTypeId);
    assert.ok(covered(world.cfg).includes("lab"));
    assert.ok(!covered(F.labWorld({ labEnabled: false }).cfg).includes("lab"));
  });
};
