"use strict";

const { RELATIONS } = require("../affiliation/schema");

const NPC_HOSTILITY_METHODS = Object.freeze(["scan", "sync", "releaseOwner", "releaseSystem", "ownsFlag",
  "isHostile", "getStatus", "stop", "ownerOf"]);

const METRICS = Object.freeze({
  engaged: "npcHostility.engaged",
  released: "npcHostility.released",
  repaired: "npcHostility.repaired",
  refused: "npcHostility.refused",
  releaseFailed: "npcHostility.releaseFailed",
  swept: "npcHostility.swept",
  sceneReleased: "npcHostility.sceneReleased",
  quarantined: "npcHostility.quarantined",
  responded: "npcHostility.responded",
  retargeted: "npcHostility.retargeted",
  responseReleased: "npcHostility.responseReleased",
  countered: "npcHostility.countered",
  counterReleased: "npcHostility.counterReleased",
  counterRepaired: "npcHostility.counterRepaired",
  pendingKindDropped: "npcHostility.pendingKindDropped",
  cascadeReleased: "npcHostility.cascadeReleased",
  registrySkipped: "npcHostility.registrySkipped",
  registryTargets: "npcHostility.registryTargets",
  attackers: "npcHostility.attackers",
  targets: "npcHostility.targets",
  responders: "npcHostility.responders",
  counters: "npcHostility.counters",
  scanMs: "npcHostility.scanMs",
});

const COUNTER_KEYS = Object.freeze(["engaged", "released", "repaired", "refused", "releaseFailed", "swept",
  "sceneReleased", "quarantined", "responded", "retargeted", "responseReleased", "countered", "counterReleased",
  "counterRepaired", "pendingKindDropped", "cascadeReleased", "registrySkipped", "registryTargets"]);

const MINING_WAVE_KIND = "lneMiningWave";

const KIND_RE = /^[A-Za-z][A-Za-z0-9:_-]{0,63}$/;
const INT_KEYS = Object.freeze(["maxScanEntities", "maxCandidates", "maxEngaged", "maxRepairs", "ledgerTtlMs",
  "maxSweepPerCall", "repairQuarantineMs", "maxResponsesPerSync"]);
const RESPONDER_PRIORITIES = Object.freeze(["attackerFirst", "playerFirst"]);
const MAX_DETAIL_LENGTH = 160;

function parseKinds(value) {
  if (typeof value !== "string") return { ok: false };
  const kinds = value.split(",").map((part) => part.trim()).filter((part) => part !== "");
  if (!kinds.every((kind) => KIND_RE.test(kind)) || new Set(kinds).size !== kinds.length) return { ok: false };
  return { ok: true, kinds };
}

function parseRelations(value) {
  const read = parseKinds(value);
  return read.ok && read.kinds.length > 0 && read.kinds.every((r) => RELATIONS.includes(r)) ? read : { ok: false };
}

function settingsOf(config) {
  const h = config && config.npcHostility;
  if (!h || typeof h !== "object") return { ok: false, detail: "npcHostility section missing" };
  for (const key of ["enabled", "vetoFriendlyTable", "returnFireEnabled", "responderSiteContent",
    "miningWaveResponds"]) {
    if (typeof h[key] !== "boolean") return { ok: false, detail: `${key} is not a boolean` };
  }
  if (h.attackerTargetsEnabled !== undefined && typeof h.attackerTargetsEnabled !== "boolean") {
    return { ok: false, detail: "attackerTargetsEnabled is not a boolean" };
  }
  if (!Number.isFinite(h.hostileBelowStanding)) return { ok: false, detail: "hostileBelowStanding is not a number" };
  for (const key of INT_KEYS) {
    if (!Number.isSafeInteger(h[key]) || h[key] < 0) return { ok: false, detail: `${key} is not an integer` };
  }
  const kinds = parseKinds(h.excludeKinds);
  if (!kinds.ok) return { ok: false, detail: "excludeKinds is not a kind list" };
  const responderKinds = parseKinds(h.responderKinds);
  if (!responderKinds.ok) return { ok: false, detail: "responderKinds is not a kind list" };
  if (!RESPONDER_PRIORITIES.includes(h.responderPriority)) {
    return { ok: false, detail: "responderPriority is not attackerFirst or playerFirst" };
  }
  if (h.trafficEnabled !== undefined && typeof h.trafficEnabled !== "boolean") {
    return { ok: false, detail: "trafficEnabled is not a boolean" };
  }
  const registryKinds = h.registryKinds === undefined ? { ok: true, kinds: [] } : parseKinds(h.registryKinds);
  if (!registryKinds.ok) return { ok: false, detail: "registryKinds is not a kind list" };
  const relations = h.trafficRelations === undefined ? { ok: true, kinds: [] } : parseRelations(h.trafficRelations);
  if (!relations.ok) return { ok: false, detail: "trafficRelations is not a relation list" };
  const effectiveResponders = h.miningWaveResponds && !responderKinds.kinds.includes(MINING_WAVE_KIND)
    ? [...responderKinds.kinds, MINING_WAVE_KIND] : responderKinds.kinds;
  return { ok: true, settings: Object.freeze({ enabled: h.enabled, hostileBelowStanding: h.hostileBelowStanding,
    vetoFriendlyTable: h.vetoFriendlyTable, excludeKinds: Object.freeze(kinds.kinds),
    returnFireEnabled: h.returnFireEnabled, responderKinds: Object.freeze(effectiveResponders),
    miningWaveResponds: h.miningWaveResponds, attackerTargetsEnabled: h.attackerTargetsEnabled === true,
    responderSiteContent: h.responderSiteContent, responderPriority: h.responderPriority,
    trafficEnabled: h.trafficEnabled === true, registryKinds: Object.freeze(registryKinds.kinds),
    trafficRelations: Object.freeze(relations.kinds),
    ...Object.fromEntries(INT_KEYS.map((key) => [key, h[key]])) }) };
}

module.exports = { NPC_HOSTILITY_METHODS, METRICS, COUNTER_KEYS, MAX_DETAIL_LENGTH, RESPONDER_PRIORITIES,
  MINING_WAVE_KIND, parseKinds, parseRelations, settingsOf };
