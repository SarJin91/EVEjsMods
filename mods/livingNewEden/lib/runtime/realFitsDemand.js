"use strict";

const { mergeRealFits, siteKindsOf } = require("../realFits/demand");

const DEMANDS_KEY = Symbol.for("evejs.lne.realFits.demands");
const API_KEY = Symbol.for("evejs.lne.realFits.api");
const API_VERSION = 1;
const ON_LIST = Object.freeze(["profiles", "skills", "engagement", "native", "loot", "ambient"]);
const NONE = Object.freeze([]);

const isObj = (v) => Boolean(v) && typeof v === "object";

function globalOf(ctx) {
  return ctx && ctx.globalObj ? ctx.globalObj : globalThis;
}

function log(ctx, line) {
  try {
    ctx.logger.log(line);
  } catch (_err) {
  }
}

/**
 * @param {object} [globalObj]
 * @returns {Array<{source:string, raw:unknown}>} entries sorted by source; [] without a registry
 */
function readDemands(globalObj) {
  const registry = (globalObj || globalThis)[DEMANDS_KEY];
  if (!(registry instanceof Map)) return [];
  return [...registry.entries()].map(([source, raw]) => ({ source: String(source), raw }))
    .sort((a, b) => (a.source < b.source ? -1 : Number(a.source > b.source)));
}

function settled(config, reason, extra = {}) {
  return Object.freeze({ config, sources: NONE, rejected: NONE, seen: NONE, reason, ...extra });
}

function computeEffective(ctx, configResult) {
  const c = isObj(configResult) && configResult.ok === true ? configResult.config : null;
  if (!isObj(c) || c.enabled !== true) return settled(null, "LNE_DISABLED");
  const base = c.realFits;
  if (isObj(base) && isObj(base.demands) && base.demands.enabled === false) return settled(base, "DEMANDS_OFF");
  const demands = readDemands(globalOf(ctx));
  const merged = mergeRealFits(base, demands);
  return settled(merged.config, merged.sources.length > 0 ? null : "NO_DEMAND", {
    sources: merged.sources, rejected: merged.rejected, seen: Object.freeze(demands.map((d) => d.source)) });
}

function noteLate(ctx) {
  const eff = ctx.state.realFitsEffective;
  if (!eff || eff.reason === "LNE_DISABLED" || eff.reason === "DEMANDS_OFF") return false;
  if (typeof ctx.state.realFitsLateDemand === "string") return true;
  const now = readDemands(globalOf(ctx)).map((d) => d.source);
  const added = now.find((s) => !eff.seen.includes(s));
  const changed = added !== undefined ? added : eff.seen.find((s) => !now.includes(s));
  if (changed === undefined) return false;
  ctx.state.realFitsLateDemand = changed;
  log(ctx, `realFits: demand from ${changed} arrived after start - restart needed`);
  return true;
}

/**
 * Effective realFits config: before the runtime starts it is merged from the current registry on every call,
 * afterwards it is the result used at start.
 * @param {object} ctx loader context
 * @param {object} configResult result of the config loader
 * @returns {{config:object|null, sources:string[], rejected:Array<{source:string, reason:string}>,
 *   seen:string[], reason:string|null}}
 */
function effectiveRealFitsOf(ctx, configResult) {
  const started = ctx.state.realFitsEffective;
  if (!started) return computeEffective(ctx, configResult);
  noteLate(ctx);
  return started;
}

/**
 * Fixes the effective config for the realFits runtime and logs the demand lines once.
 * @returns {ReturnType<typeof effectiveRealFitsOf>}
 */
function startEffective(ctx, configResult) {
  if (ctx.state.realFitsEffective) return ctx.state.realFitsEffective;
  const eff = computeEffective(ctx, configResult);
  ctx.state.realFitsEffective = eff;
  for (const r of eff.rejected) log(ctx, `realFits: demand from ${r.source} refused - ${r.reason}`);
  if (eff.sources.length > 0) {
    const c = eff.config;
    const on = ON_LIST.filter((name) => isObj(c[name]) && c[name].enabled === true);
    log(ctx, `realFits: demand from ${eff.sources.join(", ")} - ${on.join(", ")} on `
      + `(max per group ${c.native.maxPerGroup})`);
  }
  return eff;
}

function nativeView(config) {
  const n = isObj(config) && isObj(config.native) ? config.native : null;
  if (n === null) return null;
  return { replacePermille: { ...(isObj(n.replacePermille) ? n.replacePermille : {}) },
    maxPerGroup: Number.isSafeInteger(n.maxPerGroup) ? n.maxPerGroup : 0,
    siteKinds: siteKindsOf(n), incursions: n.incursions === true };
}

function reasonAfterStart(ctx, eff) {
  if (eff.reason === "LNE_DISABLED" || eff.reason === "DEMANDS_OFF") return eff.reason;
  if (noteLate(ctx)) return "LATE_DEMAND";
  if (eff.reason !== null) return eff.reason;
  const rf = ctx.state.realFitsRuntime;
  const stats = rf && typeof rf.stats === "function" ? rf.stats() : null;
  if (!stats || !(stats.builds > 0)) return "PROFILES_NOT_BUILT";
  if (stats.rows === 0) return "PROFILES_EMPTY";
  return ctx.state.nativeBeltFits === "wrapped" ? null : "BELT_NOT_WRAPPED";
}

function statusOf(ctx, configOf) {
  const started = ctx.state.realFitsRuntime ? ctx.state.realFitsEffective : null;
  const eff = started || computeEffective(ctx, configOf());
  const reason = started ? reasonAfterStart(ctx, eff) : eff.reason || "NOT_STARTED";
  return { ready: reason === null, reason, sources: [...eff.sources],
    rejected: eff.rejected.map((r) => ({ ...r })), native: nativeView(eff.config) };
}

/**
 * @param {object} ctx loader context
 * @param {object} [globalObj]
 * @param {()=>object} configOf returns the config loader result
 * @returns {{apiVersion:1, status():object}}
 */
function publishRealFitsApi(ctx, globalObj, configOf) {
  const api = Object.freeze({
    apiVersion: API_VERSION,
    status: () => {
      try {
        return statusOf(ctx, configOf);
      } catch (_err) {
        return { ready: false, reason: "NOT_STARTED", sources: [], rejected: [], native: null };
      }
    },
  });
  (globalObj || globalThis)[API_KEY] = api;
  return api;
}

module.exports = { DEMANDS_KEY, API_KEY, API_VERSION, readDemands, effectiveRealFitsOf, startEffective,
  publishRealFitsApi };
