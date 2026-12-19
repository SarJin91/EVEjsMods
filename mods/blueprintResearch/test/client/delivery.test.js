"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { buildPayload, createClientDelivery, DELIVERY_KEY,
  MAX_SIGNED_FUNC_BYTES } = require("../../lib/adapter/clientDelivery");
const { installHandshakeHook, sha256, TAIL_MARKER, MOON_KEY } = require("../../lib/adapter/handshakeHook");
const loader = require("../../loader");
const { cfg, tempDir, removeDir } = require("../helpers");

const ROOT = path.resolve("/fake-evejs");
const HANDSHAKE_FILE = path.join(ROOT, "server", "src", "network", "tcp", "handshake.js");
const CLIENT_FILE = path.join(__dirname, "..", "..", loader.CLIENT_SOURCE_REL);

const HANDSHAKE_SOURCE = [
  "function buildTidiSignedFunc(clientId, options = {}) {",
  "  return marshal(`base(${clientId})`);",
  "}",
  "function marshal(code) {",
  "  const header = Buffer.alloc(5);",
  "  header[0] = 0x74;",
  "  header.writeUInt32LE(code.length, 1);",
  "  return Buffer.concat([header, Buffer.from(code, \"ascii\")]);",
  "}",
  "function login() {",
  "  return [buildTidiSignedFunc(this.clientId, { accountRole: this.accountRole }), 0];",
  "}",
  "module.exports = { login: (clientId) => login.call({ clientId, accountRole: 1 })[0] };",
].join("\n");

const PREVIOUS_TAIL = "\n;const __previousModLogin = buildTidiSignedFunc;\n"
  + "buildTidiSignedFunc = function () {\n"
  + "  const original = __previousModLogin.apply(this, arguments);\n"
  + "  return marshal(\"pred(\" + original.toString(\"ascii\", 5) + \")\");\n"
  + "};\n";

function fakeModuleApi() {
  const compiled = [];
  function FakeModule() {
    this.exports = {};
  }
  FakeModule.prototype._compile = function baseCompile(content, filename) {
    compiled.push({ content, filename });
    const run = new Function("module", "exports", "Buffer", content);
    run(this, this.exports, Buffer);
    return this.exports;
  };
  return { api: { prototype: FakeModule.prototype, _cache: {} }, FakeModule, compiled };
}

function installPrevious(api) {
  const inner = api.prototype._compile;
  api.prototype._compile = function previousModCompile(content, filename) {
    const args = Array.prototype.slice.call(arguments);
    if (filename === HANDSHAKE_FILE) args[0] = content + PREVIOUS_TAIL;
    return inner.apply(this, args);
  };
}

function loadHandshake(fake) {
  const mod = new fake.FakeModule();
  fake.api.prototype._compile.call(mod, HANDSHAKE_SOURCE, HANDSHAKE_FILE);
  return mod.exports;
}

function textOf(buffer) {
  assert.equal(buffer[0], 0x74);
  assert.equal(buffer.readUInt32LE(1), buffer.length - 5);
  return buffer.toString("ascii", 5);
}

function readFile(file) {
  return path.resolve(file) === HANDSHAKE_FILE ? HANDSHAKE_SOURCE : fs.readFileSync(file, "utf8");
}

function realDelivery(counters) {
  const payload = buildPayload(fs.readFileSync(CLIENT_FILE, "utf8"), cfg().maxClientPayloadBytes);
  assert.equal(payload.ok, true, JSON.stringify(payload));
  return createClientDelivery({ encoded: payload.encoded, counters });
}

function quietLogger(lines = []) {
  return { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug: (line) => lines.push(line) };
}

function installLoader(settings, fake, globalObj = {}) {
  const lines = [];
  const installed = loader.install({ settings: cfg(settings), dataDir: tempDir("client-loader"), moduleApi: fake.api,
    globalObj, logger: quietLogger(lines), env: {}, isMainThread: true,
    handshakeDeps: { root: ROOT, readFile } });
  assert.equal(installed.ok, true);
  return { ctx: installed.ctx, lines };
}

module.exports = ({ test }) => {
  test("delivery-warns-once-when-too-large", () => {
    const lines = { warn: [], debug: [] };
    const counters = {};
    const delivery = createClientDelivery({ encoded: "AAAA", counters,
      log: { warn: (line) => lines.warn.push(line), debug: (line) => lines.debug.push(line) } });
    delivery.setReady(true);
    const big = Buffer.alloc(5 + MAX_SIGNED_FUNC_BYTES, 0x31);
    big[0] = 0x74;
    big.writeUInt32LE(MAX_SIGNED_FUNC_BYTES, 1);
    assert.equal(delivery.compose(big), big);
    assert.equal(lines.warn.length, 1);
    assert.ok(lines.warn[0].includes("signedFunc would be")
      && lines.warn[0].includes("further skips are logged at debug level"), lines.warn[0]);
    assert.equal(delivery.compose(big), big);
    assert.equal(lines.warn.length, 1);
    assert.equal(lines.debug.length, 1);
    assert.equal(delivery.stats().counters["skipped.tooLarge"], 2);
    assert.equal(counters.deliveryRefused, 2);
    const debugOnly = [];
    const plain = createClientDelivery({ encoded: "AAAA", log: { debug: (line) => debugOnly.push(line) } });
    plain.setReady(true);
    assert.equal(plain.compose(big), big);
    assert.ok(debugOnly.length === 1 && debugOnly[0].includes("signedFunc would be"));
    const throwing = createClientDelivery({ encoded: "AAAA", log: { warn: () => { throw new Error("x"); } } });
    throwing.setReady(true);
    assert.equal(throwing.compose(big), big);
    assert.equal(throwing.stats().counters["skipped.tooLarge"], 1);
  });

  test("client delivery chains after previous login code", () => {
    const fake = fakeModuleApi();
    const counters = { delivered: 0, deliveryRefused: 0 };
    const delivery = realDelivery(counters);
    const lines = [];
    const hook = installHandshakeHook({ moduleApi: fake.api, globalObj: {}, root: ROOT, readFile,
      hashes: [sha256(HANDSHAKE_SOURCE)], delivery, logger: quietLogger(lines) });
    assert.equal(hook.ok, true, JSON.stringify(hook));
    installPrevious(fake.api);
    const previousGlobal = globalThis[DELIVERY_KEY];
    globalThis[DELIVERY_KEY] = delivery;
    try {
      const handshake = loadHandshake(fake);
      assert.equal(hook.state.status, "WRAPPED");
      const source = fake.compiled[0].content;
      assert.equal(source.split(TAIL_MARKER).length - 1, 2);
      assert.ok(source.indexOf("__previousModLogin") < source.indexOf(TAIL_MARKER));

      const previousOnly = textOf(handshake.login(7));
      assert.equal(previousOnly, "pred(base(7))");
      assert.equal(delivery.hasClient(7), false);

      delivery.setReady(true);
      const chained = textOf(handshake.login(7));
      assert.ok(chained.startsWith("(lambda _bpr_r: "), chained.slice(0, 40));
      assert.ok(chained.endsWith(`${previousOnly})`));
      const head = chained.slice(0, chained.length - previousOnly.length - 1);
      assert.equal(head.includes("pred("), false);
      assert.ok(head.includes("'_bpr_b': '"));
      assert.equal(delivery.hasClient(7), true);
      assert.equal(delivery.hasClient(8), false);
      assert.equal(counters.delivered, 1);

      loadHandshake(fake);
      assert.equal(fake.compiled[1].content.includes(TAIL_MARKER), false);
      assert.equal(fake.compiled[1].content.includes("__previousModLogin"), true);
    } finally {
      if (previousGlobal === undefined) delete globalThis[DELIVERY_KEY];
      else globalThis[DELIVERY_KEY] = previousGlobal;
    }
  });

  test("client delivery refuses unsafe states", () => {
    const delivery = realDelivery({});
    const fake = fakeModuleApi();
    const before = fake.api.prototype._compile;
    const mismatch = installHandshakeHook({ moduleApi: fake.api, globalObj: {}, root: ROOT, readFile,
      hashes: [sha256(`${HANDSHAKE_SOURCE}\n// other build`)], delivery });
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.reason, "HANDSHAKE_HASH_MISMATCH");
    assert.equal(fake.api.prototype._compile, before);
    const order = installHandshakeHook({ moduleApi: fake.api, globalObj: { [MOON_KEY]: {} }, root: ROOT, readFile,
      hashes: [sha256(HANDSHAKE_SOURCE)], delivery });
    assert.equal(order.reason, "LOAD_ORDER");
    assert.equal(fake.api.prototype._compile, before);

    const hashes = [sha256(HANDSHAKE_SOURCE)];
    const off = fakeModuleApi();
    const offBefore = off.api.prototype._compile;
    const offGlobal = {};
    const offSetup = installLoader({ clientWindowEnabled: false, clientHandshakeHashes: hashes }, off, offGlobal);
    assert.equal(off.api.prototype._compile, offBefore);
    assert.equal(offSetup.ctx.clientDelivery, null);
    assert.equal(offGlobal[DELIVERY_KEY], undefined);

    const on = fakeModuleApi();
    const onBefore = on.api.prototype._compile;
    const onGlobal = {};
    const onSetup = installLoader({ clientHandshakeHashes: hashes }, on, onGlobal);
    assert.notEqual(on.api.prototype._compile, onBefore);
    assert.equal(onSetup.ctx.clientDelivery.hook.ok, true);
    assert.equal(onGlobal[DELIVERY_KEY], onSetup.ctx.clientDelivery.delivery);

    const big = fakeModuleApi();
    const bigBefore = big.api.prototype._compile;
    const bigGlobal = {};
    const bigSetup = installLoader({ clientHandshakeHashes: hashes, maxClientPayloadBytes: 1000 }, big, bigGlobal);
    assert.equal(big.api.prototype._compile, bigBefore);
    assert.equal(bigSetup.ctx.clientDelivery.delivery, null);
    assert.equal(bigSetup.ctx.clientDelivery.hook.reason, "PAYLOAD_TOO_LARGE");
    assert.equal(bigGlobal[DELIVERY_KEY], undefined);
    installPrevious(big.api);
    const handshake = loadHandshake(big);
    assert.equal(textOf(handshake.login(9)), "pred(base(9))");
    assert.equal(big.compiled[0].content.includes(TAIL_MARKER), false);

    assert.deepEqual(buildPayload("print('x')", 1000).ok, true);
    assert.equal(buildPayload("print('é')", 1000).reason, "CLIENT_SOURCE");
    const notReady = createClientDelivery({ encoded: buildPayload("x = 1", 1000).encoded });
    const original = Buffer.from([0x74, 1, 0, 0, 0, 0x41]);
    assert.equal(notReady.compose(original, 5), original);
    notReady.setReady(true);
    const broken = Buffer.from([0x75, 1, 0, 0, 0, 0x41]);
    assert.equal(notReady.compose(broken, 5), broken);
    assert.equal(notReady.hasClient(5), false);
    for (const dir of [offSetup, onSetup, bigSetup].map((s) => s.ctx.dataDir)) removeDir(dir);
  });
};
