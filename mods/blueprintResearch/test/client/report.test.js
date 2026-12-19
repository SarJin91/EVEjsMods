"use strict";

const assert = require("node:assert/strict");
const { buildPayload, createClientDelivery } = require("../../lib/adapter/clientDelivery");
const { SERVICE_NAME, NOTIFY } = require("../../lib/adapter/clientService");
const { validateReport, KEY_PATTERN } = require("../../lib/core/probeReport");
const { createChatCommands, TEXT } = require("../../lib/service/chatCommands");
const { createRuntime } = require("../../lib/runtime");
const { cfg, tempDir, removeDir } = require("../helpers");

const LOGIN = Buffer.from([0x74, 4, 0, 0, 0, 0x62, 0x61, 0x73, 0x65]);

class FakeBaseService {
  constructor(name) {
    this.name = name;
  }
}

function fakeWorld() {
  const services = new Map();
  return { serviceManager: { register: (s) => services.set(s.name, s), lookup: (n) => services.get(n) } };
}

function fakeAdapter(clientState) {
  return {
    runProbe: () => ({ passed: true, problems: [],
      pillars: { core: "ok", claim: "drift", discovery: "drift", market: "drift", noPoints: "drift",
        client: clientState } }),
    moduleCount: 1,
    getServerSrc: () => "/srv",
    requireGame: (relPath) => (relPath === "services/baseService" ? { ok: true, exports: FakeBaseService }
      : { ok: false, reason: "not_in_game_modules" }),
  };
}

function startRuntime(root, settings, options = {}) {
  const lines = [];
  const clock = { at: 1000000 };
  const delivery = createClientDelivery({ encoded: buildPayload("x = 1", 1000).encoded });
  const runtime = createRuntime({
    settings: cfg({ discoveryEnabled: false, claimEnabled: false, marketFilterEnabled: false, noPointsEnabled: false,
      ...settings }),
    dataDir: root, now: () => clock.at,
    logger: { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} },
    resolveDriver: () => ({ ok: true, Database: null }), openStore: () => ({ ok: true, store: { close() {} } }),
    bootId: "boot-client",
    clientDelivery: options.clientDelivery === undefined ? { delivery, hook: { ok: true } } : options.clientDelivery,
  });
  const world = fakeWorld();
  runtime.start(fakeAdapter(options.clientState || "ok"), world);
  return { runtime, lines, clock, delivery, world };
}

function wirePairs(pairs) {
  return { type: "list", items: pairs.map((pair) => ({ type: "tuple", items: pair })) };
}

function okWire(value) {
  return { type: "dict", entries: [["ok", value]] };
}

function reasonOf(wire) {
  const entry = wire.entries.find(([key]) => key === "reason");
  return entry ? entry[1] : null;
}

module.exports = ({ test }) => {
  test("report rpc validates input", () => {
    const root = tempDir("client-report");
    try {
      const { runtime, lines, clock, world } = startRuntime(root, {});
      assert.ok(lines.includes("client delivery ready"), lines.join("\n"));
      assert.equal(runtime.pillars.client, "on");
      const service = world.serviceManager.lookup(SERVICE_NAME);
      assert.ok(service instanceof FakeBaseService);
      const session = { characterID: 90000001 };
      const before = lines.length;

      const good = service.Handle_Report([wirePairs([["p.build", "3724492"], ["p.drop.typeid", 34],
        ["p.icon.icon", Buffer.from("ok", "latin1")]])], session);
      assert.deepEqual(good, okWire(true));
      assert.deepEqual(lines.slice(before), ["probe p.build=3724492", "probe p.drop.typeid=34", "probe p.icon.icon=ok"]);

      const limited = service.Handle_Report([wirePairs([["p.build", "1"]])], session);
      assert.equal(reasonOf(limited), "RATE_LIMITED");
      clock.at += cfg().reportMinIntervalMs;
      assert.deepEqual(service.Handle_Report([wirePairs([["p.py", "2.7.18"]])], session), okWire(true));
      const afterGood = lines.length;

      const other = { characterID: 90000002 };
      const bad = [
        [["P.build", "1"]], [["q.build", "1"]], [["p.", "1"]], [["p.Build", "1"]], [[`p.${"a".repeat(41)}`, "1"]],
        [["p.build", null]], [["p.build", ["nested"]]], [["p.build", "x".repeat(97)]], [["p.build", "a\nb"]],
        [["p.build"]], [], [["p.build", { type: "dict", entries: [] }]],
        [["p.build", Buffer.from([0x61, 0x85, 0x62])]], [["p.build", `a${String.fromCharCode(0x2028)}b`]],
        [["p.build", `a${String.fromCharCode(0x9f)}b`]],
      ];
      for (const pairs of bad) {
        assert.equal(reasonOf(service.Handle_Report([wirePairs(pairs)], other)), "BAD_INPUT", JSON.stringify(pairs));
      }
      assert.equal(reasonOf(service.Handle_Report(null, other)), "BAD_INPUT");
      assert.equal(reasonOf(service.Handle_Report([wirePairs([["p.a", { type: "list", items: [{ type: "list",
        items: ["deep"] }] }]])], other)), "BAD_INPUT");
      const tooMany = Array.from({ length: 65 }, (_v, i) => [`p.k${i}`, "1"]);
      assert.equal(reasonOf(service.Handle_Report([wirePairs(tooMany)], other)), "TOO_MANY");
      assert.equal(reasonOf(service.Handle_Report([wirePairs([["p.build", "1"]])], {})), "NO_CHARACTER");
      assert.equal(lines.length, afterGood, lines.slice(afterGood).join("\n"));
      assert.deepEqual(service.Handle_Report([wirePairs(tooMany.slice(0, 64))], other), okWire(true));
      assert.equal(runtime.counters.client.reports, 3);
      assert.equal(runtime.counters.client.reportsRejected, bad.length + 5);

      assert.equal(validateReport([["p.x", "y".repeat(96)]], { maxPairs: 64, maxValueChars: 96,
        keyPattern: KEY_PATTERN }).ok, true);
      assert.equal(validateReport([["p.x", "1"], ["p.y", "2"]], { maxPairs: 1, maxValueChars: 96 }).reason,
        "TOO_MANY");
    } finally {
      removeDir(root);
    }
  });

  test("probe command needs delivered client code", () => {
    const root = tempDir("client-probe");
    try {
      const { runtime, delivery } = startRuntime(root, {});
      const sent = [];
      const session = { characterID: 90000001, clientID: 77,
        sendNotification: (...args) => sent.push(args) };
      const commands = createChatCommands({ claimService: {}, cfg: cfg(), probe: (s) => runtime.probe.open(s) });
      assert.equal(commands.handle({}, "!bpr probe"), TEXT.noCharacter);
      assert.equal(commands.handle(session, "!bpr probe"), TEXT.probeNoClient);
      assert.deepEqual(sent, []);
      delivery.compose(LOGIN, 77);
      assert.equal(commands.handle(session, "!bpr probe"), TEXT.probeOpened);
      assert.deepEqual(sent, [[NOTIFY.OPEN, "clientID", [{ type: "dict", entries: [["view", "probe"]] }]]]);
      assert.equal(commands.handle({ ...session, clientID: 78 }, "!bpr probe"), TEXT.probeNoClient);
      assert.equal(sent.length, 1);

      const { runtime: off, world: offWorld, lines: offLines } = startRuntime(root, { clientProbeEnabled: false });
      assert.equal(off.probe.open(session).reason, "PROBE_OFF");
      const offReport = offWorld.serviceManager.lookup(SERVICE_NAME).Handle_Report([wirePairs([["p.build", "1"]])],
        session);
      assert.equal(reasonOf(offReport), "PROBE_OFF");
      assert.equal(offLines.some((line) => line.startsWith("probe p.")), false);
      const conflict = startRuntime(root, {}, { clientDelivery: { delivery,
        hook: { ok: true, state: { status: "CONFLICT" } } } });
      assert.ok(conflict.lines.includes("client delivery refused reason=CONFLICTING_SOURCE"),
        conflict.lines.join("\n"));
      assert.equal(conflict.runtime.pillars.client, "drift");
      assert.equal(conflict.world.serviceManager.lookup(SERVICE_NAME), undefined);
      const refused = startRuntime(root, {}, { clientDelivery: { delivery: null,
        hook: { ok: false, reason: "PAYLOAD_TOO_LARGE" } } });
      assert.ok(refused.lines.includes("client delivery refused reason=PAYLOAD_TOO_LARGE"), refused.lines.join("\n"));
      assert.equal(refused.world.serviceManager.lookup(SERVICE_NAME), undefined);
      assert.equal(refused.runtime.probe.open(session).reason, "CLIENT_NOT_LOADED");
      const drift = startRuntime(root, {}, { clientState: "drift" });
      assert.ok(drift.lines.includes("client delivery refused reason=CLIENT_DRIFT"));
      assert.equal(drift.delivery.isReady(), false);
      assert.equal(sent.length, 1);
    } finally {
      removeDir(root);
    }
  });
};
