"use strict";

const { SIZE_SETTINGS, isStationType, sizeOfType, sourceTypeOf } = require("../stations/types");
const { limitsFor } = require("../hangar/limits");

const FIELDS = Object.freeze(["structureId", "typeId", "renderTypeId", "size", "name", "systemId", "systemName",
  "regionId", "regionName", "secTenths", "status", "endsIn", "paused", "ships", "shipLimit", "volume", "volumeLimit"]);
const MAX_ROWS = 32;
const NO_TIMER = -1;
const NO_VALUE = -1;
const HOUR_MS = 3600000;
const SIZES = Object.freeze(["huge", "standard", "mini"]);

function positiveInt(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function timerOf(at, referenceMs) {
  const end = Number(at);
  if (!Number.isFinite(end) || end <= 0) return NO_TIMER;
  return Math.max(0, Math.ceil((end - referenceMs) / 1000));
}

function secTenthsOf(security) {
  if (typeof security !== "number" || !Number.isFinite(security)) return null;
  if (security > 0 && security < 0.05) return 1;
  return Math.round(security * 10) || 0;
}

function stateSet(states, names) {
  return new Set(names.map((name) => states[name]).filter((value) => value !== undefined));
}

function statusOf(structure, nowMs, constants) {
  const states = (constants && constants.STRUCTURE_STATE) || {};
  const upkeep = (constants && constants.STRUCTURE_UPKEEP_STATE) || {};
  const paused = Number(structure.timerPausedAt) > 0;
  const reference = paused ? Number(structure.timerPausedAt) : nowMs;
  const result = (status, endsInSec) => ({ status, endsInSec, paused: endsInSec === NO_TIMER ? false : paused });
  const state = Number(structure.state);
  if (structure.destroyedAt) return result("DESTROYED", NO_TIMER);
  if (structure.unanchoring) return result("UNANCHORING", timerOf(structure.unanchoring, nowMs));
  if (stateSet(states, ["ANCHORING", "ANCHOR_VULNERABLE", "DEPLOY_VULNERABLE"]).has(state)) {
    return result("ANCHORING", timerOf(structure.stateEndsAt || structure.deployEndsAt, reference));
  }
  if (state === states.ONLINING_VULNERABLE) return result("ONLINING", timerOf(structure.stateEndsAt, reference));
  if (stateSet(states, ["ARMOR_REINFORCE", "HULL_REINFORCE"]).has(state)) {
    return result("REINFORCED", timerOf(structure.stateEndsAt, reference));
  }
  if (stateSet(states, ["ARMOR_VULNERABLE", "HULL_VULNERABLE"]).has(state)) {
    return result("VULNERABLE", timerOf(structure.stateEndsAt, reference));
  }
  if (Number(structure.upkeepState) === upkeep.ABANDONED) return result("ABANDONED", NO_TIMER);
  if (Number(structure.upkeepState) === upkeep.LOW_POWER) return result("LOW_POWER", NO_TIMER);
  if (state === states.UNANCHORED || !Object.values(states).includes(state)) return result("UNKNOWN", NO_TIMER);
  return result("ONLINE", NO_TIMER);
}

function compareRows(a, b) {
  return SIZES.indexOf(a.size) - SIZES.indexOf(b.size) || a.name.localeCompare(b.name) || a.id - b.id;
}

function pickStructures(structures, characterID, nowMs, destroyedHours) {
  const alive = [];
  const destroyed = [];
  for (const structure of Array.isArray(structures) ? structures : []) {
    if (!structure || !structure.devFlags || Number(structure.devFlags.outlandsDeployerID) !== characterID) continue;
    if (!isStationType(structure.typeID)) continue;
    const entry = { structure, id: positiveInt(structure.structureID), size: sizeOfType(structure.typeID),
      name: String(structure.itemName || structure.name || "") };
    if (!structure.destroyedAt) alive.push(entry);
    else if (nowMs - Number(structure.destroyedAt) <= destroyedHours * HOUR_MS) destroyed.push(entry);
  }
  alive.sort(compareRows);
  destroyed.sort((a, b) => Number(b.structure.destroyedAt) - Number(a.structure.destroyedAt) || a.id - b.id);
  const kept = destroyed.slice(0, Math.max(0, MAX_ROWS - alive.length)).sort(compareRows);
  return { alive, rows: alive.concat(kept).slice(0, MAX_ROWS) };
}

function rowOf(entry, input) {
  const { structure, size } = entry;
  const system = input.systemOf(positiveInt(structure.solarSystemID));
  const status = statusOf(structure, input.nowMs, input.constants);
  const destroyed = status.status === "DESTROYED";
  const usage = destroyed ? null : input.usageOf(entry.id);
  const limits = input.settings.hangarLimitsEnabled === true ? limitsFor(input.settings, size) : null;
  const values = {
    structureId: entry.id,
    typeId: positiveInt(structure.typeID),
    renderTypeId: sourceTypeOf(structure.typeID),
    size,
    name: entry.name,
    systemId: positiveInt(structure.solarSystemID),
    systemName: system ? String(system.name || "") : "",
    regionId: positiveInt((system && system.regionID) || structure.regionID),
    regionName: system ? String(system.regionName || "") : "",
    secTenths: system ? secTenthsOf(system.security) : null,
    status: status.status,
    endsIn: status.endsInSec,
    paused: status.paused,
    ships: usage ? Math.round(usage.ships) : NO_VALUE,
    shipLimit: limits ? Math.round(limits.ships) : NO_VALUE,
    volume: usage ? Math.round(usage.volume) : NO_VALUE,
    volumeLimit: limits ? Math.round(limits.volume) : NO_VALUE,
  };
  return FIELDS.map((field) => values[field]);
}

function buildStationsView(input) {
  try {
    const characterID = positiveInt(input && input.characterID);
    if (!characterID) return { ok: false, reason: "NO_CHARACTER" };
    const settings = input.settings;
    const picked = pickStructures(input.structures, characterID, input.nowMs, settings.stationsWindowDestroyedHours);
    const limits = {};
    for (const size of Object.keys(SIZE_SETTINGS)) {
      limits[size] = { count: picked.alive.filter((entry) => entry.size === size).length,
        limit: Number(settings[SIZE_SETTINGS[size].perPilot]) || 0 };
    }
    return { ok: true, pollSeconds: settings.stationsWindowPollSeconds, neocom: settings.clientNeocomEnabled === true,
      limits, fields: [...FIELDS], rows: picked.rows.map((entry) => rowOf(entry, input)) };
  } catch (_err) {
    return { ok: false, reason: "INTERNAL" };
  }
}

module.exports = { FIELDS, MAX_ROWS, NO_TIMER, secTenthsOf, statusOf, buildStationsView };
