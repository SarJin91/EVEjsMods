"use strict";

const { OWNER_KINDS } = require("./schema");

const ABSENT_REASONS = new Set(["AFFILIATION_DISABLED", "AFFILIATION_UNAVAILABLE", "NOT_RUNNING", "STOPPED",
  "HIGHSEC_LIFE_UNAVAILABLE", "disabled_by_config"]);

const posInt = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);

function isAbsent(reason) {
  const r = String(reason || "");
  return ABSENT_REASONS.has(r) || r.startsWith("dependency_disabled");
}

function read(fn, arg) {
  if (typeof fn !== "function") return { value: null, failed: false };
  try {
    const value = fn(arg);
    if (!value || typeof value !== "object") return { value: null, failed: false };
    if (value.ok !== true) return { value: null, failed: !isAbsent(value.reason) };
    return { value, failed: false };
  } catch (_err) {
    return { value: null, failed: true };
  }
}

function orgOf(orgId, origin) {
  return Object.freeze({ orgId: posInt(orgId), origin: String(origin || "") });
}

function resolveOwner(kill, readers) {
  const k = kill && typeof kill === "object" ? kill : {};
  const r = readers && typeof readers === "object" ? readers : {};
  let ownerId = posInt(k.ownerId);
  let victimFactionId = posInt(k.victimFactionId) || null;
  if (k.ownerSource === "faction") {
    return Object.freeze({ ownerId, ownerKind: "faction", victimFactionId, org: null, via: "faction",
      readFailed: false });
  }
  let readFailed = false;
  let via = "legacy";
  let org = null;
  const victimId = posInt(k.victimId);
  if (k.kind === "traffic" && victimId > 0) {
    const p = read(r.presentedOf, victimId);
    readFailed = readFailed || p.failed;
    const shown = p.value;
    if (shown && shown.found === true && posInt(shown.corporationId) > 0) {
      ownerId = shown.corporationId;
      victimFactionId = posInt(shown.factionId) || victimFactionId;
      org = orgOf(shown.orgId, shown.origin);
      via = "presented";
    }
  }
  const c = read(r.chainOfCorp, ownerId);
  readFailed = readFailed || c.failed;
  const chain = c.value;
  if (chain && chain.found === true && chain.corp && typeof chain.corp === "object") {
    return Object.freeze({ ownerId, ownerKind: "lne_corp", victimFactionId,
      org: orgOf(chain.corp.orgId, chain.corp.origin), via: via === "presented" ? "presented" : "registry",
      readFailed });
  }
  if (via === "presented") {
    return Object.freeze({ ownerId, ownerKind: "lne_corp", victimFactionId, org, via, readFailed });
  }
  let ownerKind = "npc_corp";
  try {
    const legacy = typeof r.legacyKind === "function" ? r.legacyKind(ownerId, k.ownerSource) : "npc_corp";
    ownerKind = OWNER_KINDS.includes(legacy) ? legacy : "npc_corp";
  } catch (_err) {
    readFailed = true;
    ownerKind = "npc_corp";
  }
  return Object.freeze({ ownerId, ownerKind, victimFactionId, org: null, via: "legacy", readFailed });
}

module.exports = { resolveOwner };
