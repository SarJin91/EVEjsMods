"use strict";

const crypto = require("crypto");
const path = require("path");
const { fingerprintFunctions } = require("./blueprintOwnerRead");

const MARKER = "__hotPathPerfPackFactsDrop";
const DETAIL_MAX = 200;

const DROPPED_FIELDS = Object.freeze([
  "generatedPackResources",
  "generatedPackMiningMissions",
  "generatedPackPirateExploration",
  "generatedPackCombatAnomalies",
  "generatedPackDroneAnomalies",
  "generatedPackDedRatedSites",
  "generatedPackBoosterProduction",
  "generatedPackGhostSites",
  "generatedPackHomefront",
  "generatedPackSecurityMissions",
  "generatedPackWormholeSites",
]);

const FILE_FINGERPRINTS = Object.freeze({
  "services/dungeon/dungeonAuthority.js": "9c1d876371673f103dd967e2dc4e480323da297e",
  "services/dungeon/dungeonAuthorityPayload.js": "6760e2f97db473d0180678168652bd10435c6507",
});

const FUNCTION_FINGERPRINTS = Object.freeze({
  "contentPacks/contentPackManager.js": Object.freeze({
    applyDungeonContentPacks: "a04e0c1bbd7cc451e85570e9ff642c61da4530b3",
    stripExtractedBundledDungeonContent: "257cd082510f631b0b4b0bb0212a172b98c279af",
    rebuildDungeonDerivedFieldsInPlace: "03dee2334d84ce311707fb5edb522e05558a1483",
  }),
  "services/dungeon/dungeonCuratedHackableContent.js": Object.freeze({
    applyCuratedHackableContent: "62f54b89e5c78262e7221f31747098a3da351d9b",
  }),
  "services/observatoryFlashpoint/flashpointCatalog.js": Object.freeze({
    applyFlashpointContent: "f6b1927a6baa24fed94a3b2bd0aed87ec1eb2098",
  }),
});

function fit(text) {
  const s = String(text);
  return s.length > DETAIL_MAX ? s.slice(0, DETAIL_MAX) : s;
}

function fingerprintText(text) {
  return crypto.createHash("sha1").update(String(text).replace(/\r\n/g, "\n")).digest("hex");
}

function changedSources(readSource, srcRoot) {
  const changed = [];
  const read = (rel) => {
    try {
      return readSource(path.join(srcRoot, rel));
    } catch (_error) {
      return "";
    }
  };
  for (const [rel, expected] of Object.entries(FILE_FINGERPRINTS)) {
    if (fingerprintText(read(rel)) !== expected) changed.push(path.basename(rel));
  }
  for (const [rel, expected] of Object.entries(FUNCTION_FINGERPRINTS)) {
    const got = fingerprintFunctions(read(rel), Object.keys(expected));
    for (const [name, sha] of Object.entries(expected)) if (got.get(name) !== sha) changed.push(name);
  }
  return changed;
}

function withoutDroppedFields(payload) {
  const out = { ...payload };
  for (const field of DROPPED_FIELDS) delete out[field];
  return out;
}

function createPackFactsDrop(options = {}) {
  const log = options.log || (() => {});
  const readSource = options.readSource;
  let disabledReason = null;
  let armed = false;

  function disable(reason, detail) {
    if (disabledReason) return;
    disabledReason = String(reason);
    log(`WARN packFactsDrop disabled: ${disabledReason}${detail ? ` (${fit(detail)})` : ""}`);
  }

  function patchManager(exportsValue, filename) {
    if (disabledReason) return false;
    if (armed) return true;
    const original = exportsValue && exportsValue.applyDungeonContentPacks;
    if (typeof original !== "function") {
      disable("drift", "DRIFT: contentPackManager.applyDungeonContentPacks");
      return false;
    }
    const changed = changedSources(readSource, path.resolve(path.dirname(String(filename)), ".."));
    if (changed.length > 0) {
      disable("drift", `changed: ${changed.join(", ")}`);
      return false;
    }
    const wrapper = function applyDungeonContentPacks() {
      const result = original.apply(this, arguments);
      return result && typeof result === "object" ? withoutDroppedFields(result) : result;
    };
    Object.defineProperty(wrapper, MARKER, { value: original });
    exportsValue.applyDungeonContentPacks = wrapper;
    armed = true;
    return true;
  }

  function cacheKeyPart() {
    return armed ? { droppedFields: DROPPED_FIELDS } : null;
  }

  function stateText() {
    return disabledReason ? `disabled:${disabledReason}` : "on";
  }

  return { patchManager, disable, cacheKeyPart, stateText, status: () => ({ armed, disabledReason }) };
}

module.exports = {
  createPackFactsDrop, changedSources, fingerprintText, withoutDroppedFields,
  DROPPED_FIELDS, FILE_FINGERPRINTS, FUNCTION_FINGERPRINTS, MARKER,
};
