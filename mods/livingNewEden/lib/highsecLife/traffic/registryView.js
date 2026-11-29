"use strict";

const POP_PREFIX = "pop:";
const ACTIVE = "ACTIVE";

const isId = (x) => Number.isSafeInteger(x) && x > 0;

function createRegistryView(deps) {
  const getAffiliation = deps && typeof deps.getAffiliation === "function" ? deps.getAffiliation : () => null;
  const onFail = deps && typeof deps.onFail === "function" ? deps.onFail : () => {};
  const orgs = new Map();
  const chars = new Map();

  function registry() {
    try {
      const aff = getAffiliation();
      return aff && typeof aff.chainOf === "function" ? aff : null;
    } catch (_err) {
      onFail();
      return null;
    }
  }

  function chain(aff, ref) {
    try {
      const r = aff.chainOf(ref);
      if (r && r.ok === true) return r;
    } catch (_err) {
    }
    onFail();
    return null;
  }

  function orgView(aff, orgId, source) {
    const key = `${source}:${orgId}`;
    if (orgs.has(key)) return orgs.get(key);
    const c = chain(aff, { orgId });
    const corp = c && c.found === true ? c.corp : null;
    const corporationId = corp && isId(corp.evejsId) ? corp.evejsId : 0;
    const view = corp && corp.state === ACTIVE && isId(corp.orgId) ? Object.freeze({ orgId: corp.orgId,
      corporationId, evejsCorporationId: corporationId, origin: String(corp.origin || ""),
      factionId: isId(c.factionId) ? c.factionId : 0, relation: String(c.relation || "NONE"), source }) : null;
    if (c) orgs.set(key, view);
    return view;
  }

  function characterOrg(characterId, source) {
    if (!isId(characterId)) return null;
    const key = `${source}:${characterId}`;
    if (chars.has(key)) return chars.get(key);
    const aff = registry();
    if (!aff) return null;
    const c = chain(aff, { characterId });
    const corp = c && c.found === true ? c.corp : null;
    const view = corp && corp.state === ACTIVE && isId(corp.orgId) ? orgView(aff, corp.orgId, source) : null;
    if (c) chars.set(key, view);
    return view;
  }

  function fleetReady() {
    const aff = registry();
    if (!aff || typeof aff.importReady !== "function") return false;
    try {
      const r = aff.importReady();
      return Boolean(r) && r.virtualCorps === true;
    } catch (_err) {
      onFail();
      return false;
    }
  }

  function populationReady() {
    const aff = registry();
    if (!aff || typeof aff.importReady !== "function") return false;
    try {
      const r = aff.importReady();
      return Boolean(r) && r.population === true;
    } catch (_err) {
      onFail();
      return false;
    }
  }

  function populationOrgOf(populationKey) {
    if (!isId(populationKey)) return null;
    const key = POP_PREFIX + populationKey;
    if (chars.has(key)) return chars.get(key);
    const aff = registry();
    if (!aff) return null;
    const c = chain(aff, { identityKey: key });
    const corp = c && c.found === true ? c.corp : null;
    const view = corp && corp.state === ACTIVE && isId(corp.orgId) ? orgView(aff, corp.orgId, "fleet") : null;
    if (c) chars.set(key, view);
    return view;
  }

  function presentedOfPopulation(populationKey) {
    if (!isId(populationKey)) return null;
    const aff = registry();
    if (!aff || typeof aff.presentPilot !== "function") return null;
    let r;
    try {
      r = aff.presentPilot({ populationKey });
    } catch (_err) {
      r = null;
    }
    if (!r || r.ok !== true) {
      onFail();
      return null;
    }
    if (r.leased !== true || !isId(r.characterId) || !isId(r.orgId)) return null;
    const org = orgView(aff, r.orgId, "population");
    if (!org) return null;
    const own = chain(aff, { identityKey: POP_PREFIX + populationKey });
    const loyal = own && own.found === true && isId(own.factionId);
    const presented = Object.freeze({ orgId: org.orgId,
      corporationId: org.corporationId > 0 ? org.corporationId : isId(r.corporationId) ? r.corporationId : 0,
      evejsCorporationId: org.corporationId, origin: org.origin, factionId: loyal ? own.factionId : org.factionId,
      relation: loyal ? String(own.relation || "NONE") : org.relation, source: "population" });
    return { characterId: r.characterId, name: typeof r.name === "string" ? r.name : null, presented };
  }

  function reset() {
    orgs.clear();
    chars.clear();
  }

  return Object.freeze({ fleetReady, reset, presentedOfPopulation, populationReady, populationOrgOf,
    orgOfCharacter: (characterId) => characterOrg(characterId, "fleet"),
    presentedOfLocal: (characterId) => characterOrg(characterId, "local") });
}

module.exports = { createRegistryView, POP_PREFIX };
