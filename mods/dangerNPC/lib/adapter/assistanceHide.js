"use strict";

const WRAPPED = Symbol.for("dangerNPC.assistanceHide");
const METHOD = "getNpcAssistanceModules";
const HIDDEN_FAMILIES = Object.freeze(["remoteArmor", "remoteShield", "remoteHull", "remoteCapacitor"]);

const familyOf = (entry) => (entry && entry.definition ? entry.definition.family : null);

/**
 * View of the equipment exports for the vendor NPC brain only: remote repair modules of registered logistics ships are
 * hidden while the driver can run them. Every other property reads through to the real exports, which stay untouched.
 * @param {object} equipmentExports
 * @param {{roleOf:Function, isActive?:Function}} deps
 * @returns {{ok:true, view:object, original:Function}|{ok:false, reason:string}}
 */
function hiddenView(equipmentExports, { roleOf, isActive } = {}) {
  if (!equipmentExports || typeof equipmentExports !== "object" || typeof equipmentExports[METHOD] !== "function") {
    return { ok: false, reason: "NOT_A_FUNCTION" };
  }
  if (typeof roleOf !== "function") return { ok: false, reason: "NO_ROLE_OF" };
  const active = typeof isActive === "function" ? isActive : () => true;
  const original = equipmentExports[METHOD];

  const wrapped = function dangerNpcAssistanceModules(entity) {
    const result = original.apply(this, arguments);
    try {
      if (!Array.isArray(result) || result.length === 0 || !entity) return result;
      const owner = roleOf(entity.itemID);
      if (!owner || owner.ok !== true || owner.role !== "logistics" || active() !== true) return result;
      return result.filter((entry) => !HIDDEN_FAMILIES.includes(familyOf(entry)));
    } catch (_error) {
      return result;
    }
  };
  for (const symbol of Object.getOwnPropertySymbols(original)) {
    if (symbol !== WRAPPED) wrapped[symbol] = original[symbol];
  }
  wrapped[WRAPPED] = Object.freeze({ original });
  const view = Object.create(equipmentExports, {
    [METHOD]: { value: wrapped, enumerable: true, writable: true, configurable: true },
  });
  return { ok: true, view, original };
}

module.exports = { WRAPPED, METHOD, HIDDEN_FAMILIES, hiddenView };
