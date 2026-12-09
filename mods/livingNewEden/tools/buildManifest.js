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

function newField(row, fileId) {
  const l = row.launcher;
  if (Array.isArray(l.choices)) {
    return { id: row.key, label: "", description: "", group: "", type: "choice", default: row.default,
      choices: l.choices.map(({ value }) => ({ value, label: "" })), ...(l.advanced === true ? { advanced: true } : {}),
      restart: "game_server", file: fileId, key: row.key.split(".") };
  }
  const step = l.step !== undefined ? l.step : (row.type === "integer" ? 1 : undefined);
  return { id: row.key, label: "", description: "", group: "", type: row.type, default: row.default,
    ...(row.min === undefined ? {} : { minimum: row.min }), ...(row.max === undefined ? {} : { maximum: row.max }),
    ...(step === undefined ? {} : { step }), ...(l.advanced === true ? { advanced: true } : {}),
    restart: "game_server", file: fileId, key: row.key.split(".") };
}

function withAdvanced(field) {
  const out = {};
  for (const [name, value] of Object.entries(field)) {
    if (name === "restart") out.advanced = true;
    out[name] = value;
  }
  if (out.advanced !== true) out.advanced = true;
  return out;
}

function withLauncherRows(fields, schema, fileId) {
  const byKey = new Map(schema.map((row) => [row.key, row]));
  const groupOf = (field) => {
    const row = isPlainObject(field) ? byKey.get(field.id) : null;
    return row && isPlainObject(row.launcher) ? row.launcher.group : null;
  };
  const present = new Set(fields.filter(isPlainObject).map((field) => field.id));
  const out = [...fields];
  let anchor = null;
  for (const row of schema) {
    if (!isPlainObject(row.launcher)) continue;
    if (row.launcher.position === "first") {
      const at = out.findIndex((field) => isPlainObject(field) && field.id === row.key);
      const field = at >= 0 ? out.splice(at, 1)[0] : newField(row, fileId);
      out.splice(0, 0, field);
      present.add(row.key);
      continue;
    }
    if (!present.has(row.key)) {
      let at = out.map(groupOf).lastIndexOf(row.launcher.group) + 1;
      if (at === 0 && anchor !== null) at = out.findIndex((field) => isPlainObject(field) && field.id === anchor) + 1;
      if (at === 0) at = out.length;
      out.splice(at, 0, newField(row, fileId));
      present.add(row.key);
    }
    anchor = row.key;
  }
  const groupKey = (field) => groupOf(field) || JSON.stringify(isPlainObject(field) ? field.group : null);
  return withoutSplitRuns(out, groupKey);
}

function withoutSplitRuns(fields, groupKey) {
  const out = [...fields];
  for (let start = 1; start < out.length; start += 1) {
    const outer = groupKey(out[start - 1]);
    if (groupKey(out[start]) === outer) continue;
    let end = start;
    while (end < out.length && groupKey(out[end]) === groupKey(out[start])) end += 1;
    if (end >= out.length || groupKey(out[end]) !== outer) continue;
    let after = end;
    while (after < out.length && groupKey(out[after]) === outer) after += 1;
    const run = out.splice(start, end - start);
    out.splice(after - run.length, 0, ...run);
    start -= 1;
  }
  return out;
}

function buildManifest(manifest, schema, texts, defaultOf = require("../config").installDefaultOf) {
  const byKey = new Map(schema.map((row) => [row.key, row]));
  const settings = isPlainObject(manifest.settings) ? manifest.settings : {};
  const files = Array.isArray(settings.files) ? settings.files : [];
  const fileId = files.length > 0 && isPlainObject(files[0]) ? files[0].id : "settings";
  const fields = withLauncherRows(Array.isArray(settings.fields) ? settings.fields : [], schema, fileId);
  const nextFields = fields.map((entry) => {
    const row = isPlainObject(entry) ? byKey.get(entry.id) : null;
    if (!row || !isPlainObject(row.launcher)) return entry;
    const l = row.launcher;
    const { advanced: _advanced, ...plain } = entry;
    const field = l.advanced === true ? withAdvanced(plain) : plain;
    const fieldText = (lang, name) => textOf(texts, lang,
      (doc) => isPlainObject(doc.fields) && isPlainObject(doc.fields[field.id]) ? doc.fields[field.id][name] : null);
    const value = defaultOf(row);
    const description = mapOf(withDefault(l.description, EN_SUFFIX, value), (lang) => {
      const own = fieldText(lang, "description");
      const suffix = textOf(texts, lang, (doc) => doc.defaultSuffix) || EN_SUFFIX;
      return own ? withDefault(own, suffix, value) : null;
    });
    const choiceText = (lang, value) => textOf(texts, lang, (doc) => isPlainObject(doc.fields)
      && isPlainObject(doc.fields[field.id]) && isPlainObject(doc.fields[field.id].choices)
      ? doc.fields[field.id].choices[value] : null);
    const choices = Array.isArray(l.choices) ? { choices: l.choices.map(({ value, label }) => ({ value,
      label: mapOf(label, (lang) => choiceText(lang, value)) })) } : {};
    return { ...field,
      default: value,
      label: mapOf(l.label, (lang) => fieldText(lang, "label")),
      description,
      group: mapOf(l.group, (lang) => textOf(texts, lang, (doc) => isPlainObject(doc.groups) ? doc.groups[l.group] : null)),
      ...choices,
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
