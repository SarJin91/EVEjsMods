"use strict";

// Figures are relative, authored numbers scaled per hull class (frigate ~1, cruiser ~3, battleship ~10) so that fleets can be compared, not exact dogma output.

const ROLES = Object.freeze(["dps", "logistics", "tackle", "neut"]);
const SIZE_CLASSES = Object.freeze(["frigate", "destroyer", "cruiser", "battlecruiser", "battleship"]);
const RACES = Object.freeze({ caldari: 1, minmatar: 2, amarr: 4, gallente: 8 });
const TANKS = Object.freeze(["armor", "shield"]);
const FAMILIES = Object.freeze(["weapon", "remoteArmor", "remoteShield", "warpScrambler", "stasisWebifier",
  "energyNeutralizer", "energyNosferatu", "tank", "propulsion", "other"]);

const LOW = 11;
const MID = 19;
const HIGH = 27;

const T = Object.freeze({
  augoror: 625, exequror: 634, osprey: 620, scythe: 631,
  executioner: 589, atron: 608, condor: 583, slasher: 585,
  crucifier: 2161, arbitrator: 628,
  rifter: 587, catalyst: 16240, thorax: 627, harbinger: 24696, megathron: 641,
  mediumRemoteArmorRepairerII: 26913, mediumRemoteShieldBoosterII: 3598,
  warpScramblerII: 448, stasisWebifierII: 527,
  smallEnergyNeutralizerII: 13003, mediumEnergyNeutralizerII: 12267,
  smallEnergyNosferatuII: 13001, mediumEnergyNosferatuII: 12259, heavyEnergyNosferatuII: 12263,
  gatlingAutoCannon125II: 2873, empS: 185,
  lightNeutronBlasterII: 3178, antimatterS: 222,
  heavyNeutronBlasterII: 3146, antimatterM: 230,
  focusedMediumPulseLaserII: 3512, multifrequencyM: 254,
  neutronBlasterCannonII: 3186, antimatterL: 238,
  damageControlII: 2048, steelPlates200II: 20347, steelPlates800II: 20351, steelPlates1600II: 20353,
  smallShieldExtenderII: 380, mediumShieldExtenderII: 3831,
  afterburner1MNII: 438, microwarpdrive5MNII: 440, afterburner10MNII: 12058, afterburner100MNII: 12068,
});

// A player hull as presentation type shows the NPC as an empty, boardable ship; the slim type must be a category 11 entity with the hull's graphic.
const PRESENTATION_BY_HULL = Object.freeze({
  [T.augoror]: 43558, [T.exequror]: 43580, [T.osprey]: 43569, [T.scythe]: 43591,
  [T.executioner]: 42843, [T.atron]: 43576, [T.condor]: 43565, [T.slasher]: 43587,
  [T.crucifier]: 42845, [T.arbitrator]: 43559,
  [T.rifter]: 43585, [T.catalyst]: 25125, [T.thorax]: 43579, [T.harbinger]: 46068, [T.megathron]: 43583,
});

function rack(base, entries) {
  return entries.map(([typeId, family], index) => ({ typeId, flagId: base + index, family }));
}

function fit(spec) {
  return Object.freeze({
    fitId: spec.fitId,
    role: spec.role,
    sizeClass: spec.sizeClass,
    race: spec.race,
    tank: spec.tank,
    hullTypeId: spec.hullTypeId,
    presentationTypeId: PRESENTATION_BY_HULL[spec.hullTypeId],
    modules: Object.freeze([...rack(HIGH, spec.high || []), ...rack(MID, spec.mid || []), ...rack(LOW, spec.low || [])]
      .map((module) => Object.freeze(module))),
    charges: Object.freeze((spec.charges || []).map((charge) => Object.freeze({ ...charge }))),
    figures: Object.freeze({ dps: 0, ehp: 0, remoteRepPerSec: 0, neutPerSec: 0, nosPerSec: 0, scram: 0, webPermille: 0,
      ...spec.figures }),
  });
}

function armorLogi(fitId, race, hullTypeId) {
  return fit({
    fitId, role: "logistics", sizeClass: "cruiser", race, tank: "armor", hullTypeId,
    high: [[T.mediumRemoteArmorRepairerII, "remoteArmor"], [T.mediumRemoteArmorRepairerII, "remoteArmor"],
      [T.mediumRemoteArmorRepairerII, "remoteArmor"]],
    mid: [[T.afterburner10MNII, "propulsion"]],
    low: [[T.steelPlates800II, "tank"], [T.damageControlII, "tank"]],
    figures: { dps: 0, ehp: 3200, remoteRepPerSec: 60 },
  });
}

function shieldLogi(fitId, race, hullTypeId) {
  return fit({
    fitId, role: "logistics", sizeClass: "cruiser", race, tank: "shield", hullTypeId,
    high: [[T.mediumRemoteShieldBoosterII, "remoteShield"], [T.mediumRemoteShieldBoosterII, "remoteShield"],
      [T.mediumRemoteShieldBoosterII, "remoteShield"]],
    mid: [[T.mediumShieldExtenderII, "tank"], [T.mediumShieldExtenderII, "tank"], [T.afterburner10MNII, "propulsion"]],
    low: [[T.damageControlII, "tank"]],
    figures: { dps: 0, ehp: 3000, remoteRepPerSec: 55 },
  });
}

function tackle(fitId, race, tank, hullTypeId) {
  const tankModule = tank === "armor" ? [T.steelPlates200II, "tank"] : [T.smallShieldExtenderII, "tank"];
  return fit({
    fitId, role: "tackle", sizeClass: "frigate", race, tank, hullTypeId,
    mid: tank === "armor"
      ? [[T.warpScramblerII, "warpScrambler"], [T.stasisWebifierII, "stasisWebifier"], [T.microwarpdrive5MNII, "propulsion"]]
      : [[T.warpScramblerII, "warpScrambler"], [T.stasisWebifierII, "stasisWebifier"], [T.microwarpdrive5MNII, "propulsion"],
        tankModule],
    low: tank === "armor" ? [tankModule, [T.damageControlII, "tank"]] : [[T.damageControlII, "tank"]],
    figures: { dps: 0, ehp: 900, scram: 1, webPermille: 600 },
  });
}

const ROLE_FITS = Object.freeze([
  armorLogi("logi_cruiser_amarr", RACES.amarr, T.augoror),
  armorLogi("logi_cruiser_gallente", RACES.gallente, T.exequror),
  shieldLogi("logi_cruiser_caldari", RACES.caldari, T.osprey),
  shieldLogi("logi_cruiser_minmatar", RACES.minmatar, T.scythe),

  tackle("tackle_frigate_amarr", RACES.amarr, "armor", T.executioner),
  tackle("tackle_frigate_gallente", RACES.gallente, "armor", T.atron),
  tackle("tackle_frigate_caldari", RACES.caldari, "shield", T.condor),
  tackle("tackle_frigate_minmatar", RACES.minmatar, "shield", T.slasher),

  fit({
    fitId: "neut_frigate_amarr", role: "neut", sizeClass: "frigate", race: RACES.amarr, tank: "armor",
    hullTypeId: T.crucifier,
    high: [[T.smallEnergyNeutralizerII, "energyNeutralizer"], [T.smallEnergyNeutralizerII, "energyNeutralizer"],
      [T.smallEnergyNosferatuII, "energyNosferatu"]],
    mid: [[T.microwarpdrive5MNII, "propulsion"]],
    low: [[T.steelPlates200II, "tank"], [T.damageControlII, "tank"]],
    figures: { dps: 0, ehp: 1000, neutPerSec: 10, nosPerSec: 2 },
  }),
  fit({
    fitId: "neut_cruiser_amarr", role: "neut", sizeClass: "cruiser", race: RACES.amarr, tank: "armor",
    hullTypeId: T.arbitrator,
    high: [[T.mediumEnergyNeutralizerII, "energyNeutralizer"], [T.mediumEnergyNeutralizerII, "energyNeutralizer"],
      [T.mediumEnergyNosferatuII, "energyNosferatu"]],
    mid: [[T.afterburner10MNII, "propulsion"]],
    low: [[T.steelPlates800II, "tank"], [T.damageControlII, "tank"]],
    figures: { dps: 0, ehp: 3400, neutPerSec: 30, nosPerSec: 6 },
  }),

  fit({
    fitId: "dps_frigate_minmatar", role: "dps", sizeClass: "frigate", race: RACES.minmatar, tank: "shield",
    hullTypeId: T.rifter,
    high: [[T.gatlingAutoCannon125II, "weapon"], [T.gatlingAutoCannon125II, "weapon"], [T.gatlingAutoCannon125II, "weapon"]],
    mid: [[T.smallShieldExtenderII, "tank"], [T.afterburner1MNII, "propulsion"]],
    low: [[T.damageControlII, "tank"]],
    charges: [{ typeId: T.empS, quantityPerModule: 100 }],
    figures: { dps: 90, ehp: 1100 },
  }),
  fit({
    fitId: "dps_destroyer_gallente", role: "dps", sizeClass: "destroyer", race: RACES.gallente, tank: "armor",
    hullTypeId: T.catalyst,
    high: [[T.lightNeutronBlasterII, "weapon"], [T.lightNeutronBlasterII, "weapon"], [T.lightNeutronBlasterII, "weapon"],
      [T.lightNeutronBlasterII, "weapon"], [T.lightNeutronBlasterII, "weapon"]],
    mid: [[T.afterburner1MNII, "propulsion"]],
    low: [[T.steelPlates200II, "tank"], [T.damageControlII, "tank"]],
    charges: [{ typeId: T.antimatterS, quantityPerModule: 100 }],
    figures: { dps: 200, ehp: 1600 },
  }),
  fit({
    fitId: "dps_cruiser_gallente", role: "dps", sizeClass: "cruiser", race: RACES.gallente, tank: "armor",
    hullTypeId: T.thorax,
    high: [[T.heavyNeutronBlasterII, "weapon"], [T.heavyNeutronBlasterII, "weapon"], [T.heavyNeutronBlasterII, "weapon"],
      [T.heavyNeutronBlasterII, "weapon"]],
    mid: [[T.afterburner10MNII, "propulsion"]],
    low: [[T.steelPlates800II, "tank"], [T.damageControlII, "tank"]],
    charges: [{ typeId: T.antimatterM, quantityPerModule: 100 }],
    figures: { dps: 300, ehp: 3600 },
  }),
  fit({
    fitId: "dps_battlecruiser_amarr", role: "dps", sizeClass: "battlecruiser", race: RACES.amarr, tank: "armor",
    hullTypeId: T.harbinger,
    high: [[T.focusedMediumPulseLaserII, "weapon"], [T.focusedMediumPulseLaserII, "weapon"],
      [T.focusedMediumPulseLaserII, "weapon"], [T.focusedMediumPulseLaserII, "weapon"],
      [T.mediumEnergyNeutralizerII, "energyNeutralizer"]],
    mid: [[T.afterburner10MNII, "propulsion"]],
    low: [[T.steelPlates800II, "tank"], [T.damageControlII, "tank"]],
    charges: [{ typeId: T.multifrequencyM, quantityPerModule: 4 }],
    figures: { dps: 450, ehp: 7000, neutPerSec: 15 },
  }),
  fit({
    fitId: "dps_battleship_gallente", role: "dps", sizeClass: "battleship", race: RACES.gallente, tank: "armor",
    hullTypeId: T.megathron,
    high: [[T.neutronBlasterCannonII, "weapon"], [T.neutronBlasterCannonII, "weapon"], [T.neutronBlasterCannonII, "weapon"],
      [T.neutronBlasterCannonII, "weapon"], [T.neutronBlasterCannonII, "weapon"],
      [T.heavyEnergyNosferatuII, "energyNosferatu"]],
    mid: [[T.afterburner100MNII, "propulsion"]],
    low: [[T.steelPlates1600II, "tank"], [T.damageControlII, "tank"]],
    charges: [{ typeId: T.antimatterL, quantityPerModule: 100 }],
    figures: { dps: 900, ehp: 18000, nosPerSec: 12 },
  }),
]);

module.exports = { ROLE_FITS, ROLES, SIZE_CLASSES, RACES, TANKS, FAMILIES };
