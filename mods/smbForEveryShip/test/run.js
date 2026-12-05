"use strict";

// Usage: node mods/smbForEveryShip/test/run.js [--only <fragment>[,<fragment>]]

process.env.EVEJS_SMB_ENABLED = "0";

const TEST_FILES = ["./smb.test", "./hooks.test", "./rig.test"];

const onlyIndex = process.argv.indexOf("--only");
const onlyFragments = onlyIndex >= 0 && process.argv[onlyIndex + 1]
  ? process.argv[onlyIndex + 1].split(",").map((part) => part.trim()).filter(Boolean)
  : [];

const cases = [];
function test(name, operation) {
  cases.push({ name, operation });
}

for (const file of TEST_FILES) require(file)({ test });

let passed = 0;
let failed = 0;
let skipped = 0;
const started = Date.now();
for (const { name, operation } of cases) {
  if (onlyFragments.length > 0 && !onlyFragments.some((fragment) => name.includes(fragment))) continue;
  try {
    const outcome = operation();
    if (outcome === "SKIP") {
      skipped += 1;
      console.log(`SKIP ${name}`);
      continue;
    }
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}`);
    console.error(`     ${(error && error.stack) || error}`);
  }
}
const total = passed + failed;
console.log(`${passed}/${total} PASS${skipped ? `, ${skipped} SKIP` : ""} (${Date.now() - started} ms)`);
process.exitCode = failed > 0 || total === 0 ? 1 : 0;
