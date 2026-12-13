"use strict";

const { flushTableThen } = require("./gameStoreFlush");

const PATHS = Object.freeze({
  state: "services/structure/structureState",
  constants: "services/structure/structureConstants",
  placement: "services/structure/structureDeploymentPlacement",
  worldData: "space/worldData",
  gameStore: "gameStore/index",
});

const SOV_PLACEMENT_PATH = "services/sovereignty/sovHubPlacement";

const REQUIRED_FUNCTIONS = Object.freeze({
  state: Object.freeze(["createStructure", "updateStructureRecord", "destroyStructure", "removeStructure",
    "listStructures", "getStructureByID", "getStructureTypeByID", "registerStructureChangeListener"]),
  constants: Object.freeze([]),
  placement: Object.freeze(["validateDeploymentPlacement"]),
  worldData: Object.freeze(["getCelestialsForSystem"]),
  gameStore: Object.freeze(["flushTableSync"]),
});

const STATE_NAMES = Object.freeze(["ANCHOR_VULNERABLE", "SHIELD_VULNERABLE", "ARMOR_REINFORCE", "ARMOR_VULNERABLE",
  "HULL_REINFORCE", "HULL_VULNERABLE"]);
const OPTIONAL_STATE_NAMES = Object.freeze(["ANCHORING", "ONLINING_VULNERABLE"]);
const UPKEEP_NAMES = Object.freeze(["FULL_POWER"]);

const REASONS = Object.freeze({
  UNAVAILABLE: "STRUCTURES_SEAM_UNAVAILABLE",
  SEAM_ERROR: "SEAM_ERROR",
  TAG_REQUIRED: "TAG_REQUIRED",
  TAG_MISMATCH: "TAG_MISMATCH",
  ALREADY_TAGGED: "ALREADY_TAGGED",
  TYPE_UNKNOWN: "TYPE_UNKNOWN",
  INVALID_INPUT: "INVALID_INPUT",
  NOT_FOUND: "NOT_FOUND",
  DESTROYED: "DESTROYED",
  NOT_EMPTY: "NOT_EMPTY",
  WRITE_FAILED: "WRITE_FAILED",
  FLUSH_FAILED: "FLUSH_FAILED",
});
const SOV_REASONS = Object.freeze({ NO_SUN: "NO_SUN" });
const RIG_REASONS = Object.freeze({ OWNER_MISMATCH: "OWNER_MISMATCH", GRANT_AMBIGUOUS: "GRANT_AMBIGUOUS",
  RECEIPT_MISMATCH: "RECEIPT_MISMATCH" });
const RIG_STRIP = Object.freeze({ UNAVAILABLE: "RIG_STRIP_UNAVAILABLE", INPUT: "RIG_STRIP_INPUT",
  RECEIPT: "RIG_STRIP_RECEIPT", FOREIGN: "RIG_STRIP_FOREIGN", FAILED: "RIG_STRIP_FAILED" });
const PERMANENT_RIG_GRANT = Object.freeze(["IDEMPOTENCY_RECEIPT_MISMATCH"]);

const ITEM_STORE_PATH = "services/inventory/itemStore";
const RIG_FLAG_BASE = 92;
const RIG_SLOT_COUNT = 8;
const MAX_RIG_DATA_VERSION = 64;
const RIG_STRIP_FUNCTIONS = Object.freeze(["listContainerItems", "getIdempotentGrantReceipt", "removeInventoryItem"]);
const RECEIPT_PREFIX_RE = /^[A-Za-z0-9:._-]{1,400}$/;
const SERVICE_STATE_NAMES = Object.freeze(["ONLINE", "OFFLINE"]);
const MAX_SERVICE_ENTRIES = 16;

const DOCKING_POLICIES = Object.freeze(["public", "alliance", "corp", "owner", "none"]);
const TETHERING_NONE = "none";
const PROFILE_ID = 1;
const PUBLIC_DOCKING = "public";
const PROFILES_PATH = "services/structure/structureProfilesState";
const AUTHORITY_PATH = "services/structure/structureServiceAuthority";
const PROFILE_FUNCTIONS = Object.freeze(["listProfilesForCorporation", "createProfileForCorporation",
  "saveProfileSettingsForCorporation", "getProfileContextForStructure"]);
const PUBLIC_PROFILE = Object.freeze({ name: "Living New Eden public",
  description: "Docking, fitting, repair and insurance for every pilot." });
// The vendor falls back to the group 0 row when no access group of the pilot matches, so it admits everyone.
const PUBLIC_GROUP_ID = 0;
const PUBLIC_SETTING_VALUE = 0;
const LOOT_PATH = "services/structure/structureDestructionLootState";
const LOOT_EXPORT = "handleStructureDestroyedLoot";
const LOOT_MARKER = Symbol.for("livingNewEden.structureLootWithoutCore");
const ROTATION = Object.freeze([0, 0, 0]);
const MAX_DETAIL = 120;
const MAX_STATION_ID_LENGTH = 64;
const MOD_DESTROYED_FLAG = "lneModDestroyedAt";
const SOV_TAG_KEY = "lneSovStructureId";
const WORLD_KEY = "lneWorld";
const MAX_SOV_ID_LENGTH = 64;
const FC_TAG_KEY = "lneFreeCorpStructureKey";
const FC_KEY_RE = /^lne:fc:st:[1-9][0-9]{0,9}:[1-9][0-9]{0,5}$/;
const CIVIL_TAG_KEY = "lneCivilId";
const CIVIL_ID_RE = /^cv:[1-9][0-9]{0,9}:[1-9][0-9]{0,9}$/;

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isFn = (o, name) => o !== null && typeof o === "object" && typeof o[name] === "function";
const detailOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL);
const refuse = (reason, detail) => (detail === undefined ? { ok: false, reason } : { ok: false, reason, detail });
const unavailable = (detail) => refuse(REASONS.UNAVAILABLE, detail);
const runDirect = (fn) => fn();

function isTag(tag, allowNullWorld = false) {
  return tag !== null && typeof tag === "object" && typeof tag.stationId === "string" && tag.stationId !== ""
    && tag.stationId.length <= MAX_STATION_ID_LENGTH
    && ((Number.isSafeInteger(tag.world) && tag.world >= 0) || (allowNullWorld && tag.world === null));
}

function isVector(p) {
  return p !== null && typeof p === "object" && [p.x, p.y, p.z].every(Number.isFinite);
}

function tagOfRow(row) {
  const flags = row && row.devFlags;
  if (!flags || typeof flags !== "object" || typeof flags.lneStationId !== "string" || flags.lneStationId === "") {
    return null;
  }
  return Object.freeze({ stationId: flags.lneStationId,
    world: Number.isSafeInteger(flags.lneWorld) ? flags.lneWorld : null });
}

function isSovTag(tag, allowNullWorld = false) {
  return tag !== null && typeof tag === "object" && typeof tag.sovStructureId === "string"
    && tag.sovStructureId !== "" && tag.sovStructureId.length <= MAX_SOV_ID_LENGTH
    && ((Number.isSafeInteger(tag.world) && tag.world >= 0) || (allowNullWorld && tag.world === null));
}

function sovTagOfRow(row) {
  const flags = row && row.devFlags;
  if (!flags || typeof flags !== "object" || typeof flags[SOV_TAG_KEY] !== "string" || flags[SOV_TAG_KEY] === "") {
    return null;
  }
  return Object.freeze({ sovStructureId: flags[SOV_TAG_KEY],
    world: Number.isSafeInteger(flags[WORLD_KEY]) ? flags[WORLD_KEY] : null });
}

function isFcTag(tag, allowNullWorld = false) {
  return tag !== null && typeof tag === "object" && typeof tag.fcKey === "string" && FC_KEY_RE.test(tag.fcKey)
    && ((Number.isSafeInteger(tag.world) && tag.world >= 0) || (allowNullWorld && tag.world === null));
}

function fcTagOfRow(row) {
  const flags = row && row.devFlags;
  if (!flags || typeof flags !== "object" || typeof flags[FC_TAG_KEY] !== "string" || flags[FC_TAG_KEY] === "") {
    return null;
  }
  return Object.freeze({ fcKey: flags[FC_TAG_KEY],
    world: Number.isSafeInteger(flags[WORLD_KEY]) ? flags[WORLD_KEY] : null });
}

function isCivilTag(tag, allowNullWorld = false) {
  return tag !== null && typeof tag === "object" && typeof tag.civilId === "string" && CIVIL_ID_RE.test(tag.civilId)
    && ((Number.isSafeInteger(tag.world) && tag.world >= 0) || (allowNullWorld && tag.world === null));
}

function civilTagOfRow(row) {
  const flags = row && row.devFlags;
  if (!flags || typeof flags !== "object" || typeof flags[CIVIL_TAG_KEY] !== "string"
    || flags[CIVIL_TAG_KEY] === "") {
    return null;
  }
  return Object.freeze({ civilId: flags[CIVIL_TAG_KEY],
    world: Number.isSafeInteger(flags[WORLD_KEY]) ? flags[WORLD_KEY] : null });
}

const STATION_KIND = Object.freeze({
  isTag,
  tagOf: tagOfRow,
  same: (a, b) => a.stationId === b.stationId && a.world === b.world,
  flagsOf: (tag) => ({ lneStationId: tag.stationId, [WORLD_KEY]: tag.world }),
});
const SOV_KIND = Object.freeze({
  isTag: isSovTag,
  tagOf: sovTagOfRow,
  same: (a, b) => a.sovStructureId === b.sovStructureId && a.world === b.world,
  flagsOf: (tag) => ({ [SOV_TAG_KEY]: tag.sovStructureId, [WORLD_KEY]: tag.world }),
});
const FC_KIND = Object.freeze({
  isTag: isFcTag,
  tagOf: fcTagOfRow,
  same: (a, b) => a.fcKey === b.fcKey && a.world === b.world,
  flagsOf: (tag) => ({ [FC_TAG_KEY]: tag.fcKey, [WORLD_KEY]: tag.world }),
});
const CIVIL_KIND = Object.freeze({
  isTag: isCivilTag,
  tagOf: civilTagOfRow,
  same: (a, b) => a.civilId === b.civilId && a.world === b.world,
  flagsOf: (tag) => ({ [CIVIL_TAG_KEY]: tag.civilId, [WORLD_KEY]: tag.world }),
});

function tagMatches(row, tag, kind = STATION_KIND) {
  const own = kind.tagOf(row);
  return own !== null && kind.same(own, tag);
}

const timeOrNull = (v) => {
  const n = typeof v === "number" ? v : Number.NaN;
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
};

function toView(row, kind = STATION_KIND, serviceOnline = null, access = null) {
  let view = baseView(row, kind);
  if (Number.isSafeInteger(serviceOnline)) {
    view = Object.freeze({ ...view, onlineServiceIds: onlineServiceIdsOf(row, serviceOnline) });
  }
  const applied = accessAppliedOf(row, access);
  return applied === null ? view : Object.freeze({ ...view, accessApplied: applied });
}

function publicAccessSettings(authority) {
  const ids = authority && authority.STRUCTURE_SETTING_ID;
  const docking = ids && typeof ids === "object" ? ids.HOUSING_CAN_DOCK : undefined;
  if (!isId(docking)) return null;
  return Object.freeze([Object.freeze({ settingID: docking, value: PUBLIC_SETTING_VALUE, groupID: PUBLIC_GROUP_ID })]);
}

function profileGrantsPublic(profile, settings) {
  if (!profile || typeof profile !== "object" || profile.name !== PUBLIC_PROFILE.name) return false;
  const have = profile.settingsBySettingID && typeof profile.settingsBySettingID === "object"
    ? profile.settingsBySettingID : {};
  const filled = Object.keys(have).filter((key) => Array.isArray(have[key]) && have[key].length > 0);
  return filled.length === settings.length && settings.every((s) => {
    const rows = have[String(s.settingID)];
    return Array.isArray(rows) && rows.length === 1 && rows[0] && Number(rows[0].groupID) === s.groupID
      && rows[0].value === s.value;
  });
}

function accessAppliedOf(row, access) {
  if (!access || typeof access !== "object") return null;
  const docking = row.accessProfile && typeof row.accessProfile === "object" ? row.accessProfile.docking : null;
  const profileId = Number(row.profileID);
  if (docking !== PUBLIC_DOCKING) return profileId === PROFILE_ID;
  if (access.gaveUp instanceof Set && access.gaveUp.has(Number(row.structureID))) return null;
  const settings = publicAccessSettings(access.authority);
  if (settings === null) return null;
  try {
    const context = access.profiles.getProfileContextForStructure(row);
    const profile = context && context.profile;
    const applied = Boolean(profile) && Number(profile.profileID) === profileId && profileGrantsPublic(profile, settings);
    const owner = Number(row.ownerCorpID);
    if (!applied && access.cache.get(owner) === profileId) {
      access.cache.delete(owner);
      if (access.stats) access.stats.stale += 1;
    }
    return applied;
  } catch (err) {
    return null;
  }
}

function noteAccessUnapplied(access, structureId) {
  if (!access || !(access.gaveUp instanceof Set) || access.gaveUp.has(structureId)) return;
  access.gaveUp.add(structureId);
  if (!access.stats) return;
  access.stats.failures += 1;
  if (access.stats.failures === 1 && typeof access.log === "function") {
    access.log(`structures: public access profile not applied to structure ${structureId}, `
      + "owner-only access kept until restart");
  }
}

function isLneStructureRow(row) {
  return Boolean(tagOfRow(row) || sovTagOfRow(row) || fcTagOfRow(row) || civilTagOfRow(row));
}

function wrapLootWithoutCore(original, stats) {
  const wrapper = function lneStructureLootWithoutCore(structure, options, ...rest) {
    if (!isLneStructureRow(structure)) return original.call(this, structure, options, ...rest);
    stats.suppressed += 1;
    const opts = options && typeof options === "object" ? options : {};
    return original.call(this, { ...structure, hasQuantumCore: false }, { ...opts, includeQuantumCore: false },
      ...rest);
  };
  Object.defineProperty(wrapper, LOOT_MARKER, { value: stats });
  return wrapper;
}

function installLootWithoutCore(lootModule, stats) {
  if (!lootModule || typeof lootModule !== "object") return unavailable(LOOT_PATH);
  const current = lootModule[LOOT_EXPORT];
  if (typeof current !== "function") return unavailable(LOOT_EXPORT);
  if (current[LOOT_MARKER] && typeof current[LOOT_MARKER] === "object") return { ok: true, stats: current[LOOT_MARKER] };
  lootModule[LOOT_EXPORT] = wrapLootWithoutCore(current, stats);
  return { ok: true, stats };
}

function ensurePublicProfileFrom(access, ownerCorpId) {
  if (access.cache.has(ownerCorpId)) return { ok: true, profileId: access.cache.get(ownerCorpId) };
  const settings = publicAccessSettings(access.authority);
  if (settings === null) return unavailable("STRUCTURE_SETTING_ID.HOUSING_CAN_DOCK");
  const p = access.profiles;
  const listed = p.listProfilesForCorporation(ownerCorpId);
  let profile = (Array.isArray(listed) ? listed : []).find((x) => x && x.name === PUBLIC_PROFILE.name) || null;
  if (profile === null) {
    profile = p.createProfileForCorporation(ownerCorpId, PUBLIC_PROFILE.name, PUBLIC_PROFILE.description);
  }
  if (!profile || !isId(Number(profile.profileID))) return refuse(REASONS.WRITE_FAILED, "profile");
  if (!profileGrantsPublic(profile, settings)) {
    const saved = p.saveProfileSettingsForCorporation(ownerCorpId, profile.profileID, settings.map((s) => ({ ...s })));
    if (!profileGrantsPublic(saved, settings)) return refuse(REASONS.WRITE_FAILED, "profileSettings");
  }
  const profileId = Number(profile.profileID);
  access.cache.set(ownerCorpId, profileId);
  return { ok: true, profileId };
}

function profileIdFor(access, docking, ownerCorpId) {
  if (!access || typeof access !== "object") return null;
  if (docking !== PUBLIC_DOCKING) return PROFILE_ID;
  try {
    const ensured = ensurePublicProfileFrom(access, ownerCorpId);
    return ensured.ok ? ensured.profileId : PROFILE_ID;
  } catch (err) {
    return PROFILE_ID;
  }
}

function baseView(row, kind) {
  const position = row.position && typeof row.position === "object" ? row.position : {};
  const access = row.accessProfile && typeof row.accessProfile === "object" ? row.accessProfile : {};
  return Object.freeze({
    structureId: Number(row.structureID),
    tag: kind.tagOf(row),
    typeId: Number(row.typeID),
    systemId: Number(row.solarSystemID),
    ownerCorpId: Number(row.ownerCorpID),
    allianceId: isId(row.allianceID) ? row.allianceID : null,
    state: Number(row.state),
    stateEndsAt: timeOrNull(row.stateEndsAt),
    upkeepState: Number(row.upkeepState),
    hasQuantumCore: row.hasQuantumCore === true,
    docking: String(access.docking || ""),
    tethering: String(access.tethering || ""),
    destroyedAt: timeOrNull(row.destroyedAt),
    modDestroyed: timeOrNull(row.devFlags && row.devFlags[MOD_DESTROYED_FLAG]) !== null,
    position: Object.freeze({ x: Number(position.x) || 0, y: Number(position.y) || 0, z: Number(position.z) || 0 }),
    name: String(row.name || ""),
  });
}

function vendorRefusal(result, map = {}) {
  const msg = String((result && result.errorMsg) || "UNKNOWN").slice(0, MAX_DETAIL);
  return Object.prototype.hasOwnProperty.call(map, msg) ? refuse(map[msg], msg) : refuse(REASONS.WRITE_FAILED, msg);
}

function checkStructureSeamsFrom(vendor) {
  try {
    if (!vendor || typeof vendor !== "object") return unavailable("vendor");
    for (const key of Object.keys(PATHS)) {
      const mod = vendor[key];
      if (!mod || typeof mod !== "object") return unavailable(PATHS[key]);
      for (const name of REQUIRED_FUNCTIONS[key]) if (!isFn(mod, name)) return unavailable(`${PATHS[key]}.${name}`);
    }
    if (typeof vendor.state.STRUCTURES_TABLE !== "string" || vendor.state.STRUCTURES_TABLE === "") {
      return unavailable("STRUCTURES_TABLE");
    }
    const states = readStructureStatesFrom(vendor);
    return states.ok ? { ok: true } : states;
  } catch (err) {
    return unavailable(detailOf(err));
  }
}

function readStructureStatesFrom(vendor) {
  try {
    const c = vendor && vendor.constants;
    const table = c && c.STRUCTURE_STATE;
    const upkeepTable = c && c.STRUCTURE_UPKEEP_STATE;
    if (!table || typeof table !== "object") return unavailable("STRUCTURE_STATE");
    if (!upkeepTable || typeof upkeepTable !== "object") return unavailable("STRUCTURE_UPKEEP_STATE");
    const states = {};
    for (const name of STATE_NAMES) {
      if (!Number.isSafeInteger(table[name])) return unavailable(`STRUCTURE_STATE.${name}`);
      states[name] = table[name];
    }
    for (const name of OPTIONAL_STATE_NAMES) if (Number.isSafeInteger(table[name])) states[name] = table[name];
    const upkeep = {};
    for (const name of UPKEEP_NAMES) {
      if (!Number.isSafeInteger(upkeepTable[name])) return unavailable(`STRUCTURE_UPKEEP_STATE.${name}`);
      upkeep[name] = upkeepTable[name];
    }
    return { ok: true, states: Object.freeze(states), upkeep: Object.freeze(upkeep) };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function listRows(state) {
  const rows = state.listStructures({ includeDestroyed: true, refresh: false });
  return Array.isArray(rows) ? rows : [];
}

function listTaggedStructuresFrom(vendor, kind = STATION_KIND, serviceOnline = null) {
  const state = vendor && vendor.state;
  if (!isFn(state, "listStructures")) return unavailable("listStructures");
  try {
    return { ok: true, rows: listRows(state).filter((row) => kind.tagOf(row) !== null)
      .map((row) => toView(row, kind, serviceOnline, vendor.access)) };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function readRow(state, structureId) {
  const row = state.getStructureByID(structureId, { refresh: false });
  return row && typeof row === "object" ? row : null;
}

function getStructureFrom(vendor, structureId, kind = STATION_KIND, serviceOnline = null) {
  const state = vendor && vendor.state;
  if (!isFn(state, "getStructureByID")) return unavailable("getStructureByID");
  if (!isId(structureId)) return refuse(REASONS.INVALID_INPUT, "structureId");
  try {
    const row = readRow(state, structureId);
    return { ok: true, row: row === null ? null : toView(row, kind, serviceOnline, vendor.access) };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function isStructureTypeKnownFrom(vendor, typeId) {
  const state = vendor && vendor.state;
  if (!isFn(state, "getStructureTypeByID")) return unavailable("getStructureTypeByID");
  if (!isId(typeId)) return refuse(REASONS.INVALID_INPUT, "typeId");
  try {
    const type = state.getStructureTypeByID(typeId);
    return { ok: true, known: Boolean(type && typeof type === "object") };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function listPlacementAnchorsFrom(vendor, systemId) {
  const worldData = vendor && vendor.worldData;
  if (!isFn(worldData, "getCelestialsForSystem")) return unavailable("getCelestialsForSystem");
  if (!isId(systemId)) return refuse(REASONS.INVALID_INPUT, "systemId");
  try {
    const rows = worldData.getCelestialsForSystem(systemId);
    const anchors = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row || !isId(row.itemID) || !isId(row.typeID) || !isVector(row.position)) continue;
      const radius = Number.isFinite(row.radius) && row.radius > 0 ? row.radius : 0;
      anchors.push(Object.freeze({ itemId: row.itemID,
        position: Object.freeze({ x: row.position.x, y: row.position.y, z: row.position.z }), radius }));
    }
    anchors.sort((a, b) => a.itemId - b.itemId);
    return { ok: true, anchors };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function validatePlacementFrom(vendor, input) {
  const placement = vendor && vendor.placement;
  if (!isFn(placement, "validateDeploymentPlacement")) return unavailable("validateDeploymentPlacement");
  const { systemId, typeId, position } = input || {};
  if (!isId(systemId) || !isId(typeId) || !isVector(position)) return refuse(REASONS.INVALID_INPUT, "placement");
  try {
    const result = placement.validateDeploymentPlacement({ solarSystemID: systemId, typeID: typeId,
      position: { x: position.x, y: position.y, z: position.z } });
    if (result && result.success === true) return { ok: true, valid: true };
    const msg = String((result && result.errorMsg) || "UNKNOWN").slice(0, MAX_DETAIL);
    if (msg === "DEPLOYMENT_CONFLICT") {
      const data = (result && result.data) || {};
      const blocker = isId(data.blockerItemID) ? data.blockerItemID : data.ballTypeID;
      return { ok: true, valid: false, conflict: `DEPLOYMENT_CONFLICT:${String(blocker)}`.slice(0, MAX_DETAIL) };
    }
    return { ok: true, valid: false, conflict: msg };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function validCreateInput(input) {
  const i = input || {};
  if (!isId(i.typeId)) return "typeId";
  if (!isId(i.systemId)) return "systemId";
  if (!isId(i.ownerCorpId)) return "ownerCorpId";
  if (!isVector(i.position)) return "position";
  if (!Number.isSafeInteger(i.state)) return "state";
  if (i.stateEndsAt !== null && !isTime(i.stateEndsAt)) return "stateEndsAt";
  if (!i.condition || typeof i.condition !== "object") return "condition";
  if (!DOCKING_POLICIES.includes(i.docking)) return "docking";
  if (typeof i.quantumCore !== "boolean") return "quantumCore";
  if (i.name !== null && i.name !== undefined && (typeof i.name !== "string" || i.name === "")) return "name";
  if (!isTime(i.at)) return "at";
  return null;
}

function createTaggedStructureFrom(vendor, input, guard = runDirect) {
  return createWithKind(STATION_KIND, vendor, input, guard);
}

function createWithKind(kind, vendor, input, guard) {
  if (!input || !kind.isTag(input.tag)) return refuse(REASONS.TAG_REQUIRED);
  const state = vendor && vendor.state;
  for (const name of ["createStructure", "getStructureTypeByID", "listStructures"]) {
    if (!isFn(state, name)) return unavailable(name);
  }
  const upkeep = readStructureStatesFrom(vendor);
  if (!upkeep.ok) return upkeep;
  const bad = validCreateInput(input);
  if (bad !== null) return refuse(REASONS.INVALID_INPUT, bad);
  let services = null;
  if (input.serviceStates !== undefined) {
    if (kind !== CIVIL_KIND || !validServiceStates(input.serviceStates)) {
      return refuse(REASONS.INVALID_INPUT, "serviceStates");
    }
    const table = readServiceStatesFrom(vendor);
    if (!table.ok) return table;
    services = vendorServiceStates(input.serviceStates, table.states);
  }
  try {
    if (!state.getStructureTypeByID(input.typeId)) return refuse(REASONS.TYPE_UNKNOWN, String(input.typeId));
    const existing = listRows(state).find((row) => !row.destroyedAt && tagMatches(row, input.tag, kind));
    if (existing) return { ok: false, reason: REASONS.ALREADY_TAGGED, structureId: Number(existing.structureID) };
    const record = {
      typeID: input.typeId,
      ownerCorpID: input.ownerCorpId,
      allianceID: null,
      solarSystemID: input.systemId,
      position: { x: input.position.x, y: input.position.y, z: input.position.z },
      rotation: [...ROTATION],
      state: input.state,
      stateStartedAt: input.at,
      stateEndsAt: input.stateEndsAt,
      upkeepState: upkeep.upkeep.FULL_POWER,
      hasQuantumCore: input.quantumCore,
      profileID: guard(() => profileIdFor(vendor.access, input.docking, input.ownerCorpId)) || PROFILE_ID,
      accessProfile: { docking: input.docking, tethering: TETHERING_NONE },
      conditionState: { ...input.condition },
      devFlags: kind.flagsOf(input.tag),
    };
    if (services !== null) record.serviceStates = services;
    if (typeof input.name === "string") {
      record.name = input.name;
      record.itemName = input.name;
    }
    const result = guard(() => state.createStructure(record));
    if (!result || result.success !== true) return vendorRefusal(result);
    const id = Number(result.data && result.data.structureID);
    return isId(id) ? { ok: true, structureId: id } : refuse(REASONS.WRITE_FAILED, "structureID");
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

const PATCH_KEYS = Object.freeze(["state", "stateEndsAt", "condition", "ownerCorpId", "allianceId", "upkeepState",
  "docking", "quantumCore", "at"]);

function validPatch(patch) {
  if (!patch || typeof patch !== "object") return "patch";
  for (const key of Object.keys(patch)) if (!PATCH_KEYS.includes(key)) return key;
  if (!isTime(patch.at)) return "at";
  const has = (k) => Object.prototype.hasOwnProperty.call(patch, k);
  if (has("state") && !Number.isSafeInteger(patch.state)) return "state";
  if (has("stateEndsAt") && patch.stateEndsAt !== null && !isTime(patch.stateEndsAt)) return "stateEndsAt";
  if (has("condition") && (!patch.condition || typeof patch.condition !== "object")) return "condition";
  if (has("ownerCorpId") && !isId(patch.ownerCorpId)) return "ownerCorpId";
  if (has("allianceId") && patch.allianceId !== null && !isId(patch.allianceId)) return "allianceId";
  if (has("upkeepState") && !Number.isSafeInteger(patch.upkeepState)) return "upkeepState";
  if (has("docking") && !DOCKING_POLICIES.includes(patch.docking)) return "docking";
  if (has("quantumCore") && typeof patch.quantumCore !== "boolean") return "quantumCore";
  return null;
}

function applyPatch(cur, patch) {
  const has = (k) => Object.prototype.hasOwnProperty.call(patch, k);
  const next = { ...cur, devFlags: { ...(cur.devFlags || {}) } };
  if (has("state") && patch.state !== cur.state) {
    next.state = patch.state;
    next.stateStartedAt = patch.at;
  }
  if (has("stateEndsAt")) next.stateEndsAt = patch.stateEndsAt;
  if (has("condition")) next.conditionState = { ...patch.condition };
  if (has("ownerCorpId")) {
    next.ownerCorpID = patch.ownerCorpId;
    next.ownerID = patch.ownerCorpId;
  }
  if (has("allianceId")) next.allianceID = patch.allianceId;
  if (has("upkeepState")) next.upkeepState = patch.upkeepState;
  if (has("docking")) next.accessProfile = { ...(cur.accessProfile || {}), docking: patch.docking };
  if (has("quantumCore")) next.hasQuantumCore = patch.quantumCore;
  return next;
}

function ownRow(state, structureId, tag, kind = STATION_KIND) {
  const row = readRow(state, structureId);
  if (row === null) return refuse(REASONS.NOT_FOUND);
  if (!tagMatches(row, tag, kind)) return refuse(REASONS.TAG_MISMATCH);
  return { ok: true, row };
}

function updateTaggedStructureFrom(vendor, structureId, tag, patch, guard = runDirect) {
  return updateWithKind(STATION_KIND, vendor, structureId, tag, patch, guard);
}

function updateWithKind(kind, vendor, structureId, tag, patch, guard) {
  if (!kind.isTag(tag)) return refuse(REASONS.TAG_REQUIRED);
  const state = vendor && vendor.state;
  for (const name of ["updateStructureRecord", "getStructureByID"]) if (!isFn(state, name)) return unavailable(name);
  if (!isId(structureId)) return refuse(REASONS.INVALID_INPUT, "structureId");
  const hasServices = kind === CIVIL_KIND && patch && typeof patch === "object"
    && Object.prototype.hasOwnProperty.call(patch, "serviceStates");
  let base = patch;
  let services = null;
  if (hasServices) {
    const { serviceStates, ...rest } = patch;
    if (!validServiceStates(serviceStates)) return refuse(REASONS.INVALID_INPUT, "serviceStates");
    const table = readServiceStatesFrom(vendor);
    if (!table.ok) return table;
    services = vendorServiceStates(serviceStates, table.states);
    base = rest;
  }
  const bad = validPatch(base);
  if (bad !== null) return refuse(REASONS.INVALID_INPUT, bad);
  try {
    const own = ownRow(state, structureId, tag, kind);
    if (!own.ok) return own;
    if (own.row.destroyedAt) return refuse(REASONS.DESTROYED);
    const after = applyPatch(own.row, base);
    const profileId = guard(() => profileIdFor(vendor.access, after.accessProfile && after.accessProfile.docking,
      Number(after.ownerCorpID)));
    let mismatch = false;
    const result = guard(() => state.updateStructureRecord(structureId, (cur) => {
      if (!tagMatches(cur, tag, kind) || cur.destroyedAt) {
        mismatch = true;
        return cur;
      }
      const next = applyPatch(cur, base);
      if (services !== null) next.serviceStates = { ...(cur.serviceStates || {}), ...services };
      if (profileId !== null) next.profileID = profileId;
      return next;
    }));
    if (mismatch) return refuse(REASONS.TAG_MISMATCH, "updater");
    if (!result || result.success !== true) return vendorRefusal(result, { STRUCTURE_NOT_FOUND: REASONS.NOT_FOUND });
    if (profileId !== null) {
      const written = state.getStructureByID(structureId, { refresh: false });
      if (written && accessAppliedOf(written, vendor.access) === false) noteAccessUnapplied(vendor.access, structureId);
    }
    return { ok: true };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function destroyTaggedStructureFrom(vendor, structureId, tag, at, guard = runDirect) {
  return destroyWithKind(STATION_KIND, vendor, structureId, tag, at, guard);
}

function destroyWithKind(kind, vendor, structureId, tag, at, guard) {
  if (!kind.isTag(tag, true)) return refuse(REASONS.TAG_REQUIRED);
  const state = vendor && vendor.state;
  for (const name of ["destroyStructure", "getStructureByID"]) if (!isFn(state, name)) return unavailable(name);
  if (!isId(structureId)) return refuse(REASONS.INVALID_INPUT, "structureId");
  if (!isTime(at)) return refuse(REASONS.INVALID_INPUT, "at");
  try {
    const own = ownRow(state, structureId, tag, kind);
    if (!own.ok) return own;
    if (own.row.destroyedAt) return { ok: true, alreadyDestroyed: true };
    if (own.row.hasQuantumCore === true) {
      const stripped = guard(() => state.updateStructureRecord(structureId, (cur) => ({ ...cur,
        hasQuantumCore: false })));
      if (!stripped || stripped.success !== true) {
        return vendorRefusal(stripped, { STRUCTURE_NOT_FOUND: REASONS.NOT_FOUND });
      }
    }
    const result = guard(() => state.destroyStructure(structureId, { nowMs: at }));
    if (!result || result.success !== true) return vendorRefusal(result, { STRUCTURE_NOT_FOUND: REASONS.NOT_FOUND });
    return markModDestroyed(state, structureId, at, guard)
      ? { ok: true, alreadyDestroyed: false }
      : { ok: true, alreadyDestroyed: false, markFailed: true };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function markModDestroyed(state, structureId, at, guard) {
  try {
    if (!isFn(state, "updateStructureRecord")) return false;
    const marked = guard(() => state.updateStructureRecord(structureId, (cur) => ({ ...cur,
      devFlags: { ...(cur.devFlags || {}), [MOD_DESTROYED_FLAG]: at } }), { nowMs: at }));
    return Boolean(marked && marked.success === true);
  } catch (err) {
    return false;
  }
}

function removeTaggedStructureFrom(vendor, structureId, tag, guard = runDirect) {
  return removeWithKind(STATION_KIND, vendor, structureId, tag, guard);
}

function removeWithKind(kind, vendor, structureId, tag, guard) {
  if (!kind.isTag(tag, true)) return refuse(REASONS.TAG_REQUIRED);
  const state = vendor && vendor.state;
  for (const name of ["removeStructure", "getStructureByID"]) if (!isFn(state, name)) return unavailable(name);
  if (!isId(structureId)) return refuse(REASONS.INVALID_INPUT, "structureId");
  try {
    const own = ownRow(state, structureId, tag, kind);
    if (!own.ok) return own;
    const result = guard(() => state.removeStructure(structureId, {}));
    if (!result || result.success !== true) {
      return vendorRefusal(result, { STRUCTURE_NOT_EMPTY: REASONS.NOT_EMPTY, STRUCTURE_NOT_FOUND: REASONS.NOT_FOUND });
    }
    return { ok: true };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function flushStructuresFrom(vendor) {
  const failed = (detail) => ({ ok: false, reason: REASONS.FLUSH_FAILED, ambiguous: true, detail });
  try {
    const store = vendor && vendor.gameStore;
    const table = vendor && vendor.state && vendor.state.STRUCTURES_TABLE;
    if (!isFn(store, "flushTableSync") || typeof table !== "string" || table === "") return failed("seam");
    return flushTableThen(store, table, (result) => (result && result.success === true ? { ok: true }
      : failed(String((result && result.errorMsg) || "UNKNOWN").slice(0, MAX_DETAIL))), (err) => failed(detailOf(err)));
  } catch (err) {
    return failed(detailOf(err));
  }
}

function listSovTaggedStructuresFrom(vendor) {
  return listTaggedStructuresFrom(vendor, SOV_KIND);
}

function getSovStructureFrom(vendor, structureId) {
  return getStructureFrom(vendor, structureId, SOV_KIND);
}

function createSovTaggedStructureFrom(vendor, input, guard = runDirect) {
  return createWithKind(SOV_KIND, vendor, input, guard);
}

function updateSovTaggedStructureFrom(vendor, structureId, tag, patch, guard = runDirect) {
  return updateWithKind(SOV_KIND, vendor, structureId, tag, patch, guard);
}

function destroySovTaggedStructureFrom(vendor, structureId, tag, at, guard = runDirect) {
  return destroyWithKind(SOV_KIND, vendor, structureId, tag, at, guard);
}

function removeSovTaggedStructureFrom(vendor, structureId, tag, guard = runDirect) {
  return removeWithKind(SOV_KIND, vendor, structureId, tag, guard);
}

function listFcTaggedStructuresFrom(vendor) {
  return listTaggedStructuresFrom(vendor, FC_KIND);
}

function getFcStructureFrom(vendor, structureId) {
  return getStructureFrom(vendor, structureId, FC_KIND);
}

function createFcTaggedStructureFrom(vendor, input, guard = runDirect) {
  return createWithKind(FC_KIND, vendor, input, guard);
}

function updateFcTaggedStructureFrom(vendor, structureId, tag, patch, guard = runDirect) {
  return updateWithKind(FC_KIND, vendor, structureId, tag, patch, guard);
}

function destroyFcTaggedStructureFrom(vendor, structureId, tag, at, guard = runDirect) {
  return destroyWithKind(FC_KIND, vendor, structureId, tag, at, guard);
}

function removeFcTaggedStructureFrom(vendor, structureId, tag, guard = runDirect) {
  return removeWithKind(FC_KIND, vendor, structureId, tag, guard);
}

function listCivilTaggedStructuresFrom(vendor) {
  return listTaggedStructuresFrom(vendor, CIVIL_KIND, civilServiceOnline(vendor));
}

function civilServiceOnline(vendor) {
  const table = readServiceStatesFrom(vendor);
  return table.ok ? table.states.ONLINE : null;
}

function getCivilStructureFrom(vendor, structureId) {
  return getStructureFrom(vendor, structureId, CIVIL_KIND, civilServiceOnline(vendor));
}

function createCivilTaggedStructureFrom(vendor, input, guard = runDirect) {
  return createWithKind(CIVIL_KIND, vendor, input, guard);
}

function updateCivilTaggedStructureFrom(vendor, structureId, tag, patch, guard = runDirect) {
  return updateWithKind(CIVIL_KIND, vendor, structureId, tag, patch, guard);
}

function destroyCivilTaggedStructureFrom(vendor, structureId, tag, at, guard = runDirect) {
  return destroyWithKind(CIVIL_KIND, vendor, structureId, tag, at, guard);
}

function removeCivilTaggedStructureFrom(vendor, structureId, tag, options, guard = runDirect) {
  const first = removeWithKind(CIVIL_KIND, vendor, structureId, tag, guard);
  const ownRigs = options && typeof options === "object" ? options.ownRigs : undefined;
  if (first.ok || first.reason !== REASONS.NOT_EMPTY || ownRigs === undefined) return first;
  const notEmpty = (detail) => ({ ok: false, reason: REASONS.NOT_EMPTY, detail: String(detail).slice(0, MAX_DETAIL) });
  if (!ownRigs || typeof ownRigs !== "object" || typeof ownRigs.receiptKeyPrefix !== "string"
    || !RECEIPT_PREFIX_RE.test(ownRigs.receiptKeyPrefix) || !isId(ownRigs.maxDataVersion)
    || ownRigs.maxDataVersion > MAX_RIG_DATA_VERSION) return notEmpty(RIG_STRIP.INPUT);
  let stripped;
  let items;
  try {
    items = itemStoreOf(vendor);
    if (items === null || !RIG_STRIP_FUNCTIONS.every((name) => isFn(items, name))) {
      return notEmpty(RIG_STRIP.UNAVAILABLE);
    }
    const own = ownRow(vendor.state, structureId, tag, CIVIL_KIND);
    const ownerCorpId = own.ok ? Number(own.row.ownerCorpID) : 0;
    if (!isId(ownerCorpId)) return notEmpty(RIG_STRIP.INPUT);
    stripped = stripOwnRigsFrom(items, structureId, ownerCorpId, ownRigs);
  } catch (err) {
    return notEmpty(`${RIG_STRIP.FAILED}:${detailOf(err)}`);
  }
  if (!stripped.ok) return notEmpty(stripped.detail);
  const second = removeWithKind(CIVIL_KIND, vendor, structureId, tag, guard);
  if (!second.ok) return second;
  const out = { ok: true, rigsStripped: stripped.removed };
  if (stripped.keys.length > 0 && !retireReceipts(items, stripped.keys)) out.receiptRetireFailed = true;
  return out;
}

function itemStoreOf(vendor) {
  if (vendor && typeof vendor.loadItemStore === "function") {
    const l = vendor.loadItemStore();
    return l && l.ok === true && l.itemStore && typeof l.itemStore === "object" ? l.itemStore : null;
  }
  const items = vendor && vendor.itemStore;
  return items && typeof items === "object" ? items : null;
}

function retireReceipts(items, keys) {
  if (!isFn(items, "retireIdempotentGrantReceipts")) return false;
  try {
    const r = items.retireIdempotentGrantReceipts([...keys]);
    return Boolean(r && r.success === true);
  } catch (err) {
    return false;
  }
}

function ownRigReceiptsOf(items, ownRigs) {
  const byItem = new Map();
  const keys = [];
  for (let flag = RIG_FLAG_BASE; flag < RIG_FLAG_BASE + RIG_SLOT_COUNT; flag += 1) {
    for (let v = 1; v <= ownRigs.maxDataVersion; v += 1) {
      const key = `${ownRigs.receiptKeyPrefix}:${flag}:v${v}`;
      const r = items.getIdempotentGrantReceipt(key, { requireDurable: false });
      if (!r || r.success !== true) return null;
      if (r.found !== true || !r.data || typeof r.data !== "object") continue;
      keys.push(key);
      const ids = r.data.resultData && Array.isArray(r.data.resultData.itemIDs) ? r.data.resultData.itemIDs : [];
      for (const id of ids.map(Number).filter(isId)) byItem.set(id, r.data);
    }
  }
  return { byItem, keys };
}

function stripOwnRigsFrom(items, structureId, ownerCorpId, ownRigs) {
  const all = items.listContainerItems(null, structureId);
  if (!Array.isArray(all)) return { ok: false, detail: RIG_STRIP.UNAVAILABLE };
  if (all.length === 0) return { ok: true, removed: 0, keys: [] };
  const receipts = ownRigReceiptsOf(items, ownRigs);
  if (receipts === null) return { ok: false, detail: RIG_STRIP.RECEIPT };
  const own = [];
  let foreign = 0;
  for (const item of all) {
    const id = Number(item && item.itemID);
    const rc = receipts.byItem.get(id);
    const mine = rc !== undefined && Number(item.flagID) === Number(rc.flagID)
      && Number(item.typeID) === Number(rc.typeID) && Number(item.ownerID) === Number(rc.ownerID)
      && Number(rc.ownerID) === ownerCorpId && Number(rc.locationID) === structureId;
    if (mine) own.push(id);
    else foreign += 1;
  }
  if (foreign > 0) return { ok: false, detail: RIG_STRIP.FOREIGN, foreign };
  let removed = 0;
  for (const id of own) {
    const r = items.removeInventoryItem(id, { removeContents: true });
    if (r && r.success === true) removed += 1;
    else if (!r || r.errorMsg !== "ITEM_NOT_FOUND") {
      return { ok: false, detail: `${RIG_STRIP.FAILED}:${String((r && r.errorMsg) || "UNKNOWN")}` };
    }
  }
  return { ok: true, removed, keys: receipts.keys };
}

function readServiceStatesFrom(vendor) {
  const table = vendor && vendor.constants && vendor.constants.STRUCTURE_SERVICE_STATE;
  if (!table || typeof table !== "object") return unavailable("STRUCTURE_SERVICE_STATE");
  const out = {};
  for (const name of SERVICE_STATE_NAMES) {
    if (!Number.isSafeInteger(table[name])) return unavailable(`STRUCTURE_SERVICE_STATE.${name}`);
    out[name] = table[name];
  }
  return { ok: true, states: Object.freeze(out) };
}

function validServiceStates(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length > 0 && entries.length <= MAX_SERVICE_ENTRIES
    && entries.every(([id, name]) => isId(Number(id)) && String(Number(id)) === id
      && SERVICE_STATE_NAMES.includes(name));
}

function vendorServiceStates(value, states) {
  const out = {};
  for (const [id, name] of Object.entries(value)) out[id] = states[name];
  return out;
}

function onlineServiceIdsOf(row, online) {
  const services = row && row.serviceStates && typeof row.serviceStates === "object" ? row.serviceStates : {};
  return Object.freeze(Object.keys(services).filter((id) => Number(services[id]) === online).map(Number)
    .filter(isId).sort((a, b) => a - b));
}

function fitInputProblem(i) {
  if (!isId(i.structureId)) return "structureId";
  if (!isId(i.ownerCorpId)) return "ownerCorpId";
  if (!Array.isArray(i.rigTypeIds) || i.rigTypeIds.length === 0 || i.rigTypeIds.length > RIG_SLOT_COUNT
    || !i.rigTypeIds.every(isId)) return "rigTypeIds";
  if (typeof i.receiptKeyPrefix !== "string" || !RECEIPT_PREFIX_RE.test(i.receiptKeyPrefix)) return "receiptKeyPrefix";
  if (!isId(i.dataVersion)) return "dataVersion";
  if (!isTime(i.at)) return "at";
  return null;
}

function fitCivilStructureRigsFrom(vendor, input) {
  const items = vendor && vendor.itemStore;
  if (!isFn(items, "grantItemToOwnerLocationIdempotent")) return unavailable("grantItemToOwnerLocationIdempotent");
  const state = vendor && vendor.state;
  if (!isFn(state, "getStructureByID")) return unavailable("getStructureByID");
  const i = input || {};
  if (!isCivilTag(i.tag)) return refuse(REASONS.TAG_REQUIRED);
  const bad = fitInputProblem(i);
  if (bad !== null) return refuse(REASONS.INVALID_INPUT, bad);
  let fitted = 0;
  let duplicates = 0;
  try {
    const own = ownRow(state, i.structureId, i.tag, CIVIL_KIND);
    if (!own.ok) return own;
    if (own.row.destroyedAt) return refuse(REASONS.DESTROYED);
    if (Number(own.row.ownerCorpID) !== i.ownerCorpId) return refuse(RIG_REASONS.OWNER_MISMATCH);
    for (let slot = 0; slot < i.rigTypeIds.length; slot += 1) {
      const flag = RIG_FLAG_BASE + slot;
      const r = items.grantItemToOwnerLocationIdempotent(i.ownerCorpId, i.structureId, flag, i.rigTypeIds[slot], 1,
        { receiptKey: `${i.receiptKeyPrefix}:${flag}:v${i.dataVersion}`, grantedAtMs: i.at, onlyIfMissing: true });
      if (!r || r.success !== true) {
        const reason = r && PERMANENT_RIG_GRANT.includes(r.errorMsg) ? RIG_REASONS.RECEIPT_MISMATCH
          : r && r.ambiguous === true ? RIG_REASONS.GRANT_AMBIGUOUS : REASONS.WRITE_FAILED;
        return { ok: false, reason,
          detail: String((r && r.errorMsg) || "UNKNOWN").slice(0, MAX_DETAIL), flag, fitted, duplicates };
      }
      if (r.duplicate === true) duplicates += 1;
      else fitted += 1;
    }
    return { ok: true, fitted, duplicates };
  } catch (err) {
    return { ok: false, reason: REASONS.SEAM_ERROR, detail: detailOf(err), fitted, duplicates };
  }
}

function sovPositionFrom(vendor, systemId, offsetM) {
  const placement = vendor && vendor.sovPlacement;
  if (!isFn(placement, "getDefaultHubPosition")) return unavailable("getDefaultHubPosition");
  if (!isId(systemId)) return refuse(REASONS.INVALID_INPUT, "systemId");
  if (!Number.isFinite(offsetM) || offsetM < 0) return refuse(REASONS.INVALID_INPUT, "offsetM");
  try {
    const p = placement.getDefaultHubPosition(systemId);
    if (!isVector(p)) return refuse(SOV_REASONS.NO_SUN, String(systemId));
    return { ok: true, position: Object.freeze({ x: p.x + offsetM, y: p.y, z: p.z }) };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function changedStationIds(payload) {
  if (!payload || typeof payload !== "object") return [];
  const systems = new Set(Array.isArray(payload.systemIDs) ? payload.systemIDs : []);
  if (systems.size === 0) return [];
  const tagged = (rows) => {
    const map = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
      if (row && tagOfRow(row) !== null && isId(row.structureID)) map.set(row.structureID, row);
    }
    return map;
  };
  const prev = tagged(payload.previousRows);
  const next = tagged(payload.nextRows);
  const ids = new Set();
  for (const [id, row] of [...prev, ...next]) {
    if (!systems.has(row.solarSystemID)) continue;
    const a = prev.get(id);
    const b = next.get(id);
    if (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b)) continue;
    if (a !== undefined) ids.add(tagOfRow(a).stationId);
    if (b !== undefined) ids.add(tagOfRow(b).stationId);
  }
  return [...ids].sort();
}

function createStructureSeam(deps) {
  let vendor = null;
  let selfWrite = false;
  const subscribers = new Set();
  let unregisterVendor = null;

  function load() {
    if (vendor !== null) return { ok: true };
    const requireGame = deps && deps.requireGame;
    if (typeof requireGame !== "function") return unavailable("requireGame");
    const loaded = {};
    for (const key of Object.keys(PATHS)) {
      let r;
      try {
        r = requireGame(PATHS[key]);
      } catch (err) {
        return unavailable(`${PATHS[key]}: ${detailOf(err)}`);
      }
      if (!r || r.ok !== true || !r.exports || typeof r.exports !== "object") {
        return unavailable(`${PATHS[key]}: ${String((r && r.reason) || "not loaded")}`.slice(0, MAX_DETAIL));
      }
      loaded[key] = r.exports;
    }
    vendor = Object.freeze(loaded);
    guardLoot();
    return { ok: true };
  }

  function log(line) {
    try {
      if (deps && deps.logger && typeof deps.logger.log === "function") deps.logger.log(line);
    } catch (err) {
    }
  }

  function guard(fn) {
    const outer = selfWrite;
    selfWrite = true;
    try {
      return fn();
    } finally {
      selfWrite = outer;
    }
  }

  function onVendorChange(payload) {
    if (selfWrite || subscribers.size === 0) return;
    try {
      const stationIds = changedStationIds(payload);
      if (stationIds.length === 0) return;
      for (const fn of [...subscribers]) {
        try {
          fn({ stationIds: [...stationIds] });
        } catch (err) {
        }
      }
    } catch (err) {
    }
  }

  const withVendor = (fn) => (...args) => {
    const l = load();
    return l.ok ? fn(...args) : l;
  };

  let sovPlacement = null;
  function sovPosition(systemId, offsetM) {
    const l = load();
    if (!l.ok) return l;
    if (sovPlacement === null) {
      let r;
      try {
        r = deps.requireGame(SOV_PLACEMENT_PATH);
      } catch (err) {
        return unavailable(`${SOV_PLACEMENT_PATH}: ${detailOf(err)}`);
      }
      if (!r || r.ok !== true || !r.exports || typeof r.exports !== "object") {
        return unavailable(`${SOV_PLACEMENT_PATH}: ${String((r && r.reason) || "not loaded")}`.slice(0, MAX_DETAIL));
      }
      sovPlacement = r.exports;
    }
    return sovPositionFrom({ ...vendor, sovPlacement }, systemId, offsetM);
  }

  let access = null;
  function requireLoaded(relPath) {
    try {
      const r = deps.requireGame(relPath);
      return r && r.ok === true && r.exports && typeof r.exports === "object" ? r.exports : null;
    } catch (err) {
      return null;
    }
  }

  function loadAccess() {
    if (access !== null) return access;
    const profiles = requireLoaded(PROFILES_PATH);
    const authority = requireLoaded(AUTHORITY_PATH);
    if (profiles === null || authority === null || !PROFILE_FUNCTIONS.every((name) => isFn(profiles, name))
      || publicAccessSettings(authority) === null) return null;
    access = Object.freeze({ profiles, authority, cache: new Map(), gaveUp: new Set(),
      stats: { failures: 0, stale: 0 }, log });
    return access;
  }

  let lootGuard = null;
  function guardLoot() {
    if (lootGuard !== null) return lootGuard;
    try {
      lootGuard = installLootWithoutCore(requireLoaded(LOOT_PATH), { suppressed: 0 });
    } catch (err) {
      lootGuard = refuse(REASONS.SEAM_ERROR, detailOf(err));
    }
    if (!lootGuard.ok) log(`structures: core loot guard not installed - ${lootGuard.detail}`);
    return lootGuard;
  }

  const withAccess = (fn) => withVendor((...args) => fn({ ...vendor, access: loadAccess() }, ...args));
  const readAccess = (options) => (options && options.access === false ? null : loadAccess());
  const withReadAccess = (fn) => withVendor((id, options) => fn({ ...vendor, access: readAccess(options) }, id));

  let itemStore = null;
  function loadItemStore() {
    if (itemStore === null) {
      let r;
      try {
        r = deps.requireGame(ITEM_STORE_PATH);
      } catch (err) {
        return unavailable(`${ITEM_STORE_PATH}: ${detailOf(err)}`);
      }
      if (!r || r.ok !== true || !r.exports || typeof r.exports !== "object") {
        return unavailable(`${ITEM_STORE_PATH}: ${String((r && r.reason) || "not loaded")}`.slice(0, MAX_DETAIL));
      }
      itemStore = r.exports;
    }
    return { ok: true, itemStore };
  }

  function fitCivilStructureRigs(input) {
    const l = load();
    if (!l.ok) return l;
    const s = loadItemStore();
    if (!s.ok) return s;
    return fitCivilStructureRigsFrom({ ...vendor, itemStore: s.itemStore }, input);
  }

  function subscribeStructureChanges(fn) {
    if (typeof fn !== "function") return refuse(REASONS.INVALID_INPUT, "listener");
    const l = load();
    if (!l.ok) return l;
    if (unregisterVendor === null) {
      if (!isFn(vendor.state, "registerStructureChangeListener")) return unavailable("registerStructureChangeListener");
      try {
        const off = vendor.state.registerStructureChangeListener(onVendorChange);
        unregisterVendor = typeof off === "function" ? off : () => {};
      } catch (err) {
        return refuse(REASONS.SEAM_ERROR, detailOf(err));
      }
    }
    const entry = (evt) => fn(evt);
    subscribers.add(entry);
    let active = true;
    return {
      ok: true,
      unsubscribe() {
        if (!active) return;
        active = false;
        subscribers.delete(entry);
        if (subscribers.size === 0 && unregisterVendor !== null) {
          const off = unregisterVendor;
          unregisterVendor = null;
          try {
            off();
          } catch (err) {
          }
        }
      },
    };
  }

  return Object.freeze({
    checkStructureSeams: withVendor(() => checkStructureSeamsFrom(vendor)),
    readStructureStates: withVendor(() => readStructureStatesFrom(vendor)),
    listTaggedStructures: withAccess((v) => listTaggedStructuresFrom(v)),
    getStructure: withReadAccess((v, id) => getStructureFrom(v, id)),
    isStructureTypeKnown: withVendor((typeId) => isStructureTypeKnownFrom(vendor, typeId)),
    listPlacementAnchors: withVendor((systemId) => listPlacementAnchorsFrom(vendor, systemId)),
    validatePlacement: withVendor((input) => validatePlacementFrom(vendor, input)),
    createTaggedStructure: withAccess((v, input) => createTaggedStructureFrom(v, input, guard)),
    updateTaggedStructure: withAccess((v, id, tag, patch) => updateTaggedStructureFrom(v, id, tag, patch, guard)),
    destroyTaggedStructure: withVendor((id, tag, at) => destroyTaggedStructureFrom(vendor, id, tag, at, guard)),
    removeTaggedStructure: withVendor((id, tag) => removeTaggedStructureFrom(vendor, id, tag, guard)),
    flushStructures() {
      const l = load();
      return l.ok ? flushStructuresFrom(vendor)
        : { ok: false, reason: REASONS.FLUSH_FAILED, ambiguous: true, detail: l.detail };
    },
    subscribeStructureChanges,
    listSovTaggedStructures: withVendor(() => listSovTaggedStructuresFrom(vendor)),
    getSovStructure: withVendor((id) => getSovStructureFrom(vendor, id)),
    createSovTaggedStructure: withVendor((input) => createSovTaggedStructureFrom(vendor, input, guard)),
    updateSovTaggedStructure: withVendor((id, tag, patch) => updateSovTaggedStructureFrom(vendor, id, tag, patch,
      guard)),
    destroySovTaggedStructure: withVendor((id, tag, at) => destroySovTaggedStructureFrom(vendor, id, tag, at, guard)),
    removeSovTaggedStructure: withVendor((id, tag) => removeSovTaggedStructureFrom(vendor, id, tag, guard)),
    sovPosition,
    listFcTaggedStructures: withVendor(() => listFcTaggedStructuresFrom(vendor)),
    getFcStructure: withVendor((id) => getFcStructureFrom(vendor, id)),
    createFcTaggedStructure: withVendor((input) => createFcTaggedStructureFrom(vendor, input, guard)),
    updateFcTaggedStructure: withVendor((id, tag, patch) => updateFcTaggedStructureFrom(vendor, id, tag, patch,
      guard)),
    destroyFcTaggedStructure: withVendor((id, tag, at) => destroyFcTaggedStructureFrom(vendor, id, tag, at, guard)),
    removeFcTaggedStructure: withVendor((id, tag) => removeFcTaggedStructureFrom(vendor, id, tag, guard)),
    listCivilTaggedStructures: withAccess((v) => listCivilTaggedStructuresFrom(v)),
    getCivilStructure: withReadAccess((v, id) => getCivilStructureFrom(v, id)),
    createCivilTaggedStructure: withAccess((v, input) => createCivilTaggedStructureFrom(v, input, guard)),
    updateCivilTaggedStructure: withAccess((v, id, tag, patch) => updateCivilTaggedStructureFrom(v, id, tag, patch,
      guard)),
    destroyCivilTaggedStructure: withVendor((id, tag, at) => destroyCivilTaggedStructureFrom(vendor, id, tag, at,
      guard)),
    removeCivilTaggedStructure: withVendor((id, tag, options) => removeCivilTaggedStructureFrom(
      { ...vendor, loadItemStore }, id, tag, options, guard)),
    fitCivilStructureRigs,
  });
}

const STATION_SEAM_METHODS = Object.freeze(["checkStructureSeams", "readStructureStates", "listTaggedStructures",
  "getStructure", "isStructureTypeKnown", "listPlacementAnchors", "validatePlacement", "createTaggedStructure",
  "updateTaggedStructure", "destroyTaggedStructure", "removeTaggedStructure", "flushStructures",
  "subscribeStructureChanges"]);
const SOV_SEAM_METHODS = Object.freeze(["listSovTaggedStructures", "getSovStructure", "createSovTaggedStructure",
  "updateSovTaggedStructure", "destroySovTaggedStructure", "removeSovTaggedStructure", "sovPosition"]);
const FC_SEAM_METHODS = Object.freeze(["listFcTaggedStructures", "getFcStructure", "createFcTaggedStructure",
  "updateFcTaggedStructure", "destroyFcTaggedStructure", "removeFcTaggedStructure"]);
const CIVIL_SEAM_METHODS = Object.freeze(["listCivilTaggedStructures", "getCivilStructure",
  "createCivilTaggedStructure", "updateCivilTaggedStructure", "destroyCivilTaggedStructure",
  "removeCivilTaggedStructure", "fitCivilStructureRigs"]);
const SEAM_METHODS = Object.freeze([...STATION_SEAM_METHODS, ...SOV_SEAM_METHODS, ...FC_SEAM_METHODS,
  ...CIVIL_SEAM_METHODS]);

module.exports = {
  PATHS,
  REQUIRED_FUNCTIONS,
  REASONS,
  SEAM_METHODS,
  STATION_SEAM_METHODS,
  SOV_SEAM_METHODS,
  FC_SEAM_METHODS,
  FC_TAG_KEY,
  CIVIL_SEAM_METHODS,
  CIVIL_TAG_KEY,
  SOV_REASONS,
  SOV_TAG_KEY,
  SOV_PLACEMENT_PATH,
  MOD_DESTROYED_FLAG,
  tagOfRow,
  sovTagOfRow,
  isSovTag,
  fcTagOfRow,
  isFcTag,
  civilTagOfRow,
  isCivilTag,
  timeOrNull,
  isTag,
  isVector,
  validCreateInput,
  validPatch,
  changedStationIds,
  checkStructureSeamsFrom,
  readStructureStatesFrom,
  listTaggedStructuresFrom,
  getStructureFrom,
  isStructureTypeKnownFrom,
  listPlacementAnchorsFrom,
  validatePlacementFrom,
  createTaggedStructureFrom,
  updateTaggedStructureFrom,
  destroyTaggedStructureFrom,
  removeTaggedStructureFrom,
  flushStructuresFrom,
  listSovTaggedStructuresFrom,
  getSovStructureFrom,
  createSovTaggedStructureFrom,
  updateSovTaggedStructureFrom,
  destroySovTaggedStructureFrom,
  removeSovTaggedStructureFrom,
  sovPositionFrom,
  listFcTaggedStructuresFrom,
  getFcStructureFrom,
  createFcTaggedStructureFrom,
  updateFcTaggedStructureFrom,
  destroyFcTaggedStructureFrom,
  removeFcTaggedStructureFrom,
  listCivilTaggedStructuresFrom,
  getCivilStructureFrom,
  createCivilTaggedStructureFrom,
  updateCivilTaggedStructureFrom,
  destroyCivilTaggedStructureFrom,
  removeCivilTaggedStructureFrom,
  fitCivilStructureRigsFrom,
  stripOwnRigsFrom,
  readServiceStatesFrom,
  RIG_REASONS,
  RIG_STRIP,
  RIG_FLAG_BASE,
  MAX_RIG_DATA_VERSION,
  ITEM_STORE_PATH,
  PROFILES_PATH,
  AUTHORITY_PATH,
  LOOT_PATH,
  LOOT_EXPORT,
  PUBLIC_PROFILE,
  installLootWithoutCore,
  publicAccessSettings,
  accessAppliedOf,
  ensurePublicProfileFrom,
  createStructureSeam,
};
