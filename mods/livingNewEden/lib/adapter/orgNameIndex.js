"use strict";

const CORPORATION_STATE = "services/corporation/corporationState";
const ORG_KINDS = Object.freeze(["corporation", "alliance"]);
const DEFAULT_TTL_MS = 600000;
const DETAIL_MAX = 200;

const orgKey = (value) => String(value).trim().toLowerCase();
const tickerKey = (value) => String(value).trim().toUpperCase();
const characterKey = (value) => String(value).normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

function addKey(set, value, keyOf) {
  if (typeof value !== "string") return;
  const key = keyOf(value);
  if (key !== "") set.add(key);
}

function recordsOf(table) {
  return table && table.records && typeof table.records === "object" ? Object.values(table.records) : [];
}

function detailOf(err) {
  return String((err && err.message) || err).slice(0, DETAIL_MAX);
}

function createOrgNameIndex(deps) {
  const requireGame = deps.requireGame;
  const characterNameKeys = typeof deps.characterNameKeys === "function" ? deps.characterNameKeys : null;
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const ttlMs = Number.isSafeInteger(deps.ttlMs) && deps.ttlMs > 0 ? deps.ttlMs : DEFAULT_TTL_MS;
  const disabledReason = typeof deps.disabledReason === "function" ? deps.disabledReason : () => null;

  let index = null;
  let failure = null;
  let lastBuildMs = 0;

  function build(at) {
    const drift = disabledReason();
    if (drift !== null) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: String(drift).slice(0, DETAIL_MAX) };
    const loaded = requireGame(CORPORATION_STATE);
    if (!loaded || loaded.ok !== true) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: String(loaded && loaded.reason).slice(0, DETAIL_MAX) };
    }
    const vendor = loaded.exports;
    if (!vendor || typeof vendor.ensureCorporationsInitialized !== "function"
      || typeof vendor.ensureAlliancesInitialized !== "function") {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "corporationState initializers" };
    }
    const orgs = new Set();
    const tickers = new Set();
    let characters = null;
    try {
      for (const rec of recordsOf(vendor.ensureCorporationsInitialized())) {
        if (!rec || typeof rec !== "object") continue;
        addKey(orgs, rec.corporationName, orgKey);
        addKey(tickers, rec.tickerName, tickerKey);
      }
      for (const rec of recordsOf(vendor.ensureAlliancesInitialized())) {
        if (!rec || typeof rec !== "object") continue;
        addKey(orgs, rec.allianceName, orgKey);
        addKey(tickers, rec.shortName, tickerKey);
      }
      const chars = characterNameKeys !== null ? characterNameKeys() : null;
      if (chars && chars.ok === true && chars.keys instanceof Set) characters = chars.keys;
    } catch (err) {
      return { ok: false, reason: "INDEX_FAILED", detail: detailOf(err) };
    }
    const ms = Math.max(0, now() - at);
    lastBuildMs = ms;
    index = { builtAt: at, orgs, tickers, characters };
    return { ok: true, ms };
  }

  function ensure() {
    const at = now();
    if (index !== null && at - index.builtAt < ttlMs) return { ok: true, ms: null };
    if (failure !== null && at - failure.at < ttlMs) return failure.result;
    const r = build(at);
    if (r.ok) {
      failure = null;
      return r;
    }
    index = null;
    if (r.reason === "INDEX_FAILED") failure = { at, result: r };
    return r;
  }

  function taken(spec) {
    if (!spec || typeof spec !== "object" || !ORG_KINDS.includes(spec.kind)
      || typeof spec.name !== "string" || spec.name.trim() === "") {
      return { ok: false, reason: "INVALID_INPUT", detail: "spec" };
    }
    if (spec.ticker !== undefined && typeof spec.ticker !== "string") {
      return { ok: false, reason: "INVALID_INPUT", detail: "ticker" };
    }
    const ready = ensure();
    if (!ready.ok) return ready;
    const built = ready.ms !== null ? { indexMs: ready.ms } : {};
    if (index.orgs.has(orgKey(spec.name))) return { ok: true, taken: true, by: "org", ...built };
    if (index.characters !== null && index.characters.has(characterKey(spec.name))) {
      return { ok: true, taken: true, by: "character", ...built };
    }
    if (typeof spec.ticker === "string" && spec.ticker.trim() !== "" && index.tickers.has(tickerKey(spec.ticker))) {
      return { ok: true, taken: true, by: "ticker", ...built };
    }
    return { ok: true, taken: false, ...built, ...(index.characters === null ? { charactersUnchecked: true } : {}) };
  }

  function noteTaken(spec) {
    if (!spec || typeof spec !== "object" || typeof spec.name !== "string" || spec.name.trim() === "") {
      return { ok: false, reason: "INVALID_INPUT", detail: "name" };
    }
    if (index === null) return { ok: true, noted: false };
    addKey(index.orgs, spec.name, orgKey);
    addKey(index.tickers, spec.ticker, tickerKey);
    return { ok: true, noted: true };
  }

  function status() {
    if (index === null) {
      return Object.freeze({ builtAt: 0, orgs: 0, tickers: 0, characters: null, buildMs: lastBuildMs,
        ...(failure !== null ? { reason: failure.result.reason } : {}) });
    }
    return Object.freeze({ builtAt: index.builtAt, orgs: index.orgs.size, tickers: index.tickers.size,
      characters: index.characters !== null ? index.characters.size : null, buildMs: lastBuildMs });
  }

  return Object.freeze({ taken, noteTaken, status });
}

module.exports = { createOrgNameIndex, ORG_KINDS };
