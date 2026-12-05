"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { CATALOG_DIR, builtinI18n } = require("./index");
const { LANGUAGES } = require("../i18n.js");

let active = null;
let enKeys = null;

function setSharedI18n(i18n) {
  active = i18n && typeof i18n.texts === "function" && typeof i18n.shared === "function"
    && typeof i18n.template === "function" ? i18n : null;
}

function facade() {
  return active || builtinI18n();
}

function sharedLang() {
  try {
    return facade().shared();
  } catch (_err) {
    return "en";
  }
}

const langOr = (lang) => (typeof lang === "string" && LANGUAGES.includes(lang) ? lang : sharedLang());

function textIn(lang, key, params) {
  return facade().t(langOr(lang), key, params);
}

function templateIn(lang, key) {
  return facade().template(langOr(lang), key);
}

function sharedText(key, params) {
  return textIn(null, key, params);
}

function sharedTemplate(key) {
  return templateIn(null, key);
}

function sharedTexts() {
  return facade().texts(sharedLang());
}

function catalogKeys() {
  if (enKeys === null) {
    let parsed = {};
    try {
      parsed = JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, "en.json"), "utf8"));
    } catch (_err) {
      parsed = {};
    }
    enKeys = new Set(Object.keys(parsed));
  }
  return enKeys;
}

function listKeys(prefix) {
  const keys = catalogKeys();
  const out = [];
  while (keys.has(`${prefix}.${out.length}`)) out.push(`${prefix}.${out.length}`);
  return Object.freeze(out);
}

function withTexts(target, keyOf) {
  for (const [field, key] of Object.entries(keyOf)) {
    Object.defineProperty(target, field, { enumerable: true, configurable: false, get: () => sharedTemplate(key) });
  }
  return target;
}

function textsAt(prefix, fields) {
  return Object.freeze(withTexts({}, Object.fromEntries(fields.map((f) => [f, `${prefix}.${f}`]))));
}

function langMap(key) {
  const out = {};
  for (const lang of LANGUAGES) {
    Object.defineProperty(out, lang, { enumerable: true, get: () => facade().template(lang, key) });
  }
  return Object.freeze(out);
}

function textList(prefix) {
  const keys = listKeys(prefix);
  const out = [];
  keys.forEach((key, i) => Object.defineProperty(out, i, { enumerable: true, get: () => sharedTemplate(key) }));
  return Object.freeze(out);
}

function textLines(prefix, idOf) {
  return Object.freeze(listKeys(prefix).map((key, i) => {
    const line = Object.defineProperty({ id: idOf(i) }, "key", { value: key, enumerable: false });
    return Object.freeze(withTexts(line, { text: key }));
  }));
}

module.exports = { setSharedI18n, sharedLang, textIn, templateIn, sharedText, sharedTemplate, sharedTexts, listKeys,
  withTexts, textsAt, langMap, textList, textLines };
