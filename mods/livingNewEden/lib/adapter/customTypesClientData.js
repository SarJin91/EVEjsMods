"use strict";

const API_SYMBOL = Symbol.for("evejs.customTypes");
const CODE_RE = /^ct-[0-9a-f]{8}$/;
const MAX_DETAIL = 120;

const isList = (value) => Array.isArray(value);
const idsOf = (value) => Object.freeze((isList(value) ? value : []).filter((id) => typeof id === "string"));

function previousOf(previous) {
  if (!previous || typeof previous !== "object" || typeof previous.code !== "string") return null;
  return Object.freeze({ code: previous.code, added: idsOf(previous.added), removed: idsOf(previous.removed),
    changed: idsOf(previous.changed) });
}

function readCustomTypesClientData(globalObject = globalThis) {
  try {
    const api = globalObject ? globalObject[API_SYMBOL] : undefined;
    if (!api || typeof api !== "object") return { ok: false, reason: "NOT_LOADED" };
    const data = api.clientData;
    if (!data || typeof data !== "object") return { ok: false, reason: "NO_CLIENT_DATA" };
    const code = data.code;
    const packCount = data.packCount;
    if (typeof code !== "string" || !CODE_RE.test(code) || !Number.isSafeInteger(packCount) || packCount < 0) {
      return { ok: false, reason: "NO_CLIENT_DATA" };
    }
    return Object.freeze({ ok: true, code, packCount, packIDs: idsOf(data.packIDs),
      changedAt: typeof data.changedAt === "string" ? data.changedAt : null, previous: previousOf(data.previous) });
  } catch (err) {
    return { ok: false, reason: "READ_FAILED", detail: String((err && err.message) || err).slice(0, MAX_DETAIL) };
  }
}

module.exports = { readCustomTypesClientData };
