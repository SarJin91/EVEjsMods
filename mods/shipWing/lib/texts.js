"use strict";

const path = require("node:path");
const i18nLib = require("./i18n");

const I18N_DIR = path.join(__dirname, "..", "i18n");
const CLIENT_PREFIX = "client.wing.";

function createTexts({ dir = I18N_DIR, language = "auto", globalLanguage = null, onFallback } = {}) {
  const loaded = i18nLib.loadCatalog(dir);
  const catalog = loaded.ok ? loaded.catalog : { en: new Map() };
  const i18n = i18nLib.createI18n({ catalog, onFallback });
  const clientCache = new Map();

  function langOf(sessionOrLanguage) {
    const raw = sessionOrLanguage !== null && typeof sessionOrLanguage === "object"
      ? sessionOrLanguage.languageID : sessionOrLanguage;
    return i18nLib.resolveLanguage({ modOverride: language, globalOverride: globalLanguage, sessionLanguageID: raw });
  }

  function clientTexts(lang) {
    if (!loaded.ok || lang === "en" || !(catalog[lang] instanceof Map)) return {};
    if (clientCache.has(lang)) return clientCache.get(lang);
    const out = {};
    for (const [key, value] of catalog[lang]) {
      if (key.startsWith(CLIENT_PREFIX) && typeof value === "string") out[key] = value;
    }
    clientCache.set(lang, out);
    return out;
  }

  return {
    ok: loaded.ok,
    reason: loaded.ok ? null : loaded.reason,
    detail: loaded.ok ? null : loaded.detail,
    problems: loaded.ok ? loaded.problems : [],
    t: i18n.t,
    tn: i18n.tn,
    stats: i18n.stats,
    langOf,
    clientTexts,
  };
}

let current = null;

function texts() {
  if (current === null) current = createTexts();
  return current;
}

function configureTexts(options) {
  current = createTexts(options);
  return current;
}

module.exports = { I18N_DIR, CLIENT_PREFIX, createTexts, texts, configureTexts };
