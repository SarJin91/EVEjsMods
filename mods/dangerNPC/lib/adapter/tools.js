"use strict";

const REQUIRED = Object.freeze(["runtime", "service", "equipment"]);
const BAD_STATES = Object.freeze(["drift", "refused"]);
const METHOD = "getNpcAssistanceModules";

function sumLayers(layers) {
  if (!layers || typeof layers !== "object") return 0;
  return (Number(layers.shield) || 0) + (Number(layers.armor) || 0) + (Number(layers.structure) || 0);
}

/**
 * Driver tools over vendor exports resolved by the module hook; every call resolves them lazily.
 * @param {{resolve:(name:string)=>object|null, stateOf:(name:string)=>string}} seams
 */
function createTools(seams) {
  const get = (name) => seams.resolve(name);
  return Object.freeze({
    ready() {
      const missing = REQUIRED.filter((name) => !get(name));
      if (missing.length === 0) return { ok: true };
      const drifted = missing.some((name) => BAD_STATES.includes(seams.stateOf(name)));
      return { ok: false, reason: drifted ? "SEAM_DRIFT" : "SEAMS_PENDING", missing };
    },
    sceneOf(systemId) {
      const runtime = get("runtime");
      return runtime ? runtime.scenes.get(systemId) || null : null;
    },
    assistanceModules(entity) {
      return get("equipment")[METHOD](entity);
    },
    assistanceRange(entity, moduleItem) {
      const equipment = get("equipment");
      if (!equipment) return Infinity;
      const range = Number(equipment.estimateNpcAssistanceEffectiveRange(entity, moduleItem));
      return Number.isFinite(range) && range > 0 ? range : Infinity;
    },
    needRatio(entity, family) {
      const behavior = get("behavior");
      if (!behavior) return 0;
      const need = Number(behavior.resolveNpcAssistanceNeedRatio(entity, family));
      return Number.isFinite(need) ? need : 0;
    },
    capRatio(entity) {
      const capacitor = get("capacitor");
      if (!capacitor) return null;
      const ratio = Number(capacitor.getEntityCapacitorRatio(entity));
      return Number.isFinite(ratio) ? ratio : null;
    },
    hpRatio(entity) {
      const damage = get("damage");
      if (!damage) return 1;
      const max = damage.getEntityMaxHealthLayers(entity);
      const total = sumLayers(max);
      if (total <= 0) return 1;
      return sumLayers(damage.getEntityCurrentHealthLayers(entity, max)) / total;
    },
    /** @returns {{type:string, targetID:number}|null|undefined} undefined when the controller cannot be read */
    manualOrderOf(entityId) {
      const service = get("service");
      if (!service || typeof service.getControllerByEntityID !== "function") return undefined;
      const controller = service.getControllerByEntityID(entityId);
      if (!controller || typeof controller !== "object") return undefined;
      const order = controller.manualOrder;
      if (!order || typeof order !== "object") return null;
      return { type: String(order.type || ""), targetID: Number(order.targetID) || 0 };
    },
    issueOrder(entityId, order) {
      return get("service").issueManualOrder(entityId, order);
    },
    wake(entityId) {
      return get("service").wakeNpcController(entityId, 0);
    },
  });
}

module.exports = { createTools };
