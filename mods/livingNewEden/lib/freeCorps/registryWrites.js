"use strict";

const { MEMBER_STATES } = require("./schema");

const REPOSITORY_METHODS = Object.freeze({
  corps: Object.freeze({
    decorated: Object.freeze(["insertFoundingInTx", "activateInTx", "refuseInTx", "rescheduleInTx", "advanceCorpInTx",
      "clearCeoInTx"]),
    read: Object.freeze(["listDueInTx", "statsInTx", "getOpenInTx", "getInTx", "listOpenBriefInTx",
      "countOpenInHomeInTx", "nameOrTickerTakenInTx", "mergePartnersInTx", "listCeoReleaseInTx", "listForViewInTx",
      "countsForViewInTx"]),
    neutral: Object.freeze(["creditIskInTx", "debitIskInTx", "refundIskInTx", "adjustRecruitedInTx",
      "markCeoReleasedInTx", "settleTradeRunInTx"]),
  }),
  members: Object.freeze({
    decorated: Object.freeze(["insertInTx", "moveInTx", "settleInTx", "deleteInTx"]),
    read: Object.freeze(["getInTx", "countFreeInTx", "countAnyInTx", "listFreeInTx", "listByCorpInTx",
      "listMembersOfCorpsInTx", "statsInTx", "recentInTx", "listCharacterIdsInTx"]),
    neutral: Object.freeze(["noteVendorCorporationInTx"]),
  }),
});

const PASS_TX = "freeCorps.pass";
const RECONCILE_TX = "freeCorps.registry.reconcile";
const RECONCILE_PAGE = 1000;
const MAX_ERROR_LENGTH = 160;
const CORP = "c";
const CHAR = "m";

const isId = (x) => Number.isSafeInteger(x) && x > 0;
const keyOf = (kind, id) => `${kind}:${id}`;
const corpIdOfRow = (row) => (row ? row.corp_id : undefined);
const corpIdOfArgs = (a) => (a ? a.corpId : undefined);
const charIdOfRow = (row) => (row ? row.character_id : undefined);
const charIdOfArgs = (a) => (a ? a.characterId : undefined);

const CORP_PICKS = Object.freeze({ insertFoundingInTx: corpIdOfRow, activateInTx: corpIdOfArgs,
  refuseInTx: corpIdOfArgs, rescheduleInTx: corpIdOfArgs, advanceCorpInTx: corpIdOfArgs, clearCeoInTx: corpIdOfArgs });
const MEMBER_PICKS = Object.freeze({ insertInTx: charIdOfRow, moveInTx: charIdOfArgs, settleInTx: charIdOfArgs,
  deleteInTx: charIdOfArgs });

function createRegistryWrites(deps) {
  const base = deps.store;
  const baseRepo = deps.repo;
  const baseMembers = deps.members;
  const writer = deps.writer;
  const S = deps.settings;
  const bump = typeof deps.bump === "function" ? deps.bump : () => {};
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => 0;
  const regionOf = typeof deps.regionOf === "function" ? deps.regionOf : () => null;
  const pending = new Set();
  const ceoWait = new Map();
  const changeStmts = new WeakMap();
  let attachedFlag = true;
  let detachReason = null;
  let scope = null;
  let lastRows = 0;
  let maxRows = 0;
  let lastFlushMs = 0;
  let reconciled = null;
  let lastError = null;
  let errorLogged = false;

  function totalChanges(tx) {
    let s = changeStmts.get(tx);
    if (!s) {
      s = tx.prepare("SELECT total_changes()").pluck();
      changeStmts.set(tx, s);
    }
    return Number(s.get());
  }

  function queue(key) {
    if (pending.has(key)) return;
    if (pending.size >= S.pendingMax) {
      bump("registry.pendingOverflow");
      return;
    }
    pending.add(key);
  }

  function mark(kind, id) {
    if (!attachedFlag || !isId(id)) return;
    if (scope !== null) (kind === CORP ? scope.corps : scope.members).add(id);
    else queue(keyOf(kind, id));
  }

  function decorate(target, picks, kind) {
    const out = { ...target };
    for (const [name, pick] of Object.entries(picks)) {
      const original = target[name];
      if (typeof original !== "function") continue;
      out[name] = (...args) => {
        const r = original(...args);
        if (r && r.ok === true) mark(kind, pick(args[1]));
        return r;
      };
    }
    return Object.freeze(out);
  }

  function corpRowOf(tx, corpId) {
    const g = baseRepo.getInTx(tx, corpId);
    if (!g || g.ok !== true) throw new Error(`registry corp read ${corpId}: ${(g && g.reason) || "no result"}`);
    const row = g.row;
    if (!row) return { corpId, open: false };
    const region = isId(row.home_system_id) ? regionOf(row.home_system_id) : null;
    return { corpId, open: row.open === 1, name: row.name, ticker: row.ticker, homeSystemId: row.home_system_id || 0,
      homeRegionId: isId(region) ? region : 0, corporationId: row.corporation_id || 0,
      ceoCharacterId: row.ceo_character_id || 0 };
  }

  function memberRowOf(tx, characterId) {
    const g = baseMembers.getInTx(tx, characterId);
    if (!g || g.ok !== true) throw new Error(`registry member read ${characterId}: ${(g && g.reason) || "no result"}`);
    const row = g.row;
    if (!row) return null;
    return { characterId, corpId: row.state === MEMBER_STATES.MEMBER && isId(row.corp_id) ? row.corp_id : 0 };
  }

  function drain(corpIds, charIds, done) {
    const limit = S.drainPerPass;
    const toEnd = [];
    let reads = 0;
    let inspected = 0;
    for (const key of pending) {
      if (reads >= limit || inspected >= 2 * limit) break;
      inspected += 1;
      const id = Number(key.slice(2));
      if (key[0] === CHAR) {
        if (!charIds.has(id) && !writer.knowsCharacter(id)) {
          toEnd.push(key);
          continue;
        }
        if (!charIds.has(id)) reads += 1;
        charIds.add(id);
      } else {
        if (!corpIds.has(id) && ceoWait.has(id) && !writer.knowsCharacter(ceoWait.get(id))) {
          toEnd.push(key);
          continue;
        }
        if (!corpIds.has(id)) reads += 1;
        corpIds.add(id);
      }
      done.push(key);
    }
    for (const key of toEnd) {
      pending.delete(key);
      pending.add(key);
    }
  }

  function flush(sc, name) {
    const t0 = nowMs();
    const used = totalChanges(sc.tx) - sc.base;
    const rowBudget = Math.min(S.rowsPerTx, S.maxRowsPerTransaction - used - 1);
    const corpIds = new Set(sc.corps);
    const charIds = new Set(sc.members);
    const done = [];
    if (name === PASS_TX && S.drainPerPass > 0) drain(corpIds, charIds, done);
    for (const id of corpIds) done.push(keyOf(CORP, id));
    for (const id of charIds) done.push(keyOf(CHAR, id));
    const res = { rows: 0, done, toPending: [], deferred: 0, unknown: 0, unknownCeo: [], ms: 0 };
    if (corpIds.size + charIds.size === 0) return res;
    const all = () => [...[...corpIds].map((id) => keyOf(CORP, id)), ...[...charIds].map((id) => keyOf(CHAR, id))];
    if (rowBudget <= 0) {
      res.toPending = all();
      res.deferred = res.toPending.length;
      return res;
    }
    let w;
    try {
      const corps = [...corpIds].map((id) => corpRowOf(sc.tx, id));
      const members = [];
      for (const id of charIds) {
        const m = memberRowOf(sc.tx, id);
        if (m !== null) members.push(m);
      }
      w = writer.writeInTx(sc.tx, sc.stage, { corps, members, rowBudget });
    } catch (err) {
      if (sc.tx.inTransaction !== true) throw err;
      lastError = String((err && err.message) || err).slice(0, MAX_ERROR_LENGTH);
      if (!errorLogged) {
        errorLogged = true;
        log(`registry write failed - ${lastError}`);
      }
      w = null;
    }
    if (!w || w.ok !== true) {
      bump("registry.refused");
      res.toPending = all();
      return res;
    }
    res.rows = w.rows;
    res.unknownCeo = Array.isArray(w.unknownCeo) ? w.unknownCeo : [];
    res.toPending = [...w.deferred.corps.map((id) => keyOf(CORP, id)),
      ...w.deferred.members.map((id) => keyOf(CHAR, id)), ...w.unknown.map((id) => keyOf(CHAR, id)),
      ...res.unknownCeo.map((u) => keyOf(CORP, u.corpId))];
    res.deferred = w.deferred.corps.length + w.deferred.members.length;
    res.unknown = w.unknown.length;
    res.ms = Math.max(0, nowMs() - t0);
    return res;
  }

  function detach(reason) {
    if (!attachedFlag) return;
    attachedFlag = false;
    detachReason = reason;
    pending.clear();
    ceoWait.clear();
    bump("registry.detached");
    log(`registry writes detached - ${reason}`);
  }

  function afterTx(r, res) {
    if (res === null) return;
    if (r && r.ok === true) {
      for (const key of res.done) pending.delete(key);
      for (const key of res.toPending) queue(key);
      const back = new Set(res.toPending);
      for (const key of res.done) if (key[0] === CORP && !back.has(key)) ceoWait.delete(Number(key.slice(2)));
      for (const u of res.unknownCeo) if (pending.has(keyOf(CORP, u.corpId))) ceoWait.set(u.corpId, u.characterId);
      if (res.done.length > 0) {
        lastRows = res.rows;
        lastFlushMs = res.ms;
      }
      if (res.rows > maxRows) maxRows = res.rows;
      bump("registry.written", res.rows);
      bump("registry.deferred", res.deferred);
      bump("registry.unknown", res.unknown);
      bump("registry.unknownCeo", res.unknownCeo.length);
    } else if (r && r.reason === "TX_ROW_LIMIT" && res.rows > 0) {
      detach("TX_ROW_LIMIT");
    }
  }

  function fallback(name, fn) {
    bump("registry.fallback");
    const sc = { stage: null, tx: null, corps: new Set(), members: new Set() };
    let r;
    try {
      r = base.transaction(name, (tx) => {
        scope = sc;
        try {
          return fn(tx);
        } finally {
          scope = null;
        }
      });
    } finally {
      scope = null;
    }
    if (r && r.ok === true) {
      for (const id of sc.corps) queue(keyOf(CORP, id));
      for (const id of sc.members) queue(keyOf(CHAR, id));
    }
    return r;
  }

  function transaction(name, fn) {
    if (!attachedFlag || scope !== null || !writer.active()) return base.transaction(name, fn);
    let flushed = null;
    let txResult = null;
    const staged = writer.withStage((stage) => {
      txResult = base.transaction(name, (tx) => {
        scope = { stage, tx, base: totalChanges(tx), corps: new Set(), members: new Set() };
        try {
          const value = fn(tx);
          flushed = flush(scope, name);
          return value;
        } finally {
          scope = null;
        }
      });
      return txResult;
    });
    if (staged && staged.notRun === true) return fallback(name, fn);
    if (txResult === null) return staged;
    afterTx(txResult, flushed);
    return txResult;
  }

  function collectIds(tx) {
    const open = baseRepo.listOpenBriefInTx(tx, { limit: S.pendingMax });
    if (!open || open.ok !== true) throw new Error(`registry reconcile corps: ${(open && open.reason) || "no result"}`);
    const ids = [];
    let afterId = 0;
    let more = true;
    while (more && ids.length < S.pendingMax) {
      const page = baseMembers.listCharacterIdsInTx(tx, { afterId, limit: RECONCILE_PAGE });
      if (!page || page.ok !== true) {
        throw new Error(`registry reconcile members: ${(page && page.reason) || "no result"}`);
      }
      ids.push(...page.ids);
      more = !page.done && page.ids.length > 0;
      if (page.ids.length > 0) afterId = page.ids[page.ids.length - 1];
    }
    return { corps: open.rows.map((row) => row.corp_id), members: ids };
  }

  function reconcile() {
    if (!attachedFlag || !writer.active()) return { ok: false, reason: detachReason || "DETACHED" };
    const r = base.transaction(RECONCILE_TX, (tx) => collectIds(tx));
    if (!r || r.ok !== true) {
      const detail = r && r.error ? String(r.error.message || r.error) : undefined;
      return { ok: false, reason: String((r && r.reason) || "TX_FAILED"), ...(detail ? { detail } : {}) };
    }
    const orgs = writer.openOrgCorpIds();
    for (const id of r.value.corps) queue(keyOf(CORP, id));
    for (const id of orgs) queue(keyOf(CORP, id));
    for (const id of r.value.members) queue(keyOf(CHAR, id));
    reconciled = Object.freeze({ corps: r.value.corps.length, members: r.value.members.length, orgs: orgs.length });
    return { ok: true, ...reconciled };
  }

  function nameTaken(name) {
    if (!attachedFlag) return false;
    try {
      return writer.corpNameTaken(scope ? scope.stage : null, name) === true;
    } catch (_err) {
      bump("registry.nameTakenFailed");
      return false;
    }
  }

  function attached() {
    return attachedFlag && writer.active();
  }

  function status() {
    const w = writer.status();
    return { attached: attached(), ...(detachReason !== null ? { reason: detachReason } : {}), pending: pending.size,
      unknown: w.unknown, lastRows, maxRows, lastFlushMs, reconciled, written: w.written, refused: w.refused, lastError };
  }

  return Object.freeze({
    store: Object.freeze({ ...base, transaction }),
    repo: decorate(baseRepo, CORP_PICKS, CORP),
    members: decorate(baseMembers, MEMBER_PICKS, CHAR),
    nameTaken,
    reconcile,
    status,
    attached,
  });
}

module.exports = { createRegistryWrites, REPOSITORY_METHODS };
