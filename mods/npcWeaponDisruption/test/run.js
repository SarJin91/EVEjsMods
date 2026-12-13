"use strict";

process.env.NPCWD_NO_INSTALL = "1";

const TEST_FILES = Object.freeze([
  "./disruption.test.js",
  "./equipmentView.test.js",
  "./hook.test.js",
  "./vendorFacts.test.js",
  "./deployment.test.js",
]);

const onlyAt = process.argv.indexOf("--only");
const only = onlyAt < 0 ? null : String(process.argv[onlyAt + 1] || "").split(",").filter(Boolean);

const tests = [];
for (const file of TEST_FILES) {
  require(file)({ test: (name, fn) => tests.push({ file, name, fn }) });
}

const selected = tests.filter((entry) => !only ||
  only.some((fragment) => entry.file.includes(fragment) || entry.name.includes(fragment)));
let passed = 0;
let failed = 0;
for (const entry of selected) {
  try {
    entry.fn();
    passed += 1;
    console.log(`PASS ${entry.name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${entry.name}`);
    console.log((error && error.stack) || error);
  }
}
console.log(`${passed}/${selected.length} PASS`);
process.exitCode = failed > 0 || selected.length === 0 ? 1 : 0;
