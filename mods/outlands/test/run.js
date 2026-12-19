"use strict";

process.env.OUTLANDS_NO_INSTALL = "1";

const path = require("node:path");

const TEST_FILES = Object.freeze([
  "adapter/rpcGuards.test.js",
  "adapter/starterKit.test.js",
  "starter/pack.test.js",
  "stations/builtIns.test.js",
  "stations/builtInServices.test.js",
  "stations/fuelEffects.test.js",
  "stations/miniStructures.test.js",
  "fogOfWar/fogOfWar.test.js",
  "fittedNpcs/fittedNpcs.test.js",
  "galaxy/generate.test.js",
  "galaxy/clientProbe.test.js",
  "mapFog/mapFog.test.js",
  "founding/founding.test.js",
  "hangar/hangar.test.js",
  "hangar/industry.test.js",
  "ice/anomalySystems.test.js",
  "ice/buyOrders.test.js",
  "industry/industrySpeed.test.js",
  "market/empireMarket.test.js",
  "market/empireListing.test.js",
  "market/sellTypeGuard.test.js",
  "market/marketReaders.test.js",
  "stations/structureTypes.test.js",
  "stations/deploy.test.js",
  "stations/anchoring.test.js",
  "stations/survival.test.js",
  "travel/gateToll.test.js",
  "travel/gateFuel.test.js",
  "travel/fuelBay.test.js",
  "travel/repairPrice.test.js",
  "vendor/vendorFacts.test.js",
  "window/view.test.js",
  "window/client.test.js",
  "lossRisk/insurance.test.js",
  "lossRisk/fullLoot.test.js",
  "lossRisk/medicalClone.test.js",
  "rules/rulesContract.test.js",
]);

const onlyAt = process.argv.indexOf("--only");
const only = onlyAt < 0 ? null : String(process.argv[onlyAt + 1] || "").split(",").filter(Boolean);

const cases = [];

function selected(rel, name) {
  return !only || only.some((fragment) => rel.includes(fragment) || name.includes(fragment));
}

async function main() {
  const started = Date.now();
  for (const rel of TEST_FILES) {
    const test = (name, fn) => {
      if (selected(rel, name)) cases.push({ name, fn });
    };
    try {
      require(path.join(__dirname, rel))({ test });
    } catch (err) {
      cases.push({ name: `load ${rel}`, fn: () => { throw err; } });
    }
  }
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  for (const c of cases) {
    try {
      const outcome = await c.fn();
      if (outcome && typeof outcome.skip === "string") {
        skipped += 1;
        console.log(`SKIP ${c.name} - ${outcome.skip}`);
        continue;
      }
      passed += 1;
      console.log(`PASS ${c.name}`);
    } catch (err) {
      failed += 1;
      console.log(`FAIL ${c.name}`);
      console.log(`     ${(err && err.stack) || err}`);
    }
  }
  const tag = only ? " [only]" : "";
  console.log(`\n${passed}/${passed + failed} PASS, ${skipped} SKIP${tag} (${Date.now() - started} ms)`);
  if (failed > 0 || (only && passed + failed + skipped === 0)) process.exitCode = 1;
}

main().catch((err) => {
  console.log(`FAIL runner - ${(err && err.stack) || err}`);
  process.exitCode = 1;
});
