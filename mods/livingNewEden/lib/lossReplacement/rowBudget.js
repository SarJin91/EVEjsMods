"use strict";

const { HULL_GROUPS } = require("../fleets/schema");

const CAPSULEER_PAYOUT_ROWS = 4;

function fleetLedgerOn(config) {
  const C = config && config.lossReplacement;
  return Boolean(C && C.enabled === true && C.fleetLedgerEnabled === true);
}

function capsuleerInsuranceOn(config) {
  const C = config && config.lossReplacement;
  return fleetLedgerOn(config) && Boolean(C.capsuleers && C.capsuleers.enabled === true);
}

function replenishLedgerRowsPerChange(config) {
  if (!fleetLedgerOn(config)) return 0;
  const F = config.fleets;
  const entries = F && Number.isSafeInteger(F.maxCompositionEntries) && F.maxCompositionEntries > 0
    ? F.maxCompositionEntries : HULL_GROUPS.length;
  return Math.min(entries, HULL_GROUPS.length);
}

function insuranceRowsPerChange(config) {
  return capsuleerInsuranceOn(config) ? CAPSULEER_PAYOUT_ROWS : 0;
}

function fleetLedgerRowsPerChange(config) {
  return replenishLedgerRowsPerChange(config) + insuranceRowsPerChange(config);
}

function fleetLedgerRowsOf(entries, rowsPerChange, fixedRows = 0) {
  if (!Number.isSafeInteger(rowsPerChange) || rowsPerChange <= 0) return 0;
  const fixed = Number.isSafeInteger(fixedRows) && fixedRows > 0 ? Math.min(fixedRows, rowsPerChange) : 0;
  return Math.min(entries, rowsPerChange - fixed) + fixed;
}

module.exports = { fleetLedgerRowsPerChange, fleetLedgerRowsOf, replenishLedgerRowsPerChange, insuranceRowsPerChange,
  CAPSULEER_PAYOUT_ROWS };
