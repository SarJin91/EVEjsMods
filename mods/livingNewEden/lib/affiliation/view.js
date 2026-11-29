"use strict";

const VIEW_ID = "affiliation";
const LOOKUP_VIEW_ID = "affiliation-lookup";
const VIEW_ORDER = 79;
const LOOKUP_MEMBERS_LIMIT = 16;

const isId = (x) => Number.isSafeInteger(x) && x > 0;

function lookupOf(deps, params) {
  const character = params && params.character;
  const corp = params && params.corp;
  if (isId(character)) return { lookup: deps.chainOf({ characterId: character }) };
  if (!isId(corp)) return { lookup: { ok: false, reason: "BAD_PARAM" } };
  const lookup = deps.chainOf({ evejsCorporationId: corp });
  if (!lookup || lookup.found !== true || !lookup.corp) return { lookup };
  return { lookup, members: deps.membersOf(lookup.corp.orgId, { limit: LOOKUP_MEMBERS_LIMIT, characters: true }) };
}

function registerAffiliationViews(deps) {
  const views = deps && deps.views;
  if (!views || typeof views.registerView !== "function") return null;
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const handles = [];
  const unregisterAll = () => {
    for (const h of handles.splice(0)) {
      try {
        h.unregister();
      } catch (_err) {
        // A failing unregister leaves only a stale view entry behind.
      }
    }
  };
  const defs = [
    [VIEW_ID, { title: "Affiliation", order: VIEW_ORDER, getData: () => ({ status: deps.getStatus() }) }],
    [LOOKUP_VIEW_ID, { title: "Affiliation lookup", listed: false, optParams: ["character", "corp"],
      getData(req) {
        try {
          return lookupOf(deps, req && req.params);
        } catch (_err) {
          return { lookup: { ok: false, reason: "READ_FAILED" } };
        }
      } }],
  ];
  for (const [id, def] of defs) {
    let r;
    try {
      r = views.registerView(id, def);
    } catch (_err) {
      r = null;
    }
    if (!r || r.ok !== true || typeof r.unregister !== "function") {
      unregisterAll();
      log(`affiliation: view ${id} not registered - ${(r && r.reason) || "no result"}`);
      return null;
    }
    handles.push(r);
  }
  return Object.freeze({ unregister: unregisterAll });
}

module.exports = { VIEW_ID, LOOKUP_VIEW_ID, VIEW_ORDER, registerAffiliationViews };
