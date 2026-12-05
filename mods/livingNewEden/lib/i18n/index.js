"use strict";

const path = require("node:path");
const helper = require("../i18n.js");

const CATALOG_DIR = path.join(__dirname, "..", "..", "i18n");
const METRIC_OF = Object.freeze({
  fallback: "i18n.fallback",
  missingKey: "i18n.missingKey",
  missingParam: "i18n.missingParam",
});

function isObj(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function telemetryOf(telemetry) {
  try {
    const t = typeof telemetry === "function" ? telemetry() : telemetry;
    return t && typeof t.count === "function" ? t : null;
  } catch (_err) {
    return null;
  }
}

function languageIdOf(x, adapter) {
  if (typeof x === "string") return x;
  if (!isObj(x)) return null;
  if (Object.prototype.hasOwnProperty.call(x, "lang")) return typeof x.lang === "string" ? x.lang : null;
  if (adapter && typeof adapter.languageOfSession === "function") {
    try {
      return adapter.languageOfSession(x);
    } catch (_err) {
      return null;
    }
  }
  return typeof x.languageID === "string" ? x.languageID : null;
}

function createLneI18n(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const dir = typeof o.dir === "string" && o.dir !== "" ? o.dir : CATALOG_DIR;
  const cfg = isObj(o.cfg) ? o.cfg : {};
  const env = isObj(o.env) ? o.env : {};
  const adapter = o.adapter || null;
  const modOverride = isObj(cfg.i18n) && typeof cfg.i18n.language === "string" ? cfg.i18n.language : null;
  const globalOverride = typeof env.EVEJS_MODS_LANGUAGE === "string" ? env.EVEJS_MODS_LANGUAGE : null;
  const loaded = isObj(o.catalog) ? { ok: true, catalog: o.catalog, problems: [] } : helper.loadCatalog(dir);
  const onFallback = (event) => {
    const t = telemetryOf(o.telemetry);
    const name = event && METRIC_OF[event.kind];
    if (t && name) t.count(name, 1);
  };
  const core = helper.createI18n({ catalog: loaded.ok ? loaded.catalog : { en: new Map() }, onFallback });

  const resolve = (sessionLanguageID) => helper.resolveLanguage({ modOverride, globalOverride, sessionLanguageID });
  const forSession = (x) => resolve(languageIdOf(x, adapter));
  const forCharacter = (characterId) => {
    let raw = null;
    try {
      if (adapter && typeof adapter.languageOfCharacter === "function") raw = adapter.languageOfCharacter(characterId);
    } catch (_err) {
      raw = null;
    }
    return resolve(raw);
  };
  const shared = () => resolve(null);
  const t = (lang, key, params) => core.t(lang, key, params);
  const tn = (lang, key, count, params) => core.tn(lang, key, count, params);
  const localizedText = (value, lang) => helper.localizedText(value, lang);
  const valueIn = (lang, key) => {
    const table = loaded.ok ? loaded.catalog[lang] : null;
    let value;
    if (table instanceof Map) value = table.get(key);
    else if (isObj(table) && Object.prototype.hasOwnProperty.call(table, key)) value = table[key];
    return typeof value === "string" ? value : null;
  };
  const template = (lang, key) => {
    const l = helper.LANGUAGES.includes(lang) ? lang : "en";
    const own = valueIn(l, key);
    if (own !== null) return own;
    const base = valueIn("en", key);
    if (base === null) {
      onFallback({ kind: "missingKey", lang: l, key });
      return String(key);
    }
    if (l !== "en") onFallback({ kind: "fallback", lang: l, key });
    return base;
  };
  const texts = (lang) => {
    const l = helper.LANGUAGES.includes(lang) ? lang : "en";
    return Object.freeze({
      lang: l,
      t: (key, params) => core.t(l, key, params),
      tn: (key, count, params) => core.tn(l, key, count, params),
      has: (key) => core.has(key),
    });
  };
  const clientCache = new Map();
  const clientTexts = (lang, prefix) => {
    const table = loaded.ok && lang !== "en" ? loaded.catalog[lang] : null;
    if (!(table instanceof Map) || typeof prefix !== "string" || prefix === "") return {};
    const cacheKey = `${lang}:${prefix}`;
    if (clientCache.has(cacheKey)) return clientCache.get(cacheKey);
    const out = {};
    for (const [key, value] of table) {
      if (key.startsWith(prefix) && typeof value === "string" && value !== "") out[key] = value;
    }
    clientCache.set(cacheKey, Object.freeze(out));
    return clientCache.get(cacheKey);
  };

  return Object.freeze({
    ok: loaded.ok === true,
    reason: loaded.ok ? null : loaded.reason,
    detail: loaded.ok ? null : loaded.detail || null,
    problems: loaded.ok ? loaded.problems : [],
    forSession,
    forCharacter,
    shared,
    t,
    tn,
    localizedText,
    template,
    texts,
    clientTexts,
    stats: () => core.stats(),
  });
}

let builtin = null;

function builtinI18n() {
  if (builtin === null) builtin = createLneI18n({ dir: CATALOG_DIR });
  return builtin;
}

function facadeOf(i18n) {
  return i18n && typeof i18n.texts === "function" && typeof i18n.forSession === "function" ? i18n : builtinI18n();
}

function textsFor(i18n, ctx) {
  const f = facadeOf(i18n);
  return f.texts(f.forSession(ctx === undefined ? null : ctx));
}

function textsOfLang(i18n, lang) {
  return facadeOf(i18n).texts(typeof lang === "string" ? lang : "en");
}

function clientTextsFor(i18n, characterId, prefix) {
  const f = facadeOf(i18n);
  if (typeof f.clientTexts !== "function") return {};
  return f.clientTexts(f.forCharacter(characterId), prefix);
}

module.exports = { CATALOG_DIR, createLneI18n, builtinI18n, textsFor, textsOfLang, clientTextsFor };
