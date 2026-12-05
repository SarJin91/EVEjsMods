"use strict";

const fs = require("node:fs");
const path = require("node:path");

const configModule = require("../../../config");
const { LNE_LOCKS, createLocks } = require("../locks");
const { flattenOver, validateRow, toSettingRow } = require("./rowKit");

const MOD_ID = "livingNewEden";
const TITLE = "Living New Eden";
const APPLY_RESTART = "restart";
const TYPE_OF = Object.freeze({ boolean: "boolean", integer: "integer", number: "number", string: "string" });
const MANIFEST_NAME = "evejs-launcher.mod.json";
const LABEL_PROPS = Object.freeze(["label", "description", "group"]);

function manifestLabelsOf(modDir) {
  const out = new Map();
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(modDir, MANIFEST_NAME), "utf8"));
    const fields = doc && doc.settings && Array.isArray(doc.settings.fields) ? doc.settings.fields : [];
    for (const field of fields) {
      if (!field || typeof field.id !== "string") continue;
      const suffix = new RegExp(`\\s[^.:]+:\\s${String(field.default).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.$`);
      const clean = (p, text) => (p === "description" && typeof text === "string" ? text.replace(suffix, "") : text);
      const maps = Object.fromEntries(LABEL_PROPS.filter((p) => field[p] !== null && typeof field[p] === "object"
        && !Array.isArray(field[p])).map((p) => [p, Object.freeze(Object.fromEntries(Object.entries(field[p])
        .map(([lang, text]) => [lang, clean(p, text)])))]));
      if (Object.keys(maps).length > 0) out.set(field.id, maps);
    }
  } catch (_err) {
    return new Map();
  }
  return out;
}

function createLneProvider(deps = {}) {
  const modDir = deps.modDir || path.resolve(__dirname, "..", "..", "..");
  const env = deps.env || process.env;
  const loadConfig = typeof deps.loadConfig === "function" ? deps.loadConfig : configModule.loadConfig;
  const schema = configModule.SCHEMA;
  const locks = createLocks(LNE_LOCKS);
  const byKey = new Map(schema.map((row) => [row.key, row]));
  const dataDir = deps.config && typeof deps.config.dataDir === "string" ? deps.config.dataDir
    : configModule.resolveDataDir(env, modDir);
  let rowsMemo = null;

  function rows() {
    if (rowsMemo === null) {
      const labels = manifestLabelsOf(modDir);
      rowsMemo = Object.freeze(schema.map((row) => toSettingRow(row, {
        labels: labels.get(row.key) || null,
        type: TYPE_OF[row.type] || "string",
        group: (row.launcher && row.launcher.group) || row.key.split(".")[0],
        label: row.launcher && row.launcher.label ? row.launcher.label : null,
        description: row.launcher && row.launcher.description ? row.launcher.description : null,
        step: row.launcher && row.launcher.step !== undefined ? row.launcher.step : undefined,
        secret: locks.isSecret(row),
      })));
    }
    return rowsMemo;
  }

  function resolve(overrides) {
    const r = loadConfig({ modDir, env, overrideValues: overrides && typeof overrides === "object" ? overrides : {} });
    return { ok: r.ok === true, values: flattenOver(r.config, schema.map((row) => row.key), true),
      sources: { ...r.sources }, warnings: [...r.warnings], errors: [...r.errors],
      config: r.config };
  }

  function flatten(config) {
    return flattenOver(config, schema.map((row) => row.key), true);
  }

  function validate(key, value) {
    const row = byKey.get(key);
    if (!row) return { ok: false, reason: "UNKNOWN_KEY" };
    return validateRow({ type: TYPE_OF[row.type] || "string", min: row.min, max: row.max }, value);
  }

  return { ok: true, provider: Object.freeze({
    modId: MOD_ID,
    title: TITLE,
    dataDir,
    rows,
    resolve,
    flatten,
    validate,
    locked: (key) => locks.locked(byKey.get(key) || null),
    apply: () => APPLY_RESTART,
  }) };
}

module.exports = { MOD_ID, createLneProvider };
