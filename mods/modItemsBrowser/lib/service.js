"use strict";

const { parseOwners, modInfoFrom } = require("./catalog/owners");
const { buildIndex } = require("./catalog/index");
const { kindOf } = require("./catalog/kinds");
const { MAX_TEXT_LENGTH, queryPage, itemDetail } = require("./catalog/query");
const { characterOf, createRateLimit } = require("./adapter/rpcGuards");

const DEFAULT_LANG = "en";
const MAX_FILTER_STRING_LENGTH = 64;
const FILTER_SPEC = Object.freeze({
  mod: "string",
  kind: "string",
  text: "text",
  category: "int",
  group: "int",
  page: "int",
  activeOnly: "bool",
  labels: "bool",
});

function langOf(session) {
  return String((session && session.languageID) || "EN").slice(0, 2).toLowerCase();
}

function entriesOf(input) {
  if (input === null || input === undefined) return [];
  if (input instanceof Map) return [...input.entries()];
  if (typeof input === "object" && !Array.isArray(input)) return Object.entries(input);
  return null;
}

function validateFilter(input) {
  const entries = entriesOf(input);
  if (entries === null) return { ok: false, reason: "BAD_FILTER" };
  const filter = {};
  for (const [key, value] of entries) {
    const type = Object.prototype.hasOwnProperty.call(FILTER_SPEC, key) ? FILTER_SPEC[key] : null;
    if (type === null || value === null || value === undefined) continue;
    if (type === "bool" && typeof value !== "boolean") return { ok: false, reason: "BAD_FILTER", field: key };
    if (type === "int" && !(Number.isSafeInteger(value) && value >= 0)) {
      return { ok: false, reason: "BAD_FILTER", field: key };
    }
    if (type === "string" && !(typeof value === "string" && value.length <= MAX_FILTER_STRING_LENGTH)) {
      return { ok: false, reason: "BAD_FILTER", field: key };
    }
    if (type === "text" && !(typeof value === "string" && value.length <= MAX_TEXT_LENGTH)) {
      return { ok: false, reason: "BAD_FILTER", field: key };
    }
    filter[key] = value;
  }
  return { ok: true, filter };
}

function labelsFor(i18n, lang) {
  const en = (i18n && i18n.en) || {};
  const own = lang !== DEFAULT_LANG && i18n && i18n[lang] ? i18n[lang] : {};
  const merged = {};
  for (const section of new Set([...Object.keys(en), ...Object.keys(own)])) {
    merged[section] = { ...(en[section] || {}), ...(own[section] || {}) };
  }
  return merged;
}

function createBrowserService(deps) {
  const { config, source, scan } = deps;
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const i18n = deps.i18n || {};
  const log = deps.log || { log() {}, logError() {} };
  const admitPage = createRateLimit(config.rpcMinIntervalMs);
  const admitItem = createRateLimit(config.rpcMinIntervalMs);
  const admitReport = createRateLimit(config.rpcMinIntervalMs);
  const counters = { page: 0, item: 0, report: 0, rateLimited: 0, refused: {} };
  const catalogStats = { types: 0, packs: 0, unownedPacks: 0, buildMs: 0 };
  let index = null;
  let scanned = null;

  function say(level, line, err) {
    try {
      if (level === "error") log.logError(line, err);
      else log.log(line);
    } catch (_ignored) {
    }
  }

  function refuse(refusal) {
    counters.refused[refusal.reason] = (counters.refused[refusal.reason] || 0) + 1;
    return refusal;
  }

  function scanOnce() {
    if (scanned !== null) return scanned;
    const result = scan();
    const ownersText = result && result.owners;
    let parsed = ownersText && ownersText.ok ? parseOwners(ownersText.text) : ownersText;
    if (!parsed || !parsed.ok) {
      say("log", `owners: ${(parsed && parsed.detail) || "unreadable"} - every pack listed under customTypes`);
      parsed = { ok: true, owners: new Map() };
    }
    scanned = { owners: parsed.owners, modInfo: modInfoFrom(result && result.manifests, result && result.loadedIds) };
    return scanned;
  }

  function ensureIndex() {
    if (index !== null) return { ok: true, index };
    const started = now();
    const catalog = source.readCatalog();
    if (!catalog || catalog.ok !== true) return { ok: false, reason: (catalog && catalog.reason) || "INTERNAL" };
    const { owners, modInfo } = scanOnce();
    const built = buildIndex(catalog, owners, modInfo, kindOf, { maxTypes: config.maxCatalogTypes });
    index = built;
    catalogStats.types = built.rows.length;
    catalogStats.packs = built.packs.length;
    catalogStats.unownedPacks = built.unownedPacks.length;
    catalogStats.buildMs = Math.max(0, now() - started);
    say("log", `catalog: ${built.rows.length} types from ${built.packs.length} packs (${built.unownedPacks.length}`
      + ` packs without an owner entry, ${built.rejected.length} refused by customTypes)`);
    if (built.unownedPacks.length > 0) say("log", `catalog: packs without an owner entry: ${built.unownedPacks.join(", ")}`);
    if (built.truncated) {
      say("log", `catalog: ${built.sourceCount} types exceed maxCatalogTypes=${config.maxCatalogTypes} - list cut`);
    }
    return { ok: true, index };
  }

  function admitted(admit, session) {
    const characterID = characterOf(session);
    if (!characterID) return refuse({ ok: false, reason: "NO_CHARACTER" });
    const gate = admit(characterID, now());
    if (!gate.ok) {
      counters.rateLimited += 1;
      return { ok: false, reason: "RATE_LIMIT", retryMs: gate.retryMs };
    }
    return { ok: true };
  }

  function getPage(session, rawFilter) {
    const lang = langOf(session);
    const checked = validateFilter(rawFilter);
    const wantsLabels = checked.ok && checked.filter.labels === true;
    const withLabels = (result) => (wantsLabels ? { ...result, labels: labelsFor(i18n, lang) } : result);
    if (!checked.ok) return refuse(checked);
    const gate = admitted(admitPage, session);
    if (!gate.ok) return withLabels(gate);
    counters.page += 1;
    const ready = ensureIndex();
    if (!ready.ok) return withLabels(refuse(ready));
    const page = queryPage(ready.index, checked.filter, lang, config.pageSize, config.maxFacetEntries);
    if (!page.ok) return withLabels(refuse(page));
    return withLabels({ ...page, code: ready.index.code });
  }

  function getItem(session, typeId) {
    const gate = admitted(admitItem, session);
    if (!gate.ok) return gate;
    counters.item += 1;
    if (!Number.isSafeInteger(typeId) || typeId <= 0) return refuse({ ok: false, reason: "BAD_INPUT" });
    const ready = ensureIndex();
    if (!ready.ok) return refuse(ready);
    if (!ready.index.byTypeID.has(typeId)) return refuse({ ok: false, reason: "UNKNOWN_TYPE" });
    const read = source.readType(typeId);
    if (!read || read.ok !== true) return refuse({ ok: false, reason: (read && read.reason) || "INTERNAL" });
    const detail = itemDetail(ready.index, read.type, langOf(session));
    return detail.ok ? detail : refuse(detail);
  }

  function report(session) {
    const gate = admitted(admitReport, session);
    if (!gate.ok) return gate;
    counters.report += 1;
    return { ok: true };
  }

  function stats() {
    return {
      catalog: { ...catalogStats, ready: index !== null },
      rpc: { page: counters.page, item: counters.item, report: counters.report,
        rateLimited: counters.rateLimited, refused: { ...counters.refused } },
    };
  }

  return Object.freeze({ getPage, getItem, report, stats });
}

module.exports = { FILTER_SPEC, langOf, validateFilter, labelsFor, createBrowserService };
