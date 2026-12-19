"use strict";

const assert = require("node:assert/strict");
const { startMapFog, describeMapFog, neighborSystems, TELEMETRY, WORLD } = require("../../lib/mapFog/index");
const { createOutlandsServiceClass } = require("../../lib/adapter/clientService");
const { cfg } = require("../helpers");

const CHARACTER = 9001;
const CURRENT = 30002187;
const FILETIME = Object.freeze({ type: "long", value: "133000000000000000" });
const SESSION = Object.freeze({ characterID: CHARACTER, solarsystemid2: CURRENT });

function fakeAdapter(readVisitRows, world) {
  const exportsObject = readVisitRows === undefined ? {} : { listSolarSystemVisitRows: readVisitRows };
  return { requireGame: (rel) => {
    if (rel === TELEMETRY) return { ok: true, exports: exportsObject };
    if (rel === WORLD && world) return { ok: true, exports: world };
    return { ok: false, reason: "missing" };
  } };
}

const GATES = Object.freeze({
  30000142: [30000144, 30000145, 30000145],
  30000144: [30000142, 30002053],
  30000145: [30000150],
  30002187: [30002188],
});

function gateWorld(calls = []) {
  return { getStargatesForSystem: (systemID) => {
    calls.push(systemID);
    return (GATES[systemID] || []).map((destinationSolarSystemID) => ({ itemID: systemID * 10, destinationSolarSystemID }));
  } };
}

function started(options = {}) {
  const lines = [];
  const clock = { at: 100000 };
  const reads = [];
  const rows = options.rows || [[FILETIME, 30000142, 3], [FILETIME, 30000144, 1]];
  const read = options.read || ((characterID) => {
    reads.push(characterID);
    return rows;
  });
  const controller = startMapFog({ adapter: fakeAdapter(read, options.world), settings: cfg(options.settings || {}),
    logger: { log: (line) => lines.push(line) }, now: () => clock.at });
  return { controller, lines, clock, reads };
}

function fromWire(value) {
  if (Array.isArray(value)) return value.map(fromWire);
  if (value && value.type === "dict") return Object.fromEntries(value.entries.map(([k, v]) => [k, fromWire(v)]));
  return value;
}

module.exports = ({ test }) => {
  test("mapFog known systems include visits and current system", () => {
    const run = started({ rows: [[FILETIME, 30000144, 1], [FILETIME, 30000142, 3], [FILETIME, 30000144, 2]],
      settings: { mapVisitedOnlyStyle: "dim" }, world: gateWorld() });
    assert.equal(run.controller.ok, true);
    assert.deepEqual(run.controller.getKnownSystems(SESSION),
      { ok: true, systems: [30000142, 30000144, 30002187], current: CURRENT });
    assert.deepEqual(run.reads, [CHARACTER]);
    assert.equal(describeMapFog(run.controller, true), "map fog: on (dim, min 5000 ms)");

    class BaseService {
      constructor(name) {
        this.name = name;
      }
    }
    const Service = createOutlandsServiceClass(BaseService, { getKnownSystems: run.controller.getKnownSystems });
    run.clock.at += 5000;
    assert.deepEqual(fromWire(new Service().Handle_GetKnownSystems([], { charid: CHARACTER, solarsystemid: 30000142 })),
      { ok: true, systems: [30000142, 30000144], current: 30000142 });
    const Bare = createOutlandsServiceClass(BaseService, {});
    assert.deepEqual(fromWire(new Bare().Handle_GetKnownSystems([], SESSION)), { ok: false, reason: "UNAVAILABLE" });
    const Broken = createOutlandsServiceClass(BaseService, { getKnownSystems: () => { throw new Error("boom"); } });
    assert.deepEqual(fromWire(new Broken().Handle_GetKnownSystems([], SESSION)), { ok: false, reason: "INTERNAL" });
    assert.deepEqual(run.controller.getState(),
      { calls: 2, served: 2, refused: {}, readErrors: 0, maxSystems: 3, tracked: 1 });
  });

  test("mapFog refusals", () => {
    const run = started();
    assert.deepEqual(run.controller.getKnownSystems({}), { ok: false, reason: "NO_CHARACTER" });
    assert.deepEqual(run.controller.getKnownSystems(null), { ok: false, reason: "NO_CHARACTER" });
    assert.equal(run.controller.getKnownSystems(SESSION).ok, true);
    run.clock.at += 1000;
    assert.deepEqual(run.controller.getKnownSystems(SESSION), { ok: false, reason: "RATE_LIMIT", retryMs: 4000 });
    assert.equal(run.controller.getKnownSystems({ characterID: 9002 }).ok, true, "limit is per character");
    run.clock.at += 4000;
    assert.equal(run.controller.getKnownSystems(SESSION).ok, true);
    run.clock.at += 50000;
    assert.equal(run.controller.getKnownSystems({ characterID: 9003 }).ok, true);
    assert.equal(run.controller.getState().tracked, 1, "entries older than ten intervals are dropped");
    assert.deepEqual(run.controller.getState().refused, { NO_CHARACTER: 2, RATE_LIMIT: 1 });

    const off = started({ settings: { mapVisitedOnlyEnabled: false } });
    assert.deepEqual([off.controller.ok, off.controller.reason], [false, "disabled"]);
    assert.deepEqual(off.controller.getKnownSystems(SESSION), { ok: false, reason: "DISABLED" });
    assert.deepEqual(off.reads, []);

    const failing = started({ read: () => { throw new Error("db closed"); } });
    assert.deepEqual(failing.controller.getKnownSystems(SESSION), { ok: false, reason: "READ_FAILED" });
    failing.clock.at += 1;
    assert.deepEqual(failing.controller.getKnownSystems(SESSION), { ok: false, reason: "READ_FAILED" },
      "a failed read does not use the interval");
    assert.deepEqual(failing.lines, ["map fog: visits unreadable - READ_FAILED"]);
    assert.equal(failing.controller.getState().readErrors, 2);

    const missing = startMapFog({ adapter: fakeAdapter(undefined), settings: cfg(), logger: { log() {} } });
    assert.deepEqual([missing.ok, missing.reason], [false, "UNAVAILABLE"]);
    assert.deepEqual(missing.getKnownSystems(SESSION), { ok: false, reason: "UNAVAILABLE" });
    assert.equal(describeMapFog(missing, true),
      `map fog: off - UNAVAILABLE: ${TELEMETRY}.listSolarSystemVisitRows`);
    assert.equal(describeMapFog(run.controller, false), "map fog: off - STATIONS_WINDOW_OFF");
  });

  test("mapFog neighbors are the stargate destinations of known systems", () => {
    const calls = [];
    const known = new Set([30000142, 30000144, 30002187, 31000005]);
    assert.deepEqual(neighborSystems(known, gateWorld(calls).getStargatesForSystem), [30000145, 30002053, 30002188],
      "duplicates, known destinations and gates of unknown systems are left out; a system without gates adds nothing");
    assert.deepEqual(calls, [...known]);
    assert.deepEqual(neighborSystems(new Set(), gateWorld().getStargatesForSystem), []);
    assert.deepEqual(neighborSystems(new Set([30000142]), () => null), []);

    const rows = [[FILETIME, 30000142, 3]];
    const run = started({ rows, world: gateWorld() });
    assert.equal(describeMapFog(run.controller, true), "map fog: on (neighbors, min 5000 ms)");
    assert.deepEqual(run.controller.getKnownSystems(SESSION),
      { ok: true, systems: [30000142, 30002187], current: CURRENT, neighbors: [30000144, 30000145, 30002188] });
    rows.push([FILETIME, 30000145, 1]);
    run.clock.at += 5000;
    assert.deepEqual(run.controller.getKnownSystems(SESSION).neighbors, [30000144, 30000150, 30002188],
      "a new visit adds its neighbors");

    const noGates = started();
    assert.deepEqual(noGates.controller.getKnownSystems(SESSION),
      { ok: true, systems: [30000142, 30000144, 30002187], current: CURRENT });
    assert.equal(describeMapFog(noGates.controller, true), "map fog: on (neighbors, min 5000 ms) - stargates "
      + `unavailable, neighbors drawn as dim: ${WORLD}.getStargatesForSystem: missing`);

    const broken = started({ world: { getStargatesForSystem: () => { throw new Error("no data"); } } });
    assert.deepEqual(broken.controller.getKnownSystems(SESSION),
      { ok: true, systems: [30000142, 30000144, 30002187], current: CURRENT });
    broken.clock.at += 5000;
    assert.equal(broken.controller.getKnownSystems(SESSION).ok, true);
    assert.deepEqual(broken.lines, ["map fog: stargates unreadable - no data"]);
  });
};
