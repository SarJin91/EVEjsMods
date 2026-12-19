"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { createMaterialsService } = require("../../lib/economy/materials/service");
const { planBuys } = require("../../lib/economy/market/mineralBuys");

const MOD_DIR = path.join(__dirname, "..", "..");
const DEFAULTS = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(),
  EVEJS_LNE_MARKET_POPULATION_SALES_ENABLED: "1", EVEJS_LNE_MARKET_MINERAL_BUYS_ENABLED: "1",
  EVEJS_LNE_MARKET_MINERAL_BUYS_KEEP_MINERALS: "1000" } }).config;
const HOME = 30000101;
const ORES = { [HOME]: [1230, 1228] };
const graph = { getNeighbors: () => [], getSystem: () => ({ secClass: "highsec" }) };

function materialsOf(enabled) {
  const read = (ids) => ({ ok: true, systems: new Map(ids.map((id) => [id, { systemId: id, beltCount: 1,
    poolSource: "ENRICHED", ores: (ORES[id] || []).map((typeId) => ({ typeId, name: null })), ice: null,
    anomaly: null }])) });
  const m = createMaterialsService({ config: { ...DEFAULTS, materials: { ...DEFAULTS.materials, enabled } },
    clock: { now: () => 1000 }, readLocalResources: read, getGraph: () => graph,
    listFactionSystems: () => ({ ok: true, systemIds: [HOME], truncated: false }) });
  if (enabled) assert.strictEqual(m.warmFactionSystems().ok, true);
  return m;
}

function buyWith(materials) {
  const station = { stationId: "a", stock: new Map(), minerals: new Map(), mineralTotal: 0, items: 0 };
  const offer = { corpId: 1, regionId: 10, homeSystemId: HOME, factionId: 500010, minerals: 80000, unitIsk: 10,
    iskRoom: 1e12 };
  const p = planBuys([offer], { settings: DEFAULTS.market.mineralBuys, rowBudget: 1000, budgetOf: () => 500000,
    stationsOf: () => [station], maxStockQuantity: 1e12, maxStockItems: 256,
    mixOf: (_regionId, systemId) => materials.mixForSystem(systemId) });
  assert.strictEqual(p.stock.length, 1, JSON.stringify(p));
  return new Map(p.stock[0].deltas.map((d) => [d.itemKey, d.delta]));
}

module.exports = ({ test }) => {
  test("MBX1 a population corp at home in a system without Nocxium ore sells the faction no Nocxium; with materials "
    + "off it sells the fixed mineral mix", () => {
    const on = buyWith(materialsOf(true));
    const off = buyWith(materialsOf(false));
    const total = (m) => [...m.values()].reduce((s, n) => s + n, 0);
    assert.strictEqual(total(on), total(off));
    assert.strictEqual(on.get("type:38") || 0, 0, JSON.stringify([...on]));
    assert.strictEqual(on.get("type:40") || 0, 0);
    assert.ok(on.get("type:34") > 0 && on.get("type:35") > 0, JSON.stringify([...on]));
    assert.ok(off.get("type:38") > 0, JSON.stringify([...off]));
  });
};
