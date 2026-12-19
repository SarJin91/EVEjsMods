"use strict";

const VERSION = 1;
const NO_HULLS = Object.freeze(new Map());

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function refused(problem) {
  return { ok: false, sde: 0, hulls: NO_HULLS, problem };
}

function parseHullGraphics(doc) {
  if (!isPlainObject(doc) || doc.version !== VERSION || !positiveInt(doc.sde) || !isPlainObject(doc.hulls)) {
    return refused(`file must be an object with version ${VERSION}, an sde number and a hulls object`);
  }
  const hulls = new Map();
  for (const [key, hull] of Object.entries(doc.hulls)) {
    const graphicId = Number(key);
    if (!positiveInt(graphicId) || String(graphicId) !== key) {
      return refused(`graphic ${key} is not a positive integer`);
    }
    if (typeof hull !== "string" || hull === "") return refused(`graphic ${key}: hull must be a non-empty string`);
    hulls.set(graphicId, hull);
  }
  if (hulls.size === 0) return refused("hulls object is empty");
  return { ok: true, sde: doc.sde, hulls, problem: null };
}

module.exports = { VERSION, NO_HULLS, parseHullGraphics };
