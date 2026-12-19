"use strict";

function countOf(value) {
  const numeric = Math.trunc(Number(value));
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
}

function volumeOf(unitVolumeOf, typeID) {
  const id = countOf(typeID);
  if (!id) return 0;
  const volume = Number(unitVolumeOf(id));
  return Number.isFinite(volume) && volume > 0 ? volume : 0;
}

function activityKeyOf(activityID, activity) {
  if (activityID === Number(activity.MANUFACTURING)) return "manufacturing";
  if (activityID === Number(activity.REACTION)) return "reaction";
  if (activityID === Number(activity.INVENTION)) return "invention";
  return null;
}

function outputVolumeOf(job, deps) {
  const runs = countOf(job && job.runs);
  if (!runs) return 0;
  const activityID = Number(job.activityID);
  if (activityID === Number(deps.activity.COPYING)) return runs * volumeOf(deps.unitVolumeOf, job.blueprintTypeID);
  const key = activityKeyOf(activityID, deps.activity);
  if (!key) return 0;
  const definition = deps.definitionOf(countOf(job.blueprintTypeID));
  const entry = definition && definition.activities ? definition.activities[key] : null;
  if (!entry || !Array.isArray(entry.products)) return runs * volumeOf(deps.unitVolumeOf, job.productTypeID);
  let volume = 0;
  for (const product of entry.products) {
    if (!product) continue;
    volume += runs * Math.max(1, countOf(product.quantity)) * volumeOf(deps.unitVolumeOf, product.typeID);
  }
  return volume;
}

function materialsVolumeOf(materialMap, unitVolumeOf) {
  if (!materialMap || typeof materialMap !== "object") return 0;
  let volume = 0;
  for (const [typeID, quantity] of Object.entries(materialMap)) {
    volume += countOf(quantity) * volumeOf(unitVolumeOf, typeID);
  }
  return volume;
}

module.exports = { outputVolumeOf, materialsVolumeOf };
