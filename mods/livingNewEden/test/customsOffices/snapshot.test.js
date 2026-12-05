"use strict";

const assert = require("node:assert");

const { buildSnapshot } = require("../../lib/customsOffices/snapshot");
const { createCustomsOfficesService } = require("../../lib/customsOffices/service");
const { startCustomsOffices } = require("../../lib/customsOffices");
const { normalizeCustomsConfig } = require("../../lib/customsOffices/policy");

const VERTICES = new Map([
  [30000001, { secClass: "nullsec", factionId: 0 }],
  [30000002, { secClass: "nullsec", factionId: 0 }],
  [30000003, { secClass: "lowsec", factionId: 500001 }],
  [30000004, { secClass: "highsec", factionId: 500001 }],
  [30000005, { secClass: "wormhole", factionId: 0 }],
]);
const graph = {
  getSystem: (id) => VERTICES.get(Number(id)) || null,
  getSystemsBySecClass: (c) => [...VERTICES].filter(([, v]) => v.secClass === c).map(([id]) => id),
};
const FACTIONS = new Map([
  [500010, { kind: "pirate", ownerCorporationId: 1000127 }],
  [500001, { kind: "empire", ownerCorporationId: 1000035 }],
]);
const factionById = (id) => FACTIONS.get(id) || null;
const ROWS = [
  { systemId: 30000001, controllerFactionId: 500010 },
  { systemId: 30000002, controllerFactionId: null },
  { systemId: 30000004, controllerFactionId: 500010 },
  { systemId: 30000005, controllerFactionId: 500010 },
];

function fakeStore(answers) {
  let call = 0;
  return {
    calls: () => call,
    transaction(label, fn) {
      const answer = answers[Math.min(call, answers.length - 1)];
      call += 1;
      if (answer === "fail") return { ok: false, reason: "TX_BUSY" };
      if (answer === "throw") throw new Error("store closed");
      return { ok: true, value: fn({ label }) };
    },
  };
}

function fakeRepository(rows) {
  return {
    listSystems(_tx, { afterSystemId, limit }) {
      const rest = rows.filter((r) => r.systemId > afterSystemId);
      const page = rest.slice(0, limit);
      const more = rest.length > limit;
      return { ok: true, systems: page, nextAfterSystemId: more ? page[page.length - 1].systemId : null };
    },
  };
}

function fakeTelemetry() {
  const counts = new Map();
  return {
    counts,
    count: (name, n) => counts.set(name, (counts.get(name) || 0) + n),
    observe: () => {},
    gauge: (name, v) => counts.set(name, v),
  };
}

function fakeTimers() {
  const pending = [];
  const cleared = [];
  return {
    pending,
    cleared,
    setTimer: (fn, ms) => {
      const h = { fn, ms };
      pending.push(h);
      return h;
    },
    clearTimer: (h) => cleared.push(h),
    fire() {
      const h = pending.shift();
      h.fn();
    },
  };
}

module.exports = ({ test }) => {
  test("CO4 snapshot takes nullsec rows and lowsec own space, skips highsec, wormhole and free systems", () => {
    const cfg = normalizeCustomsConfig({});
    const snap = buildSnapshot({ rows: ROWS, graph, factionById, cfg });
    assert.strictEqual(snap.ok, true);
    assert.deepStrictEqual([...snap.owners.keys()], [30000001, 30000003]);
    assert.strictEqual(snap.owners.get(30000001).corporationId, 1000127);
    assert.strictEqual(snap.owners.get(30000003).source, "OWN_SPACE");
    assert.deepStrictEqual(snap.counts, { worldRow: 1, ownSpace: 1, skipped: 3 });
    const noLow = buildSnapshot({ rows: ROWS, graph, factionById, cfg: normalizeCustomsConfig({ lowsecOwnSpace: false }) });
    assert.deepStrictEqual([...noLow.owners.keys()], [30000001]);
  });

  test("CO5 failed rebuild keeps the previous snapshot; standing read failure falls back to neutral", () => {
    const telemetry = fakeTelemetry();
    const store = fakeStore(["ok", "fail", "throw"]);
    const svc = createCustomsOfficesService({ cfg: { enabled: true }, store, worldRepository: fakeRepository(ROWS),
      graph, factionById, telemetry, maxListLimit: 1, setTimer: fakeTimers().setTimer,
      readCharacterStanding: (cid) => (cid === 7 ? { ok: false, reason: "SEAM_UNAVAILABLE" } : { ok: true, standing: 6 }) });
    svc.start();
    assert.strictEqual(svc.rebuild().ok, true);
    assert.strictEqual(svc.getStatus().ownedSystems, 2);
    const failed = svc.rebuild();
    assert.deepStrictEqual([failed.ok, failed.reason], [false, "TX_BUSY"]);
    assert.strictEqual(svc.rebuild().ok, false);
    assert.strictEqual(svc.getStatus().ownedSystems, 2);
    assert.ok(svc.getStatus().lastError.startsWith("REBUILD_THREW"));
    assert.strictEqual(telemetry.counts.get("customsOffices.rebuildFailed"), 2);
    assert.strictEqual(svc.lookupSystem(30000001).factionId, 500010);
    assert.deepStrictEqual(svc.taxFor(30000001, 9), { ok: true, allowed: true, rate: 0.1 });
    assert.deepStrictEqual(svc.taxFor(30000001, 7), { ok: true, allowed: true, rate: 0.15 });
    assert.deepStrictEqual(svc.taxFor(30000001, 0), { ok: true, allowed: true, rate: 0.15 });
    assert.strictEqual(svc.taxFor(30000004, 9).ok, false);
    assert.strictEqual(telemetry.counts.get("customsOffices.standingReadFailed"), 1);
    assert.strictEqual(telemetry.counts.get("customsOffices.tax.queries"), 3);
  });

  test("CO6 timer runs after the start delay, then every refresh; stop clears it and uninstalls; disabled installs nothing", () => {
    const timers = fakeTimers();
    let installs = 0;
    let uninstalls = 0;
    const installOverlay = (resolver) => {
      installs += 1;
      assert.strictEqual(typeof resolver.taxFor, "function");
      return { ok: true, uninstall: () => { uninstalls += 1; } };
    };
    const base = { store: fakeStore(["ok"]), worldRepository: fakeRepository(ROWS), graph, factionById,
      setTimer: timers.setTimer, clearTimer: timers.clearTimer, installOverlay };
    const off = startCustomsOffices({ ...base, cfg: {} });
    assert.deepStrictEqual([off.ok, off.reason, installs, timers.pending.length], [false, "DISABLED", 0, 0]);
    assert.strictEqual(off.service.isActive(), false);

    const on = startCustomsOffices({ ...base, cfg: { enabled: true, startDelayMs: 1000, refreshMs: 60000 } });
    assert.strictEqual(on.ok, true);
    assert.strictEqual(installs, 1);
    assert.strictEqual(on.service.lookupSystem(30000001), null);
    assert.strictEqual(timers.pending[0].ms, 1000);
    timers.fire();
    assert.strictEqual(on.service.getStatus().ownedSystems, 2);
    assert.strictEqual(timers.pending[0].ms, 60000);
    const armed = timers.pending[0];
    on.service.stop();
    assert.deepStrictEqual(timers.cleared, [armed]);
    assert.strictEqual(uninstalls, 1);
    assert.strictEqual(on.service.isActive(), false);
    assert.strictEqual(on.service.lookupSystem(30000001), null);
    on.service.stop();
    assert.strictEqual(uninstalls, 1);
  });
};
