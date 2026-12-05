"use strict";

const { performance } = require("node:perf_hooks");
const { createAbortSentinel } = require("../persistence/store");
const { TIER, TIER_ORDER, VICTIM_KINDS, OWNER_KINDS, OWNER_SOURCES, COUNTER_NAMES, MAX_LISTENERS,
  DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT, OFFENSE_KINDS, HELP_KINDS, FAVOR_TIER, FAVOR_TIER_ORDER,
  MAX_EVENT_KEY } = require("./schema");
const { decayedHeat, tierOf, favorTierOf, favorNow, planKill, planOffense, planHelp, coldestKey,
  isForgotten } = require("./rules");
const repo = require("./repository");
const { resolveOwner } = require("./owner");

const OWNER_VIA_COUNTERS = Object.freeze({ registry: "ownerRegistry", presented: "ownerPresented",
  legacy: "ownerLegacy" });
const CAS_ABORT = createAbortSentinel("corpMemory.CAS_CONFLICT");
const MAX_DETAIL = 160;

const posInt = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);
const keyOf = (ownerId, characterId) => `${ownerId}:${characterId}`;
const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL);
const tierRank = (tier) => TIER_ORDER.indexOf(tier);
const favorRank = (tier) => FAVOR_TIER_ORDER.indexOf(tier);
const hasGrudge = (row) => row.kills + row.thefts > 0;
const validKey = (key) => typeof key === "string" && key.length >= 1 && key.length <= MAX_EVENT_KEY;
const lastKillOf = (row) => (row.lastKillAt > 0 ? row.lastKillAt : null);

function createCorpMemoryService(deps) {
  const store = deps.store;
  const S = deps.settings;
  const clock = deps.clock;
  const telemetry = deps.telemetry || null;
  const classifyOwner = typeof deps.classifyOwner === "function" ? deps.classifyOwner : () => "npc_corp";
  const readers = deps.readers && typeof deps.readers === "object" ? deps.readers : null;
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => performance.now();
  const kills = deps.kills === "on" ? "on" : "no_wrap";
  const counters = Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]));
  const rows = new Map();
  const byCharacter = new Map();
  const byOwner = new Map();
  const listeners = [];
  let state = "running";
  let stopReason = null;
  let lastRefusal = null;
  let pruneCursor = null;
  const txRows = store.limits && Number.isSafeInteger(store.limits.maxRowsPerTransaction)
    && store.limits.maxRowsPerTransaction > 0 ? store.limits.maxRowsPerTransaction : S.pruneBatch;
  const pruneLimit = Math.min(S.pruneBatch, txRows);

  const bump = (name, n = 1) => {
    counters[name] += n;
  };

  function gaugeRows() {
    if (!telemetry || typeof telemetry.gauge !== "function") return;
    try {
      telemetry.gauge("corpMemory.rows", rows.size);
    } catch (_err) {
    }
  }

  function observe(name, t0) {
    if (!telemetry || typeof telemetry.observe !== "function") return;
    try {
      telemetry.observe(name, Math.max(0, nowMs() - t0));
    } catch (_err) {
    }
  }

  function indexAdd(map, a, b) {
    let set = map.get(a);
    if (!set) {
      set = new Set();
      map.set(a, set);
    }
    set.add(b);
  }

  function indexDel(map, a, b) {
    const set = map.get(a);
    if (!set) return;
    set.delete(b);
    if (set.size === 0) map.delete(a);
  }

  function put(row) {
    rows.set(keyOf(row.ownerId, row.characterId), row);
    indexAdd(byCharacter, row.characterId, row.ownerId);
    indexAdd(byOwner, row.ownerId, row.characterId);
  }

  function drop(ownerId, characterId) {
    rows.delete(keyOf(ownerId, characterId));
    indexDel(byCharacter, characterId, ownerId);
    indexDel(byOwner, ownerId, characterId);
  }

  function refuse(reason, detail) {
    lastRefusal = Object.freeze({ reason, ...(detail ? { detail: String(detail).slice(0, MAX_DETAIL) } : {}),
      at: clock.now() });
    return Object.freeze({ ok: false, reason, ...(detail ? { detail: String(detail).slice(0, MAX_DETAIL) } : {}) });
  }

  function load(rowsFromDb) {
    for (const row of rowsFromDb) put(row);
    gaugeRows();
  }

  function reloadKeys(keys) {
    const r = store.transaction("corpMemory.reload", (tx) => keys.map((k) => [k, repo.getInTx(tx, k.ownerId,
      k.characterId)]));
    if (!r.ok) return;
    for (const [k, row] of r.value) {
      drop(k.ownerId, k.characterId);
      if (row) put(row);
    }
    gaugeRows();
  }

  function ownerKindOf(ownerId, source) {
    let kind = "npc_corp";
    try {
      kind = classifyOwner(ownerId, source);
    } catch (_err) {
      kind = "npc_corp";
    }
    return OWNER_KINDS.includes(kind) ? kind : "npc_corp";
  }

  function notify(event, payload) {
    for (const l of listeners.slice()) {
      const fn = l[event];
      if (typeof fn !== "function") continue;
      try {
        fn(payload);
      } catch (_err) {
        bump("listenerThrew");
      }
    }
  }

  function slotFor(isNew, ownerId, characterId, now) {
    if (!isNew) return { evict: null };
    let evict = null;
    const owners = byCharacter.get(characterId);
    if (owners && owners.size >= S.maxOwnersPerCharacter) {
      const mine = [...owners].map((o) => rows.get(keyOf(o, characterId)));
      const coldest = coldestKey(mine, now, S, ownerId);
      evict = coldest ? rows.get(keyOf(coldest.ownerId, coldest.characterId)) || null : null;
    }
    if (!evict && rows.size >= S.maxRows) {
      bump("rowCap");
      return { rowCap: true };
    }
    return { evict };
  }

  function commit(txName, metric, current, next, evict) {
    const t0 = nowMs();
    const tx = store.transaction(txName, (db) => {
      if (evict && !repo.deleteInTx(db, evict).ok) throw CAS_ABORT;
      const w = next.version === 1 ? repo.insertInTx(db, next) : repo.updateInTx(db, next, current.version);
      if (!w.ok) throw CAS_ABORT;
      return true;
    });
    if (!tx.ok) {
      if (tx.reason === "TX_ABORTED" && tx.error === CAS_ABORT) {
        bump("casConflict");
        reloadKeys([{ ownerId: next.ownerId, characterId: next.characterId }, ...(evict ? [{
          ownerId: evict.ownerId, characterId: evict.characterId }] : [])]);
        return refuse("CAS_CONFLICT");
      }
      bump("txFailed");
      return refuse("TX_FAILED", tx.reason);
    }
    observe(metric, t0);
    if (evict) {
      drop(evict.ownerId, evict.characterId);
      bump("rowsEvicted");
    }
    put(next);
    if (next.version === 1) {
      bump("rowsCreated");
      gaugeRows();
    } else if (evict) {
      gaugeRows();
    }
    return null;
  }

  function onNpcKill(kill) {
    try {
      if (state !== "running") return Object.freeze({ ok: false, reason: "STOPPED" });
      bump("killsSeen");
      const k = kill && typeof kill === "object" ? kill : {};
      const characterId = posInt(k.characterId);
      const killOwnerId = posInt(k.ownerId);
      const systemId = posInt(k.systemId);
      const atMs = Number.isSafeInteger(k.atMs) && k.atMs >= 0 ? k.atMs : -1;
      if (!characterId || !killOwnerId || !systemId || atMs < 0 || !OWNER_SOURCES.includes(k.ownerSource)
        || !VICTIM_KINDS.includes(k.kind)) {
        bump("invalid");
        return Object.freeze({ ok: true, outcome: "INVALID" });
      }
      if (S.excludeKinds.has(k.kind)) {
        bump("excluded");
        return Object.freeze({ ok: true, outcome: "EXCLUDED" });
      }
      const victimId = posInt(k.victimId) || null;
      if (victimId === null) bump("noVictimId");
      const killFactionId = posInt(k.victimFactionId) || null;
      const owner = readers ? resolveOwner({ ownerId: killOwnerId, ownerSource: k.ownerSource, kind: k.kind,
        victimId, victimFactionId: killFactionId }, readers) : null;
      if (owner) {
        if (OWNER_VIA_COUNTERS[owner.via]) bump(OWNER_VIA_COUNTERS[owner.via]);
        if (owner.readFailed) bump("ownerReadFailed");
      }
      const ownerId = owner ? owner.ownerId : killOwnerId;
      const victimFactionId = owner ? owner.victimFactionId : killFactionId;
      const ownerKind = owner ? owner.ownerKind : ownerKindOf(ownerId, k.ownerSource);
      const orgField = owner ? { org: owner.org } : {};
      const now = clock.now();
      const current = rows.get(keyOf(ownerId, characterId)) || null;
      const plan = planKill(current, { characterId, ownerId, ownerKind, victimFactionId, victimId, systemId, atMs,
        kind: k.kind }, now, S);
      if (plan.duplicate) {
        bump("duplicate");
        return Object.freeze({ ok: true, outcome: "DUPLICATE" });
      }
      const slot = slotFor(plan.isNew, ownerId, characterId, now);
      if (slot.rowCap) return Object.freeze({ ok: true, outcome: "ROW_CAP" });
      const next = plan.row;
      const failed = commit("corpMemory.kill", "corpMemory.killMs", current, next, slot.evict);
      if (failed) return failed;
      bump("recorded");
      if (plan.favorEroded) bump("favorEroded");
      const tierUp = tierRank(plan.tierTo) > tierRank(plan.tierFrom);
      notify("onKill", Object.freeze({ characterId, ownerId, ownerKind, factionId: next.factionId, victimId,
        systemId, atMs, kind: k.kind, heat: next.heat, tier: plan.tierTo, kills: next.kills, ...orgField }));
      if (tierUp) {
        bump("tierUps");
        notify("onTierUp", Object.freeze({ characterId, ownerId, ownerKind, factionId: next.factionId,
          from: plan.tierFrom, to: plan.tierTo, heat: next.heat, kills: next.kills, systemId, atMs, ...orgField }));
      }
      return Object.freeze({ ok: true, outcome: "RECORDED", tierFrom: plan.tierFrom, tierTo: plan.tierTo });
    } catch (err) {
      bump("txFailed");
      return refuse("TX_FAILED", messageOf(err));
    }
  }

  function onOffense(offense) {
    try {
      if (state !== "running") return Object.freeze({ ok: false, reason: "STOPPED" });
      bump("offensesSeen");
      if (S.theftEnabled !== true) {
        bump("offenseDisabled");
        return Object.freeze({ ok: true, outcome: "DISABLED" });
      }
      const o = offense && typeof offense === "object" ? offense : {};
      const characterId = posInt(o.characterId);
      const ownerId = posInt(o.ownerId);
      const systemId = posInt(o.systemId);
      const atMs = Number.isSafeInteger(o.atMs) && o.atMs >= 0 ? o.atMs : -1;
      if (!characterId || !ownerId || !systemId || atMs < 0 || !OWNER_KINDS.includes(o.ownerKind)
        || !OFFENSE_KINDS.includes(o.kind) || !validKey(o.key)) {
        bump("invalid");
        return Object.freeze({ ok: true, outcome: "INVALID" });
      }
      const now = clock.now();
      const current = rows.get(keyOf(ownerId, characterId)) || null;
      const plan = planOffense(current, { characterId, ownerId, ownerKind: o.ownerKind,
        factionId: posInt(o.factionId), kind: o.kind, key: o.key, systemId, atMs }, now, S);
      if (plan.duplicate) {
        bump("offenseDuplicate");
        return Object.freeze({ ok: true, outcome: "DUPLICATE" });
      }
      const slot = slotFor(plan.isNew, ownerId, characterId, now);
      if (slot.rowCap) return Object.freeze({ ok: true, outcome: "ROW_CAP" });
      const next = plan.row;
      const failed = commit("corpMemory.offense", "corpMemory.eventMs", current, next, slot.evict);
      if (failed) return failed;
      bump("offensesRecorded");
      notify("onOffense", Object.freeze({ characterId, ownerId, ownerKind: next.ownerKind, factionId: next.factionId,
        kind: o.kind, systemId, atMs, heat: next.heat, tier: plan.tierTo, thefts: next.thefts }));
      if (tierRank(plan.tierTo) > tierRank(plan.tierFrom)) {
        bump("tierUps");
        notify("onTierUp", Object.freeze({ characterId, ownerId, ownerKind: next.ownerKind,
          factionId: next.factionId, from: plan.tierFrom, to: plan.tierTo, heat: next.heat, kills: next.kills,
          systemId, atMs, kind: o.kind }));
      }
      return Object.freeze({ ok: true, outcome: "RECORDED", tierFrom: plan.tierFrom, tierTo: plan.tierTo });
    } catch (err) {
      bump("txFailed");
      return refuse("TX_FAILED", messageOf(err));
    }
  }

  function onHelp(help) {
    try {
      if (state !== "running") return Object.freeze({ ok: false, reason: "STOPPED" });
      bump("helpsSeen");
      if (S.favorEnabled !== true) {
        bump("helpDisabled");
        return Object.freeze({ ok: true, outcome: "DISABLED" });
      }
      const h = help && typeof help === "object" ? help : {};
      const characterId = posInt(h.characterId);
      const ownerId = posInt(h.ownerId);
      const systemId = posInt(h.systemId);
      const atMs = Number.isSafeInteger(h.atMs) && h.atMs >= 0 ? h.atMs : -1;
      if (!characterId || !ownerId || !systemId || atMs < 0 || !HELP_KINDS.includes(h.kind) || !validKey(h.key)) {
        bump("invalid");
        return Object.freeze({ ok: true, outcome: "INVALID" });
      }
      const now = clock.now();
      const current = rows.get(keyOf(ownerId, characterId)) || null;
      const plan = planHelp(current, { characterId, ownerId, kind: h.kind, key: h.key, systemId, atMs }, now, S);
      if (plan.duplicate) {
        bump("helpDuplicate");
        return Object.freeze({ ok: true, outcome: "DUPLICATE" });
      }
      if (plan.kindOff) {
        bump("helpKindOff");
        return Object.freeze({ ok: true, outcome: "DISABLED" });
      }
      const slot = slotFor(plan.isNew, ownerId, characterId, now);
      if (slot.rowCap) return Object.freeze({ ok: true, outcome: "ROW_CAP" });
      const next = plan.row;
      const failed = commit("corpMemory.help", "corpMemory.eventMs", current, next, slot.evict);
      if (failed) return failed;
      bump("helpsRecorded");
      if (favorRank(plan.favorTo) > favorRank(plan.favorFrom)) {
        bump("favorTierUps");
        notify("onFavorTierUp", Object.freeze({ characterId, ownerId, ownerKind: next.ownerKind,
          factionId: next.factionId,
          from: plan.favorFrom, to: plan.favorTo, favor: next.favor, helps: next.helps, kind: h.kind, systemId,
          atMs }));
      }
      return Object.freeze({ ok: true, outcome: "RECORDED", favorFrom: plan.favorFrom, favorTo: plan.favorTo });
    } catch (err) {
      bump("txFailed");
      return refuse("TX_FAILED", messageOf(err));
    }
  }

  function favorOf(characterId, ownerId) {
    const row = rows.get(keyOf(posInt(ownerId), posInt(characterId))) || null;
    if (!row) return Object.freeze({ favor: 0, tier: FAVOR_TIER.NONE, helps: 0, lastHelpAt: null });
    const favor = favorNow(row, clock.now(), S);
    return Object.freeze({ favor, tier: favorTierOf(favor, S), helps: row.helps,
      lastHelpAt: row.lastHelpAt > 0 ? row.lastHelpAt : null });
  }

  function regardOf(characterId, factionId) {
    const cid = posInt(characterId);
    const fid = posInt(factionId);
    const now = clock.now();
    let grudgeTier = TIER.NONE;
    const owners = fid ? byCharacter.get(cid) : null;
    if (owners) {
      for (const ownerId of owners) {
        const row = rows.get(keyOf(ownerId, cid));
        if (!row || !hasGrudge(row) || (row.ownerId !== fid && row.factionId !== fid)) continue;
        const tier = tierOf(decayedHeat(row.heat, row.heatAt, now, S.halfLifeMs), S);
        if (tierRank(tier) > tierRank(grudgeTier)) grudgeTier = tier;
      }
    }
    const own = fid ? rows.get(keyOf(fid, cid)) || null : null;
    const favor = favorNow(own, now, S);
    return Object.freeze({ grudgeTier, favorTier: favorTierOf(favor, S), favor });
  }

  function favoredOf(ownerId, opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    const minTier = FAVOR_TIER_ORDER.includes(o.minTier) && o.minTier !== FAVOR_TIER.NONE ? o.minTier
      : FAVOR_TIER.GRATEFUL;
    const limit = Number.isSafeInteger(o.limit) && o.limit > 0 ? Math.min(MAX_LIST_LIMIT, o.limit)
      : DEFAULT_LIST_LIMIT;
    const oid = posInt(ownerId);
    const characters = byOwner.get(oid);
    if (!characters) return [];
    const now = clock.now();
    const out = [];
    for (const characterId of characters) {
      const row = rows.get(keyOf(oid, characterId));
      const favor = favorNow(row, now, S);
      const tier = favorTierOf(favor, S);
      if (favorRank(tier) < favorRank(minTier)) continue;
      if (tierRank(tierOf(decayedHeat(row.heat, row.heatAt, now, S.halfLifeMs), S)) >= tierRank(TIER.HOSTILE)) {
        continue;
      }
      out.push(Object.freeze({ characterId, favor, tier, helps: row.helps, lastHelpAt: row.lastHelpAt }));
    }
    out.sort((a, b) => b.favor - a.favor || a.characterId - b.characterId);
    return out.slice(0, limit);
  }

  function heatOf(characterId, ownerId) {
    const row = rows.get(keyOf(posInt(ownerId), posInt(characterId))) || null;
    if (!row) {
      return Object.freeze({ heat: 0, tier: TIER.NONE, kills: 0, lastKillAt: null, lastSystemId: null,
        ownerKind: null, factionId: null });
    }
    const heat = decayedHeat(row.heat, row.heatAt, clock.now(), S.halfLifeMs);
    return Object.freeze({ heat, tier: tierOf(heat, S), kills: row.kills, lastKillAt: lastKillOf(row),
      lastSystemId: row.lastSystemId, ownerKind: row.ownerKind, factionId: row.factionId });
  }

  function listOpts(opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    const minTier = TIER_ORDER.includes(o.minTier) ? o.minTier : TIER.WARY;
    const limit = Number.isSafeInteger(o.limit) && o.limit > 0 ? Math.min(MAX_LIST_LIMIT, o.limit)
      : DEFAULT_LIST_LIMIT;
    return { minRank: tierRank(minTier), limit };
  }

  function grudgesOf(characterId, opts) {
    const { minRank, limit } = listOpts(opts);
    const owners = byCharacter.get(posInt(characterId));
    if (!owners) return [];
    const now = clock.now();
    const out = [];
    for (const ownerId of owners) {
      const row = rows.get(keyOf(ownerId, characterId));
      if (!hasGrudge(row)) continue;
      const heat = decayedHeat(row.heat, row.heatAt, now, S.halfLifeMs);
      const tier = tierOf(heat, S);
      if (tierRank(tier) < minRank) continue;
      out.push(Object.freeze({ ownerId, ownerKind: row.ownerKind, factionId: row.factionId, heat, tier,
        kills: row.kills, lastKillAt: lastKillOf(row), lastSystemId: row.lastSystemId }));
    }
    out.sort((a, b) => b.heat - a.heat || a.ownerId - b.ownerId);
    return out.slice(0, limit);
  }

  function haters(ownerId, opts) {
    const { minRank, limit } = listOpts(opts);
    const characters = byOwner.get(posInt(ownerId));
    if (!characters) return [];
    const now = clock.now();
    const out = [];
    for (const characterId of characters) {
      const row = rows.get(keyOf(ownerId, characterId));
      if (!hasGrudge(row)) continue;
      const heat = decayedHeat(row.heat, row.heatAt, now, S.halfLifeMs);
      const tier = tierOf(heat, S);
      if (tierRank(tier) < minRank) continue;
      out.push(Object.freeze({ characterId, heat, tier, kills: row.kills, lastKillAt: lastKillOf(row),
        lastSystemId: row.lastSystemId }));
    }
    out.sort((a, b) => b.heat - a.heat || a.characterId - b.characterId);
    return out.slice(0, limit);
  }

  function topGrudges(limit) {
    const k = Number.isSafeInteger(limit) && limit > 0 ? Math.min(MAX_LIST_LIMIT, limit) : DEFAULT_LIST_LIMIT;
    const now = clock.now();
    const top = [];
    const before = (a, b) => a.heat > b.heat || (a.heat === b.heat && (a.ownerId < b.ownerId
      || (a.ownerId === b.ownerId && a.characterId < b.characterId)));
    for (const row of rows.values()) {
      if (!hasGrudge(row)) continue;
      const heat = decayedHeat(row.heat, row.heatAt, now, S.halfLifeMs);
      const item = { ownerId: row.ownerId, characterId: row.characterId, heat };
      if (top.length >= k && !before(item, top[top.length - 1])) continue;
      let i = top.length;
      while (i > 0 && before(item, top[i - 1])) i -= 1;
      top.splice(i, 0, Object.assign(item, { row }));
      if (top.length > k) top.pop();
    }
    return top.map(({ row, heat }) => Object.freeze({ ownerId: row.ownerId, characterId: row.characterId,
      ownerKind: row.ownerKind, factionId: row.factionId, heat, tier: tierOf(heat, S), kills: row.kills,
      lastKillAt: lastKillOf(row), lastSystemId: row.lastSystemId }));
  }

  function topFavor(limit) {
    const k = Number.isSafeInteger(limit) && limit > 0 ? Math.min(MAX_LIST_LIMIT, limit) : DEFAULT_LIST_LIMIT;
    const now = clock.now();
    const top = [];
    const before = (a, b) => a.favor > b.favor || (a.favor === b.favor && (a.ownerId < b.ownerId
      || (a.ownerId === b.ownerId && a.characterId < b.characterId)));
    for (const row of rows.values()) {
      if (!(row.favor > 0)) continue;
      const favor = favorNow(row, now, S);
      if (favorTierOf(favor, S) === FAVOR_TIER.NONE) continue;
      const item = { ownerId: row.ownerId, characterId: row.characterId, favor };
      if (top.length >= k && !before(item, top[top.length - 1])) continue;
      let i = top.length;
      while (i > 0 && before(item, top[i - 1])) i -= 1;
      top.splice(i, 0, Object.assign(item, { row }));
      if (top.length > k) top.pop();
    }
    return top.map(({ row, favor }) => Object.freeze({ ownerId: row.ownerId, characterId: row.characterId,
      ownerKind: row.ownerKind, factionId: row.factionId, favor, tier: favorTierOf(favor, S), helps: row.helps,
      lastHelpAt: row.lastHelpAt > 0 ? row.lastHelpAt : null }));
  }

  function addListener(l) {
    const okFn = (f) => f === undefined || typeof f === "function";
    const events = ["onKill", "onTierUp", "onOffense", "onFavorTierUp"];
    if (!l || typeof l !== "object" || !events.every((e) => okFn(l[e]))
      || !events.some((e) => typeof l[e] === "function")) {
      return Object.freeze({ ok: false, reason: "INVALID_INPUT" });
    }
    if (listeners.length >= MAX_LISTENERS) return Object.freeze({ ok: false, reason: "LISTENER_LIMIT" });
    const entry = Object.freeze({ onKill: l.onKill, onTierUp: l.onTierUp, onOffense: l.onOffense,
      onFavorTierUp: l.onFavorTierUp });
    listeners.push(entry);
    return Object.freeze({ ok: true, remove: () => {
      const i = listeners.indexOf(entry);
      if (i >= 0) listeners.splice(i, 1);
    } });
  }

  function pruneNow() {
    try {
      if (state !== "running") return Object.freeze({ ok: false, reason: "STOPPED" });
      const now = clock.now();
      const tx = store.transaction("corpMemory.prune", (db) => {
        const scan = repo.scanInTx(db, pruneCursor, pruneLimit, (row) => isForgotten(row, now, S));
        const deleted = scan.victims.filter((row) => repo.deleteInTx(db, row).ok);
        return { deleted, examined: scan.examined, cursor: scan.cursor };
      });
      if (!tx.ok) {
        bump("pruneFailed");
        return refuse("TX_FAILED", tx.reason);
      }
      pruneCursor = tx.value.cursor;
      for (const row of tx.value.deleted) drop(row.ownerId, row.characterId);
      bump("pruned", tx.value.deleted.length);
      if (tx.value.deleted.length > 0) gaugeRows();
      return Object.freeze({ ok: true, examined: tx.value.examined, deleted: tx.value.deleted.length });
    } catch (err) {
      bump("pruneFailed");
      return refuse("TX_FAILED", messageOf(err));
    }
  }

  function getStatus() {
    return Object.freeze({ state, ...(stopReason ? { reason: stopReason } : {}), kills, rows: rows.size,
      characters: byCharacter.size, owners: byOwner.size, counters: Object.freeze({ ...counters }), lastRefusal });
  }

  function stop(reason) {
    if (state === "stopped") return;
    state = "stopped";
    stopReason = reason ? String(reason) : "stopped";
    listeners.length = 0;
  }

  return { load, bump, onNpcKill, onOffense, onHelp, heatOf, favorOf, regardOf, favoredOf, grudgesOf, haters,
    topFavor, topGrudges, addListener, pruneNow, getStatus, stop, isStopped: () => state !== "running" };
}

module.exports = { createCorpMemoryService };
