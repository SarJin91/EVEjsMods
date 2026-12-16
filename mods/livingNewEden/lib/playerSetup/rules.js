"use strict";

const STATE = Object.freeze({ ON: "on", OFF: "off", NOT_LOADED: "notLoaded", NEEDS_ACTION: "needsAction",
  UNKNOWN: "unknown" });

const LNE_ID = "livingNewEden";
const CUSTOM_TYPES_ID = "customTypes";
const SMB_ID = "smbForEveryShip";
const BLUEPRINT_RESEARCH_ID = "blueprintResearch";
const OUTLANDS_ID = "outlands";
const PRESET_NONE = "none";
const VISIBLE_MODULES = Object.freeze(["events", "sites", "materialization"]);

const ENABLED_FIX = Object.freeze({
  field: "chat.setup.fix.field",
  settingsFile: "chat.setup.fix.settingsFile",
  envFile: "chat.setup.fix.envFile",
});

const SETTINGS_CHAT_FIX = Object.freeze({ [ENABLED_FIX.envFile]: "chat.setup.fix.envFileChat" });

function mod(id, title, opts = {}) {
  const enabledFieldKey = opts.enabledFieldKey || null;
  return Object.freeze({ id, title, inLauncher: opts.inLauncher !== false, enabledFieldKey,
    enabledFixKey: enabledFieldKey ? ENABLED_FIX.field : ENABLED_FIX[opts.enabledLayer || "settingsFile"] });
}

const ENV_FILE_ONLY = Object.freeze({ enabledLayer: "envFile" });

const MODS = Object.freeze([
  mod(LNE_ID, "Living New Eden"),
  mod(CUSTOM_TYPES_ID, "Custom Types", { enabledFieldKey: "chat.setup.field.customTypesEnabled" }),
  mod(SMB_ID, "SMB Rigs", { enabledFieldKey: "chat.setup.field.smbForEveryShipEnabled" }),
  mod("shipWing", "Ship Wing", { enabledFieldKey: "chat.setup.field.shipWingEnabled" }),
  mod("planetaryDrill", "Planetary Drill (Skyhook outside sov null)",
    { enabledFieldKey: "chat.setup.field.planetaryDrillEnabled" }),
  mod("blueprintDrops", "Blueprint Drops", { inLauncher: false }),
  mod("hotPathPerf", "Hot Path Performance", { enabledFieldKey: "chat.setup.field.hotPathPerfEnabled" }),
  mod("scenePerfFix", "Scene Performance Fix"),
  mod("sharedStorePerfFix", "Shared Store Performance Fix",
    { enabledFieldKey: "chat.setup.field.sharedStorePerfFixEnabled" }),
  mod("marketAllRegions", "Market All Regions", ENV_FILE_ONLY),
  mod("dailyGoalsPersist", "Daily Goals Persist", ENV_FILE_ONLY),
  mod("industryOrphanCleanup", "Industry Orphan Cleanup", ENV_FILE_ONLY),
  mod("skyhookOrphanFix", "Skyhook Orphan Fix", ENV_FILE_ONLY),
  mod("missionStructureRestore", "Mission Structure Restore", ENV_FILE_ONLY),
  mod(BLUEPRINT_RESEARCH_ID, "Blueprint Research"),
  mod(OUTLANDS_ID, "Outlands"),
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function entryOf(snapshot, id) {
  const configs = snapshot && isPlainObject(snapshot.configs) ? snapshot.configs : {};
  return Object.prototype.hasOwnProperty.call(configs, id) ? configs[id] : null;
}

function isReadable(snapshot, id) {
  const entry = entryOf(snapshot, id);
  return Boolean(entry) && entry.ok === true && isPlainObject(entry.values);
}

function valuesOf(snapshot, id) {
  return isReadable(snapshot, id) ? entryOf(snapshot, id).values : {};
}

function isLoaded(snapshot, id) {
  if (id === LNE_ID) return true;
  const dirs = snapshot ? snapshot.loadedDirs : null;
  return Array.isArray(dirs) ? dirs.includes(id) : true;
}

function isReady(snapshot, id) {
  return isLoaded(snapshot, id) && valuesOf(snapshot, id).enabled !== false;
}

function noVisibleLneFeature(snapshot) {
  const lne = snapshot && isPlainObject(snapshot.lne) ? snapshot.lne : {};
  const modules = isPlainObject(lne.modules) ? lne.modules : {};
  return lne.preset === PRESET_NONE && VISIBLE_MODULES.every((name) => modules[name] !== true);
}

function nobodySellsRigBlueprints(snapshot) {
  const values = valuesOf(snapshot, CUSTOM_TYPES_ID);
  return values.shopMarketEnabled === false && values.shopEnabled !== true;
}

function clientDataOf(snapshot) {
  const data = snapshot && isPlainObject(snapshot.customTypesClientData) ? snapshot.customTypesClientData : null;
  return data && data.ok === true ? data : null;
}

function rule(fields) {
  return Object.freeze({ exclusive: false, fieldKey: null, setsState: true, valuesOf: null, ...fields });
}

const OTHER_MODS = MODS.filter((m) => m.id !== LNE_ID);

const UNREADABLE_RULES = OTHER_MODS.map((m) => rule({
  id: `${m.id}.settingsUnreadable`,
  mod: m.id,
  when: (s) => !isReadable(s, m.id),
  state: STATE.UNKNOWN,
  reasonKey: "chat.setup.reason.settingsUnreadable",
  fixKey: "chat.setup.fix.settingsUnreadable",
  exclusive: true,
}));

const ENABLED_OFF_RULES = OTHER_MODS.map((m) => rule({
  id: `${m.id}.enabledOff`,
  mod: m.id,
  when: (s) => valuesOf(s, m.id).enabled === false,
  state: STATE.NEEDS_ACTION,
  reasonKey: "chat.setup.reason.enabledOff",
  fixKey: m.enabledFixKey,
  fieldKey: m.enabledFieldKey,
  exclusive: true,
}));

const RULES = Object.freeze([
  ...UNREADABLE_RULES,
  ...ENABLED_OFF_RULES,
  rule({
    id: "customTypes.clientData",
    mod: CUSTOM_TYPES_ID,
    when: (s) => clientDataOf(s) !== null,
    state: STATE.UNKNOWN,
    reasonKey: "chat.setup.reason.customItemsCode",
    fixKey: "chat.setup.fix.customItemsData",
    setsState: false,
    valuesOf: (s) => ({ packs: clientDataOf(s).packCount, code: clientDataOf(s).code }),
  }),
  rule({
    id: "customTypes.clientDataUnknown",
    mod: CUSTOM_TYPES_ID,
    when: (s) => clientDataOf(s) === null,
    state: STATE.UNKNOWN,
    reasonKey: "chat.setup.reason.clientData",
    fixKey: "chat.setup.fix.customItemsDataNoCode",
    setsState: false,
  }),
  rule({
    id: "livingNewEden.nothingVisible",
    mod: LNE_ID,
    when: noVisibleLneFeature,
    state: STATE.NEEDS_ACTION,
    reasonKey: "chat.setup.reason.nothingVisible",
    fixKey: "chat.setup.fix.preset",
  }),
  rule({
    id: "shipWing.windowOff",
    mod: "shipWing",
    when: (s) => valuesOf(s, "shipWing").clientWindowEnabled === false,
    state: STATE.NEEDS_ACTION,
    reasonKey: "chat.setup.reason.windowOff",
    fixKey: "chat.setup.fix.window",
    fieldKey: "chat.setup.field.shipWingWindow",
  }),
  rule({
    id: "planetaryDrill.customTypes",
    mod: "planetaryDrill",
    when: (s) => !isReady(s, CUSTOM_TYPES_ID),
    state: STATE.NEEDS_ACTION,
    reasonKey: "chat.setup.reason.drillNeedsCustomTypes",
    fixKey: "chat.setup.fix.customTypes",
    fieldKey: "chat.setup.field.customTypesEnabled",
  }),
  rule({
    id: "blueprintDrops.resonators",
    mod: "blueprintDrops",
    when: (s) => valuesOf(s, "blueprintDrops").resonatorsEnabled === true && !isReady(s, CUSTOM_TYPES_ID),
    state: STATE.NEEDS_ACTION,
    reasonKey: "chat.setup.reason.resonatorsNeedCustomTypes",
    fixKey: "chat.setup.fix.customTypes",
    fieldKey: "chat.setup.field.customTypesEnabled",
  }),
  rule({
    id: "smbForEveryShip.customTypes",
    mod: SMB_ID,
    when: (s) => !isReady(s, CUSTOM_TYPES_ID),
    state: STATE.NEEDS_ACTION,
    reasonKey: "chat.setup.reason.smbRigsNeedCustomTypes",
    fixKey: "chat.setup.fix.customTypes",
    fieldKey: "chat.setup.field.customTypesEnabled",
  }),
  rule({
    id: "smbForEveryShip.rigsForSale",
    mod: SMB_ID,
    when: (s) => isReady(s, CUSTOM_TYPES_ID) && nobodySellsRigBlueprints(s),
    state: STATE.NEEDS_ACTION,
    reasonKey: "chat.setup.reason.smbRigsNotSold",
    fixKey: "chat.setup.fix.customTypesMarket",
    fieldKey: "chat.setup.field.customTypesMarket",
  }),
  rule({
    id: "outlands.blueprintResearch",
    mod: OUTLANDS_ID,
    when: (s) => isReady(s, OUTLANDS_ID) && !isReady(s, BLUEPRINT_RESEARCH_ID),
    state: STATE.NEEDS_ACTION,
    reasonKey: "chat.setup.reason.outlandsNeedsBlueprintResearch",
    fixKey: "chat.setup.fix.blueprintResearch",
  }),
  rule({
    id: "smbForEveryShip.clientData",
    mod: SMB_ID,
    when: () => true,
    state: STATE.UNKNOWN,
    reasonKey: "chat.setup.reason.clientData",
    fixKey: "chat.setup.fix.clientData",
    setsState: false,
  }),
  rule({
    id: "shipWing.clientData",
    mod: "shipWing",
    when: () => true,
    state: STATE.UNKNOWN,
    reasonKey: "chat.setup.reason.clientData",
    fixKey: "chat.setup.fix.clientData",
    setsState: false,
  }),
]);

const BASE = Object.freeze({
  on: Object.freeze({ reasonKey: "chat.setup.reason.on", fixKey: null }),
  notLoaded: Object.freeze({ reasonKey: "chat.setup.reason.notLoaded", fixKey: "chat.setup.fix.notLoaded" }),
});

module.exports = { STATE, LNE_ID, VISIBLE_MODULES, MODS, RULES, BASE, SETTINGS_CHAT_FIX, isLoaded };
