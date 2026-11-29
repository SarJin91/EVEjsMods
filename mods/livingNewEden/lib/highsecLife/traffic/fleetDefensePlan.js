"use strict";

const CLS = Object.freeze({ PLAYER: "player", RAT: "rat", NPC: "npc" });
const RELEASE = Object.freeze({ ESCORT_GONE: "ESCORT_GONE", TARGET_GONE: "TARGET_GONE", MAX_ENGAGE: "MAX_ENGAGE",
  HOLD_EXPIRED: "HOLD_EXPIRED", RETARGET: "RETARGET" });

function pickWeighted(list, rng) {
  const total = list.reduce((sum, h) => sum + h.weight, 0);
  let roll = rng() * total;
  for (const h of list) {
    roll -= h.weight;
    if (roll < 0) return h;
  }
  return list[list.length - 1];
}

function usableHull(h) {
  return Boolean(h) && typeof h.profileId === "string" && h.profileId !== "" && Number.isFinite(h.weight)
    && h.weight > 0 && Array.isArray(h.roles) && h.roles.includes("FLEET_ESCORT");
}

function planEscorts(input) {
  const E = input.E;
  const hulls = Array.isArray(input.hulls) ? input.hulls : [];
  const room = Number.isFinite(input.room) ? input.room : 0;
  const byKey = new Map(hulls.filter(usableHull).map((h) => [h.key, h]));
  const pool = E.escortHulls.map((key) => byKey.get(key)).filter(Boolean);
  if (pool.length === 0) return { ok: false, reason: "NO_HULL" };
  const span = Math.max(0, E.escortMax - E.escortMin);
  const wanted = Math.min(E.escortMax, E.escortMin + Math.floor(input.rng() * (span + 1)));
  const n = Math.min(wanted, room);
  if (n < E.escortMin) return { ok: false, reason: "NO_ROOM" };
  const escorts = [];
  for (let i = 0; i < n; i += 1) escorts.push(pickWeighted(pool, input.rng));
  return { ok: true, escorts };
}

function classifyThreats(input) {
  const read = input.read || {};
  const seen = input.seenAggressedAt instanceof Map ? input.seenAggressedAt : new Map();
  const memberIds = input.memberIds instanceof Set ? input.memberIds : new Set();
  const escortIds = input.escortIds instanceof Set ? input.escortIds : new Set();
  const nextSeen = new Map([...seen].filter(([id]) => memberIds.has(id) || escortIds.has(id)));
  const newHits = [];
  for (const h of Array.isArray(read.hits) ? read.hits : []) {
    if (!h || !memberIds.has(h.victimId) || !(h.aggressedAt > 0)) continue;
    const prev = seen.get(h.victimId);
    nextSeen.set(h.victimId, h.aggressedAt);
    if (prev === h.aggressedAt) continue;
    newHits.push({ victimId: h.victimId, aggressorId: h.aggressorId, cls: h.cls, ratKind: h.ratKind || null,
      characterId: Number.isSafeInteger(h.characterId) && h.characterId > 0 ? h.characterId : null });
  }
  const escortHits = new Set();
  for (const e of Array.isArray(read.escorts) ? read.escorts : []) {
    if (!e || !escortIds.has(e.entityId) || !(e.aggressedAt > 0)) continue;
    if (seen.get(e.entityId) !== e.aggressedAt) escortHits.add(e.entityId);
    nextSeen.set(e.entityId, e.aggressedAt);
  }
  const locks = (Array.isArray(read.locks) ? read.locks : []).filter((l) => l && memberIds.has(l.victimId))
    .map((l) => ({ victimId: l.victimId, aggressorId: l.aggressorId,
      characterId: Number.isSafeInteger(l.characterId) && l.characterId > 0 ? l.characterId : null }));
  return { newHits, locks, escortHits, nextSeen };
}

function planDefense(input) {
  const now = input.now;
  const E = input.E;
  const engage = input.engage instanceof Map ? input.engage : new Map();
  const hits = Array.isArray(input.hits) ? input.hits : [];
  const newHits = Array.isArray(input.newHits) ? input.newHits : [];
  const locks = E.escortLockCounts === true && Array.isArray(input.locks) ? input.locks : [];
  const rats = Array.isArray(input.rats) ? input.rats : [];
  const escortHits = input.escortHits instanceof Set ? input.escortHits : new Set();
  const byEscort = new Map((Array.isArray(input.escorts) ? input.escorts : []).map((e) => [e.entityId, e]));
  const ready = Array.isArray(input.readyIds) ? input.readyIds : [];
  const grudges = (Array.isArray(input.grudges) ? input.grudges : []).filter((g) => g
    && Number.isSafeInteger(g.aggressorId) && g.aggressorId > 0);
  const present = new Set([...hits.map((h) => h.aggressorId), ...locks.map((l) => l.aggressorId),
    ...rats.map((r) => r.entityId), ...grudges.map((g) => g.aggressorId)]);
  const pressing = new Set([...newHits.map((h) => h.aggressorId), ...locks.map((l) => l.aggressorId),
    ...grudges.map((g) => g.aggressorId)]);
  const ratIds = new Set(rats.map((r) => r.entityId));
  const releases = [];
  const refresh = [];
  const kept = new Map();
  for (const [escortId, eng] of engage) {
    const esc = byEscort.get(escortId);
    const t = eng.targetId;
    if (!esc || esc.alive !== true) {
      releases.push({ escortId, reason: RELEASE.ESCORT_GONE });
      continue;
    }
    if (!present.has(t) && (esc.ours !== true || esc.orderTargetId !== t)) {
      releases.push({ escortId, reason: RELEASE.TARGET_GONE });
      continue;
    }
    if (now - eng.since >= E.escortMaxEngageMs) {
      releases.push({ escortId, reason: RELEASE.MAX_ENGAGE });
      continue;
    }
    const fresh = pressing.has(t) || (escortHits.has(escortId) && esc.lastAggressorId === t)
      || (eng.cls === CLS.RAT && ratIds.has(t));
    if (fresh) refresh.push(escortId);
    else if (now - eng.lastThreatAt >= E.escortHoldMs) {
      releases.push({ escortId, reason: RELEASE.HOLD_EXPIRED });
      continue;
    }
    kept.set(escortId, eng);
  }

  const candidates = [];
  const known = new Set();
  const addCandidate = (targetId, cls, ratKind) => {
    if (!Number.isSafeInteger(targetId) || targetId <= 0 || known.has(targetId)) return;
    known.add(targetId);
    candidates.push({ targetId, cls, ratKind });
  };
  for (const h of newHits) if (h.cls === CLS.PLAYER) addCandidate(h.aggressorId, CLS.PLAYER, null);
  for (const l of locks) addCandidate(l.aggressorId, CLS.PLAYER, null);
  for (const g of grudges) addCandidate(g.aggressorId, CLS.PLAYER, null);
  const playerThreat = candidates.length > 0 || [...kept.values()].some((e) => e.cls === CLS.PLAYER);
  for (const h of newHits) if (h.cls === CLS.RAT) addCandidate(h.aggressorId, CLS.RAT, h.ratKind);
  const npcDefense = input.npcDefense === true;
  const selfHits = npcDefense ? [...byEscort.values()].filter((e) => e && escortHits.has(e.entityId)
    && e.lastAggressorCls === CLS.NPC && Number.isSafeInteger(e.lastAggressorId) && e.lastAggressorId > 0) : [];
  if (npcDefense) {
    for (const h of newHits) if (h.cls === CLS.NPC) addCandidate(h.aggressorId, CLS.NPC, null);
    for (const e of selfHits) addCandidate(e.lastAggressorId, CLS.NPC, null);
  }
  if (!playerThreat) {
    const near = rats.filter((r) => r && r.busy !== true).slice()
      .sort((a, b) => a.distanceMeters - b.distanceMeters || a.entityId - b.entityId);
    for (const r of near) addCandidate(r.entityId, CLS.RAT, r.ratKind);
  }

  const load = new Map();
  const targets = [];
  const addTarget = (t) => {
    if (load.has(t.targetId) || targets.length >= E.escortCoverTargets) return;
    load.set(t.targetId, 0);
    targets.push(t);
  };
  for (const eng of kept.values()) {
    if (load.has(eng.targetId)) continue;
    load.set(eng.targetId, 0);
    targets.push({ targetId: eng.targetId, cls: eng.cls, ratKind: eng.ratKind });
  }
  for (const c of candidates) addTarget(c);
  for (const eng of kept.values()) load.set(eng.targetId, load.get(eng.targetId) + 1);

  const free = ready.filter((id) => !kept.has(id));
  let need = targets.filter((t) => t.cls === CLS.PLAYER && load.get(t.targetId) === 0).length - free.length;
  for (const id of ready) {
    if (need <= 0) break;
    const eng = kept.get(id);
    if (!eng || eng.cls === CLS.PLAYER) continue;
    releases.push({ escortId: id, reason: RELEASE.RETARGET });
    kept.delete(id);
    load.set(eng.targetId, load.get(eng.targetId) - 1);
    free.push(id);
    need -= 1;
  }

  const hitIds = new Set([...newHits.map((h) => h.aggressorId), ...selfHits.map((e) => e.lastAggressorId)]);
  const open = [...targets.filter((t) => t.cls === CLS.PLAYER),
    ...targets.filter((t) => t.cls !== CLS.PLAYER && (!playerThreat || hitIds.has(t.targetId)))];
  const orders = [];
  const given = new Set();
  for (const e of selfHits) {
    const t = targets.find((x) => x.targetId === e.lastAggressorId);
    if (!t || !free.includes(e.entityId) || given.has(e.entityId) || !ready.includes(e.entityId)) continue;
    given.add(e.entityId);
    load.set(t.targetId, load.get(t.targetId) + 1);
    orders.push({ escortId: e.entityId, targetId: t.targetId, cls: t.cls, ratKind: t.ratKind });
  }
  for (const escortId of ready.filter((id) => free.includes(id) && !given.has(id))) {
    let best = null;
    for (const t of open) {
      if (t.cls !== CLS.PLAYER && load.get(t.targetId) > 0) continue;
      if (best === null || load.get(t.targetId) < load.get(best.targetId)) best = t;
    }
    if (best === null) break;
    load.set(best.targetId, load.get(best.targetId) + 1);
    orders.push({ escortId, targetId: best.targetId, cls: best.cls, ratKind: best.ratKind });
  }
  const flee = input.fleeing !== true && (newHits.length > 0 || locks.length > 0 || grudges.length > 0);
  return { flee, targets, orders, releases, refresh };
}

function coverTargetOf(input) {
  const escortIds = Array.isArray(input.escortIds) ? input.escortIds : [];
  const bargeIds = Array.isArray(input.bargeIds) ? input.bargeIds : [];
  const live = input.liveBargeIds instanceof Set ? input.liveBargeIds : new Set();
  const alive = bargeIds.filter((id) => live.has(id));
  if (alive.length === 0) return null;
  const at = Math.max(0, escortIds.indexOf(input.escortId));
  return alive[at % alive.length];
}

module.exports = { CLS, RELEASE, planEscorts, classifyThreats, planDefense, coverTargetOf };
