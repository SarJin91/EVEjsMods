"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createPerfStats, PERF_NAMES } = require("../../lib/core/perfStats");
const { createShipWingServiceClass } = require("../../lib/adapter/clientService");
const { formatTelemetry } = require("../../lib/core/telemetry");
const { fixtures } = require("./wingService.test.js");

const CHAR = 90000001;

class FakeBaseService {
  constructor(name) {
    this.name = name;
  }
}

function nonZeroKeys(counters) {
  return Object.keys(counters).filter((k) => counters[k] !== 0);
}

function spyPerf() {
  const seen = [];
  return {
    seen,
    start: () => 0,
    record: (name) => seen.push(name),
    observe: (name) => seen.push(name),
    time: (name, fn) => {
      try {
        return fn();
      } finally {
        seen.push(name);
      }
    },
  };
}

function fakeChannel(extra = {}) {
  return {
    getState: () => ({ ok: true, snapshot: { v: 2, ok: true } }),
    command: () => ({ ok: true, result: {} }),
    setDrones: () => ({ ok: true, result: {} }),
    setEngage: () => ({ ok: true, result: {} }),
    setFormation: () => ({ ok: true, result: {} }),
    report: () => {},
    ...extra,
  };
}

const SESSION = { characterID: CHAR };
const characterIdOf = () => CHAR;

module.exports = ({ test }) => {
  test("PS1 perfStats: 100 samples 1..100 ms -> p95 95, max 100, perMin 50 over 120 s; reset empties; "
    + "unknown name counted without throwing", () => {
    let wall = 1000;
    let hr = 0;
    const perf = createPerfStats({ windowSamples: 512, slowMs: 1000, slowLogMinIntervalMs: 0,
      now: () => wall, hrNow: () => hr });
    for (let ms = 1; ms <= 100; ms += 1) {
      const started = perf.start();
      hr += ms;
      perf.record("rpc.GetState", started);
    }
    wall += 120000;
    const first = perf.snapshot({ reset: true }).counters;
    assert.strictEqual(first["perf.rpc.GetState.calls"], 100);
    assert.strictEqual(first["perf.rpc.GetState.p95Ms"], 95);
    assert.strictEqual(first["perf.rpc.GetState.maxMs"], 100);
    assert.strictEqual(first["perf.rpc.GetState.perMin"], 50);
    assert.strictEqual(first["perf.rpc.GetState.slow"], 0);
    assert.deepStrictEqual(nonZeroKeys(perf.snapshot({ reset: true }).counters), []);
    assert.doesNotThrow(() => perf.record("rpc.Nope", perf.start()));
    assert.deepStrictEqual(perf.snapshot().counters, { "perf.badName": 1 });
    assert.ok(PERF_NAMES.includes("tick.onTick") && Object.isFrozen(PERF_NAMES));
  });

  test("PS2 slow calls inside the log interval -> one SHIPWING_PERF slow line, slow=3", () => {
    let wall = Date.UTC(2026, 10, 24, 12, 0, 0);
    let hr = 0;
    const lines = [];
    const perf = createPerfStats({ windowSamples: 32, slowMs: 200, slowLogMinIntervalMs: 10000,
      now: () => wall, hrNow: () => hr, log: { log: (line) => lines.push(line) } });
    for (let i = 0; i < 3; i += 1) {
      const started = perf.start();
      hr += 250;
      perf.record("tick.total", started, "live=2 pending=0");
      wall += 1000;
    }
    assert.deepStrictEqual(lines, ["SHIPWING_PERF slow name=tick.total ms=250 at=2026-11-24T12:00:00.000Z "
      + "live=2 pending=0"]);
    assert.strictEqual(perf.snapshot().counters["perf.tick.total.slow"], 3);
  });

  test("PS3 clientService with perf: GetState and GetCargo measured, a throwing channel still refuses and is "
    + "measured; without perf handler names and results are unchanged", () => {
    const channel = fakeChannel({
      getCargo: () => { throw new Error("boom"); },
      moveCargo: () => ({ ok: true, result: {} }),
    });
    const perf = spyPerf();
    const Timed = createShipWingServiceClass(FakeBaseService, channel, { characterIdOf, perf });
    const Plain = createShipWingServiceClass(FakeBaseService, channel, { characterIdOf });
    const timed = new Timed();
    const plain = new Plain();
    assert.deepStrictEqual(timed.Handle_GetState([], SESSION), plain.Handle_GetState([], SESSION));
    const refused = timed.Handle_GetCargo([], SESSION);
    assert.deepStrictEqual(refused, plain.Handle_GetCargo([], SESSION));
    assert.deepStrictEqual(perf.seen, ["rpc.GetState", "rpc.GetCargo"]);
    const handlers = (C) => Object.getOwnPropertyNames(C.prototype).filter((k) => k.startsWith("Handle_"));
    assert.deepStrictEqual(handlers(Timed), handlers(Plain));
    for (const key of handlers(Plain)) {
      assert.strictEqual(Timed.prototype[key].name, key);
      assert.strictEqual(Plain.prototype[key].name, key);
    }
  });

  test("PS4 wingService.tick with perf records every phase; tick.pending only with pending records", () => {
    const empty = spyPerf();
    const t = fixtures.setup({ perf: empty });
    try {
      t.svc.tick(t.clock.now());
      assert.deepStrictEqual(empty.seen, ["tick.twins", "tick.relaunch", "tick.launch", "tick.lossSweep",
        "tick.flush", "tick.total"]);
    } finally {
      fixtures.cleanup(t.dir);
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shipwing-perf-"));
    const file = path.join(dir, "wings.json");
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 2, records: [{ shipItemId: 501, ownerCharacterId: CHAR,
      hostShipId: fixtures.HOST, systemId: fixtures.SYSTEM, sceneKey: "system:30000142", shipTypeId: 22544,
      twinEntityId: 0, state: "SETTLED", version: 4, fitDigest: "x", launchedAtMs: 1, stateChangedAtMs: 2,
      settledAtMs: 1000000, reason: null }] }));
    const busy = spyPerf();
    const u = fixtures.setup({ file, perf: busy });
    try {
      u.svc.tick(u.clock.now());
      assert.deepStrictEqual(busy.seen, ["tick.twins", "tick.relaunch", "tick.launch", "tick.lossSweep",
        "tick.pending", "tick.flush", "tick.total"]);
    } finally {
      fixtures.cleanup(dir);
    }
  });

  test("PS5 formatTelemetry without perf keeps the line; perf counters sort with the others", () => {
    const parts = {
      wing: { records: 1, live: 1, storeReadOnly: false, counters: { "orderCopy.ok.launch": 2, lost: 0,
        "tick.maxMs": 0.123 } },
      guards: { "guard.error": 1, "guard.refused.Handle_Board": 3 },
      store: { counters: { "store.write.ok": 4 } },
      driver: { ticks: 9, errors: 0 },
    };
    const base = "telemetry records=1 live=1 guard.error=1 guard.refused.Handle_Board=3 "
      + "orderCopy.ok.launch=2 store.write.ok=4 tick.maxMs=0.12";
    assert.strictEqual(formatTelemetry(parts), base);
    assert.strictEqual(formatTelemetry({ ...parts, perf: null }), base);
    const line = formatTelemetry({ ...parts, perf: { counters: { "perf.rpc.GetState.calls": 3,
      "perf.rpc.GetState.perMin": 0.3, "perf.rpc.GetState.slow": 0 } } });
    assert.strictEqual(line, "telemetry records=1 live=1 guard.error=1 guard.refused.Handle_Board=3 "
      + "orderCopy.ok.launch=2 perf.rpc.GetState.calls=3 perf.rpc.GetState.perMin=0.30 store.write.ok=4 "
      + "tick.maxMs=0.12");
  });
};
