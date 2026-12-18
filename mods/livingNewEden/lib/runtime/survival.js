"use strict";

const { createSurvivalRules } = require("../survival");

const TOLL_LINE = "survival: gate toll is on in outlands - LNE fleets do not pay it";

function lineOf(view) {
  if (view.state !== "ON") return `survival: off - ${view.reason || view.state}`;
  return `survival: on (gate fuel ${view.fuel ? "on" : "off"}, empire market ${view.market ? "on" : "off"}, `
    + `insurance ${view.insurance ? "blocked" : "allowed"})`;
}

/**
 * The Outlands rules are read lazily; the start line shows the first read and a later state change logs again.
 * @returns {object|null} null when the adapter cannot read the rules
 */
function startSurvival({ config, adapter, logger, clock, telemetry }) {
  if (!adapter || typeof adapter.readOutlandsRules !== "function" || !clock || typeof clock.now !== "function") {
    return null;
  }
  const log = (view) => {
    try {
      logger.log(lineOf(view));
    } catch (_err) {
    }
  };
  let tollShown = false;
  const logToll = (view) => {
    const on = view.state === "ON" && view.toll === true;
    const show = on && !tollShown;
    tollShown = on;
    if (!show) return;
    try {
      logger.log(TOLL_LINE);
    } catch (_err) {
    }
  };
  let started = false;
  const rules = createSurvivalRules({
    read: () => adapter.readOutlandsRules(),
    config,
    clock,
    telemetry: telemetry || null,
    onChange: (view) => {
      if (started) log(view);
    },
    onRulesChange: (view) => {
      if (started) logToll(view);
    },
  });
  const first = rules.describe();
  log(first);
  logToll(first);
  started = true;
  return rules;
}

module.exports = { startSurvival, lineOf, TOLL_LINE };
