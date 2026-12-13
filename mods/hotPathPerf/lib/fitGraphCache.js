"use strict";

const { isDeepStrictEqual } = require("util");

const CHARGE_CATEGORY_ID = 8;
const MAX_CANON_DEPTH = 32;

const KEY_OPTIONS = new Set([
  "activeSelfModifierEffectsByItemID",
  "additionalAttributeModifierEntries",
  "additionalLocationModifierSources",
  "character",
  "includeActiveImplantModifiers",
  "itemAttributeOverrides",
  "itemModifierEntries",
  "moduleStates",
  "ownedItems",
  "pilotSecurityStatus",
  "rawHullBonusesWithoutSkills",
  "requiredItemIDs",
  "syntheticHullWeapons",
  "withoutHostEffects",
]);

const IGNORED_OPTIONS = new Set([
  "assumeActiveShipModules",
  "baseAttributeOverrides",
  "characterAttributes",
  "fittedItems",
  "hiddenModifierItems",
  "nativeNpc",
  "passiveAttributeMemo",
  "passiveFittingCache",
  "skillMap",
]);

const READ_METHODS = new Set(["getValue", "getValueWith", "getAttributes", "hasModifiers", "explain"]);
const BYPASS_REASONS = ["character", "implants", "option", "keyError"];

const CONTEXT_FIELDS = Object.freeze([
  "baseAttributeOverrides", "charID", "dogmaFittedItems", "hiddenModifierItems",
  "isStructureHost", "shipID", "shipTypeID", "skillMap",
]);
const GRAPH_REQUIRED_METHODS = Object.freeze([...READ_METHODS, "setItemState", "items"]);
const BUILDER_HEADER = "function buildFitGraphFromContext(context, options";
const GRAPH_HEADER = "function createDogmaGraph(";

function functionBody(text, header) {
  const start = String(text || "").indexOf(header);
  if (start < 0) return null;
  const close = /\r?\n\}\r?\n/g;
  close.lastIndex = start;
  const match = close.exec(text);
  return match ? text.slice(start, match.index) : null;
}

function memberNames(body, objectName) {
  const names = new Set();
  const pattern = new RegExp(`(?<![\\w$])(?<!(?<!\\.\\.)\\.)${objectName}\\.([A-Za-z_$][\\w$]*)`, "g");
  for (const match of body.matchAll(pattern)) names.add(match[1]);
  return [...names].sort();
}

function compareNames(label, found, expected, problems) {
  const extra = found.filter((name) => !expected.includes(name));
  const missing = expected.filter((name) => !found.includes(name));
  if (extra.length > 0) problems.push(`${label} added: ${extra.join(",")}`);
  if (missing.length > 0) problems.push(`${label} removed: ${missing.join(",")}`);
}

function censusFitGraphSource({ fitGraphText, graphText }) {
  const problems = [];
  const builder = functionBody(fitGraphText, BUILDER_HEADER);
  if (!builder) {
    problems.push("buildFitGraphFromContext not found");
  } else {
    for (const name of ["options", "context"]) {
      if (new RegExp(`(?<![\\w$.])${name}\\s*\\[|\\.\\.\\.${name}(?![\\w$.])|\\}\\s*=\\s*${name}(?![\\w$.])`).test(builder)) {
        problems.push(`${name} read as a whole`);
      }
    }
    compareNames("options", memberNames(builder, "options"), [...KEY_OPTIONS].sort(), problems);
    compareNames("context", memberNames(builder, "context"), [...CONTEXT_FIELDS], problems);
  }
  const graph = functionBody(graphText, GRAPH_HEADER);
  const returned = graph && /\n {2}return \{([^}]*)\};?\s*$/.exec(graph);
  if (!returned) {
    problems.push("createDogmaGraph return not found");
  } else {
    const methods = returned[1].split(",").map((part) => part.split(":")[0].trim()).filter(Boolean);
    const missing = GRAPH_REQUIRED_METHODS.filter((name) => !methods.includes(name));
    if (missing.length > 0) problems.push(`graph removed: ${missing.join(",")}`);
  }
  return { ok: problems.length === 0, problems };
}

function unkeyable(what) {
  const error = new Error(`fitGraphCache: value cannot be keyed (${what})`);
  error.code = "UNKEYABLE";
  return error;
}

function canon(value, ordered = false, depth = 0) {
  if (depth > MAX_CANON_DEPTH) throw unkeyable("depth");
  if (value === null) return "z";
  if (value === undefined) return "u";
  switch (typeof value) {
    case "number": return Object.is(value, -0) ? "n0" : `n${value}`;
    case "string": return JSON.stringify(value);
    case "boolean": return value ? "t" : "f";
    case "bigint": return `b${value}`;
    case "object": break;
    default: throw unkeyable(typeof value);
  }
  const next = depth + 1;
  if (Array.isArray(value)) return `[${value.map((entry) => canon(entry, false, next)).join(",")}]`;
  if (value instanceof Map) {
    const parts = [];
    for (const [key, entry] of value) parts.push(`${canon(key, false, next)}>${canon(entry, false, next)}`);
    if (!ordered) parts.sort();
    return `M{${parts.join(",")}}`;
  }
  if (value instanceof Set) {
    const parts = [];
    for (const entry of value) parts.push(canon(entry, false, next));
    if (!ordered) parts.sort();
    return `S{${parts.join(",")}}`;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw unkeyable("class instance");
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canon(value[key], false, next)}`).join(",")}}`;
}

function skillLevel(record) {
  return Math.max(0, Math.trunc(Number(
    record && (record.effectiveSkillLevel ?? record.trainedSkillLevel ?? record.skillLevel),
  ) || 0));
}

function createFitGraphCache(deps) {
  const fitting = deps.fitting;
  const cfg = deps.config;
  const now = typeof deps.now === "function" ? deps.now : () => performance.now();
  const log = typeof deps.log === "function" ? deps.log : () => {};

  const entries = new Map();
  const keysByHost = new Map();
  const skillFingerprints = new WeakMap();
  let state = "armed";
  let disabledReason = null;
  let verifyCountdown = Math.max(1, Math.trunc(cfg.verifySample) || 1);
  let window = emptyWindow();

  function emptyWindow() {
    return {
      hits: 0, builds: 0, resolves: 0, detach: 0, evictions: 0,
      bypass: { character: 0, implants: 0, option: 0, keyError: 0 },
      unknownOptions: new Set(), keyMicrosTotal: 0, keyCount: 0, verifyOk: 0, verifyMismatch: 0,
    };
  }

  function itemText(item, online) {
    return `${canon(item.itemID)}:${canon(item.typeID)}:${canon(item.flagID)}:${canon(item.categoryID)}:` +
      `${online ? 1 : 0}:${canon(item.customInfo)}`;
  }

  function skillText(skillMap) {
    if (!(skillMap instanceof Map)) throw unkeyable("skillMap");
    const known = skillFingerprints.get(skillMap);
    if (known && known.size === skillMap.size) return known.text;
    const parts = [];
    for (const [skillTypeID, record] of skillMap) parts.push(`${canon(skillTypeID)}=${skillLevel(record)}`);
    const text = `${skillMap.size}#${parts.join(",")}`;
    skillFingerprints.set(skillMap, { size: skillMap.size, text });
    return text;
  }

  function normalizeStates(moduleStates, restById) {
    const out = new Map();
    if (!(moduleStates instanceof Map)) return out;
    for (const [itemID, moduleState] of moduleStates) {
      if (!moduleState || !restById.has(itemID) || restById.get(itemID) === moduleState) continue;
      out.set(itemID, moduleState);
    }
    return out;
  }

  function statesText(states) {
    const parts = [];
    for (const [itemID, moduleState] of states) parts.push(`${canon(itemID)}=${canon(moduleState)}`);
    return parts.sort().join(",");
  }

  function precheck(context, options) {
    for (const name of Object.keys(options)) {
      if (!KEY_OPTIONS.has(name) && !IGNORED_OPTIONS.has(name)) return { reason: "option", option: name };
    }
    if (options.character) return { reason: "character" };
    if (!context.isStructureHost && options.includeActiveImplantModifiers !== false && context.charID > 0) {
      return { reason: "implants" };
    }
    return null;
  }

  function computeKey(context, options) {
    if (!context || typeof context !== "object") return { ok: false, reason: "keyError" };
    const opts = options && typeof options === "object" ? options : {};
    const refusal = precheck(context, opts);
    if (refusal) return { ok: false, ...refusal };

    const structure = Boolean(context.isStructureHost);
    const required = opts.requiredItemIDs instanceof Set ? opts.requiredItemIDs : null;
    const inSlot = (item) => (required && required.has(item && item.itemID)) ||
      (Number(item && item.categoryID) === CHARGE_CATEGORY_ID
        ? fitting.isShipFittingFlag(item.flagID)
        : fitting.isFittedModuleItem(item));
    const restById = new Map();
    const itemParts = [];
    for (const item of [...context.dogmaFittedItems.filter(inSlot), ...context.hiddenModifierItems]) {
      const online = fitting.isEffectivelyOnlineModule(item);
      if (Number(item && item.categoryID) !== CHARGE_CATEGORY_ID) restById.set(item.itemID, online ? "online" : "offline");
      itemParts.push(itemText(item, online));
    }
    const ownedParts = [];
    for (const owned of Array.isArray(opts.ownedItems) ? opts.ownedItems : []) {
      if (!owned || !owned.item) continue;
      ownedParts.push(`${owned.kind === "fighter" ? "F" : "D"}${itemText(owned.item, false)}`);
    }
    const mapOrDash = (value, ordered) => (value instanceof Map ? canon(value, ordered) : "-");
    const security = Number(opts.pilotSecurityStatus);
    const base = [
      canon(context.shipID), canon(context.shipTypeID), structure ? "S" : "H", opts.withoutHostEffects === true ? "W" : "w",
      canon(context.baseAttributeOverrides),
      !structure && Number.isFinite(security) ? canon(security) : "-",
      itemParts.join(";"),
      ownedParts.join(";"),
      mapOrDash(opts.syntheticHullWeapons, false),
      mapOrDash(opts.itemAttributeOverrides, false),
      mapOrDash(opts.activeSelfModifierEffectsByItemID, false),
      Array.isArray(opts.additionalAttributeModifierEntries) ? canon(opts.additionalAttributeModifierEntries) : "-",
      mapOrDash(opts.itemModifierEntries, true),
      !structure && Array.isArray(opts.additionalLocationModifierSources) ? canon(opts.additionalLocationModifierSources) : "-",
      opts.rawHullBonusesWithoutSkills === true ? "R" : "r",
      skillText(context.skillMap),
    ].join("|");
    const states = normalizeStates(opts.moduleStates, restById);
    return { ok: true, base, states, restById, key: `${base}|${statesText(states)}`, hostID: context.shipID };
  }

  function timedKey(context, options) {
    const started = now();
    try {
      return computeKey(context, options);
    } catch (error) {
      return { ok: false, reason: "keyError", detail: error && error.message };
    } finally {
      window.keyMicrosTotal += (now() - started) * 1000;
      window.keyCount += 1;
    }
  }

  function buildKey(context, options) {
    const info = timedKey(context, options);
    return info.ok ? { ok: true, key: info.key, hostID: info.hostID } : { ok: false, reason: info.reason };
  }

  function forget(key) {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    const hostKeys = keysByHost.get(entry.hostID);
    if (hostKeys) {
      hostKeys.delete(key);
      if (hostKeys.size === 0) keysByHost.delete(entry.hostID);
    }
  }

  function touch(key, entry) {
    entries.delete(key);
    entries.set(key, entry);
    const hostKeys = keysByHost.get(entry.hostID);
    hostKeys.delete(key);
    hostKeys.add(key);
  }

  function store(key, hostID, graph, characterItemID) {
    let hostKeys = keysByHost.get(hostID);
    while (hostKeys && hostKeys.size >= cfg.perHostMax) {
      forget(hostKeys.values().next().value);
      window.evictions += 1;
      hostKeys = keysByHost.get(hostID);
    }
    while (entries.size >= cfg.maxEntries) {
      forget(entries.keys().next().value);
      window.evictions += 1;
    }
    entries.set(key, { hostID, graph, characterItemID });
    if (!keysByHost.has(hostID)) keysByHost.set(hostID, new Set());
    keysByHost.get(hostID).add(key);
  }

  function sameGraph(cached, fresh) {
    const cachedIDs = [...cached.items.keys()];
    const freshIDs = [...fresh.items.keys()];
    if (!isDeepStrictEqual(cachedIDs, freshIDs)) return false;
    return freshIDs.every((itemID) => isDeepStrictEqual(cached.getAttributes(itemID), fresh.getAttributes(itemID)));
  }

  function verifyHit(entry, buildFresh) {
    verifyCountdown -= 1;
    if (verifyCountdown > 0) return null;
    verifyCountdown = Math.max(1, Math.trunc(cfg.verifySample) || 1);
    const fresh = buildFresh();
    if (sameGraph(entry.graph, fresh.graph)) {
      window.verifyOk += 1;
      return null;
    }
    window.verifyMismatch += 1;
    disable("stale");
    return fresh;
  }

  function lookup(info, buildFresh) {
    if (state !== "armed") {
      const built = buildFresh();
      return { graph: built.graph, characterItemID: built.characterItemID, shared: false };
    }
    const entry = entries.get(info.key);
    if (entry) {
      window.hits += 1;
      touch(info.key, entry);
      if (cfg.verify) {
        const fresh = verifyHit(entry, buildFresh);
        if (fresh) return { graph: fresh.graph, characterItemID: fresh.characterItemID, shared: false };
      }
      return { graph: entry.graph, characterItemID: entry.characterItemID, shared: true };
    }
    const built = buildFresh();
    window.builds += 1;
    if (state === "armed") store(info.key, info.hostID, built.graph, built.characterItemID);
    return { graph: built.graph, characterItemID: built.characterItemID, shared: true };
  }

  function createSession(original, thisArg, context, options, info, found) {
    const session = {
      graph: found.graph,
      states: info.states,
      statesText: statesText(info.states),
      overlay: new Map(),
      detached: false,
    };
    const optionsWith = (states) => ({ ...(options || {}), moduleStates: states });
    const mergedStates = () => {
      const merged = new Map(session.states);
      for (const [itemID, moduleState] of session.overlay) merged.set(itemID, moduleState);
      return merged;
    };

    function current() {
      if (session.detached || session.overlay.size === 0) return session.graph;
      const states = normalizeStates(mergedStates(), info.restById);
      const text = statesText(states);
      if (text === session.statesText) {
        session.overlay.clear();
        return session.graph;
      }
      window.resolves += 1;
      const resolved = lookup({ key: `${info.base}|${text}`, hostID: info.hostID },
        () => original.call(thisArg, context, optionsWith(states)));
      session.overlay.clear();
      session.graph = resolved.graph;
      session.states = states;
      session.statesText = text;
      if (!resolved.shared) session.detached = true;
      return session.graph;
    }

    function detach() {
      if (session.detached) return session.graph;
      const built = original.call(thisArg, context, optionsWith(mergedStates()));
      session.graph = built.graph;
      session.overlay.clear();
      session.detached = true;
      window.detach += 1;
      return session.graph;
    }

    function setItemState(itemID, moduleState) {
      if (session.detached) return session.graph.setItemState(itemID, moduleState);
      const item = session.graph.items.get(itemID);
      if (!item) return undefined;
      if (item.kind !== "module" || !moduleState) return detach().setItemState(itemID, moduleState);
      const target = session.overlay.has(itemID) ? session.overlay.get(itemID) : item.state;
      if (target === moduleState) return undefined;
      if (item.state === moduleState) session.overlay.delete(itemID);
      else session.overlay.set(itemID, moduleState);
      return undefined;
    }

    const facade = {};
    for (const name of Object.keys(found.graph)) {
      if (name === "items") continue;
      if (typeof found.graph[name] !== "function") {
        Object.defineProperty(facade, name, { enumerable: true, get: () => current()[name] });
      } else if (name === "setItemState") {
        facade.setItemState = setItemState;
      } else if (READ_METHODS.has(name)) {
        facade[name] = (...args) => current()[name](...args);
      } else {
        facade[name] = (...args) => detach()[name](...args);
      }
    }
    // Item membership never depends on module states, so has/keys/size skip resolving pending state flips.
    const itemsView = Object.freeze({
      has: (itemID) => session.graph.items.has(itemID),
      keys: () => session.graph.items.keys(),
      get size() { return session.graph.items.size; },
      get: (itemID) => current().items.get(itemID),
      values: () => current().items.values(),
      entries: () => current().items.entries(),
      forEach: (callback, callbackThis) => current().items.forEach(callback, callbackThis),
      [Symbol.iterator]: () => current().items[Symbol.iterator](),
    });
    Object.defineProperty(facade, "items", { enumerable: true, value: itemsView });
    return facade;
  }

  function wrap(original) {
    return function fitGraphCacheWrapped(context, options) {
      if (state !== "armed") return original.apply(this, arguments);
      const info = timedKey(context, options);
      if (!info.ok) {
        window.bypass[info.reason] += 1;
        if (info.option) window.unknownOptions.add(info.option);
        return original.apply(this, arguments);
      }
      if (cfg.dryRun) {
        if (entries.has(info.key)) {
          window.hits += 1;
          touch(info.key, entries.get(info.key));
        } else {
          window.builds += 1;
          store(info.key, info.hostID, null, null);
        }
        return original.apply(this, arguments);
      }
      const thisArg = this;
      const found = lookup(info, () => original.call(thisArg, context, options));
      if (!found.shared) return { graph: found.graph, context, characterItemID: found.characterItemID };
      let facade;
      try {
        facade = createSession(original, thisArg, context, options, info, found);
      } catch (error) {
        disable("error", error && error.message);
        return original.apply(this, arguments);
      }
      return { graph: facade, context, characterItemID: found.characterItemID };
    };
  }

  function clear() {
    entries.clear();
    keysByHost.clear();
  }

  function disable(reason, detail) {
    if (state === "disabled") return;
    state = "disabled";
    disabledReason = reason;
    clear();
    log(`fitGraphCache: disabled reason=${reason}${detail ? ` detail=${detail}` : ""}`);
  }

  function status() {
    return { state, disabledReason };
  }

  function stats() {
    return {
      ...window,
      bypass: { ...window.bypass },
      unknownOptions: new Set(window.unknownOptions),
      entries: entries.size,
      state,
      disabledReason,
    };
  }

  function drainStatsLines() {
    const w = window;
    window = emptyWindow();
    const lookups = w.hits + w.builds;
    const hitRate = lookups > 0 ? ((w.hits / lookups) * 100).toFixed(1) : "0.0";
    const names = [...w.unknownOptions].sort().join("|");
    const bypass = BYPASS_REASONS.map((reason) => (
      reason === "option" ? `option:${w.bypass.option}${names ? `(${names})` : ""}` : `${reason}:${w.bypass[reason]}`
    )).join(",");
    const keyMicrosAvg = w.keyCount > 0 ? (w.keyMicrosTotal / w.keyCount).toFixed(1) : "0.0";
    return [`fitGraphCache: state=${state}${disabledReason ? `:${disabledReason}` : ""} hits=${w.hits} builds=${w.builds} ` +
      `hitRate=${hitRate}% entries=${entries.size} evictions=${w.evictions} resolves=${w.resolves} detach=${w.detach} ` +
      `bypass=${bypass} keyMicrosAvg=${keyMicrosAvg} verify=ok:${w.verifyOk}/mismatch:${w.verifyMismatch}`];
  }

  return { wrap, buildKey, stats, drainStatsLines, disable, status, clear };
}

module.exports = {
  createFitGraphCache, canon, censusFitGraphSource, KEY_OPTIONS, IGNORED_OPTIONS, READ_METHODS, CONTEXT_FIELDS,
};
