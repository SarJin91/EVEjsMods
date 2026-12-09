"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const MOD_DIR = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(MOD_DIR, "evejs-launcher.mod.json"), "utf8"));

const tests = [
  ["manifest declares the client package and its helper", () => {
    assert.equal(manifest.schemaVersion, 3);
    assert.equal(manifest.id, "customTypesClient");
    assert.equal(manifest.displayName, "Custom Types client data");
    assert.equal(manifest.kind, "client-package");
    assert.deepEqual(manifest.supportedBackends, ["native", "docker"]);
    assert.deepEqual(manifest.activation, { strategy: "client_package" });
    assert.equal(manifest.restart, "client");
    assert.deepEqual(manifest.requires, ["customTypes"]);
    assert.deepEqual(manifest.launcherApi, {
      version: 1,
      minLauncherVersion: "1.0.61",
      helper: { runtime: "powershell", path: "helper.ps1" },
      capabilities: ["install", "verify", "prepare_profile", "prepare_disable", "prepare_remove", "recover"],
    });
    assert.equal(manifest.updates.provider, "github");
    assert.ok(manifest.description.length > 0 && manifest.description.length <= 1000);
  }],
  ["package holds the helper files and no loader", () => {
    for (const file of ["helper.ps1", "launcher_helper.py", "README.md", "CREDITS.md", "LICENSE"]) {
      assert.ok(fs.existsSync(path.join(MOD_DIR, file)), file);
    }
    assert.ok(!fs.readdirSync(MOD_DIR).some((name) => name.startsWith("loader.js")));
    const helper = fs.readFileSync(path.join(MOD_DIR, "helper.ps1"), "utf8");
    assert.match(helper, /\[string\]\$RequestPath/);
    assert.match(helper, /\[string\]\$ResultPath/);
    assert.match(helper, /launcher_helper\.py/);
    assert.match(helper, /^# SPDX-License-Identifier: AGPL-3\.0-only AND GPL-3\.0-only/);
  }],
];

let failed = 0;
for (const [name, run] of tests) {
  try {
    run();
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}: ${error.message}`);
  }
}
console.log(`${tests.length - failed}/${tests.length} PASS`);
process.exitCode = failed ? 1 : 0;
