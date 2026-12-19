"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { createMaterialsService } = require("../../lib/economy/materials/service");
const { buildContractGoods } = require("../../lib/freeCorps/contractGoods");
const { planCourier } = require("../../lib/freeCorps/couriers");
const IC = require("../../lib/economy/data/industryCatalog");
const MP = require("../../lib/economy/data/mineralRefPrices");
const HT = require("../../lib/economy/data/hullTradeTypes");

const MOD_DIR = path.join(__dirname, "..", "..");
const DEFAULTS = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } }).config;
const GOODS = buildContractGoods({ oreBands: IC.ORE_BANDS, oreTypes: require("../../lib/economy/data/oreTypes").ORE_TYPES,
  refPriceMilli: MP.REF_PRICE_MILLI, hullValueFactorPermille: MP.HULL_VALUE_FACTOR_PERMILLE,
  hullGroups: require("../../lib/economy/data/hullRecipes").GROUPS, hullRaces: HT.RACES, factionRace: HT.FACTION_RACE,
  hullGroupKeys: ["frigate"] });
const TARGET = 30000012;
const TARGET_ORES = [1226, 21];
const graph = { getNeighbors: () => [], getSystem: () => ({ secClass: "lowsec" }) };

function materialsOf(enabled) {
  const read = (ids) => ({ ok: true, systems: new Map(ids.map((id) => [id, { systemId: id, beltCount: 1,
    poolSource: "ENRICHED", ores: (id === TARGET ? TARGET_ORES : []).map((typeId) => ({ typeId, name: null })),
    ice: null, anomaly: null }])) });
  const m = createMaterialsService({ config: { ...DEFAULTS, materials: { ...DEFAULTS.materials, enabled } },
    clock: { now: () => 1000 }, readLocalResources: read, getGraph: () => graph,
    listFactionSystems: () => ({ ok: true, systemIds: [TARGET], truncated: false }) });
  if (enabled) assert.strictEqual(m.warmFactionSystems().ok, true);
  return m;
}

function plansWith(systemMix) {
  const ct = DEFAULTS.freeCorps.contracts;
  const S = { ...ct, enabled: true, issueChancePermille: 1000,
    courier: { ...ct.courier, enabled: true, issueChancePermille: 1000 } };
  const corp = { corp_id: 3, seed: 703, sec_band: "lowsec", home_station_id: 60000011, home_system_id: 30000011 };
  const identity = { ok: true, state: "LINKED", corporationId: 98000003, ceoCharacterId: 98000004 };
  const out = [];
  for (let seq = 1; seq <= 60; seq += 1) {
    const venture = { venture_id: `fcv:3:${seq}`, seq, kind: "HAUL", sec_band: "lowsec", jumps: 2,
      target_station_id: 60000012, target_system_id: TARGET };
    const p = planCourier({ corp, venture, identity, goods: GOODS.goods, S, payout: 40000000, now: 1000, systemMix });
    assert.ok(p.ok, JSON.stringify(p));
    out.push(p.row);
  }
  return out;
}

module.exports = ({ test }) => {
  test("CGM1 an ore courier contract of a free corp carries an ore found in the target system; materials off keeps "
    + "the band list", () => {
    assert.ok(GOODS.ok, JSON.stringify(GOODS));
    const mix = materialsOf(true).mixForSystem(TARGET);
    assert.strictEqual(mix.ok, true, JSON.stringify(mix));
    const on = plansWith(mix);
    const ores = on.filter((r) => r.goods === "ORE").map((r) => r.type_id);
    assert.ok(ores.length > 0);
    assert.ok(ores.every((id) => TARGET_ORES.includes(id)), JSON.stringify(ores));
    for (const r of on.filter((x) => x.goods === "MINERAL")) {
      assert.ok(mix.mineralsPerMillionM3[`type:${r.type_id}`] > 0, `mineral ${r.type_id}`);
    }
    const off = materialsOf(false).mixForSystem(TARGET);
    assert.deepStrictEqual(off, { ok: false, reason: "MATERIALS_OFF" });
    const band = plansWith(off);
    assert.deepStrictEqual(band, plansWith(null));
    assert.ok(band.some((r) => r.goods === "ORE" && !TARGET_ORES.includes(r.type_id)));
  });
};
