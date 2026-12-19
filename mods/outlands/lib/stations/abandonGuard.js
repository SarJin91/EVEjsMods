"use strict";

const { isStationType } = require("./types");

const MS_PER_MINUTE = 60 * 1000;
const SECONDS_PER_HOUR = 3600;

function messageOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function createAbandonGuard({ vendor, settings, logger, timers }) {
  const clock = timers || { setInterval, clearInterval };
  let handle = null;

  function say(level, line) {
    try {
      logger[level](line);
    } catch (_ignored) {
    }
  }

  function repairCore(structure) {
    if (structure.hasQuantumCore === true) return false;
    try {
      const result = vendor.setStructureQuantumCoreInstalled(structure.structureID, true);
      if (result && result.success === true) return true;
      const reason = (result && result.errorMsg) || "no result";
      say("log", `stations: core for ${structure.structureID} not installed - ${reason}`);
    } catch (err) {
      say("log", `stations: core for ${structure.structureID} not installed - ${messageOf(err)}`);
    }
    return false;
  }

  function repairOffices(structure) {
    const states = structure.serviceStates;
    if (!states || Number(states[String(vendor.OFFICES_SERVICE_ID)]) !== vendor.SERVICE_ONLINE) return false;
    try {
      const result = vendor.setStructureServiceState(structure.structureID, vendor.OFFICES_SERVICE_ID,
        vendor.SERVICE_OFFLINE);
      if (result && result.success === true) return true;
      say("log", `stations: offices of ${structure.structureID} not offline - ${(result && result.errorMsg) || "no result"}`);
    } catch (err) {
      say("log", `stations: offices of ${structure.structureID} not offline - ${messageOf(err)}`);
    }
    return false;
  }

  function refreshAbandonTimer(structure) {
    if (settings.stationAbandonGuard !== true || Number(structure.upkeepState) !== vendor.LOW_POWER) return false;
    try {
      const result = vendor.setStructureAbandonTimerRemaining(structure.structureID,
        settings.stationAbandonHoldHours * SECONDS_PER_HOUR);
      return Boolean(result && result.success === true);
    } catch (err) {
      say("log", `stations: abandon timer of ${structure.structureID} not refreshed - ${messageOf(err)}`);
      return false;
    }
  }

  function sweep() {
    let structures;
    try {
      structures = vendor.listStructures({ refresh: false });
    } catch (err) {
      say("log", `stations: abandon guard failed - ${messageOf(err)}`);
      return { ok: false, reason: messageOf(err) };
    }
    let refreshed = 0;
    let skipped = 0;
    let cores = 0;
    let offices = 0;
    for (const structure of Array.isArray(structures) ? structures : []) {
      if (!structure || structure.destroyedAt || !isStationType(structure.typeID)) continue;
      if (repairCore(structure)) cores += 1;
      if (repairOffices(structure)) offices += 1;
      if (refreshAbandonTimer(structure)) refreshed += 1;
      else skipped += 1;
    }
    say("debug", `stations: abandon guard refreshed ${refreshed}`);
    if (cores > 0) say("log", `stations: core installed on ${cores} station(s)`);
    if (offices > 0) say("log", `stations: offices set offline on ${offices} station(s)`);
    return { ok: true, refreshed, skipped };
  }

  function start() {
    if (handle !== null) return false;
    sweep();
    handle = clock.setInterval(sweep, settings.stationAbandonRefreshMinutes * MS_PER_MINUTE);
    if (handle && typeof handle.unref === "function") handle.unref();
    return true;
  }

  function stop() {
    if (handle === null) return false;
    clock.clearInterval(handle);
    handle = null;
    return true;
  }

  return { sweep, start, stop };
}

module.exports = { createAbandonGuard };
