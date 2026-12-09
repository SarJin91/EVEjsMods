"use strict";

const PRESETS = Object.freeze({
  recommended: Object.freeze({
    combatEnabled: true,
    activeModulesEnabled: true,
    activePropEnabled: true,
    logiEnabled: true,
    dronesEnabled: true,
    miningEnabled: true,
    commandMirrorEnabled: true,
    clientCardsEnabled: true,
    clientSpaceMenuEnabled: true,
    clientNeocomEnabled: true,
    wingSetsEnabled: true,
    boardEnabled: true,
    boardOrphanEnabled: true,
    boardBackCargoUnloadEnabled: true,
    miningRealCargoEnabled: true,
    cargoPanelEnabled: true,
    cargoCollectAllEnabled: true,
    combatMissilesEnabled: true,
    combatPrecursorEnabled: true,
    combatVortonEnabled: true,
    combatAreaEnabled: true,
    combatBreacherEnabled: true,
    combatBombsEnabled: true,
    logiCapTransferEnabled: true,
    ewarEnabled: true,
    burstEnabled: true,
    droneRepairEnabled: true,
    droneMiningEnabled: true,
    npcAggroEnabled: true,
    salvageEnabled: true,
    droneSalvageEnabled: true,
  }),
});

module.exports = { PRESETS };
