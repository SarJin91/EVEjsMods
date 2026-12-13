"use strict";

const assert = require("node:assert");

const L = require("../../lib/factionPos/layouts");

const SDE_TOWERS = Object.freeze({
  20059: [2750, 2500000, 21215], 12235: [5500, 5000000, 30000], 20061: [3750, 1375000, 21215],
  16213: [7500, 2750000, 30000], 20063: [3375, 1875000, 21215], 12236: [6750, 3750000, 30000],
  20065: [3000, 2187500, 21215], 16214: [6000, 4375000, 30000], 27589: [2750, 2500000, 21215],
  27530: [5500, 5000000, 30000], 27591: [2750, 2500000, 21215], 27532: [5500, 5000000, 30000],
  27595: [3750, 1375000, 21215], 27533: [7500, 2750000, 30000], 27597: [3750, 1375000, 21215],
  27535: [7500, 2750000, 30000], 27601: [3375, 1875000, 21215], 27536: [6750, 3750000, 30000],
  27603: [3375, 1875000, 21215], 27538: [6750, 3750000, 30000], 27607: [3000, 2187500, 21215],
  27539: [6000, 4375000, 30000], 27609: [3000, 2187500, 21215], 27540: [6000, 4375000, 30000],
  27782: [2750, 2500000, 21215], 27780: [5500, 5000000, 30000], 27788: [2750, 2500000, 21215],
  27786: [5500, 5000000, 30000],
});
const SDE_BATTERIES = Object.freeze({
  17407: [430, 0, 157500], 27628: [430, 0, 141750], 27630: [430, 0, 126000], 27769: [430, 0, 141750],
  27775: [430, 0, 126000], 16691: [449, 0, 180000], 17403: [449, 0, 112500], 27613: [449, 0, 101250],
  27615: [449, 0, 90000], 16688: [426, 0, 202500], 27644: [426, 0, 182250], 27646: [426, 0, 162000],
  27638: [417, 40, 36000], 27640: [417, 40, 32000], 17178: [441, 25, 50000], 27570: [441, 25, 45000],
  27573: [441, 25, 40000], 17181: [443, 50, 100000], 27563: [443, 50, 90000], 27565: [443, 50, 80000],
  17177: [439, 50, 25000], 27583: [439, 50, 22500], 27585: [439, 50, 20000], 27672: [837, 25, 350000],
  27855: [837, 25, 350000], 27856: [837, 25, 350000], 27857: [837, 25, 350000], 27858: [837, 25, 350000],
});
const SDE_WEAPON_CHARGES = Object.freeze({
  17407: [86, 3], 27628: [86, 3], 27630: [86, 3], 27769: [86, 3], 27775: [86, 3], 16691: [85, 3], 17403: [85, 3],
  27613: [85, 3], 27615: [85, 3], 16688: [83, 3], 27644: [83, 3], 27646: [83, 3], 27638: [386, null],
  27640: [386, null],
});
const SDE_CHARGES = Object.freeze({ 262: [86, 3], 238: [85, 3], 201: [83, 3], 203: [386, null] });
const WEAPON_GROUP =Object.freeze({ 500003: 430, 500012: 430, 500019: 430, 500001: 449, 500004: 449, 500020: 449,
  500010: 417, 500002: 426, 500011: 426 });
const ECM_FACTIONS = Object.freeze([500001, 500010]);
const ECM_GROUP = 439;
const NEUT_GROUP = 837;

module.exports = ({ test }) => {
  test("FPL1 layouts: every layout fits the CPU/PG of its tower, M is the default size, a faction without a row "
    + "has no tower", () => {
    const over = [];
    for (const towerTypeId of L.TOWER_TYPE_IDS) {
      const layout = L.layoutFor(towerTypeId);
      const sde = SDE_TOWERS[towerTypeId];
      assert.ok(layout && sde, `layout and SDE row of ${towerTypeId}`);
      assert.deepStrictEqual([layout.cpu, layout.pg, layout.forceFieldRadiusMeters], sde, `tower ${towerTypeId}`);
      let cpu = 0;
      let pg = 0;
      for (const m of layout.modules) {
        const b = SDE_BATTERIES[m.typeId];
        assert.ok(b, `SDE row of battery ${m.typeId}`);
        assert.deepStrictEqual([m.groupId, m.cpu, m.pg], b, `battery ${m.typeId}`);
        cpu += b[1];
        pg += b[2];
      }
      if (cpu > sde[0] || pg > sde[1]) over.push(`${towerTypeId}: cpu ${cpu}/${sde[0]} pg ${pg}/${sde[1]}`);
    }
    assert.deepStrictEqual(over, []);

    assert.deepStrictEqual([...L.FACTION_IDS].sort(), Object.keys(WEAPON_GROUP).map(Number).sort());
    for (const factionId of L.FACTION_IDS) {
      for (const elite of [false, true]) {
        const typeId = L.towerTypeFor(factionId, undefined, elite);
        const layout = L.layoutFor(typeId);
        assert.strictEqual(layout.size, L.SIZE_M, `${factionId} default size`);
        assert.strictEqual(layout.factionId, factionId);
        const groups = layout.modules.map((m) => m.groupId);
        const ewar = ECM_FACTIONS.includes(factionId) ? ECM_GROUP : NEUT_GROUP;
        assert.deepStrictEqual(groups, [WEAPON_GROUP[factionId], WEAPON_GROUP[factionId], WEAPON_GROUP[factionId],
          441, 443, ewar], `${factionId} elite ${elite}`);
        assert.deepStrictEqual(layout.modules.map((m) => m.slot), [0, 1, 2, 3, 4, 5]);
        assert.ok(layout.modules.slice(0, 3).every((m) => m.ammoTypeId !== null && m.ammoQty > 0), "weapon ammo");
        for (const m of layout.modules.slice(0, 3)) {
          const [chargeGroup, chargeSize] = SDE_WEAPON_CHARGES[m.typeId] || [];
          const charge = SDE_CHARGES[m.ammoTypeId];
          assert.ok(chargeGroup && charge, `SDE charge rows of ${m.typeId}/${m.ammoTypeId}`);
          assert.deepStrictEqual(charge, [chargeGroup, chargeSize], `ammo ${m.ammoTypeId} fits battery ${m.typeId}`);
        }
        assert.ok(layout.modules.slice(3).every((m) => m.ammoTypeId === null && m.ammoQty === 0), "no ewar ammo");
      }
    }
    assert.strictEqual(L.towerTypeFor(500019, L.SIZE_M, true), 27788, "True Sansha elite");
    assert.strictEqual(L.towerTypeFor(500003, L.SIZE_M, true), 20059, "no empire elite");
    assert.strictEqual(L.towerTypeFor(500012, L.SIZE_L, false), 27530, "L only as data");
    for (const factionId of [500026, 500027, 500029, 98000001, null]) {
      assert.strictEqual(L.towerTypeFor(factionId), null, `faction ${factionId}`);
    }
    assert.strictEqual(L.towerTypeFor(500003, "XL"), null);
    assert.strictEqual(L.layoutFor(16216), null);

    const center = { x: 1000, y: 50, z: -2000 };
    const ring = L.batteryPositions(center, 21215, 6, 0.5);
    assert.strictEqual(ring.length, 6);
    for (const p of ring) {
      const d = Math.hypot(p.x - center.x, p.y - center.y, p.z - center.z);
      assert.ok(Math.abs(d - 21215 * 0.5) < 1e-6 && d < 21215, `inside the force field: ${d}`);
    }
    assert.ok(Math.abs(ring[3].x - (center.x - 21215 * 0.5)) < 1e-6, "opposite point at 180 degrees");
    assert.deepStrictEqual(L.batteryPositions(center, 21215, 6, 1), []);
    assert.deepStrictEqual(L.batteryPositions(null, 21215, 6, 0.5), []);
  });
};
