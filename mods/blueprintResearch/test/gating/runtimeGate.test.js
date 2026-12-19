"use strict";

const assert = require("node:assert/strict");
const { openStore } = require("../../lib/store/blueprintResearchStore");
const { createRuntime } = require("../../lib/runtime");
const { cfg, sqliteDatabase, tempDir, removeDir } = require("../helpers");
const { BIG, SMALL, STARTER, T1, T2 } = require("./gateWorld");

const CATEGORY = Object.freeze({ [T1.productTypeId]: 7, [T2.productTypeId]: 7, [BIG.productTypeId]: 17,
  [SMALL.productTypeId]: 17, [STARTER.productTypeId]: 4 });
const PRICES = Object.freeze({ [BIG.productTypeId]: 900, [SMALL.productTypeId]: 100 });

function definition(ids, materials, invented = null) {
  const activities = { manufacturing: { materials: materials.map((m) => ({ typeID: m.productTypeId, quantity: 1 })),
    products: [{ typeID: ids.productTypeId, quantity: 1 }] } };
  if (invented) activities.invention = { materials: [], products: [{ typeID: invented.blueprintTypeId, quantity: 1 }] };
  return { blueprintTypeID: ids.blueprintTypeId, productTypeID: ids.productTypeId, maxProductionLimit: 10, activities };
}

function fakeAdapter() {
  const definitions = [definition(T1, [BIG, SMALL], T2), definition(T2, [BIG]), definition(BIG, []),
    definition(SMALL, []), definition(STARTER, [])];
  const typeOf = (typeID) => ({ typeID, name: `Product ${typeID}`, categoryID: CATEGORY[typeID] || 9, groupID: 1,
    basePrice: PRICES[typeID] || 0, published: true });
  const modules = {
    "services/industry/industryStaticData": { listBlueprintDefinitions: () => definitions },
    "services/inventory/itemTypeRegistry": { resolveItemByTypeID: typeOf },
    "services/inventory/blueprintRewardState": { isBlueprintCopyRewardType: () => true },
  };
  return {
    runProbe: () => ({ passed: true, problems: [], pillars: { core: "ok", claim: "drift", discovery: "drift",
      market: "drift", noPoints: "drift", client: "drift" } }),
    moduleCount: 1,
    getServerSrc: () => "/srv",
    requireGame: (relPath) => (modules[relPath] ? { ok: true, exports: modules[relPath] }
      : { ok: false, reason: "not_in_game_modules" }),
  };
}

function boot(settings, deps = {}) {
  const root = tempDir("gating-runtime");
  const lines = [];
  const opened = openStore({ Database: sqliteDatabase(), filePath: ":memory:", now: () => 1000 });
  assert.equal(opened.ok, true, opened.detail);
  const runtime = createRuntime({
    settings: cfg({ marketFilterEnabled: false, noPointsEnabled: false, clientWindowEnabled: false,
      labEnabled: false, pointsScaleEnabled: false, starterTypeIds: [STARTER.productTypeId], ...settings }),
    dataDir: root, now: () => 1000,
    logger: { log: (line) => lines.push(line), logError: (line) => lines.push(`ERROR ${line}`), debug() {} },
    resolveDriver: () => ({ ok: true, Database: null }), openStore: () => opened, bootId: "boot-gate", ...deps,
  });
  assert.equal(runtime.start(fakeAdapter(), {}).ok, true);
  runtime.stop();
  removeDir(root);
  return { runtime, lines, gatingLines: lines.filter((line) => line.startsWith("gating:")) };
}

module.exports = ({ test }) => {
  test("catalog build makes the gate; coverage report off still gates; graph failure -> gating off log", () => {
    const on = boot({ gatingEnabled: true, coverageReportEnabled: false });
    assert.deepEqual(on.gatingLines, ["gating: on gated=1 edges=1 invention=1 droppedUncovered=3 ms=0 "
      + `e.g. Product ${T2.productTypeId} needs Product ${T1.productTypeId}`], on.lines.join("\n"));
    assert.equal(on.lines.some((line) => line.startsWith("coverage:")), false);
    assert.deepEqual(on.runtime.gate.prerequisitesOf(T2.productTypeId).map((p) => [p.typeId, p.why]),
      [[T1.productTypeId, "invention"]]);
    assert.deepEqual(on.runtime.gate.prerequisitesOf(STARTER.productTypeId), []);
    assert.ok(on.lines.some((line) => line.startsWith("active - ") && line.includes(" gating=on ")));
    assert.match(on.runtime.summary(), / lockedClaims=0 lockedBpoSkipped=0$/);

    const broken = boot({ gatingEnabled: true }, { typeFacts: () => {
      throw new Error("type facts unavailable");
    } });
    assert.deepEqual(broken.gatingLines, ["gating: off - NO_RECIPE_GRAPH"]);
    assert.equal(broken.runtime.gate, null);

    const off = boot({});
    assert.deepEqual(off.gatingLines, ["gating: off"]);
    assert.equal(off.runtime.gate, null);
    assert.ok(off.lines.some((line) => line.startsWith("active - ") && line.includes(" gating=off ")));
  });
};
