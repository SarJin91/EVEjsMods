"use strict";

const fs = require("node:fs");
const path = require("node:path");

const SOURCE_REQUIREMENTS = Object.freeze([
  Object.freeze({
    key: "gameStore",
    file: "server/src/gameStore/index.js",
    required: Object.freeze([
      "return { success: true, errorMsg: null, data: db };",
      "function write(table, pth, data, options = {}) {",
      "const unchanged = !sameReference && !changedSegments && options.force !== true &&",
      "if (unchanged) {",
      "  read,",
      "  write,",
    ]),
  }),
  Object.freeze({
    key: "dailyGoalsState",
    file: "server/src/services/dailyGoals/dailyGoalsState.js",
    required: Object.freeze([
      "const TABLE_NAME = \"dailyGoals\";",
      "const database = require(path.join(__dirname, \"../../gameStore\"));",
      "database.read(TABLE_NAME, \"/\")",
      "const result = database.write(\n    TABLE_NAME,\n    \"/\",",
      "  redeemGoal,",
      "  claimMonthlyMilestone,",
    ]),
  }),
  Object.freeze({
    key: "dailyGoalsGateway",
    file: "server/src/_secondary/express/gatewayServices/dailyGoalsGatewayService.js",
    required: Object.freeze([
      "dailyGoalsState.redeemGoal(activeCharacterID, uuid)",
      "dailyGoalsState.claimMonthlyMilestone(activeCharacterID, uuid)",
      "statusCode: result.success ? 200 : 404,",
    ]),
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
  const problems = definition.required
    .filter((token) => countOf(source, token) !== 1)
    .map((token) => `seam ${JSON.stringify(token)} count ${countOf(source, token)}, expected 1`);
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

const NATIVE_PERSISTENCE = Object.freeze({
  file: "server/src/services/dailyGoals/dailyGoalsState.js",
  functionStart: "function writeRoot(",
  functionEnd: "\n}\n",
  callStart: "database.write(",
  callEnd: ");",
  force: /\bforce\s*:\s*true\b/u,
});

function detectNativePersistence(runtimeRoot, probe = NATIVE_PERSISTENCE) {
  const filename = path.join(runtimeRoot, ...probe.file.split("/"));
  let source = "";
  try {
    source = fs.readFileSync(filename, "utf8").replace(/\r\n/gu, "\n");
  } catch (error) {
    return { native: false, filename, reason: error.message };
  }
  const start = source.indexOf(probe.functionStart);
  if (start < 0) return { native: false, filename, reason: "writeRoot not found" };
  const end = source.indexOf(probe.functionEnd, start);
  const body = source.slice(start, end < 0 ? source.length : end);
  const callAt = body.indexOf(probe.callStart);
  if (callAt < 0) return { native: false, filename, reason: "writeRoot has no database.write call" };
  const callEndAt = body.indexOf(probe.callEnd, callAt);
  const call = body.slice(callAt, callEndAt < 0 ? body.length : callEndAt);
  const native = probe.force.test(call);
  return { native, filename, reason: native ? null : "writeRoot does not force its write" };
}

module.exports = {
  NATIVE_PERSISTENCE,
  SOURCE_REQUIREMENTS,
  detectNativePersistence,
  inspect,
  inspectSourceShape,
};
