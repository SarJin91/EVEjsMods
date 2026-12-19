"use strict";

const CONFIG_MODULE = "config/index";
const CONFIG_KEY = "industryJobSpeedMultiplier";
const EVEJS_DEFAULT_MULTIPLIER = 1;
const OVERRIDE_MODES = Object.freeze(["ifDefault", "always", "off"]);

function isPositiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function decideIndustrySpeed({ mode, target, current }) {
  if (mode === "off") return { ok: true, action: "off" };
  if (!OVERRIDE_MODES.includes(mode)) return { ok: false, reason: "MODE_INVALID" };
  if (!isPositiveNumber(target)) return { ok: false, reason: "TARGET_INVALID" };
  if (!isPositiveNumber(current)) return { ok: false, reason: "EVEJS_VALUE_INVALID" };
  if (current === target) return { ok: true, action: "unchanged", value: current };
  if (mode === "ifDefault" && current !== EVEJS_DEFAULT_MULTIPLIER) {
    return { ok: true, action: "kept", value: current, target };
  }
  return { ok: true, action: "set", value: target, previous: current,
    overridden: current !== EVEJS_DEFAULT_MULTIPLIER };
}

function applyIndustrySpeed(adapter, settings) {
  const mode = settings.industrySpeedOverride;
  if (mode === "off") return { ok: true, action: "off" };
  const loaded = adapter.requireGame(CONFIG_MODULE);
  if (!loaded.ok) return { ok: false, reason: "CONFIG_UNAVAILABLE", detail: loaded.reason };
  const config = loaded.exports;
  if (config === null || typeof config !== "object" || !Object.prototype.hasOwnProperty.call(config, CONFIG_KEY)) {
    return { ok: false, reason: "CONFIG_KEY_MISSING" };
  }
  const decision = decideIndustrySpeed({ mode, target: settings.industryJobSpeedMultiplier,
    current: config[CONFIG_KEY] });
  if (decision.ok && decision.action === "set") config[CONFIG_KEY] = decision.value;
  return decision;
}

function describeIndustrySpeed(result) {
  if (!result.ok) return `industry speed not set - ${result.reason}${result.detail ? `: ${result.detail}` : ""}`;
  switch (result.action) {
    case "set":
      return result.overridden
        ? `industry speed x${result.value} set - EveJS config value x${result.previous} overridden `
          + "(industrySpeedOverride=always)"
        : `industry speed x${result.value} set (EveJS default x${result.previous})`;
    case "kept":
      return `industry speed x${result.value} kept from the EveJS config - outlands x${result.target} not applied `
        + "(industrySpeedOverride=ifDefault)";
    case "unchanged":
      return `industry speed x${result.value} (EveJS config already matches)`;
    default:
      return null;
  }
}

module.exports = { CONFIG_MODULE, CONFIG_KEY, EVEJS_DEFAULT_MULTIPLIER, OVERRIDE_MODES, decideIndustrySpeed,
  applyIndustrySpeed, describeIndustrySpeed };
