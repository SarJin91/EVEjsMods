"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const Module = require("node:module");

const GRAPH_FILE = Object.freeze(["services", "dogma", "evaluator", "graph.js"]);
const MIGRATED_FILE = Object.freeze(["services", "dogma", "evaluator", "migratedEffects.js"]);
const FLOAT_FILE = Object.freeze(["services", "_shared", "floatPrecision.js"]);
const ALLOWED_FILES = Object.freeze([
  GRAPH_FILE,
  Object.freeze(["services", "dogma", "evaluator", "arithmetic.js"]),
  Object.freeze(["services", "dogma", "evaluator", "operations.js"]),
  MIGRATED_FILE,
  FLOAT_FILE,
  Object.freeze(["common", "numbers.js"]),
]);
const SHIMMED_FILE = Object.freeze(["services", "_shared", "referenceData.js"]);

const REFERENCE_DATA_SHIM = Object.freeze({
  TABLE: Object.freeze({ TYPE_DOGMA: "typeDogma" }),
  readStaticTable: () => null,
});

const normalizePath = (file) => path.resolve(file).toLowerCase();
const normalizeText = (text) => text.replace(/\r\n/g, "\n");
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

function readEngineText(file) {
  return normalizeText(fs.readFileSync(file, "utf8"));
}

/**
 * @param {{evejsRoot:string}} opts
 * @returns {{ok:true, createDogmaGraph:Function, migratedEffects:object, normalizeDogmaFloat:Function,
 *   graphSha256:string}
 *   | {ok:false, reason:"DOGMA_ENGINE_MISSING"|"DOGMA_ENGINE_UNEXPECTED_DEPENDENCY", detail:string}}
 */
function loadDogmaEngine(opts) {
  const root = path.resolve(String((opts && opts.evejsRoot) || ""));
  const graphFile = path.join(root, ...GRAPH_FILE);
  const migratedFile = path.join(root, ...MIGRATED_FILE);
  const floatFile = path.join(root, ...FLOAT_FILE);
  for (const file of [graphFile, migratedFile, floatFile]) {
    if (!fs.existsSync(file)) return { ok: false, reason: "DOGMA_ENGINE_MISSING", detail: file };
  }
  const allowed = new Set(ALLOWED_FILES.map((parts) => normalizePath(path.join(root, ...parts))));
  const shimmed = normalizePath(path.join(root, ...SHIMMED_FILE));
  let unexpected = null;
  const originalLoad = Module._load;
  Module._load = function loadWithShim(request, parent, isMain) {
    if (Module.isBuiltin(request)) return originalLoad.apply(this, arguments);
    let resolved;
    try {
      resolved = Module._resolveFilename(request, parent, isMain);
    } catch (err) {
      unexpected = unexpected || `${request} (${err.message})`;
      throw err;
    }
    const key = normalizePath(resolved);
    if (key === shimmed) return REFERENCE_DATA_SHIM;
    if (!allowed.has(key)) {
      unexpected = unexpected || resolved;
      throw new Error(`dogma engine dependency outside the allowed list: ${resolved}`);
    }
    return originalLoad.apply(this, arguments);
  };
  let graph;
  let migrated;
  let floatPrecision;
  try {
    graph = require(graphFile);
    migrated = require(migratedFile);
    floatPrecision = require(floatFile);
  } catch (err) {
    if (unexpected) return { ok: false, reason: "DOGMA_ENGINE_UNEXPECTED_DEPENDENCY", detail: unexpected };
    return { ok: false, reason: "DOGMA_ENGINE_MISSING", detail: String((err && err.message) || err) };
  } finally {
    Module._load = originalLoad;
  }
  if (!graph || typeof graph.createDogmaGraph !== "function"
    || !migrated || !migrated.MIGRATED_EFFECT_MODIFIER_INFO
    || !floatPrecision || typeof floatPrecision.normalizeDogmaFloat !== "function") {
    return { ok: false, reason: "DOGMA_ENGINE_MISSING",
      detail: "createDogmaGraph, MIGRATED_EFFECT_MODIFIER_INFO or normalizeDogmaFloat not exported" };
  }
  return {
    ok: true,
    createDogmaGraph: graph.createDogmaGraph,
    migratedEffects: migrated.MIGRATED_EFFECT_MODIFIER_INFO,
    normalizeDogmaFloat: floatPrecision.normalizeDogmaFloat,
    graphSha256: sha256(readEngineText(graphFile)),
  };
}

module.exports = { ALLOWED_FILES, SHIMMED_FILE, loadDogmaEngine, readEngineText };
