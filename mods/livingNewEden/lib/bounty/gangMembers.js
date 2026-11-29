"use strict";

const LINKED = "LINKED";
const ACTIVE = "ACTIVE";
const OUTLAW_ORIGIN = "outlaw";
const REGISTRY_METHODS = Object.freeze(["importReady", "chainOf", "membersOf"]);

const FALLBACK = Symbol("fallback");

function safeCall(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

const nameOrNull = (v) => (typeof v === "string" && v !== "" ? v : null);

function isLinked(idn) {
  return Boolean(idn && idn.ok === true && idn.state === LINKED && Array.isArray(idn.characterIds));
}

function legacyMemberOf(idn, characterId) {
  if (!isLinked(idn)) return { member: null, corpName: null };
  return { member: idn.characterIds.includes(characterId), corpName: typeof idn.name === "string" ? idn.name : null };
}

function legacyRosterOf(idn) {
  if (!isLinked(idn)) return { linked: false, corpName: null, characterIds: [], names: [], source: "legacy" };
  const names = Array.isArray(idn.memberNames) ? idn.memberNames : idn.characterIds.map(() => null);
  return { linked: true, corpName: typeof idn.name === "string" ? idn.name : null, characterIds: idn.characterIds,
    names, source: "legacy" };
}

function createGangMembers(deps) {
  const registryOn = deps && deps.registryMembers === true;
  const outlawKind = deps && deps.outlawKind;
  const getVirtualCorps = deps && typeof deps.getVirtualCorps === "function" ? deps.getVirtualCorps : () => null;
  const getAffiliation = deps && typeof deps.getAffiliation === "function" ? deps.getAffiliation : () => null;
  const bump = deps && typeof deps.bump === "function" ? deps.bump : () => {};
  const note = (name) => safeCall(() => bump(name, 1), null);

  function identityOf(gangId) {
    const vc = safeCall(getVirtualCorps, null);
    return vc && typeof vc.getOwnerIdentity === "function"
      ? safeCall(() => vc.getOwnerIdentity(outlawKind, gangId), null) : null;
  }

  function registryOf() {
    const aff = safeCall(getAffiliation, null);
    if (!aff || REGISTRY_METHODS.some((m) => typeof aff[m] !== "function")) return null;
    const ready = aff.importReady();
    return ready && ready.virtualCorps === true ? aff : null;
  }

  function gangOrgOf(aff, idn) {
    const r = aff.chainOf({ evejsCorporationId: idn.corporationId });
    const corp = r && r.ok === true && r.found === true ? r.corp : null;
    return corp && corp.state === ACTIVE && corp.origin === OUTLAW_ORIGIN ? corp : null;
  }

  function viaRegistry(idn, read) {
    const out = safeCall(() => {
      const aff = registryOf();
      const corp = aff ? gangOrgOf(aff, idn) : null;
      if (!corp) return FALLBACK;
      return read(aff, corp, nameOrNull(corp.name) || (typeof idn.name === "string" ? idn.name : null));
    }, FALLBACK);
    if (out === FALLBACK) note("registryMemberFallback");
    else note("registryMembers");
    return out;
  }

  function memberOf(gangId, characterId) {
    const idn = identityOf(gangId);
    if (!registryOn || !isLinked(idn)) return legacyMemberOf(idn, characterId);
    const out = viaRegistry(idn, (aff, corp, corpName) => {
      const c = aff.chainOf({ characterId });
      if (!c || c.ok !== true || c.found !== true) return FALLBACK;
      return { member: Boolean(c.corp && c.corp.orgId === corp.orgId), corpName };
    });
    return out === FALLBACK ? legacyMemberOf(idn, characterId) : out;
  }

  function rosterOf(gangId) {
    const idn = identityOf(gangId);
    if (!registryOn || !isLinked(idn)) return legacyRosterOf(idn);
    const out = viaRegistry(idn, (aff, corp, corpName) => {
      const m = aff.membersOf(corp.orgId, { characters: true });
      if (!m || m.ok !== true || !Array.isArray(m.characterIds) || m.characterIds.length === 0) return FALLBACK;
      const characterIds = m.characterIds.slice();
      const names = characterIds.map((characterId) => {
        const c = aff.chainOf({ characterId });
        return c && c.ok === true && c.pilot ? nameOrNull(c.pilot.name) : null;
      });
      return { linked: true, corpName, characterIds, names, source: "registry" };
    });
    return out === FALLBACK ? legacyRosterOf(idn) : out;
  }

  return Object.freeze({ memberOf, rosterOf });
}

module.exports = { createGangMembers };
