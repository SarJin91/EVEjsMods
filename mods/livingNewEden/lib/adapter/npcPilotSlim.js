"use strict";

const { ENTITY_MARK } = require("./pilotLeases");

const PAYLOAD_EXPORTS = Object.freeze(["buildAddBalls2Payload", "buildSetStatePayload"]);
const BUILDER_EXPORTS = Object.freeze(["buildSlimItemDict", "buildSlimItemObject"]);
const SET_STATE_BAG_SLOTS = Object.freeze([6, 7]);
const ADD_BALLS_DEPS_SLOT = 3;
const WRAPPED = Symbol.for("livingNewEden.npcPilotSlim.wrapped");

const isObj = (v) => v !== null && typeof v === "object";
const positiveId = (v) => (Number.isSafeInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

function patchEntries(entries, fields) {
  const out = entries.slice();
  for (const [key, value] of fields) {
    const at = out.findIndex((pair) => Array.isArray(pair) && pair[0] === key);
    if (at === -1) out.push([key, value]);
    else out[at] = [key, value];
  }
  return out;
}

/**
 * Copy of a slim item (marshal dict or foo.SlimItem object) that shows the given character as the pilot.
 *
 * @param {object} slim result of buildSlimItemDict or buildSlimItemObject
 * @param {{characterId:number, corporationId:number, allianceId:number|null}} pilot
 * @param {{securityStatus?:number|null}} [opts] null keeps the security status of the builder
 * @returns {object} a new slim, or the given one when its shape is unknown
 */
function patchSlim(slim, pilot, opts = {}) {
  if (!isObj(slim) || !isObj(pilot) || positiveId(pilot.characterId) === null) return slim;
  if (slim.type === "object" && isObj(slim.args)) {
    const args = patchSlim(slim.args, pilot, opts);
    return args === slim.args ? slim : { ...slim, args };
  }
  if (slim.type !== "dict" || !Array.isArray(slim.entries)) return slim;
  const fields = [
    ["ownerID", pilot.characterId],
    ["corpID", positiveId(pilot.corporationId) || 0],
    ["allianceID", positiveId(pilot.allianceId)],
    ["charID", pilot.characterId],
  ];
  if (isObj(opts) && Number.isFinite(opts.securityStatus)) fields.push(["securityStatus", opts.securityStatus]);
  return { ...slim, entries: patchEntries(slim.entries, fields) };
}

/**
 * @param {{getBook:()=>object|null, factions:number[], securityStatus:number, isOff?:()=>boolean,
 *   count?:(name:string)=>void, onNoPilot?:(factionId:number)=>void}} deps
 * @returns {(entity:object)=>({pilot:object, opts:object}|null)}
 */
function createPilotResolver(deps) {
  const factions = new Set((Array.isArray(deps.factions) ? deps.factions : []).filter((id) => positiveId(id)));
  const count = typeof deps.count === "function" ? deps.count : () => {};
  const isOff = typeof deps.isOff === "function" ? deps.isOff : () => false;
  const onNoPilot = typeof deps.onNoPilot === "function" ? deps.onNoPilot : () => {};
  const outlaw = Object.freeze({ securityStatus: deps.securityStatus });
  const keep = Object.freeze({ securityStatus: null });
  return function resolve(entity) {
    if (!isObj(entity) || entity.kind !== "ship" || positiveId(entity.characterID) !== null) return null;
    const book = deps.getBook();
    if (!isObj(book) || isOff()) return null;
    const lease = typeof book.ofEntity === "function" ? book.ofEntity(entity) : null;
    if (isObj(lease)) return { pilot: lease, opts: factions.has(lease.factionId) ? outlaw : keep };
    if (!isObj(entity[ENTITY_MARK]) && !(typeof book.isFitted === "function" && book.isFitted(entity) === true)) {
      return null;
    }
    const factionId = positiveId(entity.warFactionID);
    if (factionId === null || !factions.has(factionId)) return null;
    const standIn = typeof book.standIn === "function" ? book.standIn(factionId) : null;
    if (!isObj(standIn)) {
      count("realFits.pilots.slimNoPilot");
      onNoPilot(factionId);
      return null;
    }
    return { pilot: standIn, opts: outlaw };
  };
}

/**
 * @param {Function} original vendor slim builder
 * @param {(entity:object)=>({pilot:object, opts:object}|null)} resolve
 * @param {(err:Error)=>void} onError
 */
function wrapSlimBuilder(original, resolve, onError) {
  if (typeof original !== "function" || original[WRAPPED] === true) return original;
  const wrapped = function lnePilotSlimBuilder(entity) {
    const slim = original.apply(this, arguments);
    try {
      const who = resolve(entity);
      return who === null ? slim : patchSlim(slim, who.pilot, who.opts);
    } catch (err) {
      onError(err);
      return slim;
    }
  };
  Object.defineProperty(wrapped, WRAPPED, { value: true });
  return wrapped;
}

function createBuilderCache(resolve, onError) {
  const cache = new WeakMap();
  return (fn) => {
    if (typeof fn !== "function") return fn;
    if (!cache.has(fn)) cache.set(fn, wrapSlimBuilder(fn, resolve, onError));
    return cache.get(fn);
  };
}

function withBuilder(bag, name, wrapOf) {
  if (!isObj(bag) || Array.isArray(bag) || typeof bag[name] !== "function") return bag;
  const wrapped = wrapOf(bag[name]);
  return wrapped === bag[name] ? bag : { ...bag, [name]: wrapped };
}

function wrapAddBalls(original, wrapOf) {
  return function lnePilotAddBalls2() {
    const args = Array.prototype.slice.call(arguments);
    if (args.length > ADD_BALLS_DEPS_SLOT) {
      args[ADD_BALLS_DEPS_SLOT] = withBuilder(args[ADD_BALLS_DEPS_SLOT], "buildSlimItemDict", wrapOf);
    }
    return original.apply(this, args);
  };
}

function wrapSetState(original, wrapOf) {
  return function lnePilotSetState() {
    const args = Array.prototype.slice.call(arguments);
    for (const slot of SET_STATE_BAG_SLOTS) {
      if (args.length > slot) args[slot] = withBuilder(args[slot], "buildSlimItemObject", wrapOf);
    }
    return original.apply(this, args);
  };
}

function writable(exportsObject, name) {
  if (!isObj(exportsObject) || typeof exportsObject[name] !== "function" || Object.isFrozen(exportsObject)) return false;
  const desc = Object.getOwnPropertyDescriptor(exportsObject, name);
  return Boolean(desc) && (desc.writable === true || typeof desc.set === "function");
}

function replaceAll(exportsObject, names, makeWrapper) {
  try {
    if (!names.every((name) => writable(exportsObject, name))) return { ok: false, reason: "SEAM_NOT_WRITABLE" };
    if (names.every((name) => exportsObject[name][WRAPPED] === true)) return { ok: true, alreadyInstalled: true };
    for (const name of names) {
      if (exportsObject[name][WRAPPED] === true) continue;
      const wrapped = makeWrapper(name, exportsObject[name]);
      if (wrapped[WRAPPED] !== true) Object.defineProperty(wrapped, WRAPPED, { value: true });
      exportsObject[name] = wrapped;
    }
    return { ok: true, alreadyInstalled: false };
  } catch (err) {
    return { ok: false, reason: `INSTALL_FAILED: ${String((err && err.message) || err).slice(0, 120)}` };
  }
}

/**
 * Wraps the AddBalls2 and SetState builders of space/destiny/stream/statePayloads so that the slim builder
 * handed in through deps shows the pilot of a fitted NPC.
 */
function installPayloadWrap(exportsObject, resolve, onError) {
  const wrapOf = createBuilderCache(resolve, onError);
  return replaceAll(exportsObject, PAYLOAD_EXPORTS, (name, original) => (name === "buildAddBalls2Payload"
    ? wrapAddBalls(original, wrapOf) : wrapSetState(original, wrapOf)));
}

/**
 * Wraps the slim builders exported by space/destiny/index (OnSlimItemChange and the other direct callers).
 */
function installBuilderWrap(exportsObject, resolve, onError) {
  return replaceAll(exportsObject, BUILDER_EXPORTS, (_name, original) => wrapSlimBuilder(original, resolve, onError));
}

module.exports = { ENTITY_MARK, PAYLOAD_EXPORTS, BUILDER_EXPORTS, patchSlim, createPilotResolver, wrapSlimBuilder,
  installPayloadWrap, installBuilderWrap };
