"use strict";

const fs = require("node:fs");
const path = require("node:path");

const SOURCE_REQUIREMENTS = Object.freeze([
  Object.freeze({
    key: "starbaseAnchoringPolicy",
    file: "server/src/services/starbase/starbaseAnchoringPolicy.js",
    required: Object.freeze([
      "function validateControlTowerPlacement(tower, options = {}) {",
      "return { success: false, errorMsg: \"CONTROL_TOWER_MOON_REQUIRED\" };",
      "errorMsg: \"CONTROL_TOWER_TOO_FAR_FROM_MOON\",",
      "errorMsg: \"CONTROL_TOWER_MOON_OCCUPIED\",",
      "data: { moonID, occupyingTowerID: toInt(occupyingTower.itemID, 0) },",
      "const systemItems = Array.isArray(options.systemItems)\n    ? options.systemItems\n    : listSystemSpaceItems(getItemSystemID(tower));",
      "resolveTowerMoonID(candidate, options) === moonID",
      "anchorPosition: nearest.anchorPosition,",
      "module.exports = {",
      "\n  CATEGORY_STARBASE,\n",
      "\n  GROUP_CONTROL_TOWER,\n",
      "\n  ATTRIBUTE_SHIELD_RADIUS,\n",
      "\n  getDogmaAttribute,\n",
      "\n  validateControlTowerPlacement,\n",
      "\n  vectorDistance,\n",
    ]),
    forbidden: Object.freeze(["Object.freeze(module.exports"]),
  }),
  Object.freeze({
    key: "controlTowerRuntime",
    file: "server/src/services/ship/controlTowerRuntime.js",
    required: Object.freeze([
      "placement = starbaseAnchoringPolicy.validateControlTowerPlacement(item);",
      "        anchorCompletesAtMs,\n        ...(placement ? { moonID: placement.data.moonID } : {}),\n      }),",
      "isFiniteVector(placement.data.anchorPosition)",
      "? { moonID: toInt(overrides.moonID, 0) || null }",
    ]),
    forbidden: Object.freeze([]),
  }),
  Object.freeze({
    key: "itemStore",
    file: "server/src/services/inventory/itemStore.js",
    required: Object.freeze([
      "function listSystemSpaceItems(systemId) {",
      "\n  listSystemSpaceItems,\n",
    ]),
    forbidden: Object.freeze([]),
  }),
]);

function countOf(source, token) {
  return source.split(token).length - 1;
}

function inspectSourceShape(runtimeRoot, definition) {
  const filename = path.join(runtimeRoot, ...definition.file.split("/"));
  let source = "";
  try {
    source = fs.readFileSync(filename, "utf8").replace(/\r\n/gu, "\n");
  } catch (error) {
    return { key: definition.key, filename, ok: false, reason: error.message };
  }
  const problems = (definition.required || [])
    .filter((token) => countOf(source, token) !== 1)
    .map((token) => `seam ${JSON.stringify(token)} count ${countOf(source, token)}, expected 1`);
  for (const token of definition.forbidden || []) {
    if (countOf(source, token) > 0) problems.push(`seam ${JSON.stringify(token)} present, expected absent`);
  }
  return {
    key: definition.key,
    filename,
    ok: problems.length === 0,
    reason: problems.length > 0 ? problems.join("; ") : null,
  };
}

function inspect(runtimeRoot, requirements = SOURCE_REQUIREMENTS) {
  const reports = requirements.map((definition) => inspectSourceShape(runtimeRoot, definition));
  return { ok: reports.every((report) => report.ok), reports };
}

module.exports = {
  SOURCE_REQUIREMENTS,
  inspect,
  inspectSourceShape,
};
