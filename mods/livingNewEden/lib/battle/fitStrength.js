"use strict";

const { applyTypeOverlay, OVERLAY_FIELDS, FIT_STRENGTH_INVALID } = require("./strength");

const loadCommittedOverlay = () => require("./data/fitStrengthTypes");
const loadBaseCatalog = () => require("./data/strengthCatalog");

const OFF = Object.freeze({ state: "off", data: undefined });

/**
 * @param {object} config resolved mod config
 * @param {{loadOverlay?:() => object, base?:object}} [deps]
 * @returns {{state:"off", data:undefined}
 *   | {state:"applied", data:object, applied:number, fields:string[], sourceHash:string}
 *   | {state:"rejected", data:undefined, reason:string, detail:string}}
 */
function strengthSourceOf(config, deps) {
  const realFits = config && config.realFits;
  const strength = realFits && realFits.strength;
  if (!realFits || realFits.enabled !== true || !strength || strength.enabled !== true) return OFF;
  const fields = OVERLAY_FIELDS.filter((field) => field !== "ehp" || strength.ehpEnabled === true);
  const loadOverlay = deps && typeof deps.loadOverlay === "function" ? deps.loadOverlay : loadCommittedOverlay;
  let overlay;
  let base;
  try {
    overlay = loadOverlay();
    base = deps && deps.base ? deps.base : loadBaseCatalog();
  } catch (err) {
    return { state: "rejected", data: undefined, reason: FIT_STRENGTH_INVALID,
      detail: `overlay data unreadable: ${(err && err.message) || err}` };
  }
  const merged = applyTypeOverlay(base, overlay, { fields });
  if (!merged.ok) return { state: "rejected", data: undefined, reason: merged.reason, detail: merged.detail };
  return { state: "applied", data: merged.data, applied: merged.applied, fields,
    sourceHash: overlay.HEADER.sourceHash };
}

module.exports = { strengthSourceOf };
