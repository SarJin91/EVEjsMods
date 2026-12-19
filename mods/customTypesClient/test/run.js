"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const os = require("node:os");

const MOD_DIR = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(MOD_DIR, "evejs-launcher.mod.json"), "utf8"));
const helper = require(path.join(MOD_DIR, "helper.js"));
const FAKE_BIN = "/lne-test-bin/";

function withTemp(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctc-helper-"));
  try {
    body(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function request(action, clientRoot) {
  return {
    protocol: "evejs_launcher_mod_v1",
    requestId: `req-${action}`,
    action,
    mod: { identity: "customTypesClient@1.3.0", root: MOD_DIR },
    runtime: { clientRoot },
  };
}

function posixFs(binDir) {
  return {
    ...fs,
    statSync: (file, ...rest) => fs.statSync(
      String(file).startsWith(FAKE_BIN) ? path.join(binDir, String(file).slice(FAKE_BIN.length)) : file, ...rest),
  };
}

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
      helper: { runtime: "node", path: "helper.js" },
      capabilities: ["install", "verify", "prepare_profile", "prepare_disable", "prepare_remove", "recover"],
    });
    assert.equal(manifest.updates.provider, "github");
    assert.ok(manifest.description.length > 0 && manifest.description.length <= 1000);
    assert.match(manifest.description, /Linux[^.]*python3/);
    assert.equal(manifest.version, "1.3.0");
  }],
  ["windows delegates to helper.ps1", () => withTemp((dir) => {
    const systemRoot = path.join(dir, "Windows");
    const powershell = path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    fs.mkdirSync(path.dirname(powershell), { recursive: true });
    fs.writeFileSync(powershell, "");
    const requestPath = path.join(dir, "request.json");
    const resultPath = path.join(dir, "result.json");
    fs.writeFileSync(requestPath, JSON.stringify(request("install", dir)));
    const calls = [];
    const code = helper.run({
      argv: ["--request", requestPath, "--result", resultPath],
      platform: "win32",
      env: { SystemRoot: systemRoot },
      fs,
      spawnSync: (file, args, options) => { calls.push({ file, args, options }); return { status: 3 }; },
      helperDir: MOD_DIR,
    });
    assert.equal(code, 3);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].file, powershell);
    assert.deepEqual(calls[0].args, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
      "-File", path.join(MOD_DIR, "helper.ps1"), "-RequestPath", requestPath, "-ResultPath", resultPath]);
    assert.equal(calls[0].options.stdio, "inherit");
    assert.ok(!fs.existsSync(resultPath));
  })],
  ["linux runs launcher_helper with python3", () => withTemp((dir) => {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "python3"), "");
    const requestPath = path.join(dir, "request.json");
    const resultPath = path.join(dir, "result.json");
    const sent = request("install", dir);
    fs.writeFileSync(requestPath, JSON.stringify(sent));
    for (const writes of [true, false]) {
      fs.rmSync(resultPath, { force: true });
      const calls = [];
      const code = helper.run({
        argv: ["--request", requestPath, "--result", resultPath],
        platform: "linux",
        env: { PATH: "/lne-test-bin:/lne-missing", PYTHONHOME: "/x", PYTHONPATH: "/y", HOME: "/home/pilot" },
        fs: posixFs(bin),
        spawnSync: (file, args, options) => {
          calls.push({ file, args, options });
          if (args[0] === "-I") return { status: 0 };
          if (writes) fs.writeFileSync(resultPath, JSON.stringify(helper.reply(sent, "ready", "Applied.")));
          return writes ? { status: 0, stdout: "", stderr: "" } : { status: 1, stdout: "", stderr: "Traceback...\nBoom\n" };
        },
        helperDir: MOD_DIR,
      });
      assert.equal(calls.length, 2);
      assert.equal(calls[0].file, "/lne-test-bin/python3");
      assert.equal(calls[0].args[0], "-I");
      assert.equal(calls[1].file, "/lne-test-bin/python3");
      assert.deepEqual(calls[1].args, ["-B", path.join(MOD_DIR, "launcher_helper.py"), "--request", requestPath,
        "--result", resultPath]);
      assert.ok(!("PYTHONHOME" in calls[1].options.env) && !("PYTHONPATH" in calls[1].options.env));
      assert.equal(calls[1].options.env.HOME, "/home/pilot");
      const result = JSON.parse(fs.readFileSync(resultPath, "utf8"));
      assert.equal(result.requestId, sent.requestId);
      if (writes) {
        assert.equal(code, 0);
        assert.equal(result.state, "ready");
      } else {
        assert.equal(code, 1);
        assert.equal(result.state, "failed");
        assert.match(result.message, /stopped without a reply: Boom$/);
      }
    }
  })],
  ["linux without python refuses install with a hint", () => withTemp((dir) => {
    const requestPath = path.join(dir, "request.json");
    const resultPath = path.join(dir, "result.json");
    const sent = request("install", dir);
    fs.writeFileSync(requestPath, JSON.stringify(sent));
    const code = helper.run({
      argv: ["--request", requestPath, "--result", resultPath],
      platform: "linux",
      env: { PATH: "/lne-missing" },
      fs: posixFs(path.join(dir, "none")),
      spawnSync: () => ({ status: 1 }),
      helperDir: MOD_DIR,
    });
    const result = JSON.parse(fs.readFileSync(resultPath, "utf8"));
    assert.equal(code, 1);
    assert.equal(result.state, "failed");
    assert.equal(result.requestId, sent.requestId);
    assert.match(result.message, /python3/);
    assert.deepEqual(Object.keys(result), ["protocol", "requestId", "success", "state", "message", "restartRequired",
      "contributions", "environment", "arguments"]);
  })],
  ["linux without python restores on disable", () => withTemp((dir) => {
    const client = path.join(dir, "client");
    fs.mkdirSync(client);
    const requestPath = path.join(dir, "request.json");
    const resultPath = path.join(dir, "result.json");
    const sent = request("prepare_disable", client);
    fs.writeFileSync(requestPath, JSON.stringify(sent));
    const runOnce = () => helper.run({
      argv: ["--request", requestPath, "--result", resultPath],
      platform: "linux",
      env: { PATH: "" },
      fs: posixFs(path.join(dir, "none")),
      spawnSync: () => ({ status: 1 }),
      helperDir: MOD_DIR,
    });
    assert.equal(runOnce(), 0);
    let result = JSON.parse(fs.readFileSync(resultPath, "utf8"));
    assert.equal(result.state, "ready");
    assert.deepEqual(result.receipt, { base: "client", path: "_local/mod-receipts/customTypesClient.json",
      state: "restored", schemaVersion: 1 });
    const receiptPath = path.join(client, "_local", "mod-receipts", "customTypesClient.json");
    assert.deepEqual(JSON.parse(fs.readFileSync(receiptPath, "utf8")),
      { schemaVersion: 1, modIdentity: sent.mod.identity, clientRoot: client, state: "restored" });
    assert.ok(!fs.existsSync(`${receiptPath}.tmp`));
    fs.writeFileSync(receiptPath, JSON.stringify({ schemaVersion: 1, state: "active" }));
    assert.equal(runOnce(), 1);
    result = JSON.parse(fs.readFileSync(resultPath, "utf8"));
    assert.equal(result.state, "failed");
    assert.match(result.message, /cannot be removed/);
  })],
  ["package holds the helper files and no loader", () => {
    for (const file of ["helper.js", "helper.ps1", "launcher_helper.py", "README.md", "CREDITS.md", "LICENSE"]) {
      assert.ok(fs.existsSync(path.join(MOD_DIR, file)), file);
    }
    assert.ok(!fs.readdirSync(MOD_DIR).some((name) => name.startsWith("loader.js")));
    const helper = fs.readFileSync(path.join(MOD_DIR, "helper.ps1"), "utf8");
    assert.match(helper, /\[string\]\$RequestPath/);
    assert.match(helper, /\[string\]\$ResultPath/);
    assert.match(helper, /launcher_helper\.py/);
    assert.match(helper, /^# SPDX-License-Identifier: AGPL-3\.0-only AND GPL-3\.0-only/);
  }],
  ["helper uses its own installer", () => {
    const toolsFile = path.join(MOD_DIR, "python_tools.ps1");
    assert.ok(fs.existsSync(toolsFile), "python_tools.ps1");
    const tools = fs.readFileSync(toolsFile, "utf8");
    assert.match(tools, /^# SPDX-License-Identifier: AGPL-3\.0-only/);
    assert.match(tools, /a425c758d38f8e28b56f4724b499239a/);
    assert.match(tools, /'https:\/\/api\.nuget\.org\/v3-flatcontainer\/python\/3\.12\.\d+\/python\.3\.12\.\d+\.nupkg'/);
    assert.match(tools, /\$Python3PackageSha256 = '[0-9a-f]{64}'/);
    const helper = fs.readFileSync(path.join(MOD_DIR, "helper.ps1"), "utf8");
    assert.match(helper, /^\s*\. \$toolsScript$/m);
    for (const [name, text] of [["python_tools.ps1", tools], ["helper.ps1", helper]]) {
      assert.ok(/^[\x00-\x7f]*$/.test(text), `${name} is ASCII`);
    }
    for (const name of ["ElysianToolSuite", "Bootstrap.ps1", "Launch-Elysian-Tools"]) {
      assert.ok(!helper.includes(name), name);
    }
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
