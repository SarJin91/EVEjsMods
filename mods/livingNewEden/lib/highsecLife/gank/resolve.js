"use strict";

const { createRng } = require("../../util/rng");

const PERMILLE = 1000;
const MS_PER_S = 1000;
const OUTCOME = Object.freeze({ KILLED: "VICTIM_KILLED", SURVIVED: "VICTIM_SURVIVED" });

const POSITIVE = Object.freeze(["gankers", "gankerDps", "victimEhp", "varMinPermille", "varMaxPermille"]);
const NON_NEGATIVE = Object.freeze(["concordDelayMs", "escorts", "maxEscortsCounted", "escortEhpPermille"]);

function invalid(detail) {
  return { ok: false, reason: "INVALID_SNAPSHOT", detail };
}

function resolveGank(snapshot, seed) {
  const s = snapshot;
  if (!s || typeof s !== "object") return invalid("snapshot");
  for (const k of POSITIVE) if (!Number.isSafeInteger(s[k]) || s[k] <= 0) return invalid(k);
  for (const k of NON_NEGATIVE) if (!Number.isSafeInteger(s[k]) || s[k] < 0) return invalid(k);
  if (s.varMinPermille > s.varMaxPermille) return invalid("varMinPermille>varMaxPermille");
  if (!Number.isSafeInteger(seed) || seed < 0) return invalid("seed");
  const roll = createRng(seed).nextInt(s.varMinPermille, s.varMaxPermille);
  const raw = Math.floor((s.gankers * s.gankerDps * s.concordDelayMs) / MS_PER_S);
  const damage = Math.floor((raw * roll) / PERMILLE);
  const counted = Math.min(s.escorts, s.maxEscortsCounted);
  const effectiveEhp = Math.max(1, Math.floor((s.victimEhp * (PERMILLE + counted * s.escortEhpPermille)) / PERMILLE));
  if (!Number.isSafeInteger(damage) || !Number.isSafeInteger(effectiveEhp)) return invalid("overflow");
  return { ok: true, outcome: damage >= effectiveEhp ? OUTCOME.KILLED : OUTCOME.SURVIVED, damage, effectiveEhp,
    gankersLost: s.gankers };
}

module.exports = { OUTCOME, resolveGank };
