"use strict";

const { deterministicUnit } = require("../../util/rng");

const PERMILLE = 1000;
const OWN_SPACE_PATROL_PURPOSE = "OWN_SPACE_PATROL";
const OWN_SPACE_BANDS = Object.freeze(["highsec", "lowsec"]);
const EMPTY_SET = new Set();

function ownSpaceBandOf(seed, fleetId, P) {
  const high = Number.isSafeInteger(P.highsecPermille) ? Math.max(0, Math.min(PERMILLE, P.highsecPermille)) : 0;
  const low = Number.isSafeInteger(P.lowsecPermille) ? Math.max(0, Math.min(PERMILLE - high, P.lowsecPermille)) : 0;
  const u = Math.floor(deterministicUnit(seed, "ownSpacePatrol", fleetId) * PERMILLE);
  if (u < high) return "highsec";
  if (u < high + low) return "lowsec";
  return null;
}

function pickOwnSpaceTarget(dist, band, blocked, hubs, seed, fleetId) {
  const cands = [];
  let hubSkipped = 0;
  if (!(dist instanceof Map) || !band || typeof band.has !== "function") return { systemId: null, hubSkipped };
  const hubSet = hubs && typeof hubs.has === "function" ? hubs : EMPTY_SET;
  for (const [id, jumps] of dist) {
    if (!(jumps > 0) || !band.has(id) || blocked(id)) continue;
    if (hubSet.has(id)) {
      hubSkipped += 1;
      continue;
    }
    cands.push(id);
  }
  if (cands.length === 0) return { systemId: null, hubSkipped };
  cands.sort((a, b) => a - b);
  const i = Math.min(cands.length - 1, Math.floor(deterministicUnit(seed, "ownSpacePatrolTarget", fleetId) * cands.length));
  return { systemId: cands[i], hubSkipped };
}

module.exports = { ownSpaceBandOf, pickOwnSpaceTarget, OWN_SPACE_PATROL_PURPOSE, OWN_SPACE_BANDS };
