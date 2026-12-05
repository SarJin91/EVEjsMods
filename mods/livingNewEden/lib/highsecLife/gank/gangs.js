"use strict";

const { createRng, deriveSeed } = require("../../util/rng");
const { GANG_NAME_PARTS } = require("./data");

const DAY_MS = 86400000;
const SEC_MIN = -10000;
const STANDING_MIN = -10000;
const GANG_STATE = Object.freeze({ ACTIVE: "ACTIVE", RETIRED: "RETIRED" });

function effectiveSec(gang, now, R) {
  const base = gang.sec_milli;
  if (base >= R.secRegenCapMilli) return base;
  const elapsed = Math.max(0, now - gang.sec_at);
  const regen = Math.floor((elapsed * R.secRegenMilliPerDay) / DAY_MS);
  return Math.max(base, Math.min(R.secRegenCapMilli, base + regen));
}

function isEligible(gang, systemSecMilli, now, R) {
  if (!gang || gang.state !== GANG_STATE.ACTIVE) return false;
  return effectiveSec(gang, now, R) >= R.outlawSecMilli || systemSecMilli < R.minSecMilliForOutlaws;
}

function pickGang(gangsInSystem, activeTotal, systemSecMilli, now, R, rng) {
  const active = (Array.isArray(gangsInSystem) ? gangsInSystem : [])
    .filter((g) => g && g.state === GANG_STATE.ACTIVE).sort((a, b) => a.gang_id - b.gang_id);
  const eligible = active.filter((g) => isEligible(g, systemSecMilli, now, R));
  if (eligible.length > 0) return { kind: "EXISTING", gang: eligible[rng.nextInt(0, eligible.length - 1)] };
  if (activeTotal < R.maxGangs && active.length < R.maxGangsPerSystem) return { kind: "NEW" };
  return { kind: "NONE", reason: "NO_GANG" };
}

function gangAfterGank(gang, killed, now, R) {
  const sec = Math.max(SEC_MIN, effectiveSec(gang, now, R) - R.secLossMilliPerGank);
  const retired = sec <= R.retireSecMilli;
  return {
    sec_milli: sec,
    sec_at: now,
    standing_milli: Math.max(STANDING_MIN, gang.standing_milli - R.standingLossMilliPerGank),
    ganks: gang.ganks + 1,
    kills: gang.kills + (killed ? 1 : 0),
    state: retired ? GANG_STATE.RETIRED : GANG_STATE.ACTIVE,
    retired_at: retired ? now : null,
  };
}

function gangNameOf(worldSeed, gangId) {
  const rng = createRng(deriveSeed(worldSeed >>> 0, "hs-gank-gang", gangId));
  const [first, second] = GANG_NAME_PARTS;
  return `${first[rng.nextInt(0, first.length - 1)]} ${second[rng.nextInt(0, second.length - 1)]}`;
}

const slotPermutations = new Map();
const SLOT_PERMUTATION_CACHE = 8;

function slotPermutationOf(worldSeed) {
  const seed = worldSeed >>> 0;
  if (slotPermutations.has(seed)) return slotPermutations.get(seed);
  const [first, second] = GANG_NAME_PARTS;
  const perm = Array.from({ length: first.length * second.length }, (_v, i) => i);
  const rng = createRng(deriveSeed(seed, "hs-gank-corp-name", 0));
  for (let i = perm.length - 1; i > 0; i -= 1) {
    const j = rng.nextInt(0, i);
    const t = perm[i];
    perm[i] = perm[j];
    perm[j] = t;
  }
  if (slotPermutations.size >= SLOT_PERMUTATION_CACHE) slotPermutations.clear();
  const frozen = Object.freeze(perm);
  slotPermutations.set(seed, frozen);
  return frozen;
}

function slotNameOf(worldSeed, slot) {
  const perm = slotPermutationOf(worldSeed);
  if (!Number.isSafeInteger(slot) || slot < 1 || slot > perm.length) return null;
  const [first, second] = GANG_NAME_PARTS;
  const i = perm[slot - 1];
  return `${first[Math.floor(i / second.length)]} ${second[i % second.length]}`;
}

module.exports = { GANG_STATE, effectiveSec, isEligible, pickGang, gangAfterGank, gangNameOf, slotNameOf };
