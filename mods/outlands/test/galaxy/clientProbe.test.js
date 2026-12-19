"use strict";

const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const loader = require("../../loader");
const { DEFAULTS } = require("../../config");
const { createOutlandsServiceClass } = require("../../lib/adapter/clientService");
const { REPORT_LINES, SLICE_SYSTEMS, buildSlice, startClientProbe } = require("../../lib/galaxy/clientProbe");
const { createRuntime } = require("../../lib/runtime");
const { cfg, tempDir, removeDir, findPython27 } = require("../helpers");
const spiral = require("../../lib/galaxy/data/probeSpiral.json");

const MOD_DIR = path.join(__dirname, "..", "..");
const HARNESS_FILE = path.join(__dirname, "clientProbeHarness.py");
const PLAYER_SYSTEM = 30000003;
const SMALL = Object.freeze({
  systems: [[30000001, 0, 0, 0, -100, 500019], [30000002, 1000, 0, 0, -40, 500019],
    [30000003, 2000, 500, 0, 30, 500001], [30000005, 0, 0, 1000, 3, 0], [30000006, 0, 0, 9000, 100, 500001]],
  edges: [[0, 1], [0, 3], [1, 2], [3, 4]],
});

function readSource(rel) {
  return fs.readFileSync(path.join(MOD_DIR, rel), "utf8").replace(/\r\n/g, "\n");
}

function fromWire(value) {
  if (Array.isArray(value)) return value.map(fromWire);
  if (value && value.type === "dict") return Object.fromEntries(value.entries.map(([k, v]) => [k, fromWire(v)]));
  return value;
}

function worldData(security = 0.9) {
  return { getSolarSystemByID: (id) => (id === 30009999 ? null : { security }),
    getStargatesForSystem: () => [{ destinationSolarSystemID: 30000002 }, { destinationSolarSystemID: 30000004 }] };
}

function adapterWith(world) {
  return { requireGame: (rel) => (rel === "space/worldData" && world ? { ok: true, exports: world }
    : { ok: false, reason: "missing" }), pillarState: () => "drift" };
}

function startedProbe(options = {}) {
  const lines = [];
  const clock = { at: 1000 };
  const probe = startClientProbe({ adapter: adapterWith(options.world || worldData()), spiral: options.spiral || SMALL,
    logger: { log: (line) => lines.push(line) }, now: () => clock.at });
  assert.equal(probe.ok, true);
  const Service = createOutlandsServiceClass(class {}, { getRingGalaxyProbe: probe.getSlice,
    reportRingGalaxyProbe: probe.report });
  return { lines, clock, service: new Service() };
}

function connected(slice) {
  const seen = new Set([slice.current]);
  for (const id of seen) for (const [a, b] of slice.edges) if (a === id) seen.add(b); else if (b === id) seen.add(a);
  return seen.size;
}

module.exports = ({ test }) => {
  test("client probe slice puts the player system on a node with a different security", () => {
    const byId = new Map(spiral.systems.map((row) => [row[0], row]));
    assert.equal(byId.size, 800);
    for (const [systemID, real, limit] of [[30000142, 0.95, -0.5], [spiral.systems[500][0], 0.5, -0.5]]) {
      const slice = buildSlice(spiral, systemID, real);
      assert.equal(slice.systems.length, SLICE_SYSTEMS);
      assert.equal(new Set(slice.systems.map((row) => row[0])).size, SLICE_SYSTEMS, "no system twice");
      assert.equal(connected(slice), SLICE_SYSTEMS, "every system is reachable from the player system");
      assert.ok(slice.systems[0][0] === systemID && slice.systems[0][4] / 100 <= limit);
      assert.ok(slice.systems.every((row) => row.length === 6 && row.every(Number.isInteger)));
      assert.ok(slice.systems.slice(1).every((row) => byId.has(row[0])));
    }
    const low = buildSlice(spiral, 30009000, -0.2);
    assert.equal(low.systems[0][4], 100, "a low security player gets an empire capital");
    assert.deepEqual(buildSlice({ systems: [], edges: [] }, 1, 0.9), { ok: false, reason: "NO_NODE" });
  });

  test("client probe service sends integers, limits requests and logs only well formed report lines", () => {
    const run = startedProbe();
    const session = { characterID: 7, solarsystemid2: PLAYER_SYSTEM };
    const call = (who) => fromWire(run.service.Handle_GetRingGalaxyProbe([], who));
    const report = (text, who = session) => fromWire(run.service.Handle_ReportRingGalaxyProbe([text], who));
    assert.deepEqual(report("a:ok"), { ok: false, reason: "NO_SLICE" });
    assert.deepEqual(call({ solarsystemid2: PLAYER_SYSTEM }), { ok: false, reason: "NO_CHARACTER" });
    assert.deepEqual(call({ characterID: 7 }), { ok: false, reason: "NO_SYSTEM" });
    assert.deepEqual(call({ characterID: 7, solarsystemid2: 30009999 }), { ok: false, reason: "NO_SYSTEM" });
    assert.deepEqual(call(session), { ok: true, current: PLAYER_SYSTEM,
      systems: [[30000003, 0, 0, 0, -100, 500019], [30000002, 1000, 0, 0, -40, 500019], [30000005, 0, 0, 1000, 3, 0],
        [30000001, 2000, 500, 0, 30, 500001], [30000006, 0, 0, 9000, 100, 500001]],
      edges: [[30000003, 30000002], [30000003, 30000005], [30000002, 30000001], [30000005, 30000006]],
      gates: [30000002, 30000004] });
    assert.deepEqual(call(session), { ok: false, reason: "RATE_LIMIT", retryMs: 1000 });
    assert.deepEqual(report(Buffer.from("a:ok 1|bad\nline|z:ok|f.route:ok|b:|c:\u0007")), { ok: true, logged: 2 });
    assert.deepEqual(report({ type: "wstring", value: "start:x" }), { ok: true, logged: 1 });
    assert.deepEqual(run.lines, ["RING_GALAXY:PROBE:slice:sent 5 systems and 4 links to 7", "RING_GALAXY:PROBE:a:ok 1",
      "RING_GALAXY:PROBE:f.route:ok", "RING_GALAXY:PROBE:start:x"]);
    assert.deepEqual(report(Array(100).fill("a:ok").join("|")), { ok: true, logged: REPORT_LINES - 3 });
    assert.deepEqual(report("a:ok"), { ok: true, logged: 0 });
    run.clock.at += 1000;
    assert.equal(call(session).ok, true);
    assert.deepEqual(report("a:ok"), { ok: true, logged: 1 });
    assert.deepEqual(startClientProbe({ adapter: adapterWith(null), logger: null }),
      { ok: false, reason: "UNAVAILABLE: space/worldData" });
  });

  test("client probe is off by default and its code reaches the client only with the setting on", () => {
    assert.equal(DEFAULTS.ringGalaxyClientProbe, false);
    const source = readSource(loader.CLIENT_SOURCE_REL);
    const fragment = readSource(loader.RING_PROBE_SOURCE_REL);
    const decode = (built) => zlib.inflateSync(Buffer.from(built.encoded, "base64")).toString("ascii");
    const on = cfg({ ringGalaxyClientProbe: true });
    const quiet = loader.buildClientPayload(source, DEFAULTS, fragment);
    assert.equal(quiet.ok, true);
    assert.match(decode(quiet), /^ {4}RING_GALAXY_PROBE = None$/m);
    assert.doesNotMatch(decode(quiet), /_OlRingProbe/);
    const built = loader.buildClientPayload(source, on, fragment);
    assert.equal(built.ok, true, JSON.stringify(built));
    assert.doesNotMatch(decode(built), /RING_GALAXY_PROBE = None/);
    assert.match(decode(built), /^ {4}RING_GALAXY_PROBE = _OlRingProbe$/m);
    assert.deepEqual(loader.buildClientPayload(source, on), { ok: false, reason: "CLIENT_SOURCE" });
    assert.match(fragment, /^[\x00-\x7f]*$/, "ASCII only");
    assert.equal(fragment.includes("\t"), false, "no tabs");
    assert.doesNotMatch(fragment, /\b(exec|eval|compile)\(/);
    assert.doesNotMatch(fragment, /\bprint\([^)\n]*,/);

    for (const [enabled, ok, line] of [[false, null, undefined],
      [true, true, "ring galaxy client probe: off - STATIONS_WINDOW_OFF"]]) {
      const lines = [];
      const push = (text) => lines.push(String(text));
      const runtime = createRuntime({ settings: cfg({ ringGalaxyClientProbe: enabled }),
        logger: { log: push, debug() {}, logError() {} } });
      runtime.start({ ...adapterWith(worldData()), moduleCount: 1,
        runProbe: () => ({ passed: true, pillars: {}, problems: [] }) }, {});
      assert.equal(runtime.ringGalaxyProbe && runtime.ringGalaxyProbe.ok, ok);
      assert.equal(lines.find((text) => text.startsWith("ring galaxy")), line);
    }
  });

  test("client probe changes security, map and route in the client and restores all of it", () => {
    const python = findPython27();
    if (python === null) return { skip: "Python 2.7 not found" };
    const dir = tempDir("ring-probe");
    try {
      const run = startedProbe();
      const session = { characterID: 7, solarsystemid2: PLAYER_SYSTEM };
      const files = ["on.py", "off.py", "reply.json"].map((name) => path.join(dir, name));
      const source = readSource(loader.CLIENT_SOURCE_REL);
      [true, false].forEach((enabled, index) => {
        const settings = cfg({ ringGalaxyClientProbe: enabled, clientNeocomEnabled: false });
        const built = loader.buildClientPayload(source, settings, readSource(loader.RING_PROBE_SOURCE_REL));
        fs.writeFileSync(files[index], zlib.inflateSync(Buffer.from(built.encoded, "base64")));
      });
      fs.writeFileSync(files[2], JSON.stringify(fromWire(run.service.Handle_GetRingGalaxyProbe([], session))));
      const spawned = childProcess.spawnSync(python, [HARNESS_FILE, ...files], { encoding: "utf8", timeout: 30000 });
      assert.equal(spawned.status, 0, `${spawned.stdout}\n${spawned.stderr}`);
      const out = JSON.parse(spawned.stdout.split(/\r?\n/).find((text) => text.startsWith("RESULT:")).slice(7));

      const first = ["a:ok systems=5 current 0.90 to -1.00",
        "b:ok cfg=-1.00 eveuniverse=-1.00 securitySvc=-1.00 map=-1.00",
        "e:ok systems=5 constellations=2 regions=1 classic map off", "e.flat:ok systems=5", "d:ok shown=5 hidden=3"];
      const second = ["c:ok gates=12 real neighbor 30000002: jumps 1 to none",
        "f:ok links=4 new neighbor 30000002: jumps 1, far 30000006: jumps 2 of 2 path 3", "f.route:ok",
        "f.map:ok removed=6 added=4", "f.jump:server gates needed, 1 of 2 new neighbors have a real gate"];
      assert.deepEqual(out.probe.reports, [first.join("|"), second.join("|")]);
      assert.deepEqual(out.probe.lines, [...first, ...second, "restore:ok"].map((line) => `RING_GALAXY:PROBE:${line}`));
      assert.deepEqual(out.probe.during, {
        cache: [false, 0.03, 0.05, null, 20000001, 8],
        security: [-0.4, 0.9, 0.05, 1],
        positions: [[2300, 0, 0], [400, 0, 0], [300, 0, 2000], [300, 0, 18000]],
        groups: [[2300, 333.3, 0], [1500, 200, 4000]],
        flat: [[-2300, 0], [0, 0]],
        jumps: [1, 2147483647, 1, 2],
        lines: [[30000002, 30000001], [30000003, 30000002], [30000003, 30000005], [30000005, 30000006],
          [30000007, 30000008]],
        colors: [[0.5, 0.6, 0.7, 1], [0, 0, 0, 0]],
        wrapped: [["GetOverridenCoordinates", "GetOverridenCoordinatesForRegion"], true, 12],
      });
      assert.equal(out.probe.restored, true, "disconnect brings back every original value");
      assert.ok(out.probe.events >= 2 && out.probe.routes === 2);

      const logged = run.lines.length;
      for (const text of out.probe.reports) run.service.Handle_ReportRingGalaxyProbe([Buffer.from(text)], session);
      assert.deepEqual(run.lines.slice(logged), [...first, ...second].map((line) => `RING_GALAXY:PROBE:${line}`));

      assert.deepEqual([out.relog.out, out.relog.again, out.relog.slices, out.relog.restored], [true, true, 2, true],
        "character change restores the map and starts again");
      const brokenReport = out.broken.reports.join("|").split("|");
      assert.deepEqual(brokenReport.filter((line) => !line.startsWith("e") && !/^(d|f\.map):/.test(line)),
        [first[0], first[1], second[0], second[1], second[2], second[4]], "one failed step does not stop the rest");
      assert.ok(brokenReport.includes("e:fail err:NoClass "), brokenReport.join("\n"));
      assert.equal(out.broken.restored, true);
      assert.deepEqual([out.refused.reports, out.refused.restored, out.refused.lines],
        [[], true, ["RING_GALAXY:PROBE:start:no data UNAVAILABLE"]]);
      assert.deepEqual([out.off.reports, out.off.slices, out.off.lines, out.off.restored], [[], 0, [], true]);
      assert.equal(out.off.during.cache[0], true, "setting off leaves the client data alone");

      const [far, next, fresh] = [30002000, 30002001, 30000006];
      const cleared = [[], 1, []];
      const expected = { logoff: cleared, reset: cleared, shutdown: cleared, disconnect: cleared,
        replaced: [[far, next], 1, [far, next]], added: [[far], 1, [far]], kept: [[far, next], 0, null],
        reached: [[next], 0, null], other: [[fresh], 0, null] };
      assert.deepEqual(Object.keys(out.destinations).sort(), Object.keys(expected).sort());
      for (const [name, row] of Object.entries(out.destinations)) {
        assert.deepEqual(row.out, expected[name], `${name}: waypoints, writes, saved to disk`);
        assert.deepEqual([row.again, row.left, row.restored], [0, 0, true], name);
        assert.deepEqual(row.events, ["OnDisconnect", "OnOutlandsStationsOpen", "OnSessionChanged",
          "ProcessSessionReset", "ProcessShutdown"]);
      }
      assert.deepEqual([out.destinationOff.out, out.destinationOff.events.length], [[[fresh], 0, null], 3]);
    } finally {
      removeDir(dir);
    }
    return undefined;
  });
};
