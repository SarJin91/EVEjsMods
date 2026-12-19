"use strict";

const assert = require("node:assert");
const path = require("node:path");
const config = require("../../config");
const { createMaterialsService } = require("../../lib/economy/materials/service");
const { startMaterials } = require("../../lib/economy/materials");
const { startTrade } = require("../../lib/economy/trade");
const { createJournal } = require("../../lib/persistence/journal");
const { createViewRegistry } = require("../../lib/observer/views");
const { harness: H } = require("../battle/settlement.test");

const MOD_DIR = path.join(__dirname, "..", "..");
const DEFAULTS = config.resolveConfig({ modDir: MOD_DIR, env: {} }).config;
const NEIGHBORS = { 1: [2, 3], 2: [1], 3: [1] };
const fakeGraph = { getNeighbors: (id) => NEIGHBORS[id] || [], getSystem: () => ({ secClass: "highsec" }) };
const ORES = { 1: [1230, 1228], 2: [22], 3: [1230] };

function makeRead() {
  const calls = [];
  const read = (ids) => {
    calls.push([...ids]);
    return { ok: true, systems: new Map(ids.map((id) => [id, { systemId: id, beltCount: 1, poolSource: "ENRICHED",
      ores: (ORES[id] || []).map((typeId) => ({ typeId, name: null })), ice: null, anomaly: null }])) };
  };
  return { read, calls };
}

const cfgOf = (materials) => ({ ...DEFAULTS, trade: { ...DEFAULTS.trade, enabled: true, contractsEnabled: false },
  materials: { ...DEFAULTS.materials, ...materials } });

const settle = () => new Promise((resolve) => setImmediate(resolve));

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const shareName = "MS1 trade takes the localResources instance of materials: one adapter read for two consumers, "
    + "a trade stop leaves it running";
  if (!driver.ok) skip(shareName, `better-sqlite3 unavailable (${driver.detail})`);
  else {
    test(shareName, () => H.withStore(driver, async (reopen) => {
      const opened = reopen();
      const shared = H.sharedOf();
      const r = makeRead();
      const cfg = cfgOf({ enabled: true });
      const world = { listSystems: () => ({ ok: true, systems: [], nextAfterSystemId: null }) };
      const m = startMaterials({ config: cfg, clock: shared.clock, adapter: { readLocalResources: r.read }, world,
        getGraph: () => ({ getGraph: () => ({ ok: true, graph: fakeGraph }) }), setTimer: () => ({ cancel() {} }) });
      assert.ok(m.ok, JSON.stringify(m));
      const materials = m.materials;
      const started = startTrade({ config: cfg, persistence: { ok: true, store: opened.store,
        journal: createJournal({ clock: shared.clock, maxPayloadBytes: 16384, maxRows: 500 }) },
      clock: shared.clock, ids: shared.ids, views: createViewRegistry(), adapter: { readLocalResources: r.read },
      logger: { log() {} }, getMaterials: () => materials,
      getGraph: () => ({ getGraph: () => ({ ok: true, graph: fakeGraph }) }) });
      assert.ok(started.ok, JSON.stringify(started));
      const trade = started.trade;
      await settle();
      assert.strictEqual(trade.localResourcesFor([1]).get(1).pending, false);
      assert.deepStrictEqual(r.calls, [[1, 2, 3]]);
      const mix = materials.mixForSystem(1);
      assert.deepStrictEqual([mix.ok, mix.ores], [true, [1228, 1230]], JSON.stringify(mix));
      assert.strictEqual(materials.localResourcesFor([2], { read: false }).get(2).pending, false);
      assert.deepStrictEqual(r.calls, [[1, 2, 3]], "the second consumer reads nothing");
      assert.strictEqual(trade.getStatus().localResources.cached, materials.getStatus().localResources.cached);
      trade.stop();
      assert.strictEqual(trade.localResourcesFor([1]), null);
      assert.strictEqual(materials.mixForSystem(1).ok, true, "a trade stop does not stop the owner");
      materials.stop();
      assert.strictEqual(materials.getLocalResources(), null);
    }));
  }

  test("MS2 mixForSystem without a view is NO_VIEW; an unread neighbour does not hide the own system; the warm-up "
    + "reads only the listed faction systems", () => {
    const r = makeRead();
    const lines = [];
    const materials = createMaterialsService({ config: cfgOf({ enabled: true }), clock: { now: () => 1000 },
      readLocalResources: r.read, getGraph: () => fakeGraph, logger: { log: (l) => lines.push(l) },
      listFactionSystems: () => ({ ok: true, systemIds: [1], truncated: false }) });
    assert.deepStrictEqual(materials.mixForSystem(1, "highsec"), { ok: false, reason: "NO_VIEW" });
    assert.deepStrictEqual(r.calls, [], "mixForSystem reads nothing");
    const w = materials.warmFactionSystems();
    assert.deepStrictEqual([w.ok, w.requested, w.read], [true, 1, 1], JSON.stringify(w));
    assert.deepStrictEqual(r.calls, [[1]], "own system only, no neighbours");
    assert.strictEqual(materials.localResourcesFor([1], { read: false }).get(1).pending, true, "neighbours unread");
    const mix = materials.mixForSystem(1, "highsec");
    assert.deepStrictEqual([mix.ok, mix.source, mix.ores], [true, "SYSTEM", [1228, 1230]], JSON.stringify(mix));
    assert.ok(lines.some((l) => l.startsWith("materials: warmed 1 faction systems (")), lines.join("\n"));
    const off = createMaterialsService({ config: cfgOf({ enabled: false }), clock: { now: () => 1000 },
      readLocalResources: r.read, getGraph: () => fakeGraph });
    assert.deepStrictEqual(off.mixForSystem(1, "highsec"), { ok: false, reason: "MATERIALS_OFF" });
  });
};
