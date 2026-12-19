"use strict";

const KIND_FACTION = "faction";
const KIND_FREE_CORP = "freeCorp";
const KIND_CAPSULEER = "capsuleer";
const KIND_POP_CORP = "popCorp";
const KIND_POP_PILOT = "popPilot";
const KIND_NONE = "none";
const KINDS = Object.freeze([KIND_FACTION, KIND_FREE_CORP, KIND_CAPSULEER, KIND_POP_CORP, KIND_POP_PILOT, KIND_NONE]);
const OWNER_KINDS = Object.freeze([KIND_FREE_CORP, KIND_CAPSULEER, KIND_POP_CORP, KIND_POP_PILOT]);
const NO_PAYER = Object.freeze({ ok: true, payer: Object.freeze({ kind: KIND_NONE, id: 0 }) });

const isId = (v) => Number.isSafeInteger(v) && v > 0;

function resolvePayer(subject) {
  const s = subject && typeof subject === "object" ? subject : {};
  if (s.ownerKind !== undefined && s.ownerKind !== null) {
    if (s.ownerKind === KIND_NONE) return NO_PAYER;
    if (!OWNER_KINDS.includes(s.ownerKind) || !isId(s.ownerId)) return { ok: false, reason: "PAYER_UNKNOWN" };
    return { ok: true, payer: Object.freeze({ kind: s.ownerKind, id: s.ownerId }) };
  }
  if (isId(s.factionId)) return { ok: true, payer: Object.freeze({ kind: KIND_FACTION, id: s.factionId }) };
  return { ok: false, reason: "PAYER_UNKNOWN" };
}

module.exports = { resolvePayer, KINDS, OWNER_KINDS, KIND_FACTION, KIND_FREE_CORP, KIND_CAPSULEER, KIND_POP_CORP,
  KIND_POP_PILOT, KIND_NONE };
