"use strict";

const CHUNK_SPACE = 0x10000;
const CHUNK_DIGITS = 4;
const CODE_CHUNKS = 3;
const CODE_RE = /^[0-9A-F]{12}$/;

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;

function normalizeCode(code) {
  const text = typeof code === "string" ? code.trim().toUpperCase() : "";
  return CODE_RE.test(text) ? text : null;
}

function createQuoteBook(deps) {
  const rng = deps && deps.rng;
  if (!rng || typeof rng.nextInt !== "function") throw new TypeError("fuelDepots quotes: rng");
  const ttlOf = typeof deps.ttlMs === "function" ? deps.ttlMs : () => deps.ttlMs;
  const taken = typeof deps.isCodeTaken === "function" ? deps.isCodeTaken : () => false;
  const maxTries = Number.isSafeInteger(deps.maxCodeTries) && deps.maxCodeTries > 0 ? deps.maxCodeTries : 1;
  const byCharacter = new Map();

  function nextCode(characterId) {
    for (let i = 0; i < maxTries; i += 1) {
      let code = "";
      for (let c = 0; c < CODE_CHUNKS; c += 1) {
        code += rng.nextInt(0, CHUNK_SPACE - 1).toString(16).toUpperCase().padStart(CHUNK_DIGITS, "0");
      }
      if (!taken(characterId, code)) return code;
    }
    return null;
  }

  function createQuote(spec) {
    const s = spec || {};
    if (!isId(s.characterId) || !isId(s.depotId) || !isId(s.typeId) || !isId(s.units) || !isId(s.unitPriceIsk)
      || !isId(s.shipId) || !isTime(s.at)) return { ok: false, reason: "QUOTE_INVALID" };
    const ttl = ttlOf();
    if (!Number.isSafeInteger(ttl) || ttl <= 0) return { ok: false, reason: "QUOTE_INVALID", detail: "ttl" };
    const code = nextCode(s.characterId);
    if (code === null) return { ok: false, reason: "QUOTE_CODE_BUSY" };
    const quote = Object.freeze({ code, characterId: s.characterId, depotId: s.depotId, typeId: s.typeId,
      units: s.units, unitPriceIsk: s.unitPriceIsk, iskTotal: s.units * s.unitPriceIsk, shipId: s.shipId,
      createdAt: s.at, expiresAt: s.at + ttl });
    byCharacter.set(s.characterId, { quote, saleId: null });
    return { ok: true, quote };
  }

  function readQuote(characterId, code, at) {
    const entry = byCharacter.get(characterId);
    const wanted = normalizeCode(code);
    if (!entry || wanted === null || entry.quote.code !== wanted) return { ok: false, reason: "QUOTE_NOT_FOUND" };
    if (at > entry.quote.expiresAt) {
      byCharacter.delete(characterId);
      return { ok: false, reason: "QUOTE_EXPIRED" };
    }
    return { ok: true, quote: entry.quote, saleId: entry.saleId };
  }

  function markConfirmed(characterId, code, saleId) {
    const entry = byCharacter.get(characterId);
    if (entry && entry.quote.code === code) entry.saleId = saleId;
  }

  function prune(at) {
    let removed = 0;
    for (const [characterId, entry] of byCharacter) {
      if (at > entry.quote.expiresAt) {
        byCharacter.delete(characterId);
        removed += 1;
      }
    }
    return removed;
  }

  return Object.freeze({ createQuote, readQuote, markConfirmed, prune, size: () => byCharacter.size,
    clear: () => byCharacter.clear() });
}

module.exports = { createQuoteBook, normalizeCode };
