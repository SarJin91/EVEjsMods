"use strict";

const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { DEFAULTS } = require("../config");
const loader = require("../loader");
const { findPython27 } = require("./fixtures");

const MOD_DIR = path.resolve(__dirname, "..");
const ROOT = path.resolve(MOD_DIR, "..", "..");
const CLIENT_FILE = path.join(MOD_DIR, loader.CLIENT_SOURCE_REL);
const MAX_CLIENT_FILE_BYTES = 40960;
const COMPILE_CHECK = "import sys; compile(sys.stdin.read(), 'browser.py', 'exec'); print('compiled')";

function clientSource() {
  return fs.readFileSync(CLIENT_FILE, "utf8");
}

module.exports = function register({ test }) {
  test("MIB-CL1 browser.py is ASCII without tabs or exec/eval/compile and fits the payload limit", () => {
    const source = clientSource();
    assert.ok(Buffer.byteLength(source, "utf8") <= MAX_CLIENT_FILE_BYTES, `bytes=${Buffer.byteLength(source)}`);
    assert.ok(/^[\x00-\x7f]*$/.test(source));
    assert.ok(!source.includes("\t"));
    for (const banned of ["exec(", "eval(", "compile("]) assert.ok(!source.includes(banned), banned);
    const payload = loader.buildClientPayload(source, DEFAULTS);
    assert.equal(payload.ok, true, JSON.stringify(payload));
    assert.ok(payload.bytes <= DEFAULTS.maxClientPayloadBytes, `bytes=${payload.bytes}`);
  });

  test("MIB-CL2 BUILDS has the server client build and NEOCOM_BUTTON follows clientNeocomEnabled", () => {
    const source = clientSource();
    const profile = fs.readFileSync(path.join(ROOT, "server", "src", "network", "protocolProfile.js"), "utf8");
    const build = Number(profile.match(/clientBuild:\s*([\d_]+)/)[1].replace(/_/g, ""));
    const builds = source.match(/^ *BUILDS = \(([\d, ]+)\)/m)[1].split(",").map((s) => Number(s.trim()));
    assert.ok(builds.includes(build), `build=${build} builds=${builds}`);

    const on = loader.applyClientSettings(source, { ...DEFAULTS, clientNeocomEnabled: true });
    const off = loader.applyClientSettings(source, { ...DEFAULTS, clientNeocomEnabled: false });
    assert.match(on, /^ *NEOCOM_BUTTON = True$/m);
    assert.match(off, /^ *NEOCOM_BUTTON = False$/m);
    assert.doesNotMatch(off, /NEOCOM_BUTTON = True/);
    assert.equal(loader.applyClientSettings(source.replace("NEOCOM_BUTTON = True", "NEOCOM_BUTTON = 1"), DEFAULTS),
      null);
  });

  test("MIB-CL4 browser.py compiles under Python 2.7 and starts the Neocom watch with the button", () => {
    const source = clientSource();
    assert.match(source, /^ *_ut\.new\(self\.neocom_watch, self\.generation\)$/m);
    const python = findPython27();
    if (python === null) return { skip: "Python 2.7 not found - static checks only" };
    const off = loader.applyClientSettings(source, { ...DEFAULTS, clientNeocomEnabled: false });
    for (const text of [source, off]) {
      const run = childProcess.spawnSync(python, ["-c", COMPILE_CHECK], { input: text, encoding: "utf8", timeout: 20000 });
      assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
      assert.equal(run.stdout.trim(), "compiled");
    }
    return undefined;
  });

  test("MIB-CL5 the Neocom watch brings the button back after the list is cleared and stops on a new generation", () => {
    const python = findPython27();
    if (python === null) return { skip: "Python 2.7 not found" };
    const run = childProcess.spawnSync(python, [path.join(__dirname, "neocomHarness.py"), CLIENT_FILE],
      { encoding: "utf8", timeout: 20000 });
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    const line = run.stdout.split(/\r?\n/).find((text) => text.startsWith("RESULT:"));
    assert.ok(line, run.stdout);
    const out = JSON.parse(line.slice("RESULT:".length));
    assert.deepEqual(out.first, [1, true, ["MIB_UI:NEOCOM:ok"], 1]);
    assert.deepEqual(out.watchReset, [2, false, ["MIB_UI:NEOCOM:reinstall:extension", "MIB_UI:NEOCOM:ok"], 1, true]);
    assert.deepEqual(out.watchEnd, [1, true, [], 1, true]);
    assert.deepEqual(out.disposed, [0, false]);
    return undefined;
  });

  test("MIB-CL3 every remote method the client calls has a server handler", () => {
    const source = clientSource();
    const service = fs.readFileSync(path.join(MOD_DIR, "lib", "adapter", "clientService.js"), "utf8");
    const called = new Set();
    for (const m of source.matchAll(/RemoteSvc\(SVC\)\.(\w+)\(/g)) called.add(m[1]);
    for (const m of source.matchAll(/self\.call\([\w, ]*?'(\w+)'/g)) called.add(m[1]);
    assert.deepEqual([...called].sort(), ["GetItem", "GetPage", "Report"]);
    for (const method of called) assert.ok(service.includes(`Handle_${method}(`), method);
  });

  test("MIB-I18N1 en and pl have the same keys and cover every label key browser.py uses", () => {
    const source = clientSource();
    const keysOf = (lang) => {
      const data = JSON.parse(fs.readFileSync(path.join(MOD_DIR, "i18n", `${lang}.json`), "utf8"));
      const keys = [];
      for (const [section, entries] of Object.entries(data)) {
        for (const [key, value] of Object.entries(entries)) {
          assert.equal(typeof value, "string", `${lang} ${section}.${key}`);
          assert.ok(value.trim() !== "", `${lang} ${section}.${key}`);
          keys.push(`${section}.${key}`);
        }
      }
      return keys.sort();
    };
    const en = keysOf("en");
    assert.deepEqual(keysOf("pl"), en);
    const used = new Set();
    for (const m of source.matchAll(/\b(?:self\.)?w\('(\w+)'/g)) used.add(`window.${m[1]}`);
    for (const m of source.matchAll(/self\.lab\('(\w+)', '(\w+)'/g)) used.add(`${m[1]}.${m[2]}`);
    for (const key of ["blueprint", "product", "materials", "products", "skills"]) used.add(`window.${key}`);
    assert.ok(used.has("window.notOnClient"));
    const missing = [...used].filter((key) => !en.includes(key));
    assert.deepEqual(missing, []);
  });
};
