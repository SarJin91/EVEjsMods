"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const {
  READER_NAMES, TAIL, exposeReaders, installMarketReaderHook, marketReaders,
} = require("../../lib/adapter/marketReaders");
const loader = require("../../loader");
const { SERVER_SRC, cfg } = require("../helpers");

const PROXY_FILE = path.join(SERVER_SRC, "services", "market", "marketProxyService.js");
const HELPERS_FILE = path.join(SERVER_SRC, "services", "_shared", "serviceHelpers.js");
const SILENT = { log() {}, logError() {}, debug() {} };

function fakeModuleApi(cache = {}) {
  const compiled = [];
  function FakeModule() {}
  FakeModule.prototype._compile = function originalCompile(content, filename) {
    compiled.push({ content, filename });
    return filename;
  };
  return { moduleApi: Object.assign(FakeModule, { _load: () => ({}), _cache: cache }), compiled };
}

function vendorSlice(source, name) {
  const start = source.indexOf(`\nfunction ${name}(`);
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf("\n}\n", start) + 2);
}

function compileReal(source, filename) {
  const compiled = new Module(filename);
  compiled.filename = filename;
  compiled.paths = [];
  compiled._compile(source, filename);
  return compiled.exports;
}

module.exports = ({ test }) => {
  test("market readers hook appends only the reader export to the real marketProxyService source", () => {
    const raw = fs.readFileSync(PROXY_FILE, "utf8");
    const { moduleApi, compiled } = fakeModuleApi();
    const hook = installMarketReaderHook({ moduleApi, logger: SILENT });
    assert.equal(hook.ok, true);
    assert.equal(moduleApi.prototype._compile.name, "outlandsMarketReaders");
    const instance = new moduleApi();
    instance._compile("module.exports = 1;\n", path.join(SERVER_SRC, "services", "market", "marketDaemonClient.js"));
    instance._compile(raw, PROXY_FILE);
    instance._compile(raw, PROXY_FILE);
    assert.equal(hook.state.status, "EXPOSED");
    assert.deepEqual(compiled.map((entry) => entry.content), ["module.exports = 1;\n", raw + TAIL, raw]);
    assert.equal(exposeReaders(raw + TAIL), null);

    const changed = fakeModuleApi();
    const drift = installMarketReaderHook({ moduleApi: changed.moduleApi, logger: SILENT });
    const renamed = raw.replace("\nfunction marshalListToPlainArray(", "\nfunction marshalListToArray(");
    new changed.moduleApi()._compile(renamed, PROXY_FILE);
    assert.equal(drift.state.status, "SOURCE_CHANGED");
    assert.equal(changed.compiled[0].content, renamed);
    assert.deepEqual(installMarketReaderHook({ moduleApi: fakeModuleApi({ [PROXY_FILE]: {} }).moduleApi }),
      { ok: false, reason: "ALREADY_LOADED" });
    assert.deepEqual(installMarketReaderHook({ moduleApi: { _cache: {} } }), { ok: false, reason: "SEAM_CHANGED" });
  });

  test("market readers tail publishes the vendor functions through a real CommonJS compile", () => {
    const source = fs.readFileSync(PROXY_FILE, "utf8").replace(/\r\n/g, "\n");
    const names = ["normalizeNumericValue", ...READER_NAMES, "isMarshalKeyValObjectName"];
    const body = `"use strict";\nconst { normalizeBigInt } = require(${JSON.stringify(HELPERS_FILE)});\n`
      + `${[...new Set(names)].map((name) => vendorSlice(source, name)).join("\n")}\n`;
    const filename = path.join(path.dirname(PROXY_FILE), "marketProxyService.slice.js");
    const exposed = exposeReaders(`${body}module.exports = class MarketProxyService {};\n`);
    const readers = marketReaders(compileReal(exposed, filename));
    assert.ok(readers, "readers published");
    assert.deepEqual(Object.keys(readers), READER_NAMES);
    assert.ok(Object.isFrozen(readers));
    assert.deepEqual(readers.marshalListToPlainArray({ type: "list", items: [{ type: "dict",
      entries: [["itemID", 5]] }] }).map((entry) => entry instanceof Map), [true]);
    const frozen = exposeReaders(`${body}module.exports = Object.freeze(class MarketProxyService {});\n`);
    assert.equal(marketReaders(compileReal(frozen, filename)), null);
    assert.equal(exposeReaders(`${body}module.exports = {};\nfunction marshalListToPlainArray() {}\n`), null);
  });

  test("market readers hook is armed by the loader only when a market guard wants it", () => {
    const armed = fakeModuleApi();
    const original = armed.moduleApi.prototype._compile;
    const installed = loader.install({ settings: cfg({ stationsEnabled: false }), moduleApi: armed.moduleApi,
      globalObj: {}, isMainThread: true, env: {}, logger: SILENT });
    assert.equal(installed.ctx.marketReaders.ok, true);
    assert.notEqual(armed.moduleApi.prototype._compile, original);
    for (const settings of [{ empireMarketEnabled: false, sellTypeGuardEnabled: false },
      { empireMarketRefuseListings: false, sellTypeGuardEnabled: false }]) {
      const quiet = fakeModuleApi();
      const before = quiet.moduleApi.prototype._compile;
      const off = loader.install({ settings: cfg({ stationsEnabled: false, ...settings }), moduleApi: quiet.moduleApi,
        globalObj: {}, isMainThread: true, env: {}, logger: SILENT });
      assert.equal(off.ctx.marketReaders, null, JSON.stringify(settings));
      assert.equal(quiet.moduleApi.prototype._compile, before);
    }
  });
};
