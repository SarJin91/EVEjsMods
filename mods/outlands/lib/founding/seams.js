"use strict";

const MODULES = Object.freeze({
  registry: "services/corporation/corpRegistryRuntime",
  charService: "services/character/charService",
  runtimeState: "services/corporation/corporationRuntimeState",
  eligibility: "services/corporation/allianceFormationEligibility",
  foundingState: "services/corporation/allianceFoundingState",
  authority: "services/corporation/corporationAuthority",
  notifications: "services/corporation/corporationNotifications",
  maintenance: "services/corporation/allianceMaintenanceBilling",
  corporationFounding: "services/corporation/corporationFoundingState",
  corporations: "services/corporation/corporationState",
  characters: "services/character/characterState",
  wallet: "services/account/walletState",
  skills: "services/skills/skillState",
  errors: "common/machoErrors",
  codec: "network/tcp/utils/marshal",
});

function loadSeams(requireGame, keys) {
  const seams = {};
  for (const key of keys) {
    const relPath = MODULES[key];
    const loaded = typeof requireGame === "function" ? requireGame(relPath) : { ok: false, reason: "no_loader" };
    if (!loaded || loaded.ok !== true || loaded.exports === null || loaded.exports === undefined) {
      return { ok: false, reason: "SEAM_UNAVAILABLE",
        detail: `${relPath}: ${(loaded && loaded.reason) || "not_loaded"}` };
    }
    seams[key] = loaded.exports;
  }
  return { ok: true, seams };
}

function positiveInt(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function sessionCharacterId(session) {
  if (!session || typeof session !== "object") return 0;
  return positiveInt(session.characterID || session.charid);
}

function sessionCorporationId(session) {
  if (!session || typeof session !== "object") return 0;
  return positiveInt(session.corporationID || session.corpid);
}

function messageOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function isThenable(value) {
  return value !== null && (typeof value === "object" || typeof value === "function")
    && typeof value.then === "function";
}

module.exports = { MODULES, loadSeams, positiveInt, sessionCharacterId, sessionCorporationId, messageOf, isThenable };
