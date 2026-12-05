"use strict";

const path = require("node:path");
const { loadDogmaEngine } = require("../../../tools/realFits/dogmaEngine");
const { readDogmaSde } = require("../../../tools/realFits/dogmaSde");
const { createStaticData } = require("../../../tools/realFits/staticData");
const { resolveAttributeIds } = require("../../../tools/realFits/reference");
const { resolveReferenceWeaponGroups } = require("../../../tools/realFits/weaponGroups");

const MOD_DIR = path.join(__dirname, "..", "..", "..");
const EVEJS_ROOT = path.join(MOD_DIR, "..", "..", "server", "src");
const SDE_DIR = path.join(__dirname, "sde-mini");

const T = Object.freeze({
  HULL: 90700, BLASTER: 90400, MAG_STAB: 90401, LAUNCHER: 90410, BCS: 90411, VORTON: 90420,
  ANTIMATTER: 90500, IRON: 90501, LIGHT_MISSILE: 90510,
  SKILL_HULL: 90300, SKILL_SMALL_HYBRID: 90301, SKILL_RAPID_FIRING: 90302, SKILL_MINING: 90303,
  SKILL_RETIRED: 90304, SKILL_WARHEAD: 90310, SKILL_LAUNCHER: 90311, SKILL_LIGHT_MISSILE: 90312,
});

function fit(fitKey, modules, charges) {
  return Object.freeze({ fitKey, shipTypeId: T.HULL,
    modules: modules.map(([typeId, flagId]) => Object.freeze({ typeId, flagId })),
    charges: charges.map((typeId) => Object.freeze({ typeId, cap: 100 })), cargo: [] });
}

const FITS = Object.freeze({
  turret: () => fit("90700-000000000a", [[T.BLASTER, 27], [T.BLASTER, 28], [T.MAG_STAB, 11], [T.MAG_STAB, 12]],
    [T.ANTIMATTER]),
  missile: () => fit("90700-000000000b", [[T.LAUNCHER, 27], [T.BCS, 11]], [T.LIGHT_MISSILE]),
  ambiguous: () => fit("90700-000000000c", [[T.BLASTER, 27]], [T.ANTIMATTER, T.IRON]),
  noWeapon: () => fit("90700-000000000d", [[T.MAG_STAB, 11], [T.VORTON, 27]], []),
});

let cached = null;

async function loadFixture() {
  if (cached) return cached;
  const engine = loadDogmaEngine({ evejsRoot: EVEJS_ROOT });
  if (!engine.ok) throw new Error(`dogma engine: ${engine.reason} ${engine.detail}`);
  const typeIds = [T.HULL, T.BLASTER, T.MAG_STAB, T.LAUNCHER, T.BCS, T.VORTON, T.ANTIMATTER, T.IRON, T.LIGHT_MISSILE];
  const sde = await readDogmaSde(SDE_DIR, typeIds);
  if (!sde.ok) throw new Error(`fixture SDE: ${sde.reason} ${sde.detail}`);
  const weaponGroups = resolveReferenceWeaponGroups(sde.groups);
  if (!weaponGroups.ok) throw new Error(`fixture SDE: ${weaponGroups.reason} ${weaponGroups.detail}`);
  const attrs = resolveAttributeIds(sde.attributeIdsByName);
  if (!attrs.ok) throw new Error(`fixture SDE: ${attrs.reason} ${attrs.detail}`);
  const staticData = createStaticData({ types: sde.types, typeDogma: sde.typeDogma, effects: sde.effects,
    attributes: sde.attributes, migratedEffects: engine.migratedEffects });
  cached = { engine, sde, staticData, allSkillTypeIds: sde.skillTypeIds, attr: attrs.attr, weaponGroups };
  return cached;
}

function catalogData(rows, sdeBuild) {
  return {
    HEADER: { catalogVersion: 1, sdeBuild },
    HULLS: { [T.HULL]: ["Fixture Frigate", 8, 0, "frigate", 1] },
    META: {},
    FITS: rows.map((f) => [f.fitKey, f.shipTypeId, 1, 0, f.modules.flatMap((m) => [m.typeId, m.flagId]),
      f.charges.flatMap((c) => [c.typeId, c.cap]), []]),
  };
}

module.exports = { EVEJS_ROOT, FITS, SDE_DIR, T, catalogData, loadFixture };
