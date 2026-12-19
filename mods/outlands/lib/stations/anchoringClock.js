"use strict";

const { isStationType } = require("./types");

const MS_PER_MINUTE = 60 * 1000;
const MS_PER_SECOND = 1000;

function messageOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function positiveNumber(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
}

function planPhases(totalMinutes, anchorWindowMs, onliningWindowMs) {
  const totalMs = totalMinutes * MS_PER_MINUTE;
  const share = Math.round(totalMs / 3);
  const anchorWindow = Math.min(anchorWindowMs, share);
  const onliningWindow = Math.min(onliningWindowMs, share);
  return { anchorWindow, anchoring: totalMs - anchorWindow - onliningWindow, onliningWindow };
}

function requireState(vendor, name) {
  const value = vendor[name];
  if (!(Number(value) > 0)) throw new Error(`SEAM_UNAVAILABLE: ${name}`);
  return Number(value);
}

function createAnchoringClock({ vendor, settings, logger, timers }) {
  const defer = timers && typeof timers.setImmediate === "function"
    ? (fn) => timers.setImmediate(fn) : (fn) => setImmediate(fn);
  const anchoringState = requireState(vendor, "ANCHORING_STATE");
  const anchorWindowState = requireState(vendor, "ANCHOR_VULNERABLE_STATE");
  const onliningWindowState = requireState(vendor, "ONLINING_VULNERABLE_STATE");
  const vendorWindowMs = (state) => {
    const seconds = Number(vendor.REPAIR_SECONDS_BY_STATE && vendor.REPAIR_SECONDS_BY_STATE[state]);
    if (!(seconds > 0)) throw new Error(`SEAM_UNAVAILABLE: REPAIR_SECONDS_BY_STATE ${state}`);
    return seconds * MS_PER_SECOND;
  };
  const anchorWindowVendorMs = vendorWindowMs(anchorWindowState);
  const onliningWindowVendorMs = vendorWindowMs(onliningWindowState);
  const plan = planPhases(settings.stationAnchoringMinutes, anchorWindowVendorMs, onliningWindowVendorMs);
  const pending = new Set();
  const failed = new Map();
  let unregister = null;

  function say(line) {
    try {
      logger.log(line);
    } catch (_ignored) {
    }
  }

  function shortEndOf(structure) {
    if (!structure || structure.destroyedAt || !isStationType(structure.typeID)) return 0;
    const state = Number(structure.state);
    const startedAt = positiveNumber(structure.stateStartedAt);
    const endsAt = positiveNumber(structure.stateEndsAt);
    if (!startedAt || !endsAt) return 0;
    const length = endsAt - startedAt;
    if (state === anchoringState) return length > plan.anchoring ? startedAt + plan.anchoring : 0;
    if (state === anchorWindowState) {
      return length === anchorWindowVendorMs && length > plan.anchorWindow ? startedAt + plan.anchorWindow : 0;
    }
    if (state === onliningWindowState) {
      return length === onliningWindowVendorMs && length > plan.onliningWindow ? startedAt + plan.onliningWindow : 0;
    }
    return 0;
  }

  const phaseKeyOf = (structure) => `${structure.state}:${structure.stateStartedAt}`;

  function shorten(structureID) {
    let structure;
    try {
      structure = vendor.getStructureByID(structureID, { refresh: false });
    } catch (err) {
      say(`stations: anchoring of ${structureID} keeps the EveJS time - ${messageOf(err)}`);
      return false;
    }
    const endsAt = shortEndOf(structure);
    if (!endsAt) return false;
    let reason;
    try {
      const result = vendor.setStructureState(structureID, Number(structure.state),
        { stateEndsAt: endsAt, nowMs: positiveNumber(structure.stateStartedAt) });
      if (result && result.success === true) return true;
      reason = (result && result.errorMsg) || "no result";
    } catch (err) {
      reason = messageOf(err);
    }
    failed.set(structureID, phaseKeyOf(structure));
    say(`stations: anchoring of ${structureID} keeps the EveJS time - ${reason}`);
    return false;
  }

  function flush() {
    const ids = [...pending];
    pending.clear();
    for (const structureID of ids) shorten(structureID);
  }

  function wanted(row) {
    if (!shortEndOf(row)) {
      failed.delete(row && row.structureID);
      return false;
    }
    return failed.get(row.structureID) !== phaseKeyOf(row);
  }

  function schedule(rows) {
    const wasEmpty = pending.size === 0;
    for (const row of Array.isArray(rows) ? rows : []) {
      if (wanted(row)) pending.add(row.structureID);
    }
    if (wasEmpty && pending.size > 0) defer(flush);
  }

  function onStructuresChanged(payload) {
    try {
      schedule(payload && payload.nextRows);
    } catch (err) {
      say(`stations: anchoring check failed - ${messageOf(err)}`);
    }
  }

  function start() {
    if (unregister) return;
    const handle = vendor.registerStructureChangeListener(onStructuresChanged);
    unregister = typeof handle === "function" ? handle : () => {};
    try {
      for (const structure of vendor.listStructures({ refresh: false }) || []) {
        if (wanted(structure)) shorten(structure.structureID);
      }
    } catch (err) {
      say(`stations: anchoring check failed - ${messageOf(err)}`);
    }
  }

  function stop() {
    if (!unregister) return;
    const handle = unregister;
    unregister = null;
    pending.clear();
    failed.clear();
    handle();
  }

  return { start, stop, plan, shortEndOf, onStructuresChanged };
}

module.exports = { createAnchoringClock, planPhases };
