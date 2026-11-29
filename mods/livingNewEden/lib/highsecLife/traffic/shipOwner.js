"use strict";

const CACHED = Object.freeze(["OK", "OWNER_IS_CHARACTER"]);

const isId = (x) => Number.isSafeInteger(x) && x > 0;

function ownerCandidateOf(presentedOrOrg) {
  if (!presentedOrOrg || typeof presentedOrOrg !== "object") return 0;
  return isId(presentedOrOrg.evejsCorporationId) ? presentedOrOrg.evejsCorporationId : 0;
}

function createOwnerGate(deps) {
  const read = deps && typeof deps.read === "function" ? deps.read : null;
  const bump = deps && typeof deps.bump === "function" ? deps.bump : () => {};
  const cacheMax = deps && isId(deps.cacheMax) ? deps.cacheMax : 1;
  const verdicts = new Map();

  const verdictOf = (ownerId) => {
    if (verdicts.has(ownerId)) return verdicts.get(ownerId);
    let v = null;
    try {
      v = read !== null ? read(ownerId) : null;
    } catch (_err) {
      v = null;
    }
    if (!v || typeof v !== "object") return { ok: false, reason: "READ_FAILED" };
    if (v.ok === true && CACHED.includes(v.reason)) {
      if (verdicts.size >= cacheMax) {
        verdicts.clear();
        bump("ownerCacheCleared");
      }
      verdicts.set(ownerId, v);
    }
    return v;
  };

  const check = (ownerId) => {
    if (!isId(ownerId)) return 0;
    const v = verdictOf(ownerId);
    if (v.ok !== true) {
      bump("ownerUnverified");
      return 0;
    }
    if (v.usable === true && v.reason === "OK") return ownerId;
    bump(v.reason === "OWNER_IS_CHARACTER" ? "ownerCharacter" : "ownerNoCorporation");
    return 0;
  };

  return Object.freeze({ check, size: () => verdicts.size });
}

module.exports = { ownerCandidateOf, createOwnerGate };
