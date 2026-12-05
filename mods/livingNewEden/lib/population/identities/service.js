"use strict";

const { OWNER_KIND, BINDING_KIND, BINDING_STATE } = require("./schema");
const repo = require("./repository");
const plan = require("./plan");
const { createAllianceBindings } = require("./alliances");
const { CORP_STATE } = require("../corps/schema");

const EMPTY = Object.freeze([]);

function safeCall(fn, fallback = null) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function createPopulationIdentities(deps) {
  const d = deps || {};
  const I = d.settings;
  if (!I || !d.store || typeof d.store.transaction !== "function" || !d.corps
    || typeof d.getVirtualCorps !== "function" || typeof d.bloodlinesOf !== "function") {
    return { ok: false, reason: "INVALID_DEPS" };
  }
  const store = d.store;
  const corps = d.corps;
  const bump = typeof d.bump === "function" ? d.bump : () => {};
  const metric = typeof d.metric === "function" ? d.metric : () => {};
  const logger = d.logger && typeof d.logger.log === "function" ? d.logger : { log() {} };
  const budget = Number.isSafeInteger(d.ownerCharacterBudget) ? d.ownerCharacterBudget : 0;
  const regionFaction = new Map();
  for (const f of Array.isArray(d.standingFactions) ? d.standingFactions : []) {
    for (const r of f && Array.isArray(f.homeRegionIds) ? f.homeRegionIds : []) {
      if (!regionFaction.has(r)) regionFaction.set(r, f.factionId);
    }
  }

  const live = new Map();
  const byCorp = new Map();
  const refusedKeys = new Set();
  const skipped = new Set();
  const views = new Map();
  const claimed = new Map();
  const pilotOut = new Map();
  const lastCheck = new Map();
  const ended = new Set();
  const gone = new Set();
  let ids = EMPTY;
  let loaded = false;
  let lastBindAt = -Infinity;
  let lastSweepAt = -Infinity;
  let reason = "NOT_LOADED";
  let refusedTotal = 0;
  let poolSize = 0;

  const tx = (label, fn) => {
    const r = store.transaction(label, fn);
    return r && r.ok === true ? r.value : null;
  };

  const allies = d.allianceIdentity === true && typeof d.getAlliances === "function"
    ? createAllianceBindings({ settings: I, tx, corps, corpView: (corpId) => views.get(corpId) || null,
      getAlliances: d.getAlliances, bump, onChanged: d.onAllianceChanged, noteOrgNameTaken: d.noteOrgNameTaken,
      orgNameTaken: d.orgNameTaken, linkedCorpIds: () => [...views.keys()] })
    : null;
  const allianceCount = () => (allies ? allies.count() : 0);

  function load() {
    const v = tx("population.identities.load", (t) => repo.loadInTx(t));
    if (v === null) {
      reason = "LOAD_FAILED";
      return false;
    }
    for (const row of v.live) {
      if (row.kind !== BINDING_KIND.CORP) continue;
      live.set(row.bindingId, row);
      byCorp.set(row.popId, row.bindingId);
      if (row.state === BINDING_STATE.LINKED && row.evejsId > 0) {
        views.set(row.popId, Object.freeze({ corporationId: row.evejsId, characters: EMPTY }));
      }
    }
    for (const row of v.refused) {
      if (row.kind === BINDING_KIND.CORP) refusedKeys.add(plan.corpKey(row.popId, row.popFoundedAt));
    }
    refusedTotal = refusedKeys.size;
    if (allies) allies.load(v.live, v.refused);
    loaded = true;
    reason = null;
    rebuildIds();
    return true;
  }

  function rebuildIds() {
    const out = [];
    for (const v of views.values()) for (const c of v.characters) out.push(c.characterId);
    out.sort((a, b) => a - b);
    ids = Object.freeze(out);
  }

  function detachPilot(c) {
    pilotOut.set(c.characterId, { characterId: c.characterId, name: c.name, corpId: 0 });
  }

  function setView(row, identity) {
    const prev = views.get(row.popId);
    const characters = plan.charactersOf(identity);
    const corporationId = Number.isSafeInteger(identity.corporationId) && identity.corporationId > 0
      ? identity.corporationId : row.evejsId;
    const same = (c, i) => c.characterId === characters[i].characterId && c.name === characters[i].name;
    if (prev && prev.corporationId === corporationId && prev.characters.length === characters.length
      && prev.characters.every(same)) {
      return;
    }
    const kept = new Set(characters.map((c) => c.characterId));
    if (prev) {
      for (const c of prev.characters) if (!kept.has(c.characterId)) detachPilot(c);
    }
    for (const c of characters) {
      claimed.set(c.characterId, row.bindingId);
      pilotOut.set(c.characterId, { characterId: c.characterId, name: c.name, corpId: row.popId });
    }
    views.set(row.popId, Object.freeze({ corporationId, characters }));
    rebuildIds();
    corps.markDirty(row.popId);
  }

  function drop(row) {
    live.delete(row.bindingId);
    lastCheck.delete(row.bindingId);
    if (byCorp.get(row.popId) === row.bindingId) byCorp.delete(row.popId);
    const v = views.get(row.popId);
    if (v) {
      for (const c of v.characters) detachPilot(c);
      views.delete(row.popId);
      rebuildIds();
    }
    for (const [charId, b] of claimed) if (b === row.bindingId) claimed.delete(charId);
  }

  function write(row, state, fields, now) {
    return tx(`population.identities.${state.toLowerCase()}`, (t) => repo.setStateInTx(t, row, state, fields, now));
  }

  function release(row, why, now) {
    const next = write(row, BINDING_STATE.RELEASED, { reason: why }, now);
    if (next === null) return false;
    drop(row);
    corps.markDirty(row.popId);
    bump("identity.released");
    return true;
  }

  function refuse(row, why, now) {
    const next = write(row, BINDING_STATE.REFUSED, { reason: String(why || "REFUSED") }, now);
    if (next === null) return false;
    drop(row);
    refusedKeys.add(plan.corpKey(row.popId, row.popFoundedAt));
    refusedTotal += 1;
    bump("identity.refused");
    return true;
  }

  function link(row, identity, now) {
    const next = write(row, BINDING_STATE.LINKED, { evejsId: identity.corporationId }, now);
    if (next === null) return false;
    live.set(next.bindingId, next);
    setView(next, identity);
    if (typeof d.noteOrgNameTaken === "function") {
      safeCall(() => d.noteOrgNameTaken({ kind: "corporation", name: identity.name, ticker: identity.ticker }));
    }
    corps.markDirty(row.popId);
    bump("identity.linked");
    return true;
  }

  function readPool(vc, now) {
    const rows = tx("population.identities.pool", (t) => repo.reuseRowsInTx(t, I.maxOpsPerTick)) || EMPTY;
    const pool = [];
    for (const row of rows) {
      const id = safeCall(() => vc.getOwnerIdentity(OWNER_KIND, row.bindingId));
      if (!id || id.ok !== true) continue;
      const all = plan.poolOrder(id);
      const free = all.filter((c) => !claimed.has(c) && !gone.has(c));
      if (plan.drainable(row, id, free.length, now, I.recheckMs)) {
        if (tx("population.identities.drain", (t) => repo.drainInTx(t, row.bindingId, now)) !== null) {
          for (const c of all) gone.delete(c);
        }
        continue;
      }
      for (const c of free) if (pool.length < I.characters) pool.push(c);
    }
    poolSize = pool.length;
    return pool;
  }

  function regionNameOf(regionId) {
    const g = typeof d.getGraph === "function" ? safeCall(d.getGraph) : null;
    return g && typeof g.getRegionName === "function" ? safeCall(() => g.getRegionName(regionId)) : null;
  }

  function placeOf(rec) {
    const g = typeof d.getGraph === "function" ? safeCall(d.getGraph) : null;
    const vertex = g && typeof g.getSystem === "function" ? safeCall(() => g.getSystem(rec.homeId)) : null;
    if (!vertex || !Number.isSafeInteger(vertex.constellationId) || !Number.isSafeInteger(vertex.regionId)) {
      return { ok: false, reason: "NO_SYSTEM" };
    }
    const listed = typeof d.listStations === "function" ? safeCall(() => d.listStations(rec.homeId)) : null;
    const stations = listed && listed.ok === true && Array.isArray(listed.stations)
      ? listed.stations.filter((s) => s && Number.isSafeInteger(s.stationId) && s.stationId > 0) : [];
    if (stations.length === 0) return { ok: false, reason: "NO_STATION" };
    const station = stations.reduce((a, b) => (b.stationId < a.stationId ? b : a));
    const factionId = regionFaction.get(rec.regionId) || I.fallbackFactionId;
    let bloodlineIds = safeCall(() => d.bloodlinesOf(factionId));
    if (!Array.isArray(bloodlineIds) || bloodlineIds.length === 0) {
      bloodlineIds = safeCall(() => d.bloodlinesOf(I.fallbackFactionId));
    }
    if (!Array.isArray(bloodlineIds) || bloodlineIds.length === 0) return { ok: false, reason: "NO_BLOODLINES" };
    return { ok: true, vertex, station, bloodlineIds };
  }

  function specOf(row, rec, pool) {
    const place = placeOf(rec);
    if (!place.ok) return place;
    const spec = plan.specOfCorp({ bindingId: row.bindingId, rec, vertex: place.vertex, station: place.station,
      bloodlineIds: place.bloodlineIds, regionName: regionNameOf(rec.regionId), members: I.characters, pool });
    return spec ? { ok: true, spec } : { ok: false, reason: "NO_SPEC" };
  }

  function ensure(vc, row, now) {
    lastCheck.set(row.bindingId, now);
    const rec = corps.corp(row.popId);
    if (!rec) return false;
    const pool = readPool(vc, now);
    const s = specOf(row, rec, pool);
    if (!s.ok) {
      reason = s.reason;
      return false;
    }
    const r = safeCall(() => vc.ensureOwnerIdentity(s.spec), { ok: false, reason: "ENSURE_THREW" });
    if (!r || r.ok !== true) {
      reason = String((r && r.reason) || "ENSURE_FAILED");
      if (reason === "INVALID_SPEC") refuse(row, `INVALID_SPEC:${String(r.detail || "")}`, now);
      return false;
    }
    const taken = Array.isArray(r.membersAdoptedIds) ? r.membersAdoptedIds.slice() : [];
    if (r.ceoAdopted === true && r.ceoAdoptDuplicate !== true) taken.push(s.spec.ceoCharacterId);
    for (const c of taken) claimed.set(c, row.bindingId);
    const missing = Array.isArray(r.missingCharacterIds) ? r.missingCharacterIds : EMPTY;
    for (const c of missing) gone.add(c);
    const adopted = taken.length;
    bump("identity.adopted", adopted);
    if (adopted > 0 || missing.length > 0) readPool(vc, now);
    reason = null;
    return true;
  }

  function blocked(rec) {
    if (!rec || rec.state !== CORP_STATE.ACTIVE || byCorp.has(rec.corpId)) return true;
    const key = plan.corpKey(rec.corpId, rec.foundedAt);
    if (refusedKeys.has(key) || skipped.has(key)) return true;
    return !(rec.corpId <= corps.persistedTop()) || corps.isDirty(rec.corpId);
  }

  function nameFree(rec) {
    if (typeof d.orgNameTaken !== "function") return true;
    const r = safeCall(() => d.orgNameTaken({ kind: "corporation", name: rec.name, ticker: rec.ticker }));
    return !(r && r.ok === true && r.taken === true);
  }

  function bind(vc, now) {
    if (live.size + allianceCount() >= I.maxIdentities) return false;
    const priority = allies ? allies.priorityCorps((corpId) => byCorp.has(corpId)) : null;
    const listed = [];
    corps.scanOpen(0, corps.size(), (v) => {
      const p = priority !== null && priority.has(v.corpId) ? 1 : 0;
      if (v.members >= I.minMembers || p > 0) listed.push({ corpId: v.corpId, members: v.members, priority: p });
    });
    for (const corpId of plan.rankCandidates(listed, null, I)) {
      const rec = corps.corp(corpId);
      if (blocked(rec)) continue;
      const key = plan.corpKey(rec.corpId, rec.foundedAt);
      if (!nameFree(rec)) {
        skipped.add(key);
        bump("identity.nameTaken");
        continue;
      }
      const place = placeOf(rec);
      if (!place.ok) {
        skipped.add(key);
        bump(place.reason === "NO_STATION" ? "identity.noStation" : "identity.noPlace");
        continue;
      }
      const counts = safeCall(() => vc.countOwnerCharacters());
      if (!counts || counts.ok !== true || !Number.isSafeInteger(counts.total)) {
        reason = "COUNT_UNAVAILABLE";
        return false;
      }
      const pool = readPool(vc, now);
      let pendingRows = 0;
      for (const r of live.values()) if (r.state === BINDING_STATE.PENDING) pendingRows += 1;
      if (counts.total + pendingRows * I.characters + Math.max(0, I.characters - pool.length) > budget) {
        reason = "BUDGET_FULL";
        bump("identity.budgetFull");
        return false;
      }
      const row = tx("population.identities.bind",
        (t) => repo.insertPendingInTx(t, BINDING_KIND.CORP, rec.corpId, rec.foundedAt, now));
      if (row === null) return false;
      live.set(row.bindingId, row);
      byCorp.set(row.popId, row.bindingId);
      bump("identity.bound");
      ensure(vc, row, now);
      return true;
    }
    return false;
  }

  function tick(now) {
    const out = { binds: 0, links: 0, releases: 0 };
    if (!loaded && !load()) return out;
    const vc = safeCall(d.getVirtualCorps);
    if (!vc || typeof vc.getOwnerIdentity !== "function" || typeof vc.ensureOwnerIdentity !== "function"
      || typeof vc.countOwnerCharacters !== "function") {
      reason = "NO_VIRTUAL_CORPS";
      return out;
    }
    const full = now - lastSweepAt >= I.recheckMs;
    const rows = full ? [...live.values()]
      : [...live.values()].filter((r) => ended.has(r.popId) || r.state === BINDING_STATE.PENDING
        || !lastCheck.has(r.bindingId) || now - lastCheck.get(r.bindingId) >= I.recheckMs);
    ended.clear();
    const actions = plan.stepBindings({ rows, corpOf: (id) => corps.corp(id),
      identityOf: (b) => safeCall(() => vc.getOwnerIdentity(OWNER_KIND, b)), activeState: CORP_STATE.ACTIVE, now,
      lastCheck, cfg: I });
    for (const a of actions) {
      const row = live.get(a.bindingId);
      if (!row) continue;
      if (a.kind === "RELEASE") {
        if (release(row, a.reason, now)) out.releases += 1;
      } else if (a.kind === "REFRESH") {
        lastCheck.set(row.bindingId, now);
        if (a.identity.state === "LINKED") setView(row, a.identity);
      } else if (a.kind === "LINK") {
        lastCheck.set(row.bindingId, now);
        if (link(row, a.identity, now)) out.links += 1;
      } else if (a.kind === "REFUSE") {
        lastCheck.set(row.bindingId, now);
        refuse(row, a.reason, now);
      } else if (a.kind === "ENSURE") {
        ensure(vc, row, now);
      }
    }
    const allyVc = allies !== null && typeof vc.ensureOwnerAlliance === "function"
      && typeof vc.getOwnerAlliance === "function" && typeof vc.setCorporationAllianceOf === "function"
      && typeof vc.corporationAllianceOf === "function";
    if (allyVc) {
      const s = allies.step(vc, now, I.maxOpsPerTick);
      out.links += s.links;
      out.releases += s.releases;
    }
    if (full) {
      lastSweepAt = now;
      tx("population.identities.purge", (t) => repo.purgeInTx(t, now - I.retentionMs, I.maxOpsPerTick));
    }
    if (now - lastBindAt >= I.intervalMs) {
      lastBindAt = now;
      if (allyVc && allies.bind(vc, now, live.size + allianceCount())) out.binds += 1;
      else if (bind(vc, now)) out.binds += 1;
    }
    metric("gauge", "population.identity.active", live.size + allianceCount());
    return out;
  }

  function onCorpEnded(corpId) {
    if (byCorp.has(corpId)) ended.add(corpId);
  }

  function identityOfCorp(corpId) {
    return views.get(corpId) || null;
  }

  function markAllPilots() {
    for (const [corpId, v] of views) {
      for (const c of v.characters) pilotOut.set(c.characterId, { characterId: c.characterId, name: c.name, corpId });
    }
  }

  function takePilots(limit) {
    const out = [];
    for (const [charId, p] of pilotOut) {
      if (out.length >= limit) break;
      out.push(p);
      pilotOut.delete(charId);
    }
    return out;
  }

  function putBackPilots(list) {
    for (const p of Array.isArray(list) ? list : []) if (!pilotOut.has(p.characterId)) pilotOut.set(p.characterId, p);
  }

  function status() {
    let pending = 0;
    for (const row of live.values()) if (row.state === BINDING_STATE.PENDING) pending += 1;
    return Object.freeze({ active: live.size, pending, linked: views.size, refused: refusedTotal,
      releasedPool: poolSize, characters: ids.length, pilotsOut: pilotOut.size, ...(reason ? { reason } : {}),
      ...(allies ? { alliances: allies.status() } : {}) });
  }

  function allianceIdentityOf(popAllianceId) {
    return allies ? allies.evejsIdOf(popAllianceId) : 0;
  }

  function allianceExecutorCorporationOf(popAllianceId) {
    return allies ? allies.executorCorporationOf(popAllianceId) : 0;
  }

  logger.log(`population: identities on maxIdentities=${I.maxIdentities} characters=${I.characters}`);
  return { ok: true, tick, onCorpEnded, identityOfCorp, allianceIdentityOf, allianceExecutorCorporationOf,
    identityCharacterIds: () => ids,
    markAllPilots, takePilots, putBackPilots, status };
}

module.exports = { createPopulationIdentities };
