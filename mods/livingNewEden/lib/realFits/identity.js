"use strict";

const { createRng, deriveSeed } = require("../util/rng");
const { styleFor, candidateAt, isValidCharacterName } = require("../names");

const RNG_STREAM = "realFitsPilot";
const CORP_ROLE = "default";
const GENDERS = Object.freeze(["Male", "Female"]);

const isPositiveInt = (value) => Number.isSafeInteger(value) && value > 0;

function nameOf(factionId, seedKey, worldSeed) {
  const style = styleFor({ factionId });
  const rng = createRng(deriveSeed(worldSeed, RNG_STREAM, seedKey));
  const gender = GENDERS[Math.floor(rng.nextFloat() * GENDERS.length)];
  const name = candidateAt({ worldSeed, style: style.style, nicknames: style.nicknames, entityKey: seedKey,
    attempt: 0, gender });
  return typeof name === "string" && isValidCharacterName(name).ok ? name : null;
}

function ownerOf(factionId, fleetCorporationId, corporationForRole) {
  if (isPositiveInt(fleetCorporationId)) return fleetCorporationId;
  if (typeof corporationForRole !== "function") return null;
  try {
    const id = corporationForRole(factionId, CORP_ROLE);
    return isPositiveInt(id) ? id : null;
  } catch (_err) {
    return null;
  }
}

/**
 * @param {{factionId:number, seedKey:string, worldSeed:number, fleetCorporationId?:number|null,
 *   corporationForRole?:(factionId:number, role:string)=>number|null}} input
 * @returns {{slimName:string|null, ownerId:number|null}}
 */
function pilotIdentity(input) {
  const o = input && typeof input === "object" ? input : {};
  if (!isPositiveInt(o.factionId) || typeof o.seedKey !== "string" || o.seedKey === ""
    || !Number.isInteger(o.worldSeed)) {
    return { slimName: null, ownerId: null };
  }
  return { slimName: nameOf(o.factionId, o.seedKey, o.worldSeed),
    ownerId: ownerOf(o.factionId, o.fleetCorporationId, o.corporationForRole) };
}

module.exports = { pilotIdentity };
