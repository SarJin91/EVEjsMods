"use strict";

const { wrapGeneratedRows } = require("./npcGeneratedRows");

const WRAPPED = Symbol.for("livingNewEden.fitProfiles");
const METHOD = "getCapitalNpcGeneratedRows";
const TABLES = Object.freeze({ PROFILES: "npcProfiles", LOADOUTS: "npcLoadouts" });

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

let current = null;
const counters = { rows: 0, skipped: 0, skippedNoRef: 0, skippedLowDps: 0, buildFailed: 0 };

function countOf(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function noteBuilt(built) {
  let rows = 0;
  for (const table of Object.keys(built.rows)) rows += built.rows[table].length;
  counters.rows = rows;
  counters.skipped = countOf(built.skipped);
  counters.skippedNoRef = countOf(built.skippedNoRef);
  counters.skippedLowDps = countOf(built.skippedLowDps);
}

function install(catalogExports, opts) {
  if (!catalogExports || typeof catalogExports !== "object" || !hasOwn(catalogExports, METHOD)
    || typeof catalogExports[METHOD] !== "function") {
    return { ok: false, reason: "NOT_A_FUNCTION" };
  }
  if (!opts || typeof opts.build !== "function") return { ok: false, reason: "NO_BUILD" };
  const existing = catalogExports[METHOD];
  if (existing[WRAPPED]) {
    current = existing[WRAPPED];
    return { ok: true, alreadyInstalled: true };
  }
  const build = () => {
    const built = opts.build();
    if (built && built.ok === true && built.rows && typeof built.rows === "object") noteBuilt(built);
    return built;
  };
  const onOutcome = (outcome, detail) => {
    if (outcome !== "built") counters.buildFailed += 1;
    if (typeof opts.onOutcome === "function") opts.onOutcome(outcome, { ...detail, ...counters });
  };
  const wrapped = wrapGeneratedRows(existing, build, onOutcome, { symbol: WRAPPED, label: `livingNewEdenFits_${METHOD}` });
  try {
    catalogExports[METHOD] = wrapped;
  } catch (_err) {
    return { ok: false, reason: "NOT_WRITABLE" };
  }
  if (catalogExports[METHOD] !== wrapped) return { ok: false, reason: "NOT_WRITABLE" };
  current = wrapped[WRAPPED];
  return { ok: true, alreadyInstalled: false };
}

function installedIndex() {
  if (current === null) return { ok: false, reason: "DISABLED" };
  const built = current.ensure();
  if (!built) return { ok: false, reason: "NOT_BUILT" };
  const index = {};
  for (const [key, ids] of built.index) index[key] = [...ids];
  return { ok: true, index, samples: [...built.samples] };
}

function stats() {
  return { installed: current !== null, ...counters };
}

function _resetForTest() {
  current = null;
  for (const key of Object.keys(counters)) counters[key] = 0;
}

module.exports = { WRAPPED, METHOD, TABLES, install, installedIndex, stats, _resetForTest };
