"use strict";

const { createRpcGuards } = require("../adapter/rpcGuards");
const { idOf, isHangarFlag, placeOf, usageOf } = require("./usage");
const { limitsFor, messageOf } = require("./limits");
const { outputVolumeOf, materialsVolumeOf } = require("./jobOutput");

const METHOD = "Handle_InstallJob";
const NOTICE_SUFFIX = " Job output counts too.";

const MODULES = Object.freeze({
  manager: "services/industry/industryManagerService",
  runtime: "services/industry/industryRuntimeState",
  payloads: "services/industry/industryPayloads",
  staticData: "services/industry/industryStaticData",
  constants: "services/industry/industryConstants",
  settlements: "services/industry/industryInstallSettlementState",
  items: "services/inventory/itemStore",
  errors: "common/machoErrors",
});

const FUNCTIONS = Object.freeze({
  runtime: ["quoteIndustryJob", "listJobsByOwner"],
  payloads: ["parseIndustryRequest"],
  staticData: ["getBlueprintDefinitionByTypeID"],
  settlements: ["getPendingIndustryInstallSettlement"],
  items: ["listOwnedItems", "findItemById", "getInventoryItemUnitVolume", "isCargoContainerInventoryItem"],
  errors: ["throwWrappedUserError"],
});

const ACTIVITY_NAMES = Object.freeze(["MANUFACTURING", "COPYING", "INVENTION", "REACTION"]);
const FINISHED_STATUS_NAMES = Object.freeze(["DELIVERED", "CANCELLED", "REVERTED"]);

function textOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function loadModules(requireGame) {
  const loaded = {};
  for (const [key, relPath] of Object.entries(MODULES)) {
    const result = typeof requireGame === "function" ? requireGame(relPath) : { ok: false, reason: "no_loader" };
    if (!result || result.ok !== true || result.exports === null || result.exports === undefined) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${relPath}: ${(result && result.reason) || "not_loaded"}` };
    }
    loaded[key] = result.exports;
  }
  for (const [key, names] of Object.entries(FUNCTIONS)) {
    for (const name of names) {
      if (typeof loaded[key][name] !== "function") return { ok: false, reason: "SEAM_UNAVAILABLE", detail: name };
    }
  }
  const activity = loaded.constants.INDUSTRY_ACTIVITY;
  const status = loaded.constants.INDUSTRY_STATUS;
  for (const [table, names, label] of [[activity, ACTIVITY_NAMES, "INDUSTRY_ACTIVITY"],
    [status, FINISHED_STATUS_NAMES, "INDUSTRY_STATUS"]]) {
    if (!table || typeof table !== "object" || names.some((name) => !Number.isInteger(table[name]))) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: label };
    }
  }
  return { ok: true, modules: loaded, activity, finished: FINISHED_STATUS_NAMES.map((name) => status[name]) };
}

function characterOf(session) {
  return session && typeof session === "object" ? idOf(session.characterID || session.charid) : 0;
}

function installIndustryGuard({ requireGame, settings, logger, stationSizeOf, rpcGuards }) {
  const loaded = loadModules(requireGame);
  if (!loaded.ok) return loaded;
  const { runtime, payloads, staticData, settlements, items: itemStore } = loaded.modules;
  const depth = settings.hangarContainerDepth;
  const unitVolumeOf = (typeID) => itemStore.getInventoryItemUnitVolume({ typeID, singleton: 0 });
  const outputDeps = { activity: loaded.activity, unitVolumeOf,
    definitionOf: (typeID) => staticData.getBlueprintDefinitionByTypeID(typeID) };

  function say(level, line) {
    try {
      logger[level](line);
    } catch (_ignored) {
    }
  }

  function hangarOf(locationID, flagID) {
    const id = idOf(locationID);
    if (!id) return null;
    const place = placeOf(itemStore, { locationID: id, flagID }, depth);
    if (!place.locationID || !isHangarFlag(place.flagID)) return null;
    const size = stationSizeOf(place.locationID);
    return size ? { structureID: place.locationID, size } : null;
  }

  function hangarOfLocation(location) {
    if (!location || typeof location !== "object") return null;
    return hangarOf(location.inventoryLocationID || location.itemID, location.flagID);
  }

  function pendingVolume(characterID, structureID) {
    let volume = 0;
    for (const job of runtime.listJobsByOwner(characterID, false) || []) {
      if (!job || loaded.finished.includes(Number(job.status))) continue;
      const target = hangarOf(job.outputInventoryLocationID || job.outputLocationID,
        job.outputInventoryFlagID ?? job.outputFlagID);
      if (!target || target.structureID !== structureID) continue;
      volume += outputVolumeOf(job, outputDeps);
    }
    return volume;
  }

  function refusalOf(callArgs, session) {
    try {
      const characterID = characterOf(session);
      if (!characterID || settlements.getPendingIndustryInstallSettlement(characterID)) return null;
      const request = payloads.parseIndustryRequest(callArgs && callArgs.length > 0 ? callArgs[0] : null);
      const quoted = runtime.quoteIndustryJob(session, request);
      if (!quoted || quoted.success !== true || !quoted.quote) return null;
      const quote = quoted.quote;
      if (idOf(quote.ownerID) !== characterID) return null;
      const target = hangarOfLocation(quote.outputLocation);
      if (!target) return null;
      const output = outputVolumeOf({ activityID: quote.activityID, runs: quote.runs,
        blueprintTypeID: quote.blueprint && quote.blueprint.typeID, productTypeID: quote.productTypeID }, outputDeps);
      const limits = limitsFor(settings, target.size);
      if (output <= 0 || !limits) return null;
      const source = hangarOfLocation(quote.inputLocation);
      const materials = source && source.structureID === target.structureID
        ? materialsVolumeOf(quote.materialMap, unitVolumeOf) : 0;
      const usage = usageOf(itemStore, characterID, target.structureID, { depth });
      const incoming = pendingVolume(characterID, target.structureID) + output;
      if (usage.volume - materials + incoming <= limits.volume) return null;
      say("debug", `hangar: install job refused for ${characterID} at ${target.structureID} - VOLUME_LIMIT `
        + `(${usage.volume}+${incoming}-${materials} > ${limits.volume})`);
      return messageOf("VOLUME_LIMIT", target.size, limits.volume) + NOTICE_SUFFIX;
    } catch (err) {
      say("log", `hangar: install job not checked - ${textOf(err)}`);
      return null;
    }
  }

  const guards = rpcGuards || createRpcGuards({ requireGame, logger });
  const added = guards.addRule({ modulePath: MODULES.manager, method: METHOD, async: true },
    { name: "hangar install job", check: ({ args }) => {
      const notify = refusalOf(args[0], args[1]);
      return notify === null ? null : { refuse: true, message: notify };
    } });
  if (!added.ok) return { ok: false, reason: added.reason, detail: added.detail };
  return { ok: true, wrapped: [METHOD], restore: added.remove };
}

module.exports = { MODULES, METHOD, installIndustryGuard };
