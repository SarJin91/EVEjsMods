"use strict";

const { createSdeModel } = require("../../../tools/realFits/sde");

const SDE_BUILD = 3724492;
const RELEASE = "2026-11-19T11:07:08Z";

const RIFTER = 587;
const ARCHON = 23757;
const BLASTER = 564;
const LAUNCHER = 499;
const MWD = 434;
const AB = 439;
const DC_T1 = 2046;
const DC_T2 = 2048;
const DC_OFFICER = 9001;
const ANTIMATTER_S = 222;
const SCOURGE_LIGHT = 210;
const IRON_S = 9100;
const PASTE = 28668;
const PROBE_LAUNCHER = 9201;
const PROBE = 9202;
const DISINTEGRATOR = 9203;
const PLASMA = 9204;
const RETIRED_AMMO = 9205;
const SKILL_INJECTOR = 9206;

function row(typeId, fields) {
  return {
    typeId, groupId: 0, groupName: "", categoryId: 0, published: true, name: `Type ${typeId}`, volume: 1,
    capacity: null, raceId: null, factionId: null, metaGroupId: null, variationParentTypeId: null, attrs: {},
    effects: [], ...fields,
  };
}

function typeRows() {
  return [
    row(RIFTER, { groupId: 25, groupName: "Frigate", categoryId: 6, name: "Rifter", raceId: 2,
      attrs: { 12: 3, 13: 3, 14: 4, 1137: 3 } }),
    row(ARCHON, { groupId: 547, groupName: "Carrier", categoryId: 6, name: "Archon", raceId: 4,
      attrs: { 12: 7, 13: 4, 14: 4, 1137: 3 } }),
    row(BLASTER, { groupId: 74, groupName: "Hybrid Weapon", categoryId: 7, capacity: 0.5,
      attrs: { 604: 85, 128: 1 } }),
    row(LAUNCHER, { groupId: 507, groupName: "Missile Launcher Light", categoryId: 7, capacity: 0.6,
      attrs: { 604: 384 } }),
    row(MWD, { groupId: 46, groupName: "Propulsion Module", categoryId: 7, effects: ["moduleBonusMicrowarpdrive"] }),
    row(AB, { groupId: 46, groupName: "Propulsion Module", categoryId: 7, effects: ["moduleBonusAfterburner"] }),
    row(DC_T1, { groupId: 60, groupName: "Damage Control", categoryId: 7, metaGroupId: 1 }),
    row(DC_T2, { groupId: 60, groupName: "Damage Control", categoryId: 7, metaGroupId: 2,
      variationParentTypeId: DC_T1 }),
    row(DC_OFFICER, { groupId: 60, groupName: "Damage Control", categoryId: 7, metaGroupId: 5,
      variationParentTypeId: DC_T1 }),
    row(ANTIMATTER_S, { groupId: 85, groupName: "Hybrid Charge", categoryId: 8, volume: 0.0025,
      attrs: { 128: 1 } }),
    row(IRON_S, { groupId: 85, groupName: "Hybrid Charge", categoryId: 8, volume: 0.0025, attrs: { 128: 1 } }),
    row(SCOURGE_LIGHT, { groupId: 384, groupName: "Light Missile", categoryId: 8, volume: 0.015 }),
    row(PASTE, { groupId: 916, groupName: "Nanite Repair Paste", categoryId: 4, volume: 0.01 }),
    row(PROBE_LAUNCHER, { groupId: 481, groupName: "Scan Probe Launcher", categoryId: 7, capacity: 0.8,
      attrs: { 604: 479 } }),
    row(PROBE, { groupId: 479, groupName: "Scanner Probe", categoryId: 8, volume: 0.1 }),
    row(DISINTEGRATOR, { groupId: 1986, groupName: "Precursor Weapon", categoryId: 7, capacity: 0.6,
      attrs: { 604: 1987, 605: 1989, 128: 1 } }),
    row(PLASMA, { groupId: 1987, groupName: "Exotic Plasma Charge", categoryId: 8, volume: 0.006,
      attrs: { 128: 1 } }),
    row(SKILL_INJECTOR, { groupId: 1739, groupName: "Skill Injectors", categoryId: 20 }),
    row(RETIRED_AMMO, { groupId: 85, groupName: "Hybrid Charge", categoryId: 8, published: false, volume: 0.0025,
      attrs: { 128: 1 } }),
  ];
}

function sde() {
  return createSdeModel({ build: SDE_BUILD, releaseDate: RELEASE, types: typeRows() });
}

const hullGroups = Object.freeze({ [RIFTER]: { hullGroup: "frigate" }, [ARCHON]: { hullGroup: "capital" } });
const DEFAULT_IDS = Object.freeze([ANTIMATTER_S, SCOURGE_LIGHT]);

function rawRecord(shipTypeID, fitData, killmailId = 1) {
  return { shipTypeID, groupName: "Frigate", status: "ok", fitData,
    source: { killmail_id: killmailId, killmail_time: "2026-01-01T00:00:00Z" } };
}

function records() {
  return {
    good: rawRecord(RIFTER, [[BLASTER, 27, 1], [BLASTER, 28, 1], [ANTIMATTER_S, 27, 1], [DC_T1, 11, 1],
      [IRON_S, 5, 2000], [PASTE, 5, 500], [2488, 87, 5]]),
    unknownType: rawRecord(RIFTER, [[BLASTER, 27, 1], [99999, 11, 1]]),
    slotOverLimit: rawRecord(RIFTER, [[BLASTER, 27, 1], [DC_T1, 14, 1]]),
    capital: rawRecord(ARCHON, [[BLASTER, 27, 1]]),
    defaultCharge: rawRecord(RIFTER, [[LAUNCHER, 27, 1], [DC_T1, 11, 1]]),
    officer: rawRecord(RIFTER, [[DC_OFFICER, 11, 1], [BLASTER, 27, 1], [ANTIMATTER_S, 5, 100]]),
    propulsion: rawRecord(RIFTER, [[BLASTER, 27, 1], [MWD, 19, 1], [AB, 20, 1], [ANTIMATTER_S, 5, 100]]),
  };
}

function weaponRecords() {
  return {
    probeOnly: rawRecord(RIFTER, [[PROBE_LAUNCHER, 27, 1], [PROBE, 5, 8]]),
    blasterAndProbe: rawRecord(RIFTER, [[BLASTER, 27, 1], [PROBE_LAUNCHER, 28, 1], [ANTIMATTER_S, 5, 100]]),
    disintegrator: rawRecord(RIFTER, [[DISINTEGRATOR, 27, 1], [PLASMA, 5, 500]]),
    retiredAmmo: rawRecord(RIFTER, [[BLASTER, 27, 1], [ANTIMATTER_S, 5, 100], [RETIRED_AMMO, 5, 50]]),
  };
}

function rawLibrary(list = Object.values(records())) {
  return { tool: "FitALL", generatedAt: "2026-11-28T15:12:16Z", sdeBuild: SDE_BUILD, sdeReleaseDate: RELEASE,
    records: [...list, { shipTypeID: 670, status: "missing", reason: "fetch failed" }] };
}

module.exports = {
  SDE_BUILD, RELEASE, RIFTER, ARCHON, BLASTER, LAUNCHER, MWD, AB, DC_T1, DC_T2, DC_OFFICER, ANTIMATTER_S,
  SCOURGE_LIGHT, IRON_S, PASTE, PROBE_LAUNCHER, PROBE, DISINTEGRATOR, PLASMA, RETIRED_AMMO, SKILL_INJECTOR, DEFAULT_IDS,
  hullGroups, typeRows, sde, records, weaponRecords, rawRecord, rawLibrary,
};
