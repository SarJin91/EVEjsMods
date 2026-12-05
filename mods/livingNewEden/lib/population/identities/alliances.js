"use strict";

const { OWNER_KIND, BINDING_KIND, BINDING_STATE } = require("./schema");
const repo = require("./repository");
const { ALLIANCE_STATE } = require("../alliances/schema");

const ALLIANCE_DESCRIPTION = "Independent alliance";

function safeCall(fn, fallback = null) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

const allianceKey = (allianceId, foundedAt) => `${allianceId}:${foundedAt}`;

function createAllianceBindings(deps) {
  const I = deps.settings;
  const tx = deps.tx;
  const corps = deps.corps;
  const corpView = deps.corpView;
  const getAlliances = deps.getAlliances;
  const bump = deps.bump;
  const onChanged = typeof deps.onChanged === "function" ? deps.onChanged : () => {};

  const live = new Map();
  const byAlly = new Map();
  const linked = new Map();
  const executors = new Map();
  const members = new Map();
  const restored = new Set();
  const lastCheck = new Map();
  const refusedKeys = new Set();
  const skipped = new Set();
  const retryAt = new Map();
  const evejsGone = new Set();
  let rotation = 0;
  let reason = null;

  function load(rows, refusedRows) {
    for (const row of rows) {
      if (row.kind !== BINDING_KIND.ALLIANCE) continue;
      live.set(row.bindingId, row);
      byAlly.set(row.popId, row.bindingId);
      if (row.state === BINDING_STATE.LINKED && row.evejsId > 0) linked.set(row.popId, row.evejsId);
    }
    for (const row of refusedRows) {
      if (row.kind === BINDING_KIND.ALLIANCE) refusedKeys.add(allianceKey(row.popId, row.popFoundedAt));
    }
  }

  function alliancesNow() {
    const A = safeCall(getAlliances);
    return A && typeof A.view === "function" && typeof A.activeIds === "function" ? A : null;
  }

  function goneReason(row, rec) {
    if (!rec) return "GONE";
    if (rec.foundedAt !== row.popFoundedAt) return "REFOUNDED";
    if (rec.state !== ALLIANCE_STATE.ACTIVE) return "DISSOLVED";
    return null;
  }

  function linkedMembers(rec) {
    const out = new Map();
    for (const corpId of rec.members) {
      const v = corpView(corpId);
      if (v && v.corporationId > 0) out.set(corpId, v.corporationId);
    }
    return out;
  }

  function pickExecutor(rec) {
    let best = 0;
    let bestSize = -1;
    for (const corpId of linkedMembers(rec).keys()) {
      const c = corps.corp(corpId);
      const size = c ? c.members : 0;
      if (size > bestSize || (size === bestSize && corpId < best)) {
        best = corpId;
        bestSize = size;
      }
    }
    return best;
  }

  function ceoOf(view) {
    const ceo = view.characters.find((c) => c.n === 0);
    return ceo ? ceo.characterId : 0;
  }

  function write(row, state, fields, now) {
    return tx(`population.identities.alliance.${state.toLowerCase()}`, (t) => {
      const next = repo.setStateInTx(t, row, state, fields, now);
      if (next !== null && state === BINDING_STATE.RELEASED) repo.drainInTx(t, row.bindingId, now);
      return next;
    });
  }

  function drop(row) {
    live.delete(row.bindingId);
    lastCheck.delete(row.bindingId);
    executors.delete(row.bindingId);
    members.delete(row.bindingId);
    restored.delete(row.bindingId);
    evejsGone.delete(row.bindingId);
    for (const key of [...retryAt.keys()]) if (key.startsWith(`${row.bindingId}:`)) retryAt.delete(key);
    if (byAlly.get(row.popId) === row.bindingId) byAlly.delete(row.popId);
    if (linked.delete(row.popId)) onChanged(row.popId);
  }

  function leaveAll(vc, row, fromId, tolerant) {
    const own = members.get(row.bindingId);
    if (!own || !(fromId > 0)) return true;
    for (const [corpId, corporationId] of [...own]) {
      const r = safeCall(() => vc.setCorporationAllianceOf(corporationId, null, fromId),
        { ok: false, reason: "LEAVE_THREW" });
      if (!r || r.ok !== true) {
        reason = String((r && r.reason) || "LEAVE_FAILED");
        if (tolerant) continue;
        return false;
      }
      own.delete(corpId);
      if (r.changed === true) bump("identity.allianceLeave");
    }
    return true;
  }

  function vendorMembers(vc, row, allianceId, rec) {
    if (!(allianceId > 0)) return true;
    const own = peekMembers(vc, allianceId, [...(rec ? rec.members : []), ...safeCall(deps.linkedCorpIds, [])]);
    if (own === null) return false;
    members.set(row.bindingId, own);
    return true;
  }

  function refuse(vc, row, why, now, fromId = 0, rec = null) {
    if (!vendorMembers(vc, row, fromId, rec) || !leaveAll(vc, row, fromId, false)) return false;
    if (write(row, BINDING_STATE.REFUSED, { reason: String(why || "REFUSED") }, now) === null) return false;
    drop(row);
    refusedKeys.add(allianceKey(row.popId, row.popFoundedAt));
    return true;
  }

  function release(vc, row, why, now, fromId = row.evejsId) {
    if (!leaveAll(vc, row, fromId, why === "EVEJS_GONE")) return false;
    if (write(row, BINDING_STATE.RELEASED, { reason: why }, now) === null) return false;
    drop(row);
    skipped.add(allianceKey(row.popId, row.popFoundedAt));
    bump("identity.allianceReleased");
    return true;
  }

  function ensure(vc, row, rec, now) {
    lastCheck.set(row.bindingId, now);
    const kept = executors.get(row.bindingId) || 0;
    const exec = kept > 0 && linkedMembers(rec).has(kept) ? kept : pickExecutor(rec);
    const view = exec > 0 ? corpView(exec) : null;
    const ceo = view ? ceoOf(view) : 0;
    if (!view || !(ceo > 0)) {
      reason = "NO_EXECUTOR";
      return false;
    }
    executors.set(row.bindingId, exec);
    const r = safeCall(() => vc.ensureOwnerAlliance({ ownerKind: OWNER_KIND, ownerId: row.bindingId,
      executorCorporationId: view.corporationId, executorCeoId: ceo,
      alliance: { name: rec.name, ticker: rec.ticker, description: ALLIANCE_DESCRIPTION } }),
    { ok: false, reason: "ENSURE_THREW" });
    if (!r || r.ok !== true) {
      reason = String((r && r.reason) || "ENSURE_FAILED");
      if (reason === "INVALID_SPEC" || reason === "INVALID_OWNER") {
        refuse(vc, row, `${reason}:${String(r.detail || "")}`, now);
      }
      return false;
    }
    reason = null;
    return true;
  }

  function executorOf(rec, id) {
    if (id && Number.isSafeInteger(id.executorCorporationId) && id.executorCorporationId > 0) {
      for (const [corpId, corporationId] of linkedMembers(rec)) {
        if (corporationId === id.executorCorporationId) return corpId;
      }
    }
    return 0;
  }

  function link(vc, row, rec, id, now) {
    const own = peekMembers(vc, id.allianceId, [...rec.members, ...safeCall(deps.linkedCorpIds, [])]);
    if (own === null) return false;
    const next = write(row, BINDING_STATE.LINKED, { evejsId: id.allianceId }, now);
    if (next === null) return false;
    live.set(next.bindingId, next);
    let exec = id.executorCorporationId > 0 ? executorOf(rec, id)
      : executors.get(row.bindingId) || pickExecutor(rec);
    if (!(exec > 0) && id.executorCorporationId > 0) {
      for (const [corpId, corporationId] of own) if (corporationId === id.executorCorporationId) exec = corpId;
    }
    executors.set(next.bindingId, exec);
    members.set(next.bindingId, own);
    restored.add(next.bindingId);
    linked.set(next.popId, next.evejsId);
    if (typeof deps.noteOrgNameTaken === "function") {
      safeCall(() => deps.noteOrgNameTaken({ kind: "alliance", name: id.name || rec.name,
        ticker: id.ticker || rec.ticker }));
    }
    onChanged(next.popId);
    bump("identity.allianceLinked");
    return true;
  }

  function peekMembers(vc, allianceId, corpIds) {
    const own = new Map();
    const seen = new Set();
    for (const corpId of corpIds) {
      if (seen.has(corpId)) continue;
      seen.add(corpId);
      const v = corpView(corpId);
      if (!v || !(v.corporationId > 0)) continue;
      const at = safeCall(() => vc.corporationAllianceOf(v.corporationId));
      if (!at || at.ok !== true) return null;
      if (at.allianceId === allianceId) own.set(corpId, v.corporationId);
    }
    return own;
  }

  function restore(vc, row, rec) {
    const id = safeCall(() => vc.getOwnerAlliance(OWNER_KIND, row.bindingId));
    if (!id || id.ok !== true) return false;
    if (id.state === "LINKED" && id.gone === true) {
      evejsGone.add(row.bindingId);
      restored.add(row.bindingId);
      return true;
    }
    const exec = id.state === "LINKED" && id.executorCorporationId > 0 ? executorOf(rec, id) : pickExecutor(rec);
    const own = peekMembers(vc, row.evejsId, [...rec.members, ...safeCall(deps.linkedCorpIds, [])]);
    if (own === null) return false;
    executors.set(row.bindingId, exec);
    members.set(row.bindingId, own);
    restored.add(row.bindingId);
    return true;
  }

  function executorGone(row, rec) {
    const exec = executors.get(row.bindingId) || 0;
    if (!(exec > 0) || !rec.members.includes(exec)) return "EXECUTOR_LEFT";
    const v = corpView(exec);
    const own = members.get(row.bindingId);
    const was = own ? own.get(exec) : undefined;
    if (!v || (was !== undefined && was !== v.corporationId)) return "EXECUTOR_RELEASED";
    return null;
  }

  function backedOff(row, corpId, now) {
    const at = retryAt.get(`${row.bindingId}:${corpId}`);
    return at !== undefined && now < at;
  }

  function failed(row, corpId, r, fallback, now) {
    reason = String((r && r.reason) || fallback);
    retryAt.set(`${row.bindingId}:${corpId}`, now + I.recheckMs);
  }

  function syncMembers(vc, row, rec, ops, now) {
    const own = members.get(row.bindingId);
    const want = linkedMembers(rec);
    const out = { used: 0, gone: false };
    for (const [corpId, corporationId] of want) {
      if (out.used >= ops) return out;
      if (own.get(corpId) === corporationId || backedOff(row, corpId, now)) continue;
      const r = safeCall(() => vc.setCorporationAllianceOf(corporationId, row.evejsId),
        { ok: false, reason: "JOIN_THREW" });
      out.used += 1;
      if (!r || r.ok !== true) {
        failed(row, corpId, r, "JOIN_FAILED", now);
        if (r && r.reason === "ALLIANCE_NOT_FOUND") {
          out.gone = true;
          return out;
        }
        continue;
      }
      retryAt.delete(`${row.bindingId}:${corpId}`);
      own.set(corpId, corporationId);
      if (r.changed === true) bump("identity.allianceJoin");
    }
    for (const [corpId, corporationId] of [...own]) {
      if (out.used >= ops) return out;
      if (want.get(corpId) === corporationId || backedOff(row, corpId, now)) continue;
      const r = safeCall(() => vc.setCorporationAllianceOf(corporationId, null, row.evejsId),
        { ok: false, reason: "LEAVE_THREW" });
      out.used += 1;
      if (!r || r.ok !== true) {
        failed(row, corpId, r, "LEAVE_FAILED", now);
        continue;
      }
      retryAt.delete(`${row.bindingId}:${corpId}`);
      own.delete(corpId);
      if (r.changed === true) bump("identity.allianceLeave");
    }
    return out;
  }

  function step(vc, now, budget) {
    const out = { links: 0, releases: 0, ops: 0 };
    const A = alliancesNow();
    if (A === null) {
      reason = "NO_ALLIANCES";
      return out;
    }
    let ops = budget;
    const rows = [...live.values()];
    const start = rows.length > 0 ? rotation % rows.length : 0;
    rotation = rows.length > 0 ? (start + 1) % rows.length : 0;
    for (let i = 0; i < rows.length; i += 1) {
      if (ops <= 0) break;
      const row = rows[(start + i) % rows.length];
      const rec = A.view(row.popId);
      const why = goneReason(row, rec);
      if (row.state === BINDING_STATE.PENDING) {
        const at = lastCheck.get(row.bindingId);
        if (why === null && at !== undefined && now - at < I.recheckMs) continue;
        const id = safeCall(() => vc.getOwnerAlliance(OWNER_KIND, row.bindingId));
        if (!id || id.ok !== true) continue;
        ops -= 1;
        lastCheck.set(row.bindingId, now);
        if (id.state === "LINKED") {
          if (link(vc, row, rec || { members: [] }, id, now)) out.links += 1;
        } else if (id.state === "REFUSED") {
          refuse(vc, row, id.reason, now, id.allianceId || 0, rec);
        } else if (id.queued === true) {
          continue;
        } else if (why !== null || linkedMemberCount(rec) === 0) {
          if (!vendorMembers(vc, row, id.allianceId || 0, rec)) continue;
          if (release(vc, row, why || "NO_EXECUTOR", now, id.allianceId || 0)) out.releases += 1;
        } else {
          ensure(vc, row, rec, now);
        }
        continue;
      }
      if (!restored.has(row.bindingId)) {
        ops -= 1;
        if (!restore(vc, row, rec || { members: [] })) continue;
      }
      const gone = evejsGone.has(row.bindingId) ? "EVEJS_GONE" : why || executorGone(row, rec);
      if (gone !== null) {
        ops -= 1;
        if (release(vc, row, gone, now)) out.releases += 1;
        continue;
      }
      const synced = syncMembers(vc, row, rec, ops, now);
      ops -= synced.used;
      if (synced.gone) evejsGone.add(row.bindingId);
    }
    out.ops = budget - ops;
    return out;
  }

  function linkedMemberCount(rec) {
    return linkedMembers(rec).size;
  }

  function bind(vc, now, total) {
    if (total >= I.maxIdentities) return false;
    const A = alliancesNow();
    if (A === null) return false;
    const top = safeCall(() => A.persistedTop(), 0);
    for (const allianceId of A.activeIds()) {
      if (byAlly.has(allianceId)) continue;
      const rec = A.view(allianceId);
      if (!rec || rec.state !== ALLIANCE_STATE.ACTIVE) continue;
      const key = allianceKey(allianceId, rec.foundedAt);
      if (refusedKeys.has(key) || skipped.has(key)) continue;
      if (!(allianceId <= top) || safeCall(() => A.isDirty(allianceId), true) !== false) continue;
      const exec = pickExecutor(rec);
      const view = exec > 0 ? corpView(exec) : null;
      if (!view || !(ceoOf(view) > 0)) continue;
      const at = safeCall(() => vc.corporationAllianceOf(view.corporationId));
      if (!at || at.ok !== true || at.allianceId > 0) {
        reason = at && at.ok === true ? "EXECUTOR_IN_ALLIANCE" : String((at && at.reason) || "PEEK_FAILED");
        continue;
      }
      if (typeof deps.orgNameTaken === "function") {
        const r = safeCall(() => deps.orgNameTaken({ kind: "alliance", name: rec.name, ticker: rec.ticker }));
        if (r && r.ok === true && r.taken === true) {
          skipped.add(key);
          bump("identity.allianceNameTaken");
          continue;
        }
      }
      const row = tx("population.identities.alliance.bind",
        (t) => repo.insertPendingInTx(t, BINDING_KIND.ALLIANCE, allianceId, rec.foundedAt, now));
      if (row === null) return false;
      live.set(row.bindingId, row);
      byAlly.set(allianceId, row.bindingId);
      bump("identity.allianceBound");
      ensure(vc, row, rec, now);
      return true;
    }
    return false;
  }

  function priorityCorps(hasBinding) {
    const out = new Map();
    const A = alliancesNow();
    if (A === null) return out;
    for (const allianceId of A.activeIds()) {
      if (byAlly.has(allianceId)) continue;
      const rec = A.view(allianceId);
      if (!rec || rec.state !== ALLIANCE_STATE.ACTIVE || rec.members.length === 0) continue;
      if (rec.members.some((corpId) => hasBinding(corpId))) continue;
      let best = 0;
      let bestSize = 0;
      for (const corpId of rec.members) {
        const c = corps.corp(corpId);
        const size = c ? c.members : 0;
        if (size > bestSize || (size === bestSize && size > 0 && corpId < best)) {
          best = corpId;
          bestSize = size;
        }
      }
      if (best > 0) out.set(best, bestSize);
    }
    return out;
  }

  function status() {
    let pending = 0;
    for (const row of live.values()) if (row.state === BINDING_STATE.PENDING) pending += 1;
    return Object.freeze({ active: live.size, pending, linked: linked.size, ...(reason ? { reason } : {}) });
  }

  function executorCorporationOf(popAllianceId) {
    if (!linked.has(popAllianceId)) return 0;
    const bindingId = byAlly.get(popAllianceId);
    const exec = executors.get(bindingId);
    const own = members.get(bindingId);
    const corporationId = own && exec > 0 ? own.get(exec) : 0;
    return Number.isSafeInteger(corporationId) && corporationId > 0 ? corporationId : 0;
  }

  return { load, step, bind, priorityCorps, count: () => live.size, evejsIdOf: (id) => linked.get(id) || 0,
    executorCorporationOf, status };
}

module.exports = { createAllianceBindings };
