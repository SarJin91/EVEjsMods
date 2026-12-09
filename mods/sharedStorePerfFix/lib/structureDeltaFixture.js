"use strict";

const BASE_ID = 1030000000000;

function record(index, extra = {}) {
  return {
    structureID: BASE_ID + index,
    typeID: index % 2 === 0 ? 32458 : 35832,
    name: `Probe ${index}`,
    itemName: `Probe ${index}`,
    description: "",
    ownerCorpID: 98000001 + index,
    ownerID: 98000001 + index,
    allianceID: index % 3 === 0 ? null : 99000001 + index,
    moonID: null,
    solarSystemID: 30000001 + index,
    constellationID: 20000001,
    regionID: 10000001,
    position: { x: 1234567.5 + index, y: -2345.25, z: 98765432.125 },
    rotation: [0, 0.5, 1],
    radius: 15000,
    structureFamily: "sovereignty",
    structureSize: "large",
    state: 20,
    stateStartedAt: 1764990000000 + index,
    stateEndsAt: 0,
    upkeepState: 1,
    hasQuantumCore: false,
    reinforceWeekday: index % 7,
    reinforceHour: 19,
    profileID: 1,
    serviceStates: {},
    fuelExpiresAt: 0,
    assetSafetyMode: "enabled",
    destroyedAt: 0,
    wars: [],
    abandonmentWarningRecipients: [],
    liquidOzoneQty: 0,
    moonMiningBinding: null,
    jumpBridgeCapacitor: null,
    deliveryFuelReceipts: [],
    devFlags: { sovereigntyMirror: true },
    accessProfile: { docking: "none", tethering: "none" },
    conditionState: { damage: 0, charge: 1, armorDamage: 0, shieldCharge: 1, incapacitated: false },
    shieldCapacity: 5000000,
    armorHP: 5000000,
    hullHP: 5000000,
    tetheringRange: 2500,
    dockable: false,
    published: true,
    ...extra,
  };
}

function campaign(index) {
  return {
    targetID: BASE_ID + index,
    phase: "vulnerable",
    windowStartMs: 1764950400000,
    scoreAtLastUpdateTime: 0.5,
    entosisNodeIDs: [],
    campaignStartTime: "133800000000000000",
  };
}

function records() {
  return [
    record(0, {
      serviceStates: { 35892: 1, 35894: 0 },
      wars: [700001, 700002],
      abandonmentWarningRecipients: ["character:90000001", "corporation:98000001"],
    }),
    record(1, {
      moonID: 40000001,
      moonMiningBinding: {
        structureID: BASE_ID + 1,
        solarSystemID: 30000002,
        schemaVersion: 1,
        authority: "structure",
        moonID: 40000001,
        beaconID: 41000001,
        datasetVersion: "v3",
        mode: "auto",
        harvestNote: { cycles: [1, 2, 3] },
      },
    }),
    record(2, {
      jumpBridgeCapacitor: {
        chargeGJ: 12.5,
        atMs: 1764990000000,
        etag: 3,
        receipts: [{ operationID: "op-1", costGJ: 1.25, state: "settled" }, { operationID: "op-2", costGJ: 2, state: "pending" }],
      },
    }),
    record(3, {
      deliveryFuelReceipts: [{ idempotencyKey: "fuel-1", quantity: 40, completedAtMs: 1764990000123 }],
    }),
    record(4, {
      devFlags: {
        sovereigntyMirror: true,
        sovereigntyKind: "ihub",
        entosisCapture: null,
        campaignSourceInfo: [[1, 2], [3, 4]],
        sovereigntyOwnedHubCapture: campaign(4),
        flexFuelState: {
          serviceModuleTypeID: 35894,
          hourlyAmount: 12,
          fuelGroupID: 1136,
          nextCycleAt: 1764993600000,
          cynoJamActivatesAt: null,
          lastNote: { by: "probe" },
        },
      },
    }),
    record(5, {
      conditionState: {
        damage: 0.25,
        charge: 0.5,
        armorDamage: 0.1,
        shieldCharge: 0.75,
        incapacitated: false,
        heat: { atMs: 1764990000000, high: 0.1, med: 0.2, low: 0.3 },
      },
      accessProfile: { docking: "corporation", tethering: "alliance" },
    }),
    record(6, {
      customState: { stages: ["a", "b"], level: 2 },
      devFlags: { sovereigntyMirror: true, sovereigntyKind: "tcu", timerScale: 0.5, underAttackNotifiedStageStartedAt: 5 },
    }),
    record(7, { name: "Probe minimal", rotation: [], position: { x: 0, y: 0, z: 0 } }),
  ];
}

function changeOne(rows) {
  const next = rows.slice();
  next[4] = record(4, { devFlags: { sovereigntyMirror: true } });
  next[3] = record(3, {
    deliveryFuelReceipts: [{ idempotencyKey: "fuel-1", quantity: 41, completedAtMs: 1764990000123 }],
  });
  return next;
}

function steps() {
  const initial = records();
  const changed = changeOne(initial);
  const appended = [...changed, record(8, { wars: [700003] })];
  const nearEnd = appended.filter((_row, index) => index !== appended.length - 2);
  const middle = nearEnd.filter((_row, index) => index !== 3);
  const swapped = [middle[1], middle[0], ...middle.slice(2)];
  const duplicated = [...swapped, { ...swapped[2], name: "Probe duplicate" }];
  return [
    { name: "initial", json: JSON.stringify(initial) },
    { name: "same", json: JSON.stringify(initial) },
    { name: "change", json: JSON.stringify(changed) },
    { name: "append", json: JSON.stringify(appended) },
    { name: "removeNearEnd", json: JSON.stringify(nearEnd) },
    { name: "removeMiddle", json: JSON.stringify(middle) },
    { name: "null", json: "null" },
    { name: "back", json: JSON.stringify(middle) },
    { name: "swap", json: JSON.stringify(swapped) },
    { name: "duplicateId", json: JSON.stringify(duplicated), fails: true, error: "UNIQUE constraint failed" },
    { name: "badShape", json: JSON.stringify([...middle, 7]), fails: true, error: "Invalid structure_records" },
    { name: "afterBadShape", json: JSON.stringify(initial) },
  ];
}

module.exports = { BASE_ID, record, records, steps };
