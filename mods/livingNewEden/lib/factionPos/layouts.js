"use strict";

const SIZE_M = "M";
const SIZE_L = "L";
const SIZES = Object.freeze([SIZE_M, SIZE_L]);
const FULL_TURN = 2 * Math.PI;

const ammo = (typeId, qty) => Object.freeze({ typeId, qty });
const LASER_L = ammo(262, 1);
const HYBRID_L = ammo(238, 2000);
const PROJECTILE_L = ammo(201, 2000);
const CRUISE = ammo(203, 400);

const tower = (typeId, size, cpu, pg, forceFieldRadiusMeters) =>
  Object.freeze({ typeId, size, cpu, pg, forceFieldRadiusMeters });
const battery = (typeId, groupId, cpu, pg, charge = null) => Object.freeze({ typeId, groupId, cpu, pg,
  ammoTypeId: charge === null ? null : charge.typeId, ammoQty: charge === null ? 0 : charge.qty });

const TOWERS = new Map([
  tower(20059, SIZE_M, 2750, 2500000, 21215), tower(12235, SIZE_L, 5500, 5000000, 30000),
  tower(20061, SIZE_M, 3750, 1375000, 21215), tower(16213, SIZE_L, 7500, 2750000, 30000),
  tower(20063, SIZE_M, 3375, 1875000, 21215), tower(12236, SIZE_L, 6750, 3750000, 30000),
  tower(20065, SIZE_M, 3000, 2187500, 21215), tower(16214, SIZE_L, 6000, 4375000, 30000),
  tower(27589, SIZE_M, 2750, 2500000, 21215), tower(27530, SIZE_L, 5500, 5000000, 30000),
  tower(27591, SIZE_M, 2750, 2500000, 21215), tower(27532, SIZE_L, 5500, 5000000, 30000),
  tower(27595, SIZE_M, 3750, 1375000, 21215), tower(27533, SIZE_L, 7500, 2750000, 30000),
  tower(27597, SIZE_M, 3750, 1375000, 21215), tower(27535, SIZE_L, 7500, 2750000, 30000),
  tower(27601, SIZE_M, 3375, 1875000, 21215), tower(27536, SIZE_L, 6750, 3750000, 30000),
  tower(27603, SIZE_M, 3375, 1875000, 21215), tower(27538, SIZE_L, 6750, 3750000, 30000),
  tower(27607, SIZE_M, 3000, 2187500, 21215), tower(27539, SIZE_L, 6000, 4375000, 30000),
  tower(27609, SIZE_M, 3000, 2187500, 21215), tower(27540, SIZE_L, 6000, 4375000, 30000),
  tower(27782, SIZE_M, 2750, 2500000, 21215), tower(27780, SIZE_L, 5500, 5000000, 30000),
  tower(27788, SIZE_M, 2750, 2500000, 21215), tower(27786, SIZE_L, 5500, 5000000, 30000),
].map((t) => [t.typeId, t]));

const WEB = battery(17178, 441, 25, 50000);
const WEB_ANGEL = battery(27570, 441, 25, 45000);
const WEB_DOMINATION = battery(27573, 441, 25, 40000);
const DISRUPTOR = battery(17181, 443, 50, 100000);
const DISRUPTOR_SERPENTIS = battery(27563, 443, 50, 90000);
const DISRUPTOR_SHADOW = battery(27565, 443, 50, 80000);
const ECM = battery(17177, 439, 50, 25000);
const ECM_GURISTAS = battery(27583, 439, 50, 22500);
const ECM_DREAD_GURISTAS = battery(27585, 439, 50, 20000);
const NEUT = battery(27672, 837, 25, 350000);
const NEUT_BLOOD = battery(27857, 837, 25, 350000);
const NEUT_DARK_BLOOD = battery(27858, 837, 25, 350000);
const NEUT_SANSHA = battery(27855, 837, 25, 350000);
const NEUT_TRUE_SANSHA = battery(27856, 837, 25, 350000);

const kit = (weapon, web, disruptor, ewar) => Object.freeze([weapon, weapon, weapon, web, disruptor, ewar]);
const line = (m, l, batteries) => Object.freeze({ towers: Object.freeze({ [SIZE_M]: m, [SIZE_L]: l }), batteries });

const FACTIONS = new Map([
  [500003, Object.freeze({ normal: line(20059, 12235,
    kit(battery(17407, 430, 0, 157500, LASER_L), WEB, DISRUPTOR, NEUT)), elite: null })],
  [500001, Object.freeze({ normal: line(20061, 16213,
    kit(battery(16691, 449, 0, 180000, HYBRID_L), WEB, DISRUPTOR, ECM)), elite: null })],
  [500004, Object.freeze({ normal: line(20063, 12236,
    kit(battery(17403, 449, 0, 112500, HYBRID_L), WEB, DISRUPTOR, NEUT)), elite: null })],
  [500002, Object.freeze({ normal: line(20065, 16214,
    kit(battery(16688, 426, 0, 202500, PROJECTILE_L), WEB, DISRUPTOR, NEUT)), elite: null })],
  [500012, Object.freeze({
    normal: line(27589, 27530, kit(battery(27628, 430, 0, 141750, LASER_L), WEB, DISRUPTOR, NEUT_BLOOD)),
    elite: line(27591, 27532, kit(battery(27630, 430, 0, 126000, LASER_L), WEB, DISRUPTOR, NEUT_DARK_BLOOD)) })],
  [500010, Object.freeze({
    normal: line(27595, 27533, kit(battery(27638, 417, 40, 36000, CRUISE), WEB, DISRUPTOR, ECM_GURISTAS)),
    elite: line(27597, 27535, kit(battery(27640, 417, 40, 32000, CRUISE), WEB, DISRUPTOR, ECM_DREAD_GURISTAS)) })],
  [500020, Object.freeze({
    normal: line(27601, 27536, kit(battery(27613, 449, 0, 101250, HYBRID_L), WEB, DISRUPTOR_SERPENTIS, NEUT)),
    elite: line(27603, 27538, kit(battery(27615, 449, 0, 90000, HYBRID_L), WEB, DISRUPTOR_SHADOW, NEUT)) })],
  [500011, Object.freeze({
    normal: line(27607, 27539, kit(battery(27644, 426, 0, 182250, PROJECTILE_L), WEB_ANGEL, DISRUPTOR, NEUT)),
    elite: line(27609, 27540, kit(battery(27646, 426, 0, 162000, PROJECTILE_L), WEB_DOMINATION, DISRUPTOR,
      NEUT)) })],
  [500019, Object.freeze({
    normal: line(27782, 27780, kit(battery(27769, 430, 0, 141750, LASER_L), WEB, DISRUPTOR, NEUT_SANSHA)),
    elite: line(27788, 27786, kit(battery(27775, 430, 0, 126000, LASER_L), WEB, DISRUPTOR, NEUT_TRUE_SANSHA)) })],
]);

const LINE_BY_TOWER = new Map();
for (const [factionId, row] of FACTIONS) {
  for (const [elite, l] of [[false, row.normal], [true, row.elite]]) {
    if (l === null) continue;
    for (const size of SIZES) LINE_BY_TOWER.set(l.towers[size], Object.freeze({ factionId, elite, line: l }));
  }
}

function towerTypeFor(factionId, size = SIZE_M, elite = false) {
  const row = FACTIONS.get(Number(factionId));
  if (!row || !SIZES.includes(size)) return null;
  const l = elite === true && row.elite !== null ? row.elite : row.normal;
  return l.towers[size];
}

function layoutFor(towerTypeId) {
  const id = Number(towerTypeId);
  const found = LINE_BY_TOWER.get(id);
  const t = TOWERS.get(id);
  if (!found || !t) return null;
  return Object.freeze({
    towerTypeId: id,
    factionId: found.factionId,
    elite: found.elite,
    size: t.size,
    cpu: t.cpu,
    pg: t.pg,
    forceFieldRadiusMeters: t.forceFieldRadiusMeters,
    modules: Object.freeze(found.line.batteries.map((b, slot) => Object.freeze({ slot, ...b }))),
  });
}

function batteryPositions(center, radiusMeters, count, ringFraction) {
  const ok = center !== null && typeof center === "object"
    && [center.x, center.y, center.z].every(Number.isFinite)
    && Number.isFinite(radiusMeters) && radiusMeters > 0 && Number.isSafeInteger(count) && count > 0
    && Number.isFinite(ringFraction) && ringFraction > 0 && ringFraction < 1;
  if (!ok) return [];
  const ring = radiusMeters * ringFraction;
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const angle = (FULL_TURN * i) / count;
    out.push(Object.freeze({ x: center.x + ring * Math.cos(angle), y: center.y, z: center.z + ring * Math.sin(angle) }));
  }
  return out;
}

const FACTION_IDS = Object.freeze([...FACTIONS.keys()]);
const TOWER_TYPE_IDS = Object.freeze([...LINE_BY_TOWER.keys()]);

module.exports = {
  SIZE_M,
  SIZE_L,
  SIZES,
  FACTION_IDS,
  TOWER_TYPE_IDS,
  towerTypeFor,
  layoutFor,
  batteryPositions,
};
