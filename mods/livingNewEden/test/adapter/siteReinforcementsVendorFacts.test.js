"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");

function readSource(rel) {
  return fs.readFileSync(path.join(SERVER_SRC, rel), "utf8").replace(/\r\n/g, "\n");
}

function bodyOf(source, name) {
  const start = source.indexOf(`\nfunction ${name}(`);
  assert.ok(start >= 0, `function ${name} not found`);
  const next = source.slice(start + 1).search(/\n(async )?function /);
  return source.slice(start, next < 0 ? source.length : start + 1 + next);
}

module.exports = ({ test, skip }) => {
  if (!fs.existsSync(SERVER_SRC)) {
    skip("SRV1-4 site reinforcement vendor facts", "server/src not found");
    return;
  }

  test("SRV1 vendor: universe site encounter scope metadata carries dungeonSiteInstanceID into the spawn", () => {
    const source = readSource("services/dungeon/dungeonUniverseSiteService.js");
    assert.match(source,
      /const encounterScopeMetadata = \{\n\s+dungeonMaterializedSiteContent: true,\n\s+dungeonSiteInstanceID: instanceID,/);
    assert.match(source, /entityScopeMetadata: encounterScopeMetadata,/);
  });

  test("SRV2 vendor: the native NPC entity record spreads the validated scope metadata", () => {
    const body = bodyOf(readSource("space/npc/nativeNpcService.js"), "spawnNativeNpcEntityInContext");
    assert.match(body, /validateStoredEntityScopeMetadata\(\n\s+options\.entityScopeMetadata,/);
    assert.match(body, /\.\.\.scopeResolution\.data\.metadata,/);
  });

  test("SRV3 vendor: buildBeltRatSpawnPlan honours forceSpecialSpawnKind, skipSpecialSpawns, min/maxCount", () => {
    const source = readSource("space/npc/beltRatRuntime.js");
    assert.match(bodyOf(source, "buildSpecialBeltRatSpawnPlan"), /options\.forceSpecialSpawnKind \|\|/);
    assert.match(bodyOf(source, "buildSpecialBeltRatSpawnPlan"), /errorMsg: "SPECIAL_SPAWN_NOT_ELIGIBLE",/);
    assert.match(bodyOf(source, "rollSpecialSpawnKind"), /if \(options\.skipSpecialSpawns === true \|\|/);
    const count = bodyOf(source, "resolveSpawnCount");
    assert.match(count, /toInt\(options\.minCount, /);
    assert.match(count, /toInt\(options\.maxCount, /);
    assert.match(bodyOf(source, "resolveSpecialSpawnCount"), /default:\n\s+return 1;/);
    assert.match(bodyOf(source, "isSpecialSpawnKindEligible"),
      /case "commander":\n\s+return Boolean\(COMMANDER_POOL_QUERY_BY_FACTION\[factionKey\]\);/);
    assert.match(bodyOf(source, "buildBeltRatSpawnPlan"),
      /const factionKey = resolveConcretePirateFactionKey\(systemID, options\);/);
    assert.match(source, /^ {2}buildBeltRatSpawnPlan,$/m);
  });

  test("SRV4 vendor: dungeonRuntime exports getInstanceSummary and the summary keeps the exclusion fields", () => {
    const runtime = readSource("services/dungeon/dungeonRuntime.js");
    assert.match(runtime, /\nfunction getInstanceSummary\(instanceID\) \{/);
    assert.match(runtime, /^ {2}getInstanceSummary,$/m);
    const summary = bodyOf(readSource("services/dungeon/dungeonRuntimeState.js"), "buildInstanceSummary");
    for (const field of ["instanceScope", "siteFamily", "siteKind", "siteOrigin", "factionID", "solarSystemID",
      "templateID", "ownership", "runtimeFlags", "metadata"]) {
      assert.match(summary, new RegExp(`\\n\\s+${field}: instance\\.${field},`), field);
    }
  });
};
