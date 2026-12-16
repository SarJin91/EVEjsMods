"use strict";

const NONE = Object.freeze({});

function safeCall(fn) {
  try {
    return typeof fn === "function" ? fn() : null;
  } catch (_err) {
    return null;
  }
}

/**
 * @param {{getLivePilots?:()=>({select:Function, pilotFor:Function}|null),
 *   secClassOf?:(systemId:number)=>string|null}} [deps]
 * @returns {{optionsFor(systemId:number):object, specFor(spec:object, who:object):object}}
 */
function createFitPilots(deps) {
  const getLivePilots = deps && typeof deps.getLivePilots === "function" ? deps.getLivePilots : null;
  const secClassOf = deps && typeof deps.secClassOf === "function" ? deps.secClassOf : null;
  const live = () => {
    if (getLivePilots === null) return null;
    const lp = safeCall(getLivePilots);
    return lp && typeof lp.select === "function" && typeof lp.pilotFor === "function" ? lp : null;
  };

  const optionsFor = (systemId) => {
    const lp = live();
    if (lp === null || secClassOf === null) return NONE;
    const band = safeCall(() => secClassOf(systemId));
    if (typeof band !== "string" || band === "") return NONE;
    return { fitSelect: (request) => lp.select({ ...request, band }) };
  };

  const specFor = (spec, who) => {
    const lp = live();
    if (lp === null || !spec || typeof spec !== "object" || !who || typeof who !== "object") return spec;
    const p = safeCall(() => lp.pilotFor({ profileId: spec.profileId, factionId: who.factionId,
      seedKey: who.seedKey, fleetCorporationId: who.corporationId, systemId: who.systemId,
      characterId: who.characterId }));
    if (!p || !p.pilot) return spec;
    const out = { ...spec, pilot: { ...p.pilot } };
    if (out.ownerId === undefined && Number.isSafeInteger(p.ownerId) && p.ownerId > 0) out.ownerId = p.ownerId;
    return out;
  };

  return { optionsFor, specFor };
}

const NO_FIT_PILOTS = Object.freeze(createFitPilots(null));

module.exports = { createFitPilots, NO_FIT_PILOTS };
