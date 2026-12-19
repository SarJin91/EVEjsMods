"use strict";

const { wrapClassMethod } = require("../adapter/methodWrap");
const { loadSeams, messageOf } = require("./seams");

const METHOD = "Handle_CreateAlliance";
const OPERATION_PREFIX = "outlands-alliance:";
const FAILURE_NOTICES = Object.freeze({
  ALLIANCE_NAME_TAKEN: "That alliance name is already taken.",
  ALLIANCE_SHORT_NAME_TAKEN: "That alliance ticker is already taken.",
  ALLIANCE_NAME_REQUIRED: "The alliance needs a name.",
  ALLIANCE_NAME_INVALID_CHARACTERS: "The alliance name contains characters that are not allowed.",
  ALLIANCE_NAME_INVALID_LENGTH: "The alliance name is too short or too long.",
  ALLIANCE_SHORT_NAME_INVALID_CHARACTERS: "The alliance ticker contains characters that are not allowed.",
  ALLIANCE_SHORT_NAME_INVALID_LENGTH: "The alliance ticker is too short or too long.",
  ALLIANCE_DESCRIPTION_TOO_LONG: "The alliance description is too long.",
  ALLIANCE_URL_TOO_LONG: "The alliance URL is too long.",
  ALLIANCE_FOUNDING_ALREADY_PENDING: "Your corporation is already founding an alliance.",
});
const FAILURE_FALLBACK = "The alliance could not be created. Please try again later.";

function failureNoticeOf(errorMsg) {
  return Object.prototype.hasOwnProperty.call(FAILURE_NOTICES, errorMsg) ? FAILURE_NOTICES[errorMsg] : FAILURE_FALLBACK;
}

function foundingOperationIdOf(corporationId, name) {
  return `${OPERATION_PREFIX}${corporationId}:${String(name || "").toLowerCase()}`;
}

function installFreeAlliance({ requireGame, logger }) {
  const loaded = loadSeams(requireGame, ["registry", "runtimeState", "eligibility", "foundingState", "authority",
    "notifications", "maintenance", "errors"]);
  if (!loaded.ok) return loaded;
  const { registry, runtimeState, eligibility, foundingState, authority, notifications, maintenance, errors }
    = loaded.seams;

  function safeLog(message) {
    try {
      logger.log(message);
    } catch (_ignored) {
    }
  }

  function step(label, fn) {
    try {
      fn();
    } catch (err) {
      safeLog(`founding: alliance ${label} failed - ${messageOf(err)}`);
    }
  }

  function planOf(args, session) {
    const founder = authority.getPersistedCorporationAuthority(session);
    if (!founder || founder.isCEO !== true) return null;
    const { characterID, corporationID } = founder;
    if (foundingState.getPendingAllianceFounding(corporationID)) return null;
    const text = (index) => runtimeState.normalizeText(args && args[index], "");
    const options = eligibility.normalizeAllianceFormationOptions({
      name: text(0), shortName: text(1), description: text(2), url: text(3),
    });
    const check = eligibility.checkAllianceFormationEligibility({ characterID, corporationID, allianceOptions: options });
    if (!check || check.success !== true) return null;
    return { characterID, corporationID, options };
  }

  function createFree(plan) {
    const { characterID, corporationID, options } = plan;
    const before = notifications.buildCorporationSnapshot(corporationID);
    const created = runtimeState.createAllianceWithRuntime(characterID, corporationID,
      { ...options, foundingOperationID: foundingOperationIdOf(corporationID, options.name) });
    if (!created || created.success !== true || !created.data || !created.data.allianceID) {
      const reason = (created && created.errorMsg) || "no result";
      safeLog(`founding: alliance for ${corporationID} failed - ${reason}`);
      errors.throwWrappedUserError("CustomNotify", { notify: failureNoticeOf(reason) });
    }
    const allianceID = created.data.allianceID;
    const alliance = created.data.allianceRecord;
    step("maintenance bill", () => {
      const bill = maintenance.ensureAllianceMaintenanceBill(allianceID,
        { baseFileTime: alliance && (alliance.createdAt || alliance.createDate) });
      if (!bill || bill.success !== true) throw new Error((bill && bill.errorMsg) || "no result");
    });
    step("notification", () => notifications.notifyAllianceChanged(allianceID, null));
    step("notification", () => notifications.notifyAllianceMemberChanged(allianceID, corporationID, null));
    step("notification", () => notifications.notifyCorporationChanged(corporationID, before || null));
    safeLog(`founding: alliance ${allianceID} created free`);
    return allianceID;
  }

  const wrapped = wrapClassMethod(registry, METHOD, (original) => function outlandsCreateAlliance(args, session) {
    let plan = null;
    try {
      plan = planOf(args, session);
    } catch (err) {
      safeLog(`founding: alliance check failed - ${messageOf(err)}`);
    }
    if (plan === null) return original.apply(this, arguments);
    return createFree(plan);
  });
  if (!wrapped.ok) {
    return { ok: false, reason: wrapped.reason === "already_wrapped" ? "already_wrapped" : "SEAM_UNAVAILABLE",
      detail: wrapped.reason };
  }
  return { ok: true, restore: wrapped.restore };
}

module.exports = { OPERATION_PREFIX, foundingOperationIdOf, installFreeAlliance };
