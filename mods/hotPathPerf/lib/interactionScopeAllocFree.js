"use strict";

const crypto = require("crypto");
const path = require("path");
const { fingerprintFunctions } = require("./blueprintOwnerRead");

const TARGET = "/space/destiny/identity/interactionScope.js";
const ENTITY_ID_FILE = "entityID.js";
const REPLACED = Object.freeze(["resolveEntityInteractionScope", "canEntitiesInteractLocally", "canEntityDiscoverTarget"]);
const VENDOR_EXPORTS = Object.freeze([...REPLACED, "resolveEntityActorCharacterID"]);
const ENTITY_ID_EXPORTS = Object.freeze(["entityIDsEqual", "normalizeNonNegativeInt64", "normalizePersistentEntityID"]);
const CONSTANTS_BOUNDS = Object.freeze({
  scope: Object.freeze(["const AIR_SCOPE_ID_FIELDS = ", "function getScopeMetadataContainers("]),
  entityID: Object.freeze(["const MIN_SIGNED_ENTITY_ID = ", "function unwrapEntityID("]),
});
const MARKER = "__hotPathPerfInteractionScope";

const FINGERPRINTS = Object.freeze({
  scope: Object.freeze({
    constants: "e92d0e8550506c641e38da004f706cea8674a92a",
    getScopeMetadataContainers: "eb2a897c5925318f8e09d362c7b1f069cee7776d",
    containerHasIdentityValue: "46e85c6941acfb9e8d9210b2d41538bbab76771a",
    hasIdentityValue: "1826e5e558fac5d43fcdf822451a1ac78347bef4",
    resolveExactIdentityAliases: "3662db985bc660345a62ba0d0e98e58eb89d509e",
    mergeExactIdentity: "b9497959168ef407f3764639d42dad77ff12508f",
    mergeAbyssalSceneKey: "8f6fb906ad37a353333e2dc4901ff83be4cc8c5f",
    resolveAbyssalInteractionIdentity: "2e766fd6c3d1ffb8e9792b86db9bf8e4300354e7",
    hasDungeonContentMarker: "5eac497fe176bb629d3ebbd8bc739f5d0db73196",
    hasAirContentMarker: "85f416942dad1a527a5b82b977542d3e5c0af6d2",
    hasScopeTextValue: "1a9a61aa8022f83c0eceb076beca92387ec2cd55",
    hasScopeArrayValue: "da265a274906f74f89962d2adc5e42adfdba751c",
    resolveEntityInteractionScope: "5e73eef127d85cc63738b9fe8a2425fed9ac91ad",
    entityMatchesOwnerScope: "c1bfbb2a915b09b2366936c55d8de384e21130a3",
    canEntitiesInteractLocally: "0cd5e0d29a99a8907b6cee1ecaa2e8b9ae1a7e59",
    canEntityDiscoverTarget: "f00c9b0e0fab21df7602baa635cf565e04c46ed4",
  }),
  entityID: Object.freeze({
    constants: "698441dd5748df288ddff1eb1c5c2da457944720",
    unwrapEntityID: "867d443463b9188654d2d0af1b4a7e9db2c85db7",
    parseEntityIDBigInt: "4dd6f6871da4b79e45074a55131087aa11994646",
    normalizePersistentEntityID: "8945ad50ac3a0ec5001a4386e2f4410ed6d4fe7a",
    normalizeNonNegativeInt64: "1867555fc6afb8866e64c935fa55ce464a9e6621",
  }),
});

const ABYSSAL_SCENE_KEY = /^abyssal-run:([1-9]\d*)$/;

const DUNGEON_BOOLEAN_MARKERS = Object.freeze([
  "dungeonMaterializedContainer",
  "dungeonMaterializedSiteContent",
  "dungeonSiteContentBonus",
  "dungeonSiteContentFailureExplodes",
  "dungeonSiteContentPersistsAfterResponse",
]);

const DUNGEON_TEXT_MARKERS = Object.freeze([
  "dungeonEncounterKey",
  "dungeonSpawnEntryKey",
  "dungeonSiteContentKey",
  "dungeonSiteContentRole",
  "dungeonSiteContentAnalyzer",
  "dungeonSiteContentTrigger",
  "dungeonSiteContentLootProfile",
  "dungeonSiteContentHackingDifficulty",
]);

const AIR_BOOLEAN_MARKERS = Object.freeze([
  "airNpeBoardingShipPresentation",
  "airNpeTutorialDebris",
  "airNpeHostile",
]);

function isTargetFile(filename) {
  return String(filename || "").replace(/\\/g, "/").endsWith(`/server/src${TARGET}`);
}

function sha1(text) {
  return crypto.createHash("sha1").update(text).digest("hex");
}

function constantsPrint(sourceText, group = "scope") {
  const [fromMarker, toMarker] = CONSTANTS_BOUNDS[group];
  const text = String(sourceText || "").replace(/\r\n/g, "\n");
  const from = text.indexOf(fromMarker);
  const to = from < 0 ? -1 : text.indexOf(toMarker, from);
  return to < 0 ? null : sha1(text.slice(from, to));
}

function changedFunctions(group, sourceText) {
  const expected = FINGERPRINTS[group];
  const names = Object.keys(expected).filter((name) => name !== "constants");
  const got = fingerprintFunctions(sourceText, names);
  const changed = names.filter((name) => got.get(name) !== expected[name]);
  if (Object.prototype.hasOwnProperty.call(expected, "constants") && constantsPrint(sourceText, group) !== expected.constants) {
    changed.unshift("constants");
  }
  return changed;
}

function createScopeFunctions(entityID, vendor) {
  const entityIDsEqual = entityID.entityIDsEqual;
  const normalizeNonNegativeInt64 = entityID.normalizeNonNegativeInt64;
  const normalizePersistentEntityID = entityID.normalizePersistentEntityID;
  const resolveEntityActorCharacterID = vendor.resolveEntityActorCharacterID;

  function persistentID(value) {
    if (typeof value === "number" && Number.isSafeInteger(value)) return value > 0 ? value : null;
    return normalizePersistentEntityID(value);
  }

  function nonNegativeID(value) {
    if (typeof value === "number" && Number.isSafeInteger(value)) return value >= 0 ? (value === 0 ? 0 : value) : null;
    return normalizeNonNegativeInt64(value);
  }

  function spaceStateOf(entity) {
    const s = entity.spaceState;
    return s && typeof s === "object" && !Array.isArray(s) && s !== entity ? s : null;
  }

  function hasValue(container, fieldName) {
    return Object.hasOwn(container, fieldName) && container[fieldName] !== null && container[fieldName] !== undefined;
  }

  let aPresent = false;
  let aValid = true;
  let aValue = null;

  function aliases(c0, c1, count, f0, f1, f2, allowZero) {
    let present = false;
    let value = null;
    for (let k = 0; k < 2; k += 1) {
      const container = k === 0 ? c0 : c1;
      if (container === null) continue;
      for (let i = 0; i < count; i += 1) {
        const fieldName = i === 0 ? f0 : (i === 1 ? f1 : f2);
        if (!hasValue(container, fieldName)) continue;
        present = true;
        const candidate = allowZero ? nonNegativeID(container[fieldName]) : persistentID(container[fieldName]);
        if (candidate === null || (value !== null && !entityIDsEqual(value, candidate))) {
          aPresent = present;
          aValid = false;
          aValue = null;
          return;
        }
        value = candidate;
      }
    }
    aPresent = present;
    aValid = true;
    aValue = value;
  }

  let abPresent = false;
  let abValid = true;
  let abValue = null;

  function mergeAbyssal(rawValue) {
    const candidate = persistentID(rawValue);
    if (candidate === null || (abValue !== null && !entityIDsEqual(abValue, candidate))) {
      abValid = false;
      abValue = null;
    } else {
      abValue = candidate;
    }
  }

  function inspectScene(container) {
    if (!container || typeof container !== "object" || Array.isArray(container)) return;
    const sceneKind = String(container.sceneKind || "").trim();
    const instanceScope = String(container.instanceScope || "").trim();
    const isAbyssalScene = sceneKind === "abyssal" || instanceScope === "abyssal";
    const sceneKey = String(container.sceneKey || "").trim();
    let sceneKeyPresent = false;
    if (sceneKey.startsWith("abyssal-run:")) {
      sceneKeyPresent = true;
      const match = ABYSSAL_SCENE_KEY.exec(sceneKey);
      abPresent = true;
      if (match) {
        mergeAbyssal(match[1]);
      } else {
        abValid = false;
        abValue = null;
      }
    }
    if (!isAbyssalScene) return;
    abPresent = true;
    if (sceneKey && !sceneKeyPresent) abValid = false;
    let sceneIdentityPresent = false;
    if (hasValue(container, "instanceID")) {
      sceneIdentityPresent = true;
      mergeAbyssal(container.instanceID);
    }
    if (hasValue(container, "runID")) {
      sceneIdentityPresent = true;
      mergeAbyssal(container.runID);
    }
    if (!sceneIdentityPresent && !sceneKeyPresent && abValue === null) abValid = false;
  }

  function inspectSceneContainers(container) {
    inspectScene(container);
    const descriptor = container.sceneDescriptor;
    if (descriptor && typeof descriptor === "object" && !Array.isArray(descriptor)) inspectScene(descriptor);
  }

  function abyssalIdentity(c0, c1) {
    aliases(c0, c1, 3, "abyssalRunID", "evejsAbyssalInstanceID", "evejsAbyssalPocketInstanceID", false);
    abPresent = aPresent;
    abValid = aValid;
    abValue = aValue;
    inspectSceneContainers(c0);
    if (c1 !== null) inspectSceneContainers(c1);
    abValid = Boolean(abValid && (!abPresent || abValue !== null));
  }

  function anyIdentity(c0, c1, fieldName) {
    return hasValue(c0, fieldName) || (c1 !== null && hasValue(c1, fieldName));
  }

  function anyText(c0, c1, fieldName) {
    if (String(c0[fieldName] || "").trim()) return true;
    return c1 !== null && Boolean(String(c1[fieldName] || "").trim());
  }

  function anyArray(c0, c1, fieldName) {
    return Array.isArray(c0[fieldName]) || (c1 !== null && Array.isArray(c1[fieldName]));
  }

  function dungeonMarkerIn(container) {
    for (let i = 0; i < DUNGEON_BOOLEAN_MARKERS.length; i += 1) {
      if (container[DUNGEON_BOOLEAN_MARKERS[i]] === true) return true;
    }
    for (let i = 0; i < DUNGEON_TEXT_MARKERS.length; i += 1) {
      if (String(container[DUNGEON_TEXT_MARKERS[i]] || "").trim()) return true;
    }
    return Array.isArray(container.dungeonSiteContentExplicitLoot) || Array.isArray(container.dungeonSiteContentLootTags);
  }

  function airMarkerIn(container) {
    for (let i = 0; i < AIR_BOOLEAN_MARKERS.length; i += 1) {
      if (container[AIR_BOOLEAN_MARKERS[i]] === true) return true;
    }
    return Boolean(String(container.airNpeHostileWave || "").trim());
  }

  function emptyScope() {
    return {
      abyssalInstanceID: null,
      abyssalRoomIndex: null,
      airInstanceID: null,
      airOperationID: null,
      airOwnerCharacterID: null,
      dungeonInstanceID: null,
      dungeonSiteID: null,
      hasAbyssalScope: false,
      hasAbyssalRoomScope: false,
      hasAirScope: false,
      hasDungeonScope: false,
      scoped: false,
      valid: false,
    };
  }

  function fillScope(entity, out) {
    if (!entity || typeof entity !== "object" || Array.isArray(entity)) return false;
    const c1 = spaceStateOf(entity);

    aliases(entity, c1, 2, "dungeonCurrentInstanceID", "dungeonSiteInstanceID", null, false);
    const dungeonPresent = aPresent;
    const dungeonValid = aValid;
    const dungeonValue = aValue;
    abyssalIdentity(entity, c1);
    const abyssalPresent = abPresent;
    const abyssalValid = abValid;
    const abyssalValue = abValue;
    aliases(entity, c1, 2, "abyssalRoomIndex", "evejsAbyssalRoomIndex", null, false);
    const roomPresent = aPresent;
    const roomValid = aValid;
    const roomValue = aValue;
    const dungeonAuthorityConflict = Boolean(
      dungeonValue !== null &&
      abyssalValue !== null &&
      !entityIDsEqual(dungeonValue, abyssalValue)
    );
    const effectiveDungeonInstanceID = dungeonValue !== null ? dungeonValue : abyssalValue;
    aliases(entity, c1, 2, "dungeonCurrentSiteID", "dungeonSiteID", null, false);
    const sitePresent = aPresent;
    const siteValid = aValid;
    const siteValue = aValue;
    aliases(entity, c1, 1, "airNpeInstanceID", null, null, false);
    const airInstancePresent = aPresent;
    const airInstanceValid = aValid;
    const airInstanceValue = aValue;
    aliases(entity, c1, 1, "airNpeOwnerCharacterID", null, null, false);
    const airOwnerPresent = aPresent;
    const airOwnerValid = aValid;
    const airOwnerValue = aValue;
    aliases(entity, c1, 1, "airNpeOperationID", null, null, false);
    const airOperationPresent = aPresent;
    const airOperationValid = aValid;
    const airOperationValue = aValue;
    aliases(entity, c1, 1, "dungeonCurrentDungeonID", null, null, false);
    const trackerDungeonPresent = aPresent;
    const trackerDungeonValid = aValid;
    aliases(entity, c1, 1, "dungeonCurrentRoomID", null, null, true);
    const trackerRoomPresent = aPresent;
    const trackerRoomValid = aValid;
    const hasPlayerTrackerContext = Boolean(
      entity.kind === "ship" &&
      (
        trackerDungeonPresent ||
        trackerRoomPresent ||
        anyIdentity(entity, c1, "dungeonCurrentSiteID") ||
        anyText(entity, c1, "dungeonCurrentRoomKey") ||
        anyArray(entity, c1, "dungeonCurrentRoomPosition")
      )
    );
    const dungeonMarker = dungeonMarkerIn(entity) || (c1 !== null && dungeonMarkerIn(c1));
    const airMarker = airMarkerIn(entity) || (c1 !== null && airMarkerIn(c1));
    const hasDungeonScope = Boolean(
      dungeonMarker ||
      dungeonPresent ||
      abyssalPresent ||
      sitePresent ||
      hasPlayerTrackerContext
    );
    const hasAirScope = Boolean(
      airMarker ||
      airInstancePresent ||
      airOwnerPresent ||
      airOperationPresent
    );
    const scoped = hasDungeonScope || hasAirScope;
    const hasDungeonAuthority = effectiveDungeonInstanceID !== null;
    const hasAirAuthority = Boolean(airInstanceValue !== null || airOwnerValue !== null);
    const valid = Boolean(
      entity.entityInteractionScopeInvalid !== true &&
      entity.playerCompanionScopeInvalid !== true &&
      dungeonValid &&
      abyssalValid &&
      roomValid &&
      (!roomPresent || abyssalValue !== null) &&
      !dungeonAuthorityConflict &&
      siteValid &&
      airInstanceValid &&
      airOwnerValid &&
      airOperationValid &&
      trackerDungeonValid &&
      trackerRoomValid &&
      (!hasPlayerTrackerContext || hasDungeonAuthority) &&
      (!dungeonMarker || hasDungeonAuthority) &&
      (!sitePresent || hasDungeonAuthority) &&
      (!airMarker || hasAirAuthority) &&
      (!airOperationPresent || hasAirAuthority) &&
      (!scoped || hasDungeonAuthority || hasAirAuthority)
    );

    out.abyssalInstanceID = abyssalValue;
    out.abyssalRoomIndex = roomValue;
    out.airInstanceID = airInstanceValue;
    out.airOperationID = airOperationValue;
    out.airOwnerCharacterID = airOwnerValue;
    out.dungeonInstanceID = effectiveDungeonInstanceID;
    out.dungeonSiteID = siteValue;
    out.hasAbyssalScope = abyssalPresent;
    out.hasAbyssalRoomScope = roomPresent;
    out.hasAirScope = hasAirScope;
    out.hasDungeonScope = hasDungeonScope;
    out.scoped = scoped;
    out.valid = valid;
    return true;
  }

  const scratch = emptyScope();

  function resolveEntityInteractionScope(entity) {
    if (!fillScope(entity, scratch)) return { scoped: false, valid: false };
    return {
      abyssalInstanceID: scratch.abyssalInstanceID,
      abyssalRoomIndex: scratch.abyssalRoomIndex,
      airInstanceID: scratch.airInstanceID,
      airOperationID: scratch.airOperationID,
      airOwnerCharacterID: scratch.airOwnerCharacterID,
      dungeonInstanceID: scratch.dungeonInstanceID,
      dungeonSiteID: scratch.dungeonSiteID,
      hasAbyssalScope: scratch.hasAbyssalScope,
      hasAbyssalRoomScope: scratch.hasAbyssalRoomScope,
      hasAirScope: scratch.hasAirScope,
      hasDungeonScope: scratch.hasDungeonScope,
      scoped: scratch.scoped,
      valid: scratch.valid,
    };
  }

  function entityMatchesOwnerScope(entity, airOwnerCharacterID, ownerCharacterID) {
    if (ownerCharacterID === null) return true;
    if (airOwnerCharacterID !== null && entityIDsEqual(airOwnerCharacterID, ownerCharacterID)) return true;
    const actorCharacterID = resolveEntityActorCharacterID(entity, entity && entity.session);
    return Boolean(actorCharacterID !== null && entityIDsEqual(actorCharacterID, ownerCharacterID));
  }

  // The scratch scopes are copied to locals before the owner checks, which call back into vendor code.
  const sourceScope = emptyScope();
  const targetScope = emptyScope();

  function canEntitiesInteractLocally(sourceEntity, targetEntity) {
    if (!sourceEntity || !targetEntity) return false;
    const sourceOk = fillScope(sourceEntity, sourceScope);
    const targetOk = fillScope(targetEntity, targetScope);
    if (!sourceOk || !targetOk || !sourceScope.valid || !targetScope.valid) return false;

    if (sourceScope.hasAbyssalScope || targetScope.hasAbyssalScope) {
      if (
        sourceScope.abyssalInstanceID === null ||
        targetScope.abyssalInstanceID === null ||
        !entityIDsEqual(sourceScope.abyssalInstanceID, targetScope.abyssalInstanceID) ||
        !sourceScope.hasAbyssalRoomScope ||
        !targetScope.hasAbyssalRoomScope ||
        sourceScope.abyssalRoomIndex === null ||
        targetScope.abyssalRoomIndex === null ||
        !entityIDsEqual(sourceScope.abyssalRoomIndex, targetScope.abyssalRoomIndex)
      ) {
        return false;
      }
    }

    if (!sourceScope.hasAirScope && !targetScope.hasAirScope) return true;

    const sourceInstance = sourceScope.airInstanceID;
    const targetInstance = targetScope.airInstanceID;
    const sourceOwner = sourceScope.airOwnerCharacterID;
    const targetOwner = targetScope.airOwnerCharacterID;
    const sourceOperation = sourceScope.airOperationID;
    const targetOperation = targetScope.airOperationID;
    if (sourceInstance !== null && targetInstance !== null && !entityIDsEqual(sourceInstance, targetInstance)) return false;
    if (sourceInstance !== null && targetInstance === null &&
      !entityMatchesOwnerScope(targetEntity, targetOwner, sourceOwner)) return false;
    if (sourceInstance === null && targetInstance !== null &&
      !entityMatchesOwnerScope(sourceEntity, sourceOwner, targetOwner)) return false;
    if (sourceOperation !== null && targetOperation !== null && !entityIDsEqual(sourceOperation, targetOperation)) return false;
    if (
      !entityMatchesOwnerScope(targetEntity, targetOwner, sourceOwner) ||
      !entityMatchesOwnerScope(sourceEntity, sourceOwner, targetOwner)
    ) {
      return false;
    }
    return true;
  }

  const observerScope = emptyScope();
  const discoverTargetScope = emptyScope();

  function canEntityDiscoverTarget(observerEntity, targetEntity) {
    if (!observerEntity || !targetEntity) return false;
    const observerOk = fillScope(observerEntity, observerScope);
    const targetOk = fillScope(targetEntity, discoverTargetScope);
    if (!observerOk || !targetOk || !observerScope.valid || !discoverTargetScope.valid) return false;
    if (observerScope.hasAbyssalScope || discoverTargetScope.hasAbyssalScope) {
      return canEntitiesInteractLocally(observerEntity, targetEntity);
    }
    if (!discoverTargetScope.scoped) return true;
    return canEntitiesInteractLocally(observerEntity, targetEntity);
  }

  return { resolveEntityInteractionScope, canEntitiesInteractLocally, canEntityDiscoverTarget };
}

function markWrapped(fn, original) {
  Object.defineProperty(fn, MARKER, { value: original });
  return fn;
}

function createInteractionScopeAllocFree(o = {}) {
  const log = o.log || (() => {});
  const readSource = o.readSource || ((file) => require("fs").readFileSync(file, "utf8"));
  const requireModule = o.requireModule || require;
  let disabledReason = null;
  let patched = false;

  function disable(reason, detail) {
    if (disabledReason) return;
    disabledReason = reason;
    log(`WARN interactionScopeAllocFree disabled: ${reason} (${detail})`);
  }

  function patch(exportsObject, filename) {
    if (disabledReason || patched) return false;
    try {
      const missing = VENDOR_EXPORTS.filter((name) => typeof (exportsObject && exportsObject[name]) !== "function");
      if (missing.length > 0) {
        disable("seam", `not a function: ${missing.join(",")}`);
        return false;
      }
      const wrapped = REPLACED.filter((name) => exportsObject[name].name !== name || exportsObject[name][MARKER]);
      if (wrapped.length > 0) {
        disable("order", `already replaced: ${wrapped.join(",")}`);
        return false;
      }
      const entityIDFile = path.join(path.dirname(filename), ENTITY_ID_FILE);
      const changed = [
        ...changedFunctions("scope", readSource(filename)),
        ...changedFunctions("entityID", readSource(entityIDFile)).map((name) => `${ENTITY_ID_FILE}:${name}`),
      ];
      if (changed.length > 0) {
        disable("drift", changed.join(","));
        return false;
      }
      const entityID = requireModule(entityIDFile);
      const missingID = ENTITY_ID_EXPORTS.filter((name) => typeof (entityID && entityID[name]) !== "function");
      if (missingID.length > 0) {
        disable("seam", `not a function: ${ENTITY_ID_FILE}:${missingID.join(",")}`);
        return false;
      }
      const next = createScopeFunctions(entityID, exportsObject);
      for (const name of REPLACED) exportsObject[name] = markWrapped(next[name], exportsObject[name]);
      patched = true;
      log("interactionScopeAllocFree: on");
      return true;
    } catch (error) {
      disable("error", error && error.message || String(error));
      return false;
    }
  }

  function stateText() {
    if (disabledReason) return `disabled:${disabledReason}`;
    return patched ? "on" : "waiting";
  }

  return { disable, patch, stateText, status: () => ({ disabledReason, patched }) };
}

module.exports = {
  TARGET, FINGERPRINTS, REPLACED, MARKER, isTargetFile, changedFunctions, constantsPrint, createScopeFunctions,
  createInteractionScopeAllocFree,
};
