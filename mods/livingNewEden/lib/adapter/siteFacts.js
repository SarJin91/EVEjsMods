"use strict";

const { eligibleInstance } = require("./siteNavy");
const { isExcludedSite } = require("./siteCompletion");

const MAX_DETAIL = 120;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function positiveInt(value) {
  const n = Math.trunc(Number(value));
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

/**
 * @param {object} dungeonRuntime  exports of services/dungeon/dungeonRuntime
 * @param {number} instanceId
 * @returns {{ok:true, combatAnomaly:boolean, excluded:boolean, factionId:number|null, systemId:number|null,
 *   reason:string|null} | {ok:false, reason:"INVALID_INPUT"|"SEAM_UNAVAILABLE"|"NO_INSTANCE", detail?:string}}
 */
function readCombatSiteFactsFrom(dungeonRuntime, instanceId) {
  const id = positiveInt(instanceId);
  if (!id) return { ok: false, reason: "INVALID_INPUT" };
  if (!dungeonRuntime || typeof dungeonRuntime.getInstanceSummary !== "function") {
    return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "dungeonRuntime.getInstanceSummary" };
  }
  try {
    const summary = dungeonRuntime.getInstanceSummary(id);
    if (!isObject(summary)) return { ok: false, reason: "NO_INSTANCE" };
    const eligible = eligibleInstance(summary);
    return {
      ok: true,
      combatAnomaly: eligible.ok === true,
      excluded: isExcludedSite(summary) === true,
      factionId: positiveInt(summary.factionID) || null,
      systemId: positiveInt(summary.solarSystemID) || null,
      reason: eligible.ok === true ? null : String(eligible.reason || ""),
    };
  } catch (err) {
    return { ok: false, reason: "SEAM_UNAVAILABLE", detail: String((err && err.message) || err).slice(0, MAX_DETAIL) };
  }
}

module.exports = { readCombatSiteFactsFrom };
