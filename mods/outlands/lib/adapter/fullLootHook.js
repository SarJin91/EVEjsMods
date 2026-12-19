"use strict";

const { wrapExportFunction } = require("./methodWrap");
const { FULL_LOOT, withFullDrop } = require("../lossRisk/fullLoot");

const MODULE = "services/killmail/deathOutcomeResolver";
const PREPARE_EXPORT = "prepareLocationDeathOutcome";
const RESOLVE_EXPORT = "resolveLocationDeathOutcome";
const VIEW_EXPORTS = Object.freeze([PREPARE_EXPORT, RESOLVE_EXPORT]);
const REQUEST = /[\\/]killmail[\\/]deathOutcomeResolver(\.js)?$/;
const PARENT = /[\\/]space[\\/]shipDestruction\.js$/;
const ON_LINE = "full loot: on (player ship wrecks keep all modules and cargo)";

function fullLootWanted(settings) {
  return Boolean(settings) && settings.fullLootEnabled === true;
}

function shipDestructionCached(moduleApi) {
  const cache = moduleApi && moduleApi._cache;
  return Boolean(cache) && Object.keys(cache).some((file) => PARENT.test(file));
}

function exportsPresent(exportsObject) {
  return exportsObject !== null && typeof exportsObject === "object"
    && VIEW_EXPORTS.every((name) => typeof exportsObject[name] === "function");
}

function createFullLootHook() {
  let status = { applied: false, reason: null };
  let released = false;
  const gate = (original) => {
    const full = withFullDrop(original);
    return function outlandsFullLootGate() {
      return (released ? original : full).apply(this, arguments);
    };
  };
  return {
    name: "fullLoot",
    request: REQUEST,
    parent: PARENT,
    match: (request) => REQUEST.test(request),
    replace(exportsObject) {
      if (released) return exportsObject;
      if (!exportsPresent(exportsObject)) {
        status = { applied: false, reason: "EXPORT_MISSING" };
        return exportsObject;
      }
      try {
        const own = {};
        for (const name of VIEW_EXPORTS) own[name] = { value: gate(exportsObject[name]), enumerable: true };
        const view = Object.create(exportsObject, own);
        status = { applied: true, reason: null };
        return view;
      } catch (err) {
        status = { applied: false, reason: `INTERNAL: ${String((err && err.message) || err)}` };
        return exportsObject;
      }
    },
    state: () => ({ ...status }),
    release() {
      const was = !released && status.applied === true;
      released = true;
      if (was) status = { applied: false, reason: "RELEASED" };
      return was;
    },
  };
}

function missedFullLootHook(reason) {
  return { state: () => ({ applied: false, reason }), release: () => false };
}

function wrapModuleResolve(exportsObject) {
  const wrapped = wrapExportFunction(exportsObject, RESOLVE_EXPORT, withFullDrop, FULL_LOOT);
  if (wrapped.ok) return { ok: true, restore: wrapped.restore };
  if (wrapped.reason === "already_wrapped" || wrapped.reason === "assign_failed") {
    return { ok: false, reason: wrapped.reason };
  }
  return { ok: false, reason: "EXPORT_MISSING" };
}

function describeFullLoot(status) {
  if (status && status.ok === true) return ON_LINE;
  const reason = (status && status.reason) || "NOT_LOADED";
  return `full loot: off - ${reason}${status && status.detail ? `: ${status.detail}` : ""}`;
}

module.exports = { MODULE, REQUEST, PARENT, fullLootWanted, shipDestructionCached, createFullLootHook,
  missedFullLootHook, wrapModuleResolve, describeFullLoot };
