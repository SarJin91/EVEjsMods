"use strict";

const fs = require("node:fs");
const path = require("node:path");

const I18N_HELPER_VERSION = 1;
const LANGUAGES = Object.freeze(["en", "pl", "de", "fr", "ru", "zh_CN", "ja", "ko", "nl"]);
const KEY_RE = /^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9_]+)+$/;
const PLACEHOLDER_RE = /\{\{|\}\}|\{([a-zA-Z][a-zA-Z0-9]*)\}/g;
const PLURAL_CATEGORIES = Object.freeze(["zero", "one", "two", "few", "many", "other"]);
const PLURAL_EXTRA = Object.freeze({ pl: Object.freeze(["few", "many"]), ru: Object.freeze(["few", "many"]) });
const MANIFEST_TEXT_MAX = 4096;
const MANIFEST_MAP_MAX_ENTRIES = 32;
const MANIFEST_MAP_KEY_MAX = 16;
const HEADER_LIMITS = Object.freeze({ displayName: 100, description: 1000 });

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function own(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function normalizeLanguage(raw) {
  try {
    if (typeof raw !== "string") return null;
    const text = raw.trim().toLowerCase().replace(/-/g, "_");
    if (text === "") return null;
    if (text === "zh" || text.startsWith("zh_")) return "zh_CN";
    const match = /^([a-z]{2})(?:_[a-z0-9]+)*$/.exec(text);
    if (!match) return null;
    return LANGUAGES.includes(match[1]) ? match[1] : null;
  } catch (_error) {
    return null;
  }
}

function bcp47(lang) {
  return String(lang).replace(/_/g, "-");
}

function overrideOf(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text === "" || text.toLowerCase() === "auto") return null;
  return normalizeLanguage(text);
}

function resolveLanguage({ modOverride, globalOverride, sessionLanguageID } = {}) {
  try {
    return overrideOf(modOverride) || overrideOf(globalOverride) || normalizeLanguage(sessionLanguageID) || "en";
  } catch (_error) {
    return "en";
  }
}

function parseCatalogFile(text) {
  const body = String(text).charCodeAt(0) === 0xfeff ? String(text).slice(1) : String(text);
  const doc = JSON.parse(body);
  if (!isPlainObject(doc)) throw new Error("root is not an object");
  return doc;
}

function loadCatalog(dir, opts = {}) {
  const options = isPlainObject(opts) ? opts : {};
  const read = typeof options.readFileSync === "function" ? options.readFileSync : fs.readFileSync;
  const languages = Array.isArray(options.languages) ? options.languages : LANGUAGES;
  const problems = [];
  const fileOf = (lang) => path.join(String(dir), `${lang}.json`);
  let enDoc;
  try {
    let text;
    try {
      text = read(fileOf("en"), "utf8");
    } catch (error) {
      return { ok: false, reason: "I18N_EN_MISSING", detail: String((error && error.code) || (error && error.message) || error) };
    }
    try {
      enDoc = parseCatalogFile(text);
    } catch (error) {
      return { ok: false, reason: "I18N_EN_INVALID", detail: String((error && error.message) || error) };
    }
    const en = new Map();
    for (const [key, value] of Object.entries(enDoc)) {
      if (typeof value !== "string") {
        return { ok: false, reason: "I18N_EN_INVALID", detail: `en.json ${key}: value is not a string` };
      }
      en.set(key, value);
    }
    const catalog = { en };
    for (const lang of languages) {
      if (lang === "en") continue;
      let doc;
      try {
        doc = parseCatalogFile(read(fileOf(lang), "utf8"));
      } catch (error) {
        problems.push(`${lang}.json skipped: ${String((error && error.code) || (error && error.message) || error)}`);
        continue;
      }
      const map = new Map();
      for (const [key, value] of Object.entries(doc)) {
        if (!en.has(key)) {
          problems.push(`${lang}.json ${key}: key not in en.json - ignored`);
          continue;
        }
        if (value !== null && typeof value !== "string") {
          problems.push(`${lang}.json ${key}: value is not a string or null - ignored`);
          continue;
        }
        map.set(key, value);
      }
      catalog[lang] = map;
    }
    return { ok: true, catalog, problems };
  } catch (error) {
    return { ok: false, reason: "I18N_EN_INVALID", detail: String((error && error.message) || error) };
  }
}

function entriesOf(map) {
  if (map instanceof Map) return [...map.entries()];
  if (isPlainObject(map)) return Object.entries(map);
  return [];
}

function lookup(map, key) {
  if (map instanceof Map) return map.has(key) ? map.get(key) : undefined;
  if (isPlainObject(map) && own(map, key)) return map[key];
  return undefined;
}

function placeholdersOf(text) {
  const names = new Set();
  String(text).replace(PLACEHOLDER_RE, (match, name) => {
    if (name) names.add(name);
    return match;
  });
  return names;
}

function createI18n({ catalog, onFallback } = {}) {
  const cat = isPlainObject(catalog) ? catalog : {};
  const counters = { fallbacks: 0, missingKey: 0, missingParam: 0 };
  const en = cat.en;
  const notify = (event) => {
    if (typeof onFallback !== "function") return;
    try {
      onFallback(event);
    } catch (_error) {
      return;
    }
  };

  function format(text, params) {
    const values = isPlainObject(params) ? params : {};
    return String(text).replace(PLACEHOLDER_RE, (match, name) => {
      if (match === "{{") return "{";
      if (match === "}}") return "}";
      if (own(values, name) && values[name] !== undefined) return String(values[name]);
      counters.missingParam += 1;
      notify({ kind: "missingParam", key: null, param: name });
      return match;
    });
  }

  function pick(lang, key) {
    const value = lookup(cat[lang], key);
    if (typeof value === "string") return value;
    const base = lookup(en, key);
    if (typeof base !== "string") return undefined;
    if (lang !== "en") {
      counters.fallbacks += 1;
      notify({ kind: "fallback", lang, key });
    }
    return base;
  }

  function t(lang, key, params) {
    try {
      if (typeof lookup(en, key) !== "string") {
        counters.missingKey += 1;
        notify({ kind: "missingKey", lang, key });
        return String(key);
      }
      return format(pick(LANGUAGES.includes(lang) ? lang : "en", key), params);
    } catch (_error) {
      return String(key);
    }
  }

  function category(lang, count) {
    try {
      return new Intl.PluralRules(bcp47(lang)).select(Number(count));
    } catch (_error) {
      return "other";
    }
  }

  function tn(lang, key, count, params) {
    try {
      const language = LANGUAGES.includes(lang) ? lang : "en";
      const merged = { count, ...(isPlainObject(params) ? params : {}) };
      for (const candidate of [`${key}.${category(language, count)}`, `${key}.other`]) {
        const value = lookup(cat[language], candidate);
        if (typeof value === "string") return format(value, merged);
      }
      for (const candidate of [`${key}.${category("en", count)}`, `${key}.other`]) {
        const value = lookup(en, candidate);
        if (typeof value === "string") {
          if (language !== "en") {
            counters.fallbacks += 1;
            notify({ kind: "fallback", lang: language, key: candidate });
          }
          return format(value, merged);
        }
      }
      counters.missingKey += 1;
      notify({ kind: "missingKey", lang: language, key });
      return String(key);
    } catch (_error) {
      return String(key);
    }
  }

  function has(key) {
    return typeof lookup(en, key) === "string" || typeof lookup(en, `${key}.other`) === "string";
  }

  function stats() {
    return { ...counters };
  }

  return { t, tn, has, stats };
}

function localizedText(value, lang) {
  if (typeof value === "string") return value;
  if (!isPlainObject(value)) return "";
  if (typeof lang === "string" && typeof value[lang] === "string") return value[lang];
  if (typeof value.en === "string") return value.en;
  const first = Object.values(value).find((entry) => typeof entry === "string");
  return typeof first === "string" ? first : "";
}

function checkText(problems, where, value, { allowEmpty, requireMap }) {
  if (typeof value === "string") {
    if (requireMap) problems.push(`${where}: plain text, expected a map of ${LANGUAGES.length} languages`);
    if (value.length > MANIFEST_TEXT_MAX) problems.push(`${where}: longer than ${MANIFEST_TEXT_MAX}`);
    if (!allowEmpty && value.trim() === "") problems.push(`${where}: empty`);
    return;
  }
  if (!isPlainObject(value)) {
    problems.push(`${where}: not a string or a language map`);
    return;
  }
  const keys = Object.keys(value);
  if (keys.length < 1 || keys.length > MANIFEST_MAP_MAX_ENTRIES) {
    problems.push(`${where}: map must have 1-${MANIFEST_MAP_MAX_ENTRIES} entries`);
  }
  if (!own(value, "en")) problems.push(`${where}: map has no en`);
  for (const key of keys) {
    if (key.length < 1 || key.length > MANIFEST_MAP_KEY_MAX) problems.push(`${where}.${key}: bad language key`);
    const text = value[key];
    if (typeof text !== "string") {
      problems.push(`${where}.${key}: not a string`);
      continue;
    }
    if (text.length > MANIFEST_TEXT_MAX) problems.push(`${where}.${key}: longer than ${MANIFEST_TEXT_MAX}`);
    if (!allowEmpty && text.trim() === "") problems.push(`${where}.${key}: empty`);
  }
  const missing = LANGUAGES.filter((lang) => !own(value, lang));
  const extra = keys.filter((key) => !LANGUAGES.includes(key));
  if (missing.length > 0) problems.push(`${where}: missing languages ${missing.join(",")}`);
  if (extra.length > 0) problems.push(`${where}: unknown languages ${extra.join(",")}`);
}

function checkHeader(problems, manifest, name) {
  const value = manifest[name];
  const limit = HEADER_LIMITS[name];
  if (typeof value !== "string") {
    problems.push(`${name}: must be plain text`);
    return;
  }
  if (value === "" || value.length > limit) problems.push(`${name}: length must be 1-${limit}`);
  if (/[\u0000-\u001f]/.test(value)) problems.push(`${name}: control characters`);
  if (value !== value.trim()) problems.push(`${name}: spaces at the ends`);
}

function checkManifest(manifest, opts = {}) {
  const problems = [];
  try {
    const requireMap = !(isPlainObject(opts) && opts.requireMaps === false);
    if (!isPlainObject(manifest)) return { ok: false, problems: ["manifest is not an object"] };
    checkHeader(problems, manifest, "displayName");
    checkHeader(problems, manifest, "description");
    const settings = manifest.settings;
    const fields = isPlainObject(settings) && Array.isArray(settings.fields) ? settings.fields : [];
    const groups = new Map();
    fields.forEach((field, index) => {
      const where = `fields[${isPlainObject(field) && typeof field.id === "string" ? field.id : index}]`;
      if (!isPlainObject(field)) {
        problems.push(`${where}: not an object`);
        return;
      }
      checkText(problems, `${where}.label`, field.label, { allowEmpty: false, requireMap });
      if (own(field, "description")) {
        checkText(problems, `${where}.description`, field.description, { allowEmpty: true, requireMap });
      }
      if (own(field, "group")) {
        checkText(problems, `${where}.group`, field.group, { allowEmpty: true, requireMap });
        const name = localizedText(field.group, "en");
        const shape = JSON.stringify(isPlainObject(field.group)
          ? LANGUAGES.map((lang) => field.group[lang]) : field.group);
        if (groups.has(name) && groups.get(name) !== shape) {
          problems.push(`${where}.group: differs from another field of group ${JSON.stringify(name)}`);
        } else if (!groups.has(name)) {
          groups.set(name, shape);
        }
      }
      if (own(field, "choices")) {
        if (!Array.isArray(field.choices)) {
          problems.push(`${where}.choices: not an array`);
        } else {
          field.choices.forEach((choice, choiceIndex) => {
            const at = `${where}.choices[${choiceIndex}]`;
            if (!isPlainObject(choice)) problems.push(`${at}: not an object`);
            else checkText(problems, `${at}.label`, choice.label, { allowEmpty: false, requireMap });
          });
        }
      }
    });
  } catch (error) {
    problems.push(`check failed: ${String((error && error.message) || error)}`);
  }
  return { ok: problems.length === 0, problems };
}

function pluralBaseOf(key) {
  const dot = key.lastIndexOf(".");
  if (dot <= 0) return null;
  return PLURAL_CATEGORIES.includes(key.slice(dot + 1)) ? key.slice(0, dot) : null;
}

function sameSet(left, right) {
  if (left.size !== right.size) return false;
  for (const value of left) if (!right.has(value)) return false;
  return true;
}

function checkCatalog(catalog) {
  const problems = [];
  try {
    if (!isPlainObject(catalog) || catalog.en === undefined) return { ok: false, problems: ["catalog has no en"] };
    const en = new Map(entriesOf(catalog.en));
    const bases = new Set();
    for (const [key, value] of en) {
      if (!KEY_RE.test(key)) problems.push(`en ${key}: bad key`);
      if (typeof value !== "string") problems.push(`en ${key}: not a string`);
      const base = pluralBaseOf(key);
      if (base) bases.add(base);
    }
    for (const base of bases) {
      if (!en.has(`${base}.other`)) problems.push(`en ${base}: plural without .other`);
    }
    for (const lang of Object.keys(catalog)) {
      if (lang === "en") continue;
      if (!LANGUAGES.includes(lang)) {
        problems.push(`${lang}: unknown language`);
        continue;
      }
      const map = new Map(entriesOf(catalog[lang]));
      for (const key of en.keys()) if (!map.has(key)) problems.push(`${lang} ${key}: missing`);
      for (const [key, value] of map) {
        if (!en.has(key)) {
          problems.push(`${lang} ${key}: not in en`);
          continue;
        }
        if (value === null) continue;
        if (typeof value !== "string") {
          problems.push(`${lang} ${key}: not a string or null`);
          continue;
        }
        if (pluralBaseOf(key)) continue;
        if (!sameSet(placeholdersOf(value), placeholdersOf(en.get(key)))) {
          problems.push(`${lang} ${key}: placeholders differ from en`);
        }
      }
      for (const base of bases) {
        for (const cat of PLURAL_EXTRA[lang] || []) {
          if (!map.has(`${base}.${cat}`)) problems.push(`${lang} ${base}: plural without .${cat}`);
        }
      }
    }
  } catch (error) {
    problems.push(`check failed: ${String((error && error.message) || error)}`);
  }
  return { ok: problems.length === 0, problems };
}

module.exports = {
  I18N_HELPER_VERSION,
  LANGUAGES,
  checkCatalog,
  checkManifest,
  createI18n,
  loadCatalog,
  localizedText,
  normalizeLanguage,
  resolveLanguage,
};
