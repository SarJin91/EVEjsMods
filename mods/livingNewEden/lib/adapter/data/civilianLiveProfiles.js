"use strict";

const CIVILIAN_PROFILE_PREFIX = "lne_civ_";

function deepFreeze(value) {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

const CIVILIAN_CORPORATION_ID = 1000129;
const CIVILIAN_FACTION_ID = 500014;
const CIVILIAN_LOADOUT_ID = "retail_empty_npc_entity_loadout";
const CIVILIAN_BEHAVIOR_PROFILE_ID = "npc_passive_idle";

function hull(key, label, shipTypeId, presentationTypeId, roles, weight) {
  return { key, label, shipTypeId, presentationTypeId, loadoutId: CIVILIAN_LOADOUT_ID,
    behaviorProfileId: CIVILIAN_BEHAVIOR_PROFILE_ID, roles, weight };
}

const CIVILIAN_HULLS = deepFreeze([
  hull("venture", "Venture", 32880, 42533, ["MINER", "UNDOCK", "GATE_IDLE"], 4),
  hull("retriever", "Retriever", 17478, 42534, ["MINER", "UNDOCK"], 3),
  hull("skiff", "Skiff", 22546, 42535, ["MINER"], 1),
  hull("bestower", "Bestower", 1944, 42654, ["HAULER", "UNDOCK", "GATE_IDLE"], 3),
  hull("badger", "Badger", 648, 42656, ["HAULER", "UNDOCK", "GATE_IDLE"], 3),
  hull("mammoth", "Mammoth", 652, 42660, ["HAULER", "UNDOCK", "GATE_IDLE"], 2),
  hull("bustard", "Bustard", 12731, 42657, ["HAULER"], 1),
  hull("impel", "Impel", 12753, 42655, ["HAULER"], 1),
  hull("mastodon", "Mastodon", 12747, 42661, ["HAULER"], 1),
  hull("occator", "Occator", 12745, 42659, ["HAULER"], 1),
  hull("astero", "Astero", 33468, 57797, ["UNDOCK", "GATE_IDLE", "EXPLORER"], 1),
  hull("catalyst", "Catalyst", 16240, 25125, ["UNDOCK", "GATE_IDLE", "RATTER"], 2),
  hull("stratios", "Stratios", 33470, 57798, ["UNDOCK", "GATE_IDLE", "EXPLORER"], 1),
  hull("brutix", "Brutix", 16229, 46076, ["UNDOCK", "GATE_IDLE", "RATTER"], 1),
  hull("capsule", "Capsule", 670, 27287, ["POD"], 1),
]);

const PILOT_HULLS = deepFreeze([
  hull("nestor", "Nestor", 33472, 57799, ["PILOT"], 1),
  hull("hurricane", "Hurricane", 24702, 46080, ["PILOT"], 1),
  hull("obelisk", "Obelisk", 20187, 53569, ["PILOT"], 1),
  hull("charon", "Charon", 20185, 53561, ["PILOT"], 1),
]);

const FLEET_HULLS = deepFreeze([
  { ...hull("orca", "Orca", 28606, 28606, ["FLEET_BOOST"], 1), selfPresented: true },
]);

const BAND_FLEET_HULLS = deepFreeze([
  { ...hull("covetor", "Covetor", 17476, 17476, ["MINER"], 2), selfPresented: true },
  { ...hull("procurer", "Procurer", 17480, 17480, ["MINER"], 2), selfPresented: true },
  { ...hull("hulk", "Hulk", 22544, 22544, ["MINER"], 1), selfPresented: true },
  { ...hull("mackinaw", "Mackinaw", 22548, 22548, ["MINER"], 1), selfPresented: true },
  hull("porpoise", "Porpoise", 42244, 90005, ["FLEET_BOOST"], 2),
  { ...hull("rorqual", "Rorqual", 28352, 28352, ["FLEET_BOOST"], 1), selfPresented: true },
]);

const ESCORT_BEHAVIOR_PROFILE_ID = "npc_passive_idle";
const ESCORT_HARDWARE_FAMILY = "serpentis";

function guard(key, label, shipTypeId, presentationTypeId, loadoutId, weight) {
  return { key, label, shipTypeId, presentationTypeId, loadoutId, behaviorProfileId: ESCORT_BEHAVIOR_PROFILE_ID,
    hardwareFamily: ESCORT_HARDWARE_FAMILY, roles: ["FLEET_ESCORT"], weight };
}

const ESCORT_HULLS = deepFreeze([
  guard("guard_catalyst", "Catalyst", 16240, 25125, "serpentis_small_blaster_frigate", 3),
  guard("guard_stratios", "Stratios", 33470, 57798, "serpentis_medium_blaster_cruiser", 2),
  guard("guard_brutix", "Brutix", 16229, 46076, "serpentis_medium_blaster_battlecruiser", 1),
]);

const GANKER_HULLS = deepFreeze([
  { ...guard("ganker_catalyst", "Catalyst", 16240, 25125, "serpentis_small_blaster_frigate", 1), roles: ["GANKER"] },
]);

const CIVILIAN_HARDWARE_FAMILY = "miningOps";
const CIVILIAN_SECURITY_STATUS = 0;

function civilianProfileId(key) {
  return `${CIVILIAN_PROFILE_PREFIX}${key}`;
}

const withExtraHulls = new Map();

function civilianDataOf(opts) {
  const pilots = Boolean(opts) && opts.pilotHulls === true;
  const fleet = Boolean(opts) && opts.fleetHulls === true;
  const escort = Boolean(opts) && opts.escortHulls === true;
  const band = Boolean(opts) && opts.bandFleetHulls === true;
  const ganker = Boolean(opts) && opts.gankerHulls === true;
  if (!pilots && !fleet && !escort && !band && !ganker) return module.exports;
  const key = `p${pilots ? 1 : 0}f${fleet ? 1 : 0}e${escort ? 1 : 0}b${band ? 1 : 0}g${ganker ? 1 : 0}`;
  if (!withExtraHulls.has(key)) {
    withExtraHulls.set(key, Object.freeze({ ...module.exports, CIVILIAN_HULLS: Object.freeze([...CIVILIAN_HULLS,
      ...(pilots ? PILOT_HULLS : []), ...(fleet ? FLEET_HULLS : []), ...(escort ? ESCORT_HULLS : []),
      ...(band ? BAND_FLEET_HULLS : []), ...(ganker ? GANKER_HULLS : [])]) }));
  }
  return withExtraHulls.get(key);
}

module.exports = {
  CIVILIAN_PROFILE_PREFIX, CIVILIAN_HULLS, CIVILIAN_CORPORATION_ID, CIVILIAN_FACTION_ID, CIVILIAN_LOADOUT_ID,
  CIVILIAN_BEHAVIOR_PROFILE_ID, CIVILIAN_HARDWARE_FAMILY, CIVILIAN_SECURITY_STATUS, civilianProfileId,
  PILOT_HULLS, FLEET_HULLS, ESCORT_HULLS, BAND_FLEET_HULLS, GANKER_HULLS, civilianDataOf,
};
