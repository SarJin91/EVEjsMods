"use strict";

const API_SYMBOL = Symbol.for("evejs.customTypes");

function apiOf(globalObj) {
  const api = globalObj !== null && typeof globalObj === "object" ? globalObj[API_SYMBOL] : undefined;
  return api !== null && typeof api === "object" ? api : null;
}

function call(globalObj, name, args) {
  try {
    const api = apiOf(globalObj);
    if (api === null) return { ok: false, reason: "NO_CUSTOM_TYPES" };
    if (typeof api[name] !== "function") return { ok: false, reason: "CUSTOM_TYPES_TOO_OLD" };
    const result = api[name](...args);
    if (result === null || typeof result !== "object") return { ok: false, reason: "INTERNAL" };
    return result;
  } catch (_err) {
    return { ok: false, reason: "INTERNAL" };
  }
}

function readCatalog(globalObj) {
  return call(globalObj, "catalog", []);
}

function readType(globalObj, typeID) {
  return call(globalObj, "catalogType", [typeID]);
}

function createSource(globalObj = globalThis) {
  return Object.freeze({
    readCatalog: () => readCatalog(globalObj),
    readType: (typeID) => readType(globalObj, typeID),
  });
}

module.exports = { API_SYMBOL, readCatalog, readType, createSource };
