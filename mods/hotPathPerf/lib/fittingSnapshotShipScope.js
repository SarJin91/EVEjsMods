"use strict";

const crypto = require("crypto");
const path = require("path");

function sha1Lf(text) {
  return crypto.createHash("sha1").update(String(text || "").replace(/\r\n/g, "\n")).digest("hex");
}

const TARGET = "/_secondary/fitting/fittingRuntime.js";
const SNAPSHOT_EXPORTS = Object.freeze(["getShipFittingSnapshot", "refreshShipFittingSnapshot", "peekShipFittingSnapshot"]);
const PART_NAMES = Object.freeze(["call", "ship", "rows", "character", "overrides"]);
const CALL_ONLY_OPTIONS = Object.freeze(["forceRefresh", "reason", "reasons"]);
const COMPARE_DEPTH = 8;

const DEPENDENCIES = Object.freeze({
  itemStore: "services/inventory/itemStore",
  fitting: "services/fitting/liveFittingState",
  characterState: "services/character/characterState",
  overrides: "services/dogma/gmDogmaOverrides",
  dogmaVersion: "services/character/dogmaInvalidationVersion",
  skillVersion: "services/skills/skillState",
  expertVersion: "services/skills/expertSystems/expertSystemState",
});

const DRIFT_DETAIL_FILES = 5;

// Every server/src file holding a function reachable by static calls from the three snapshot exports, plus the booster expiry writer of the counter.
const FINGERPRINTS = Object.freeze({
  "_secondary/fitting/assumedActiveFittingEffects.js": "d4b67c771a485880c100a6b2f4c028a25ae77f5e",
  "_secondary/fitting/fittingRuntime.js": "49f56482d8832a131bb3d51fcb30e995ec6c94a9",
  "_secondary/fitting/fittingSnapshotBuilder.js": "1cfc6184d30691f5b24d7cd294047bab976d38c2",
  "common/clone.js": "e00d4dd6ce5706327d30d8070b86760e845672cc",
  "common/numbers.js": "fd356ee8a4e5e4fb058ad54ad478c7fc9c0c2397",
  "config/dataRoot.js": "6a0b86f6dca406aaa8674fbdb94b7f359efc70f6",
  "gameStore/index.js": "95fa1be598426288a624f48c65d49412bfbb25be",
  "gameStore/persistenceFlushTiming.js": "beb5cb68f49591138614f39ab895bedc25e249b8",
  "gameStore/persistenceRoles.js": "0562fd4dbe21b4f8aabf28d9309e0157a04f05df",
  "gameStore/shared-schema/recordSql.js": "4d402178cc109a6d360399c3f1cbd20a5e69df27",
  "gameStore/shared-schema/subtreeDigests.js": "515bef9a59dcba1d60f8e28ababfe772780549c2",
  "gameStore/shared-schema/walletChargeSql.js": "18a1a655539ca260186087f87ac523d5cb4ca14f",
  "gameStore/sqliteStore.js": "5bc4d4ff82015f1826c876d92e167cabf4a4215a",
  "gameStore/storeRoot.js": "8c6af50423c0cb8fcfe5cd6d7e70048b0f407395",
  "services/_shared/atomicFilePublication.js": "a70ef9e0dad5f084168d5e660a6cb3f126a0756b",
  "services/_shared/clientNameUtils.js": "54da41b3aaada28d4c1d44ec3b98c67b1fef7b7a",
  "services/_shared/floatPrecision.js": "6c9d1144ff06031c5fca487c154ad68ce9ca22a8",
  "services/_shared/identityAllocator.js": "8883c8e06f3bed6aef7a41aaded1833f615ea24f",
  "services/_shared/referenceData.js": "612b07578ad79f485281b8254706861456a5434d",
  "services/_shared/serviceHelpers.js": "ba5f3ee53795e73a871dcee1c8941bd3d1ed441d",
  "services/_shared/sessionIdentity.js": "1e3bc5cfa11b7ee96c51c9c7d8a82f6b6826862e",
  "services/_shared/staticJsonTableReader.js": "61b182bf349badff312e012564ffa5a3702b6eb1",
  "services/_shared/stationStaticData.js": "d5e39c9b204f3d86c5330a94b9fe1aa3eaff9663",
  "services/academyShip/academyShipRules.js": "ab103620c784c2316274e6ceabc67e133bb7ed4c",
  "services/account/accountRoleProfiles.js": "884c2add574a572bc96510bd4e4f3d0e0d19a06b",
  "services/account/billRuntimeState.js": "90cf6069a9872ef673cb588960e2de0cca7185a2",
  "services/character/characterCreationData.js": "66b9bbdc0522f9df45438b785fb3a6b96042fa84",
  "services/character/characterIdentity.js": "963be314c09a0037caa53910a25e5845057a8fee",
  "services/character/characterRecordCache.js": "13b458995609e5b3dc9bc1e1bb9fdc6b5216e810",
  "services/character/characterRecordInputs.js": "08650c82e647c71fb6dc43ce6a26fbb498ab3587",
  "services/character/characterState.js": "c08b41b64476a1c0dbd4c640c7e1f91c01f56e5e",
  "services/character/dogmaInvalidationVersion.js": "d2b74c4a7b1c307e06d023396eef882a762c567d",
  "services/chat/commandSessionEffects.js": "a913aac4432e505b3632735d73b7b566fe684bd3",
  "services/chat/sessionRegistry.js": "5221d1d1a3eb5061d499bab0b23817e1da7d2c17",
  "services/chat/shipTypeRegistry.js": "0128c79126c4111828370171f0e8a8608e2d1e31",
  "services/corporation/aggressionSettingsState.js": "4dcc6a331e43f67780be350c614e91769d0d7118",
  "services/corporation/contactLabelState.js": "0b15b3fc5307287e3e0f41d89cc1bef1432ba339",
  "services/corporation/corpWalletState.js": "a08e9b028eef5a7a851ac4d48617e14659ed1197",
  "services/corporation/corporationAuthority.js": "dbcce7e2da85b38bc5131877acb589df931944a0",
  "services/corporation/corporationNotifications.js": "4a67fbb095178b770b0b0e3a3e5a71a1f6b8ef90",
  "services/corporation/corporationRoleChecks.js": "8e4b0ff87ab79371130a89f41dff1d133865603e",
  "services/corporation/corporationRuntimeState.js": "5c5ae58f58ac27e75823b841b36e118b5aa4c8f5",
  "services/corporation/corporationState.js": "d5dd32bd9679b8edb2f8b1eebde2e9a61b831332",
  "services/corporation/officeRentalBilling.js": "54fc025fc93c0a67df4bc4d3ce82a6e424bda1ff",
  "services/dogma/evaluator/arithmetic.js": "de2acddfc72580626881ca8912f3a8b6da6a23ca",
  "services/dogma/evaluator/fitGraph.js": "6aa18296768d530f76149c12b0b039e2ba2c0489",
  "services/dogma/evaluator/graph.js": "282d155ecf8f3c384cdc6204be25c2987745f558",
  "services/dogma/evaluator/staticData.js": "74d1bb5fda7d4964dc3d3ff3fc774ebe1277b5e6",
  "services/dogma/gmDogmaOverrides.js": "1da9fc236b16854d3c2653a2b57fd7de73056e69",
  "services/dogma/implants/activeImplantModifiers.js": "ea5525d7e2b7ec1857fefc34d8f691a69608ece8",
  "services/drone/droneCycleState.js": "0203a43164493d1e040fda499ea77874b920bad7",
  "services/faction/factionState.js": "3e1bf3f3630a336f42179947767594b71cc70050",
  "services/fitting/chargeCompatibilityPolicy.js": "7f7f32abac394739e247584c27a904e55c95b1ad",
  "services/fitting/hullBonusSkillAuthority.js": "2352f4591b19d96a33f3359b9e2365a07e17bf57",
  "services/fitting/liveFittingState.js": "f123bbf22ca0e2e405959a2116e39730520ad42a",
  "services/fleets/fleetHelpers.js": "7f2a96323eef3031ecbb250b4ca9fe19c6451d30",
  "services/fleets/fleetRuntime.js": "f2d34fd830ffd0ad55ba2cb7c1bfc0668b159715",
  "services/industry/industryMonitorNotices.js": "09492110663d03e8cd3bbdeb92161815414d1a23",
  "services/industry/industryPayloads.js": "14e5fcaaf2bb40f03eea7dbeb3be6dbfdb82ac50",
  "services/insurance/insuranceNotifications.js": "faf0c8512e34c5a8802556b4906f40f8604e711a",
  "services/insurance/insurancePriceAuthority.js": "22f9d0864a7b57895a0aace7660eb0f13af88ddf",
  "services/insurance/insurancePricing.js": "384b8f1d1e2529af4161fd9cdbfdf8b108552c97",
  "services/insurance/insuranceRuntime.js": "e9d752b2571e6f44607dd7db4a2f3ca7a592e7b1",
  "services/inventory/deliveryItemCustody.js": "3526809a05e6915ec0b08336c0382efbff796d98",
  "services/inventory/itemCustody.js": "70945c3b7766aa0d2075f341ba9f9d19e532398b",
  "services/inventory/itemStore.js": "ef8a06ed0c6ac9c8fafaa5d99946d512c5f5b611",
  "services/inventory/itemTypeRegistry.js": "acacbb55deb46fc9472a5fa5dfb6788ad4b550dc",
  "services/inventory/shipNullifierCooldownState.js": "bd519d1206876f88f8cf3cdda1d415ff20938ff4",
  "services/inventory/shipRackHeatState.js": "70226a4f77bbe3c6c6cd98fbbb2bcfd7b97a78e7",
  "services/inventory/simulationInventoryProjection.js": "65c79a97d639f7d62dcde048d515015fb04e6681",
  "services/inventory/typeListAuthority.js": "c568f6303cd3d5d215bdb2ca1d40ef1d386d8bee",
  "services/inventory/wreckRadius.js": "ecc4ed4f6148b1edba6daada43039ca9222ff134",
  "services/notifications/notificationState.js": "0f67bb639fb289fdbd10ebf2331182af14c1445d",
  "services/planet/planetOrbitalPlacement.js": "dc5f083a382f7e6dcd891ab94a3296d680934290",
  "services/planet/planetOrbitalState.js": "af71f308dd57fdd76338b1d1c6d46dff3a006afe",
  "services/security/systemSecurity.js": "3d368b65dd4964f45c3e3833985773edbccc7451",
  "services/ship/rookieShipRuntime.js": "8f6536755491281b5e24d62fad35d9c8c7b89cf3",
  "services/ship/shipStanceRuntime.js": "db51882e3fb0f251b4a844fff7d45184a51f38c1",
  "services/ship/starterShipFittingState.js": "e4a2f1c4a563bff73b74985d43585c3aa0513ff3",
  "services/skills/boosters/boosterRuntime.js": "772ff64fa55d3a9ca5822d60f5421278496dd802",
  "services/skills/boosters/boosterSkillRuntime.js": "b35aa3deb55b373dadef5c986adabd9f627f8efa",
  "services/skills/expertSystems/expertSystemCatalog.js": "b52eb6af742ac050a6f970ca011d60ad4caf5815",
  "services/skills/expertSystems/expertSystemProjection.js": "8f99665e8c124f8ea396528ec9a02a8110196176",
  "services/skills/expertSystems/expertSystemState.js": "2f28710663d42b42f810b4ca1bf443ac1a1ce2e9",
  "services/skills/skillState.js": "67c2cc2382939ed487d80c3296c757568d557e02",
  "services/sovereignty/skyhookHarvest.js": "28ca9364d71e73d3b19576de9b847f96dcfb77c4",
  "services/sovereignty/sovHubFuelBurn.js": "4099cebfc469927461d9ac5783330d1140234309",
  "services/sovereignty/sovModernState.js": "eb40df7c2d1b50b7080f49053a47b6d7833221f1",
  "services/sovereignty/sovState.js": "c7685ad1d6ca7007bffad76382e0f03576bd3db4",
  "services/sovereignty/sovStaticAuthority.js": "af96f97cf0746f38042065313109caf63c89e30d",
  "services/sovereignty/sovStaticData.js": "c4e744fd0da80422c828458333bb520c5585c6b2",
  "services/sovereignty/sovStore.js": "ee0ad38682153109ec405382a523943f9bce7f69",
  "services/sovereignty/sovSuppressionState.js": "7d2a87bdf13636e62a1686fd8bb24de25c64f2ef",
  "services/sovereignty/sovSystemRules.js": "90ba2c6214eab6b7321c2d61311b22de9d9d2442",
  "services/sovereignty/sovWorkforceNetwork.js": "1716d6d874c484961b44a42836e5b1a49f8978b2",
  "services/structure/moonMiningPointAuthority.js": "ed996a449b560421dd8e09577d67f4d4a3adb7b6",
  "services/structure/moonResourceShadowRead.js": "1dc0cd732924ee79eb00ec6a65a989c0f2225829",
  "services/structure/moonStructureBinding.js": "bc156c1b08365ea2089d7b995952986b88a231dd",
  "services/structure/structureAssetSafetyNotifications.js": "d15ccca7e5c745e21c4b235a12618667ad3cf66d",
  "services/structure/structureAssetSafetyState.js": "c580d93692d1f61bebd0aac8434b912812472166",
  "services/structure/structureAutoMoonFuelRuntime.js": "17caf9e61f7919f766ba51fdaad6822c8ac2822c",
  "services/structure/structureConstants.js": "1eb6ad06b8813992a2ee5839d529337085711c25",
  "services/structure/structureDeploymentPlacement.js": "db270da94d9041023683709529acface8080da89",
  "services/structure/structureDockedRecoveryState.js": "7a8dbbf1b235225ff2a90d498c58a9dc4c7ad260",
  "services/structure/structureFlexFuelRuntime.js": "e6429952e55572a82795697d9a450ddf94e8dbc0",
  "services/structure/structureFullPowerDogma.js": "46f4f55bb017dcd4a855764e3fc1356373bfd3f3",
  "services/structure/structureLocation.js": "1947f99f6de78819f5dca47ea251e38bb09783ff",
  "services/structure/structureLocatorGeometry.js": "c4d674faa5b8289c9a10f2edcfa1137e9ff65190",
  "services/structure/structureServiceAuthority.js": "b0c4ca37489992548f4aeb2fad778d034435e072",
  "services/structure/structureServiceOnlineRequirements.js": "d34f1724905d58e471794deee151039ee2b839cd",
  "services/structure/structureServiceProximity.js": "1060bb309e67b5623acc23835df796ba0c46a865",
  "services/structure/structureSpaceInterop.js": "ee2504a6e836d0bd40fed22dd50038acdfbfd7c1",
  "services/structure/structureState.js": "00e33d77db1cadcf8ad2300fae59fbf5eda6d186",
  "space/combat/weaponDogma.js": "7127d1fda1d92305b9cda64a604e7a44c6482c3f",
  "space/destiny/identity/entityID.js": "c0b2b41bb58eb78e563d9eae2a3c6d1ffd076be2",
  "space/destiny/identity/interactionScope.js": "573ca5e45c625d95e22c47074bdb60a078c3b2b4",
  "space/modules/commandBurstRuntime.js": "abe297f217a252fbd62c82d51db5d9d786e3b0c0",
  "space/modules/liveModuleAttributes.js": "ba1a926289db463512e8897971d3c6f2ee7df01f",
  "space/modules/moduleClientParityAuthority.js": "84aaacf443811e18794712bcff4df836e140f343",
  "space/modules/moduleLoadParity.js": "4b07060b4c32c4d2568870f8c1a02c303e86609b",
  "space/modules/spaceAttachHydration.js": "029a29a870b2ebaa671af3a1d0a3b8faab40d129",
  "space/npc/npcCapabilityResolver.js": "acfd3e9ea4f44ee9bb787a396eb26a5f528e1ea5",
  "space/runtime/dogmaEvents.js": "d832e73e1b007265b6007e68b24bf223dc5e90a4",
  "space/runtime/runtimeClock.js": "e8eb7f12bf07f8d7076ff8de0fb35ee67dc64615",
  "space/runtime/savedWarpLanding.js": "a28f2a1a3b301f29ef791c139e283ef6be66eda7",
  "space/runtime/sessionNotificationTime.js": "3378ae19ede12d3a72fce0f4f909f738c7c511fe",
  "space/worldData.js": "bb4513ff7b3948a8a4f06eca0a0975f5ba436d6d",
  "utils/logger/index.js": "226e70ac7ee48bd07a6999cc7d694ec57810b9c9",
  "utils/rotatingLog.js": "c2c02305721d0870b66fd6707293af5712e3325e",
});

function serverSrcRootOf(filename) {
  const normalized = String(filename || "").replace(/\\/g, "/");
  return normalized.endsWith(`/server/src${TARGET}`) ? normalized.slice(0, -TARGET.length) : null;
}

function isTargetFile(filename) {
  return serverSrcRootOf(filename) !== null;
}

function censusSources(readSource, root) {
  const problems = [];
  for (const [rel, expected] of Object.entries(FINGERPRINTS)) {
    let text;
    try {
      text = readSource(path.join(root, rel));
    } catch (_error) {
      problems.push(`${rel} unreadable`);
      continue;
    }
    if (sha1Lf(text) !== expected) problems.push(`${rel} changed`);
  }
  return { ok: problems.length === 0, problems };
}

function driftDetail(problems) {
  const shown = problems.slice(0, DRIFT_DETAIL_FILES).join(", ");
  const more = problems.length - DRIFT_DETAIL_FILES;
  return more > 0 ? `${shown} and ${more} more of ${Object.keys(FINGERPRINTS).length} files` : shown;
}

function toInt(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.trunc(numeric) : 0;
}

function callOptions(options) {
  const out = {};
  if (!options || typeof options !== "object") return out;
  for (const key of Object.keys(options)) {
    if (!CALL_ONLY_OPTIONS.includes(key)) out[key] = options[key];
  }
  return out;
}

function canonical(value, depth, seen) {
  if (value === null || value === undefined) return "null";
  const kind = typeof value;
  if (kind === "number") return Number.isFinite(value) ? (Object.is(value, -0) ? "-0" : String(value)) : `"${value}"`;
  if (kind === "string" || kind === "boolean") return JSON.stringify(value);
  if (kind === "bigint") return `"${value}n"`;
  if (kind === "function" || kind === "symbol") return "\"fn\"";
  if (depth <= 0) return "\"deep\"";
  if (seen.has(value)) return "\"cycle\"";
  seen.add(value);
  let out;
  if (value instanceof Map) {
    out = `M[${[...value.entries()].map(([k, v]) => `${canonical(k, depth - 1, seen)}:${canonical(v, depth - 1, seen)}`)
      .sort().join(",")}]`;
  } else if (value instanceof Set) {
    out = `S[${[...value].map((v) => canonical(v, depth - 1, seen)).sort().join(",")}]`;
  } else if (Array.isArray(value)) {
    out = `[${value.map((v) => canonical(v, depth - 1, seen)).join(",")}]`;
  } else {
    out = `{${Object.keys(value).sort().filter((k) => value[k] !== undefined && typeof value[k] !== "function")
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k], depth - 1, seen)}`).join(",")}}`;
  }
  seen.delete(value);
  return out;
}

function snapshotContent(record) {
  if (!record) return "null";
  return canonical({
    characterID: record.characterID,
    shipID: record.shipID,
    shipItem: record.shipItem,
    fittedItems: record.fittedItems,
    skillMap: record.skillMap,
    resourceState: record.resourceState,
    shipAttributes: record.shipAttributes,
    trackedShipAttributes: record.trackedShipAttributes,
  }, COMPARE_DEPTH, new Set());
}

function firstDifferentField(left, right) {
  for (const key of ["shipItem", "fittedItems", "skillMap", "resourceState", "shipAttributes", "trackedShipAttributes"]) {
    if (canonical(left && left[key], COMPARE_DEPTH, new Set()) !== canonical(right && right[key], COMPARE_DEPTH, new Set())) {
      return key;
    }
  }
  return "record";
}

function emptyWindow() {
  return {
    calls: 0, stale: 0, reused: 0, unprinted: 0, boosters: 0, verifyOk: 0, verifyMismatch: 0,
    changed: Object.fromEntries(PART_NAMES.map((name) => [name, 0])),
  };
}

function createFittingSnapshotShipScope(o = {}) {
  const log = o.log || (() => {});
  const verify = o.verify === true;
  const readSource = o.readSource || ((file) => require("fs").readFileSync(file, "utf8"));
  const requireModule = o.requireModule || require;
  const prints = new WeakMap();
  let disabledReason = null;
  let patched = false;
  let deps = null;
  let vendorRoot = null;
  let win = emptyWindow();

  function disable(reason, detail) {
    if (disabledReason) return;
    disabledReason = reason;
    log(`WARN fittingSnapshotShipScope disabled: ${reason} (${detail})`);
  }

  function dependencies() {
    if (deps) return deps;
    const loaded = {};
    for (const [name, rel] of Object.entries(DEPENDENCIES)) loaded[name] = requireModule(path.join(vendorRoot, rel));
    deps = loaded;
    return deps;
  }

  function versions() {
    const d = dependencies();
    return {
      dogma: toInt(d.dogmaVersion.getDogmaInvalidationVersion()),
      skill: toInt(d.skillVersion.getSkillMutationVersion()),
      expert: toInt(d.expertVersion.getExpertSystemMutationVersion()),
    };
  }

  function printOf(record, shipReference, options) {
    const d = dependencies();
    const shipID = toInt(record && record.shipID);
    const characterID = toInt(record && record.characterID);
    if (shipID <= 0) return null;
    let character = "null";
    if (characterID > 0) {
      const raw = d.characterState.peekCharacterRecord(characterID);
      if (raw && Array.isArray(raw.boosters) && raw.boosters.length > 0) return "boosters";
      character = JSON.stringify(raw ? [raw.implants, raw.boosters, raw.securityStatus, raw.securityRating] : null);
    }
    const hiddenFlag = d.itemStore.ITEM_FLAGS && d.itemStore.ITEM_FLAGS.HIDDEN_MODIFIERS;
    const shipRow = d.itemStore.findItemById(shipID);
    const rows = d.itemStore.listContainerItems(null, shipID, null)
      .filter((row) => row && (d.fitting.isShipFittingFlag(row.flagID) || toInt(row.flagID) === hiddenFlag));
    const reference = shipReference && typeof shipReference === "object" ? shipReference : null;
    const optionShip = options && options.shipItem && typeof options.shipItem === "object" ? options.shipItem : null;
    const overrideItems = [shipRow, reference, optionShip, ...rows];
    return [
      JSON.stringify([reference, callOptions(options)]),
      JSON.stringify(shipRow),
      JSON.stringify(rows),
      character,
      JSON.stringify(overrideItems.map((item) => (item ? d.overrides.getAttributeOverrides(item) : null))),
    ];
  }

  function safePrint(record, shipReference, options) {
    try {
      return printOf(record, shipReference, options);
    } catch (_error) {
      return null;
    }
  }

  function remember(record, shipReference, options) {
    if (!record || typeof record !== "object") return;
    const print = safePrint(record, shipReference, options);
    if (Array.isArray(print)) prints.set(record, print);
    else prints.delete(record);
  }

  function reusable(entry, shipReference, options) {
    const stored = prints.get(entry);
    if (!stored) {
      win.unprinted += 1;
      return false;
    }
    const current = safePrint(entry, shipReference, options);
    if (current === "boosters") {
      win.boosters += 1;
      return false;
    }
    if (!Array.isArray(current)) {
      win.unprinted += 1;
      return false;
    }
    const changedAt = PART_NAMES.findIndex((_name, index) => stored[index] !== current[index]);
    if (changedAt >= 0) {
      win.changed[PART_NAMES[changedAt]] += 1;
      return false;
    }
    return true;
  }

  function wrapGet(original, peek) {
    return function shipScopedGetShipFittingSnapshot(characterID, shipReference, options) {
      if (disabledReason) return original.apply(this, arguments);
      let before = null;
      let reuse = false;
      try {
        win.calls += 1;
        if (!(options && options.forceRefresh)) {
          before = peek(characterID, shipReference, options);
          if (before) {
            const now = versions();
            if (toInt(before.dogmaInvalidationVersion) !== now.dogma &&
              toInt(before.skillMutationVersion) === now.skill &&
              toInt(before.expertSystemMutationVersion) === now.expert) {
              win.stale += 1;
              reuse = reusable(before, shipReference, options);
              if (reuse && !verify) {
                before.dogmaInvalidationVersion = now.dogma;
                win.reused += 1;
              }
            }
          }
        }
      } catch (error) {
        disable("error", error && error.message || String(error));
        return original.apply(this, arguments);
      }
      if (reuse && verify) {
        const fresh = original.call(this, characterID, shipReference, { ...options, forceRefresh: true });
        if (snapshotContent(fresh) === snapshotContent(before)) {
          win.verifyOk += 1;
        } else {
          win.verifyMismatch += 1;
          disable("stale", `ship ${toInt(before.shipID)} ${firstDifferentField(before, fresh)} differs`);
        }
        remember(fresh, shipReference, options);
        return fresh;
      }
      const result = original.apply(this, arguments);
      if (result && result !== before && !disabledReason) remember(result, shipReference, options);
      return result;
    };
  }

  function wrapRefresh(original) {
    return function shipScopedRefreshShipFittingSnapshot(characterID, shipReference, options) {
      const result = original.apply(this, arguments);
      if (!disabledReason) remember(result, shipReference, options);
      return result;
    };
  }

  function patch(exportsObject, filename) {
    if (disabledReason) return false;
    try {
      vendorRoot = serverSrcRootOf(filename);
      const root = o.sourceRoot || vendorRoot;
      const missing = SNAPSHOT_EXPORTS.filter((name) => typeof (exportsObject && exportsObject[name]) !== "function");
      if (!vendorRoot || !root || missing.length > 0) {
        disable("seam", `not a function: ${missing.join(",") || "fittingRuntime"}`);
        return false;
      }
      const census = censusSources(readSource, root);
      if (!census.ok) {
        disable("drift", driftDetail(census.problems));
        return false;
      }
      const peek = exportsObject.peekShipFittingSnapshot;
      exportsObject.getShipFittingSnapshot = wrapGet(exportsObject.getShipFittingSnapshot, peek);
      exportsObject.refreshShipFittingSnapshot = wrapRefresh(exportsObject.refreshShipFittingSnapshot);
      patched = true;
      log(`fittingSnapshotShipScope: ${verify ? "verify" : "on"}`);
      return true;
    } catch (error) {
      disable("error", error && error.message || String(error));
      return false;
    }
  }

  function stateText() {
    if (disabledReason) return `disabled:${disabledReason}`;
    if (!patched) return "waiting";
    return verify ? "verify" : "on";
  }

  return {
    disable, patch, stateText,
    status: () => ({ disabledReason, patched, verify }),
    drainStatsLines() {
      const s = win;
      win = emptyWindow();
      if (s.calls === 0) return [];
      const changed = PART_NAMES.map((name) => `${name}:${s.changed[name]}`).join(",");
      return [`stats fittingSnapshotShipScope state=${stateText()} calls=${s.calls} stale=${s.stale} reused=${s.reused}` +
        ` changed=${changed} unprinted=${s.unprinted} boosters=${s.boosters} verify=ok:${s.verifyOk}/mismatch:${s.verifyMismatch}`];
    },
  };
}

module.exports = {
  TARGET, FINGERPRINTS, DEPENDENCIES, PART_NAMES, createFittingSnapshotShipScope, censusSources, isTargetFile,
  serverSrcRootOf, snapshotContent,
};
