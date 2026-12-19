"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { DEFAULTS } = require("../config");
const { DELIVERY_KEY } = require("../lib/adapter/clientDelivery");
const { HANDSHAKE_REL, DCB_KEY, TAIL, TAIL_MARKER, SEAM_CALL } = require("../lib/adapter/handshakeHook");
const loader = require("../loader");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const HANDSHAKE_FILE = path.join(ROOT, ...HANDSHAKE_REL);

function quietLog(lines = []) {
  return { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} };
}

function host() {
  const calls = [];
  const base = function baseCompile() {
    calls.push(Array.prototype.slice.call(arguments));
    return "compiled";
  };
  return { calls, base, moduleApi: { _load: () => ({}), _cache: {}, prototype: { _compile: base } } };
}

function boot(settings, globalObj = {}) {
  const h = host();
  const lines = [];
  const result = loader.install({ env: {}, settings: { ...DEFAULTS, ...settings }, moduleApi: h.moduleApi,
    logger: quietLog(lines), isMainThread: true, globalObj });
  return { h, lines, globalObj, ctx: result.ctx };
}

function runTail(globalObj) {
  const native = Buffer.from([0x74, 1, 0, 0, 0, 0x31]);
  const source = "\"use strict\";\nfunction buildTidiSignedFunc(clientId, options = {}) { return native; }\n"
    + TAIL + "\nreturn buildTidiSignedFunc;\n";
  const login = vm.compileFunction(source, ["native", "globalThis"])(native, globalObj);
  return { native, out: login(7, { accountRole: "1" }) };
}

module.exports = function register({ test }) {
  test("MIB-CD1 real handshake.js: tail once behind a peer hook, ready gate, LOAD_ORDER and payload limit", () => {
    const baseline = fs.readFileSync(HANDSHAKE_FILE, "utf8");
    const on = boot({});
    assert.equal(on.ctx.clientDelivery.hook.ok, true, JSON.stringify(on.ctx.clientDelivery.hook));
    assert.notEqual(on.h.moduleApi.prototype._compile, on.h.base);

    const ours = on.h.moduleApi.prototype._compile;
    const peer = function peerCompile(content, filename) {
      const wrapped = content.replace(SEAM_CALL,
        "[peerWrap(buildTidiSignedFunc(this.clientId, { accountRole: this.accountRole })), 0]");
      return ours.call(this, wrapped, filename);
    };
    assert.equal(peer.call({}, baseline, HANDSHAKE_FILE), "compiled");
    peer.call({}, baseline, HANDSHAKE_FILE);
    const content = on.h.calls[0][0];
    assert.ok(content.endsWith(TAIL));
    assert.equal(content.split(`const ${TAIL_MARKER} =`).length, 2);
    assert.ok(content.includes("peerWrap("));
    assert.ok(!on.h.calls[1][0].includes(TAIL_MARKER));
    assert.equal(on.ctx.clientDelivery.hook.state.status, "WRAPPED");

    assert.equal(on.globalObj[DELIVERY_KEY], on.ctx.clientDelivery.delivery);
    const before = runTail(on.globalObj);
    assert.equal(before.out, before.native);
    assert.deepEqual(loader.startWindow(on.ctx), { ok: true });
    assert.ok(on.lines.includes("window: client delivery ready"));
    const after = runTail(on.globalObj);
    assert.notEqual(after.out, after.native);
    assert.equal(after.out[0], 0x74);
    assert.ok(after.out.toString("ascii").includes("_mib_context"));

    const blocked = boot({}, { [DCB_KEY]: {} });
    assert.equal(blocked.ctx.clientDelivery.hook.reason, "LOAD_ORDER");
    assert.equal(blocked.h.moduleApi.prototype._compile, blocked.h.base);
    assert.equal(loader.startWindow(blocked.ctx).reason, "LOAD_ORDER");
    assert.ok(blocked.lines.includes("window: off - LOAD_ORDER"));

    const tight = boot({ maxClientPayloadBytes: 1 });
    assert.equal(tight.ctx.clientDelivery.hook.reason, "PAYLOAD_TOO_LARGE");
    assert.equal(tight.h.moduleApi.prototype._compile, tight.h.base);
    assert.equal(tight.globalObj[DELIVERY_KEY], undefined);
    const untouched = runTail(tight.globalObj);
    assert.equal(untouched.out, untouched.native);

    const off = boot({ clientWindowEnabled: false });
    assert.equal(off.ctx.clientDelivery, null);
    assert.equal(off.h.moduleApi.prototype._compile, off.h.base);
    assert.equal(loader.startWindow(off.ctx).reason, "clientWindowEnabled=false");
  });
};
