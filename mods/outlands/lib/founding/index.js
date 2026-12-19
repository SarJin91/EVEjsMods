"use strict";

const { installCorporationRefund } = require("./corporation");
const { installFreeAlliance } = require("./alliance");
const { messageOf } = require("./seams");

const PARTS = Object.freeze([
  Object.freeze({ name: "corporation", setting: "stationFreeCorporation", install: installCorporationRefund }),
  Object.freeze({ name: "alliance", setting: "stationFreeAlliance", install: installFreeAlliance }),
]);

function describe(result) {
  return result.ok ? "on" : `failed (${result.reason}${result.detail ? `: ${result.detail}` : ""})`;
}

function startFounding(adapter, settings, logger) {
  const results = {};
  const deps = { requireGame: adapter.requireGame, logger };
  for (const part of PARTS) {
    if (settings[part.setting] !== true) {
      results[part.name] = { ok: false, reason: "DISABLED" };
      continue;
    }
    try {
      results[part.name] = part.install(deps);
    } catch (err) {
      results[part.name] = { ok: false, reason: "INTERNAL", detail: messageOf(err) };
    }
  }
  const summary = PARTS.map((part) => {
    const result = results[part.name];
    return `${part.name} ${result.reason === "DISABLED" ? "off" : describe(result)}`;
  });
  logger.log(`founding: ${summary.join(", ")}`);
  return results;
}

function stopFounding(results) {
  for (const result of Object.values(results || {})) {
    if (result && result.ok && typeof result.restore === "function") result.restore();
  }
}

module.exports = { PARTS, startFounding, stopFounding };
