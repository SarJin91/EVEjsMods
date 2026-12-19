"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const Module = require("module");

const {
  EXPORT_NAME, WRAP_MARKER, deflateWindowLines, createWrappedBuilder,
} = require("../lib/serverHealthDeflate");
const { loadConfig } = require("../config");

const WINDOW_FILE = path.resolve(__dirname, "../../../server/src/services/serverHealth/client/serverHealthWindow.py");
const TARGET_REL = path.join("server", "src", "services", "serverHealth", "serverHealthClientDelivery.js");
const VENDOR_FILE = path.resolve(__dirname, "../../..", TARGET_REL);
const VENDOR_DECODE = "base64.b64decode('${readEncodedClientSource()}')";

function countOf(text, needle) {
  return text.split(needle).length - 1;
}

function readVendorTemplate(text) {
  const body = /\nfunction buildServerHealthWindowSignedFuncSource\(\) \{\n([\s\S]*?)\n\}\n/.exec(text);
  if (!body) return { ok: false, reason: "NO_BUILDER" };
  const exportsBlock = /\nmodule\.exports = \{([\s\S]*?)\};/.exec(text);
  if (!exportsBlock || !/\bbuildServerHealthWindowSignedFuncSource\b/.test(exportsBlock[1])) {
    return { ok: false, reason: "NOT_EXPORTED" };
  }
  if (countOf(text, VENDOR_DECODE) !== 1 || countOf(body[1], VENDOR_DECODE) !== 1) {
    return { ok: false, reason: "DECODE_CALL_COUNT" };
  }
  const moduleName = /\nconst CLIENT_MODULE_NAME = "([^"]*)";/.exec(text);
  if (!moduleName) return { ok: false, reason: "NO_MODULE_NAME" };
  const build = new Function("CLIENT_MODULE_NAME", "readEncodedClientSource", body[1]);
  return { ok: true, build: (encoded) => build(moduleName[1], () => encoded) };
}

const VENDOR_TEMPLATE = readVendorTemplate(fs.readFileSync(VENDOR_FILE, "utf8").replace(/\r\n/g, "\n"));

function vendorLines(encoded) {
  assert.strictEqual(VENDOR_TEMPLATE.ok, true, VENDOR_TEMPLATE.reason);
  return VENDOR_TEMPLATE.build(encoded);
}

function windowBytes() {
  return fs.readFileSync(WINDOW_FILE);
}

function payloadOf(line) {
  const match = /__import__\('zlib'\)\.decompress\(base64\.b64decode\('([A-Za-z0-9+/=]+)'\)\)/.exec(line);
  return match ? match[1] : null;
}

function writeTarget(lines, throwing) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hotpath-server-health-"));
  const file = path.join(root, TARGET_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = throwing
    ? "module.exports = { buildServerHealthWindowSignedFuncSource() { throw new Error('vendor failed'); } };\n"
    : `const LINES = ${JSON.stringify(lines)};\nmodule.exports = { buildServerHealthWindowSignedFuncSource() { return LINES.slice(); } };\n`;
  fs.writeFileSync(file, body);
  return { root, file };
}

function register({ test, loader }) {
  test("server-health-deflate-vendor-template: the exported builder has exactly one raw base64 window decode", () => {
    assert.strictEqual(VENDOR_TEMPLATE.ok, true, `${VENDOR_FILE}: ${VENDOR_TEMPLATE.reason}`);
    const lines = vendorLines("QUJD");
    assert.ok(Array.isArray(lines) && lines.every((line) => typeof line === "string"));
    assert.strictEqual(lines.filter((line) => line.includes("base64.b64decode('QUJD')")).length, 1);
    assert.ok(!lines.some((line) => line.includes("zlib")), lines.join("\n"));
  });

  test("server-health-deflate-identity: one line changes and inflates to the window file bytes", () => {
    const raw = windowBytes();
    const lines = vendorLines(raw.toString("base64"));
    const result = deflateWindowLines(lines);
    assert.strictEqual(result.ok, true, result.reason);
    assert.strictEqual(result.lines.length, lines.length);
    const changed = result.lines.map((line, i) => (line === lines[i] ? -1 : i)).filter((i) => i >= 0);
    assert.deepStrictEqual(changed, [4]);
    const line = result.lines[4];
    assert.ok(zlib.inflateSync(Buffer.from(payloadOf(line), "base64")).equals(raw));
    assert.ok(line.startsWith(" exec compile(__import__('zlib').decompress(base64.b64decode('"), line.slice(0, 80));
    assert.ok(line.endsWith("')), '<evejs-server-health>', 'exec') in _evejs_health.__dict__"));
    assert.ok(!line.includes("\""));
    assert.ok(result.savedBytes > 30000, String(result.savedBytes));
    assert.strictEqual(result.savedBytes, lines[4].length - line.length);
  });

  test("server-health-deflate-refusals: other line shapes return the input lines with a reason, logged once", () => {
    const good = vendorLines(windowBytes().toString("base64"));
    const cases = [
      [good.filter((_line, i) => i !== 4), "NO_LINE"],
      [[...good, good[4]], "AMBIGUOUS"],
      [vendorLines("@@"), "NOT_BASE64"],
      [vendorLines("abc"), "NOT_BASE64"],
      [vendorLines(Buffer.from("tiny").toString("base64")), "NOT_SMALLER"],
    ];
    for (const [lines, reason] of cases) {
      const copy = lines.slice();
      const result = deflateWindowLines(lines);
      assert.deepStrictEqual([result.ok, result.reason], [false, reason], reason);
      assert.strictEqual(result.lines, lines, reason);
      assert.deepStrictEqual(lines, copy, reason);
    }
    assert.deepStrictEqual(deflateWindowLines("x"), { ok: false, reason: "NOT_ARRAY", lines: "x" });
    const logged = [];
    const counts = { rewritten: 0, refused: 0 };
    const vendor = () => vendorLines("@@");
    const wrapped = createWrappedBuilder(vendor, { info: (line) => logged.push(line) }, counts);
    assert.deepStrictEqual(wrapped(), vendorLines("@@"));
    assert.deepStrictEqual(wrapped(), vendorLines("@@"));
    assert.deepStrictEqual(logged, ["server health window kept as base64 - NOT_BASE64"]);
    assert.deepStrictEqual(counts, { rewritten: 0, refused: 2 });
  });

  test("server-health-deflate-wrap: hook wraps the export once, honours the flag and keeps vendor throws", () => {
    const lines = vendorLines(windowBytes().toString("base64"));
    const before = Module._load;
    const tree = writeTarget(lines, false);
    const thrower = writeTarget(null, true);
    const logged = [];
    const log = (line) => logged.push(line);
    try {
      const settingsPath = path.join(__dirname, "missing.json");
      assert.strictEqual(loadConfig({ env: {}, settingsPath }).serverHealthDeflate, true);
      assert.strictEqual(loadConfig({ env: { HOTPATH_PRESET: "none" }, settingsPath }).serverHealthDeflate, true);
      const off = loadConfig({ env: { HOTPATH_SERVER_HEALTH_DEFLATE: "0" }, settingsPath });
      assert.strictEqual(off.serverHealthDeflate, false);
      assert.strictEqual(loader.installServerHealthDeflateHook(off, { log, cache: {} }), null);
      assert.strictEqual(Module._load, before);
      assert.strictEqual(loader.serverHealthDeflateStateText(null), "off");

      const vendorThrows = require(thrower.file);
      assert.strictEqual(vendorThrows[EXPORT_NAME][WRAP_MARKER], undefined);
      const step = loader.installServerHealthDeflateHook({ serverHealthDeflate: true }, { log, cache: require.cache });
      assert.strictEqual(step.stateText(), "hooked");
      const exportsObject = require(tree.file);
      const fn = exportsObject[EXPORT_NAME];
      assert.strictEqual(typeof fn[WRAP_MARKER], "function");
      const out = exportsObject[EXPORT_NAME]();
      assert.notDeepStrictEqual(out, lines);
      assert.strictEqual(out.filter((line, i) => line !== lines[i]).length, 1);
      assert.strictEqual(require(tree.file)[EXPORT_NAME], fn);
      loader.installServerHealthDeflateHook({ serverHealthDeflate: true }, { log, cache: require.cache });
      assert.strictEqual(exportsObject[EXPORT_NAME], fn);
      assert.strictEqual(require(tree.file)[EXPORT_NAME], fn);
      assert.strictEqual(step.stateText(), "rewritten:1 refused:0");

      assert.strictEqual(typeof vendorThrows[EXPORT_NAME][WRAP_MARKER], "function");
      assert.throws(() => vendorThrows[EXPORT_NAME](), /^Error: vendor failed$/);

      const deflateSync = zlib.deflateSync;
      zlib.deflateSync = () => { throw new Error("deflate broken"); };
      try {
        const broken = createWrappedBuilder(() => lines.slice(), { info: log });
        assert.deepStrictEqual(broken(), lines);
      } finally {
        zlib.deflateSync = deflateSync;
      }
      assert.ok(logged.includes("server health window kept as base64 - deflate broken"), logged.join("\n"));
    } finally {
      Module._load = before;
      delete require.cache[tree.file];
      delete require.cache[thrower.file];
      fs.rmSync(tree.root, { recursive: true, force: true });
      fs.rmSync(thrower.root, { recursive: true, force: true });
    }
  });
}

module.exports = { register };
