"use strict";

const WRAPPED = Symbol.for("dangerNPC.rows");
const METHOD = "getCapitalNpcGeneratedRows";
const TABLE = "npcLoadouts";

const EFFECTS_BY_FAMILY = Object.freeze({
  remoteArmor: "shipmoduleremotearmorrepairer",
  remoteShield: "shipmoduleremoteshieldbooster",
  energyNeutralizer: "energyneutralizerfalloff",
  energyNosferatu: "energynosferatufalloff",
  warpScrambler: "warpscrambleblockmwdwithnpceffect",
  stasisWebifier: "remotewebifierfalloff",
});

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

/**
 * @param {object} fit catalog fit
 * @param {{typeExists:(typeId:number)=>boolean, typeHasEffect:(typeId:number, effectName:string)=>boolean}} lookup
 * @returns {string|null} problem
 */
function fitProblem(fit, lookup) {
  if (!lookup.typeExists(fit.hullTypeId)) return `hull type ${fit.hullTypeId} not found`;
  for (const module of fit.modules) {
    if (!lookup.typeExists(module.typeId)) return `module type ${module.typeId} not found`;
    if (hasOwn(EFFECTS_BY_FAMILY, module.family) && !lookup.typeHasEffect(module.typeId, EFFECTS_BY_FAMILY[module.family])) {
      return `module type ${module.typeId} has no ${EFFECTS_BY_FAMILY[module.family]} effect for family ${module.family}`;
    }
  }
  for (const charge of fit.charges) {
    if (!lookup.typeExists(charge.typeId)) return `charge type ${charge.typeId} not found`;
  }
  return null;
}

/** @returns {{ok:true, rows:object[], invalid:Array<{fitId:string, detail:string}>}|{ok:false, reason:string}} */
function buildLoadoutRows({ fits, loadoutRowOf, lookup }) {
  if (!Array.isArray(fits) || typeof loadoutRowOf !== "function") return { ok: false, reason: "BAD_INPUT" };
  if (!lookup || typeof lookup.typeExists !== "function" || typeof lookup.typeHasEffect !== "function") {
    return { ok: false, reason: "TYPES_UNAVAILABLE" };
  }
  const rows = [];
  const invalid = [];
  for (const fit of fits) {
    let problem;
    try {
      problem = fitProblem(fit, lookup);
    } catch (error) {
      problem = `type lookup threw: ${(error && error.message) || error}`;
    }
    if (problem) invalid.push(Object.freeze({ fitId: fit.fitId, detail: problem }));
    else rows.push(loadoutRowOf(fit));
  }
  return { ok: true, rows, invalid };
}

function install(catalogExports, { build, onOutcome } = {}) {
  if (!catalogExports || typeof catalogExports !== "object" || typeof catalogExports[METHOD] !== "function") {
    return { ok: false, reason: "NOT_A_FUNCTION" };
  }
  if (typeof build !== "function") return { ok: false, reason: "NO_BUILD" };
  const original = catalogExports[METHOD];
  if (original[WRAPPED]) return { ok: true, alreadyInstalled: true };

  let tried = false;
  let extra = null;
  let memo = null;
  const note = (outcome, detail) => {
    if (typeof onOutcome !== "function") return;
    try {
      onOutcome(outcome, detail);
    } catch (_error) {
      return;
    }
  };
  function ensure() {
    if (tried) return extra;
    tried = true;
    try {
      const built = build();
      if (built && built.ok === true && Array.isArray(built.rows)) {
        extra = Object.freeze([...built.rows]);
        note("built", { rows: extra.length, invalid: Array.isArray(built.invalid) ? built.invalid : [] });
      } else {
        note("failed", { reason: (built && built.reason) || "BUILD_REFUSED" });
      }
    } catch (error) {
      extra = null;
      note("failed", { reason: "BUILD_THREW", error });
    }
    return extra;
  }
  const wrapped = function dangerNpcGeneratedRows(tableName) {
    const vendor = original.apply(this, arguments);
    if (tableName !== TABLE) return vendor;
    try {
      const rows = ensure();
      if (!rows || rows.length === 0) return vendor;
      if (memo && memo.vendor === vendor) return memo.out;
      const out = Object.freeze([...(Array.isArray(vendor) ? vendor : []), ...rows]);
      memo = { vendor, out };
      return out;
    } catch (_error) {
      return vendor;
    }
  };
  for (const symbol of Object.getOwnPropertySymbols(original)) {
    if (symbol !== WRAPPED) wrapped[symbol] = original[symbol];
  }
  wrapped[WRAPPED] = Object.freeze({ ensure });
  try {
    catalogExports[METHOD] = wrapped;
  } catch (_error) {
    return { ok: false, reason: "NOT_WRITABLE" };
  }
  if (catalogExports[METHOD] !== wrapped) return { ok: false, reason: "NOT_WRITABLE" };
  return { ok: true, alreadyInstalled: false };
}

module.exports = { WRAPPED, METHOD, TABLE, EFFECTS_BY_FAMILY, buildLoadoutRows, fitProblem, install };
