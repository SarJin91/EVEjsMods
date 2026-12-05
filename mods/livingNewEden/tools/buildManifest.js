"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { LANGUAGES } = require("../lib/i18n.js");

const MOD_DIR = path.resolve(__dirname, "..");
const MANIFEST_FILE = path.join(MOD_DIR, "evejs-launcher.mod.json");
const TEXTS_DIR = path.join(MOD_DIR, "i18n", "manifest");
const EN_SUFFIX = "Default: {value}.";
const INDENT = "  ";

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readTexts(dir = TEXTS_DIR) {
  const out = {};
  for (const lang of LANGUAGES) {
    if (lang === "en") continue;
    const file = path.join(dir, `${lang}.json`);
    out[lang] = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  }
  return out;
}

function textOf(texts, lang, pick) {
  const doc = isPlainObject(texts[lang]) ? texts[lang] : {};
  const value = pick(doc);
  return typeof value === "string" && value !== "" ? value : null;
}

function mapOf(en, other) {
  return Object.fromEntries(LANGUAGES.map((lang) => [lang, lang === "en" ? en : (other(lang) || en)]));
}

function withDefault(description, suffix, value) {
  return `${description} ${suffix.replace("{value}", String(value))}`;
}

function buildManifest(manifest, schema, texts) {
  const byKey = new Map(schema.map((row) => [row.key, row]));
  const settings = isPlainObject(manifest.settings) ? manifest.settings : {};
  const fields = Array.isArray(settings.fields) ? settings.fields : [];
  const nextFields = fields.map((field) => {
    const row = isPlainObject(field) ? byKey.get(field.id) : null;
    if (!row || !isPlainObject(row.launcher)) return field;
    const l = row.launcher;
    const fieldText = (lang, name) => textOf(texts, lang,
      (doc) => isPlainObject(doc.fields) && isPlainObject(doc.fields[field.id]) ? doc.fields[field.id][name] : null);
    const description = mapOf(withDefault(l.description, EN_SUFFIX, row.default), (lang) => {
      const own = fieldText(lang, "description");
      const suffix = textOf(texts, lang, (doc) => doc.defaultSuffix) || EN_SUFFIX;
      return own ? withDefault(own, suffix, row.default) : null;
    });
    return { ...field,
      label: mapOf(l.label, (lang) => fieldText(lang, "label")),
      description,
      group: mapOf(l.group, (lang) => textOf(texts, lang, (doc) => isPlainObject(doc.groups) ? doc.groups[l.group] : null)),
    };
  });
  return { ...manifest, settings: { ...settings, fields: nextFields } };
}

function isScalar(value) {
  return value === null || typeof value !== "object";
}

function formatValue(value, depth) {
  if (isScalar(value)) return JSON.stringify(value);
  const pad = INDENT.repeat(depth + 1);
  const end = INDENT.repeat(depth);
  if (Array.isArray(value)) {
    if (value.every(isScalar)) return `[${value.map((v) => JSON.stringify(v)).join(", ")}]`;
    if (value.length === 0) return "[]";
    return `[\n${value.map((v) => pad + formatValue(v, depth + 1)).join(",\n")}\n${end}]`;
  }
  const keys = Object.keys(value);
  if (keys.length === 0) return "{}";
  return `{\n${keys.map((k) => `${pad}${JSON.stringify(k)}: ${formatValue(value[k], depth + 1)}`).join(",\n")}\n${end}}`;
}

function formatManifest(manifest) {
  return `${formatValue(manifest, 0)}\n`;
}

function renderManifest(options = {}) {
  const manifest = options.manifest || JSON.parse(fs.readFileSync(MANIFEST_FILE, "utf8"));
  const schema = options.schema || require("../config").SCHEMA;
  const texts = options.texts || readTexts();
  return formatManifest(buildManifest(manifest, schema, texts));
}

function main(argv) {
  const current = fs.readFileSync(MANIFEST_FILE, "utf8").replace(/\r\n/g, "\n");
  const next = renderManifest({ manifest: JSON.parse(current) });
  if (argv.includes("--check")) {
    if (current !== next) {
      process.stdout.write("evejs-launcher.mod.json is stale: run node tools/buildManifest.js\n");
      return 1;
    }
    process.stdout.write("evejs-launcher.mod.json is up to date\n");
    return 0;
  }
  fs.writeFileSync(MANIFEST_FILE, next);
  process.stdout.write(`wrote evejs-launcher.mod.json (${Buffer.byteLength(next)} bytes)\n`);
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { MANIFEST_FILE, TEXTS_DIR, buildManifest, formatManifest, renderManifest, readTexts };
