"use strict";

const { BINDING_STATE, OWNER_KIND } = require("./schema");

const corpKey = (corpId, foundedAt) => `${corpId}:${foundedAt}`;

function rankCandidates(corps, blocked, cfg) {
  const out = [];
  for (const c of Array.isArray(corps) ? corps : []) {
    const priority = c && Number.isSafeInteger(c.priority) ? c.priority : 0;
    if (!c || !(c.members >= cfg.minMembers || priority > 0)) continue;
    if (typeof blocked === "function" && blocked(c.corpId)) continue;
    out.push({ corpId: c.corpId, members: c.members, priority });
  }
  out.sort((a, b) => b.priority - a.priority || b.members - a.members || a.corpId - b.corpId);
  return out.map((c) => c.corpId);
}

function goneReason(row, rec, activeState) {
  if (!rec) return "GONE";
  if (rec.foundedAt !== row.popFoundedAt) return "REFOUNDED";
  if (rec.state !== activeState) return "DISSOLVED";
  return null;
}

function stepBindings(input) {
  const { rows, corpOf, identityOf, activeState, now, lastCheck, cfg } = input;
  const actions = [];
  let ops = cfg.maxOpsPerTick;
  for (const row of rows) {
    if (ops <= 0) break;
    const why = goneReason(row, corpOf(row.popId), activeState);
    if (why !== null) {
      actions.push({ kind: "RELEASE", bindingId: row.bindingId, reason: why });
      ops -= 1;
      continue;
    }
    const at = lastCheck.get(row.bindingId);
    if (at !== undefined && now - at < cfg.recheckMs) continue;
    const id = identityOf(row.bindingId);
    if (!id || id.ok !== true) continue;
    if (row.state === BINDING_STATE.LINKED) {
      actions.push({ kind: "REFRESH", bindingId: row.bindingId, identity: id });
      continue;
    }
    ops -= 1;
    if (id.state === "LINKED") actions.push({ kind: "LINK", bindingId: row.bindingId, identity: id });
    else if (id.state === "REFUSED") actions.push({ kind: "REFUSE", bindingId: row.bindingId, reason: id.reason });
    else actions.push({ kind: "ENSURE", bindingId: row.bindingId });
  }
  return actions;
}

function poolOrder(identity) {
  if (!identity || identity.ok !== true || identity.state !== "LINKED" || !Array.isArray(identity.characterIds)) {
    return [];
  }
  const ids = identity.characterIds.filter((id) => Number.isSafeInteger(id) && id > 0);
  return ids.length > 0 ? ids.slice(1).concat(ids[0]) : [];
}

function drainable(row, identity, freeCount, now, recheckMs) {
  if (identity.state === "LINKED") return freeCount === 0;
  if (identity.state === "REFUSED" || row.evejsId > 0) return true;
  return identity.queued !== true && now - row.updatedAt >= recheckMs;
}

function charactersOf(identity) {
  const ids = identity && Array.isArray(identity.characterIds) ? identity.characterIds : [];
  const names = identity && Array.isArray(identity.memberNames) ? identity.memberNames : [];
  const idx = identity && Array.isArray(identity.memberIndexes) ? identity.memberIndexes : [];
  const out = [];
  for (let i = 0; i < ids.length; i += 1) {
    if (!(Number.isSafeInteger(ids[i]) && ids[i] > 0)) continue;
    out.push(Object.freeze({ n: Number.isSafeInteger(idx[i]) ? idx[i] : i, characterId: ids[i],
      name: typeof names[i] === "string" && names[i] !== "" ? names[i] : null }));
  }
  return Object.freeze(out);
}

function specOfCorp(input) {
  const { bindingId, rec, vertex, station, bloodlineIds, regionName, members, pool } = input;
  if (!vertex || !station || !Array.isArray(bloodlineIds) || bloodlineIds.length === 0) return null;
  const where = typeof regionName === "string" && regionName !== "" ? regionName : `region ${rec.regionId}`;
  const spec = { ownerKind: OWNER_KIND, ownerId: bindingId,
    corporation: { name: rec.name, ticker: rec.ticker, description: `Independent corporation based in ${where}` },
    members, stationId: station.stationId, stationCorporationId: Number.isSafeInteger(station.corporationId)
      && station.corporationId > 0 ? station.corporationId : null,
    systemId: rec.homeId, constellationId: vertex.constellationId, regionId: vertex.regionId,
    bloodlineIds: bloodlineIds.slice(), securityRating: 0 };
  const ids = Array.isArray(pool) ? pool.slice(0, members) : [];
  if (ids.length > 0) {
    spec.ceoCharacterId = ids[0];
    spec.memberCharacterIds = ids.slice(1);
  }
  return spec;
}

module.exports = { corpKey, rankCandidates, goneReason, stepBindings, poolOrder, drainable, charactersOf,
  specOfCorp };
