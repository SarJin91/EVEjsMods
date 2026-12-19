"use strict";

process.env.BPR_NO_INSTALL = "1";

const path = require("node:path");

const TEST_FILES = Object.freeze([
  "config/config.test.js",
  "core/research.test.js",
  "core/catalog.test.js",
  "core/itemValue.test.js",
  "core/starter.test.js",
  "store/store.test.js",
  "service/claim.test.js",
  "service/starterClaim.test.js",
  "discovery/scanner.test.js",
  "discovery/kill.test.js",
  "discovery/hullMatch.test.js",
  "market/marketFilter.test.js",
  "noPoints/noPoints.test.js",
  "vendor/vendorFacts.test.js",
  "client/delivery.test.js",
  "client/report.test.js",
  "client/source.test.js",
  "codex/codex.test.js",
  "codex/starterTab.test.js",
  "codex/tree.test.js",
  "analysis/analysis.test.js",
  "usage/usage.test.js",
  "usage/usageHook.test.js",
  "flow/flow.test.js",
  "flow/flowService.test.js",
  "flow/claimBonus.test.js",
  "coverage/packPaths.test.js",
  "coverage/catalogRanges.test.js",
  "coverage/coverage.test.js",
  "coverage/coverageData.test.js",
  "coverage/runtimeParity.test.js",
  "coverage/coverageService.test.js",
  "coverage/gatingData.test.js",
  "coverage/starterDefaults.test.js",
  "coverage/pointTargets.test.js",
  "gating/gating.test.js",
  "gating/claimGate.test.js",
  "gating/dropGate.test.js",
  "gating/runtimeGate.test.js",
  "codex/codexGate.test.js",
  "codex/treeGate.test.js",
  "lab/labInputs.test.js",
  "lab/labQuote.test.js",
  "lab/labRun.test.js",
  "lab/labRecovery.test.js",
  "lab/labSettle.test.js",
  "vendor/typeRegistry.test.js",
  "client/labVariant.test.js",
  "core/starterCache.test.js",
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
