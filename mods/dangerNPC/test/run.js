"use strict";

// Usage: node mods/dangerNPC/test/run.js [--only <fragment>[,<fragment>]]

const TEST_FILES = ["./config.test", "./catalog.test", "./planner.test", "./registry.test", "./strength.test",
  "./vendorFacts.test", "./rows.test", "./assistanceHide.test", "./hooks.test", "./driver.test", "./api.test"];

const onlyIndex = process.argv.indexOf("--only");
const onlyFragments = onlyIndex >= 0 && process.argv[onlyIndex + 1]
  ? process.argv[onlyIndex + 1].split(",").map((part) => part.trim()).filter(Boolean)
  : [];

const cases = [];
for (const file of TEST_FILES) {
  if (onlyFragments.length > 0 && !onlyFragments.some((fragment) => file.includes(fragment))) continue;
  require(file)({ test: (name, operation) => cases.push({ name: `${file.slice(2)}: ${name}`, operation }) });
}

let passed = 0;
let failed = 0;
const started = Date.now();
for (const { name, operation } of cases) {
  try {
    operation();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}`);
    console.error(`     ${(error && error.stack) || error}`);
  }
}
const total = passed + failed;
console.log(`${passed}/${total} PASS (${Date.now() - started} ms)`);
process.exitCode = failed > 0 || total === 0 ? 1 : 0;
