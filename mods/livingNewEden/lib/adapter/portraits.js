"use strict";

const STORE_PATH = "services/character/portraitImageStore";
const PORTRAIT_SIZES = Object.freeze([32, 64, 128, 256]);
const PROBE_SIZE = 64;
const EXTENSIONS = Object.freeze(["jpg", "png"]);
const MAX_DETAIL = 120;

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const detailOf = (err) => String((err && (err.code || err.message)) || err || "").slice(0, MAX_DETAIL);

function createPortraitSeams(requireGame, disabledReason) {
  const offReason = typeof disabledReason === "function" ? disabledReason : () => null;

  function storeOf(symbol) {
    const off = offReason();
    if (off) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: String(off).slice(0, MAX_DETAIL) };
    const loaded = typeof requireGame === "function" ? requireGame(STORE_PATH) : null;
    const store = loaded && loaded.ok === true ? loaded.exports : null;
    if (!store || typeof store[symbol] !== "function") return { ok: false, reason: "SEAM_UNAVAILABLE", detail: symbol };
    return { ok: true, store };
  }

  function hasPortrait(characterId) {
    if (!isId(characterId)) return { ok: false, reason: "INVALID_INPUT" };
    const s = storeOf("findCharacterPortraitPath");
    if (!s.ok) return s;
    try {
      return { ok: true, has: s.store.findCharacterPortraitPath(characterId, PROBE_SIZE) !== null };
    } catch (err) {
      return { ok: false, reason: "VENDOR_FAILED", detail: detailOf(err) };
    }
  }

  function storePortrait(characterId, bytes, ext) {
    if (!isId(characterId) || !Buffer.isBuffer(bytes) || bytes.length === 0 || !EXTENSIONS.includes(ext)) {
      return { ok: false, reason: "INVALID_INPUT" };
    }
    const s = storeOf("storeCharacterPortrait");
    if (!s.ok) return s;
    try {
      const res = s.store.storeCharacterPortrait(characterId, bytes, { extension: ext, sizes: [...PORTRAIT_SIZES] });
      if (!res || res.success !== true) {
        return { ok: false, reason: "VENDOR_FAILED", detail: String((res && res.errorMsg) || "no_result").slice(0, MAX_DETAIL) };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: "VENDOR_FAILED", detail: detailOf(err) };
    }
  }

  return Object.freeze({ hasPortrait, storePortrait });
}

module.exports = { createPortraitSeams, PORTRAIT_SIZES, STORE_PATH };
