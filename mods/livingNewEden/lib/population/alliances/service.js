"use strict";

const { DeadlineQueue } = require("../../scheduler/deadlineQueue");
const { createRng, deriveSeed } = require("../../util/rng");
const { MEMORY_ESTIMATE } = require("../schema");
const { ALLIANCE_STATE, RELATION, ALLIANCE_REC_BYTES, RELATION_ENTRY_BYTES, ESCROW_HULL_CLASSES, parseEscrowHulls,
  escrowHullsText } = require("./schema");
const rules = require("./rules");
const { GOAL_NAMES } = require("../corps/schema");
const { allianceNameOf } = require("./names");
const { NEWS_EVENT } = require("../newsFeed");
const { buildRegionAdjacency, regionsWithin } = require("../../graph/regionAdjacency");

const TOP_N = 5;
const EMPTY_LIST = Object.freeze([]);
const PERMILLE = 1000;
const RETURNED = "RETURNED";

const keyOf = (allianceId) => `a:${allianceId}`;
const pairKey = (a, b) => `${a}:${b}`;
const byNumber = (a, b) => a - b;
const nameKeyOf = (name) => String(name).trim().toLowerCase();
const validName = (g) => g && typeof g.name === "string" && g.name.length >= 1 && g.name.length <= 50
  && typeof g.ticker === "string" && g.ticker.length >= 2 && g.ticker.length <= 5;
const validRelation = (r) => r && Number.isSafeInteger(r.a) && Number.isSafeInteger(r.b) && r.a > 0 && r.b > r.a
  && (r.state === RELATION.NAP || r.state === RELATION.WAR);
const hullsOf = (hulls) => hulls.reduce((s, n) => s + n, 0);
const hasEscrow = (rec) => rec.escrowIsk > 0 || hullsOf(rec.escrowHulls) > 0 || rec.escrowMinerals > 0;
const refundDue = (rec) => rec.factionId > 0 && rec.refundGen > 0 && rec.refundGen === rec.factionGen;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;

function createAlliancesService(deps) {
  const A = deps.S.alliances;
  const worldSeed = deps.worldSeed;
  const corps = deps.corps;
  const standings = deps.standings;
  const bump = typeof deps.bump === "function" ? deps.bump : () => {};
  const metric = typeof deps.metric === "function" ? deps.metric : () => {};
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => 0;
  const goalsOn = deps.goalsOn === true;
  const onEvent = typeof deps.onEvent === "function" ? deps.onEvent : null;
  const orgNames = deps.orgNames && typeof deps.orgNames.reserve === "function"
    && typeof deps.orgNames.release === "function" ? deps.orgNames : null;
  const orgNameTaken = typeof deps.orgNameTaken === "function" ? deps.orgNameTaken : null;
  const flow = deps.factionFlow && typeof deps.factionFlow === "object" ? deps.factionFlow : null;
  const flowActive = () => {
    try {
      return typeof deps.factionFlowActive === "function" && deps.factionFlowActive() === true;
    } catch (_err) {
      return false;
    }
  };

  const queue = new DeadlineQueue();
  const alliances = new Map();
  const nameKeys = new Set();
  const dirty = new Set();
  const relations = new Map();
  const relsOf = new Map();
  const relDirty = new Map();
  const warSets = new Map();
  const warStale = new Set();
  const recruitCursor = new Map();
  const ringCache = new Map();
  let dissolvedQueue = [];
  let activeIds = EMPTY_LIST;
  let adj = null;
  let reachReason = null;
  let foundCursor = 0;
  let nextFoundingAt = 0;
  let maxIdSeen = 0;
  let persistedTop = 0;
  let open = 0;
  let loaded = false;
  let lastNow = 0;
  let lastStep = Object.freeze({ founded: 0, reviewed: 0, ms: 0 });

  function touch(rec) {
    if (dirty.has(rec.allianceId)) return;
    rec.version += 1;
    dirty.add(rec.allianceId);
  }

  const nameOf = (rec) => (rec ? rec.name : null);

  function emit(e) {
    try {
      onEvent(e);
    } catch (_err) {
    }
  }

  function schedule(rec) {
    queue.schedule(keyOf(rec.allianceId), rec.nextAt, rec.allianceId);
  }

  function rebuildActive() {
    const ids = [];
    for (const [id, rec] of alliances) if (rec.state === ALLIANCE_STATE.ACTIVE) ids.push(id);
    activeIds = Object.freeze(ids.sort(byNumber));
  }

  function newRec(row) {
    return { allianceId: row.allianceId, name: String(row.name), ticker: String(row.ticker), state: row.state,
      executorCorpId: row.executorCorpId, profile: row.profile, corps: row.corps, pilots: row.pilots, seq: row.seq,
      foundedAt: row.foundedAt, nextAt: row.nextAt, lowSince: row.lowSince, endedAt: row.endedAt,
      relChangedAt: row.relChangedAt, isk: row.isk, iskReceived: row.iskReceived, iskSpent: row.iskSpent,
      version: row.version, factionId: row.factionId || 0, factionGen: row.factionGen || 0,
      escrowIsk: row.escrowIsk || 0, escrowHulls: parseEscrowHulls(row.escrowHulls), escrowSeq: row.escrowSeq || 0,
      refundGen: row.refundGen || 0, escrowMinerals: row.escrowMinerals || 0, factionOpen: false, members: new Set(), owed: new Set(), homes: new Map(),
      regions: new Set(), reach: new Set(), naps: 0, wars: 0, goal: 0 };
  }

  function rowOf(rec) {
    const active = rec.state === ALLIANCE_STATE.ACTIVE;
    return Object.freeze({ allianceId: rec.allianceId, name: rec.name, ticker: rec.ticker, state: rec.state,
      executorCorpId: rec.executorCorpId, profile: rec.profile, corps: active ? rec.members.size : 0,
      pilots: active ? rec.pilots : 0, seq: rec.seq, foundedAt: rec.foundedAt, nextAt: rec.nextAt,
      lowSince: rec.lowSince, endedAt: rec.endedAt, relChangedAt: rec.relChangedAt, isk: rec.isk,
      iskReceived: rec.iskReceived, iskSpent: rec.iskSpent, version: rec.version, factionId: rec.factionId,
      factionGen: rec.factionGen, escrowIsk: rec.escrowIsk, escrowHulls: escrowHullsText(rec.escrowHulls),
      escrowSeq: rec.escrowSeq, refundGen: rec.refundGen, escrowMinerals: rec.escrowMinerals });
  }

  function graphOf() {
    if (typeof deps.getGraph !== "function") return null;
    try {
      return deps.getGraph();
    } catch (_err) {
      return null;
    }
  }

  function ensureAdjacency() {
    if (adj !== null) return;
    if (!(A.nearRegionHops > 0)) {
      adj = false;
      return;
    }
    let r;
    try {
      r = buildRegionAdjacency(graphOf());
    } catch (_err) {
      r = { ok: false, reason: "GRAPH_ERROR" };
    }
    if (r && r.ok === true) {
      adj = r.neighbors;
      return;
    }
    adj = false;
    reachReason = (r && r.reason) || "GRAPH_INVALID";
    bump("alliances.reachFailed");
  }

  function reachOf(regions) {
    ensureAdjacency();
    const out = new Set();
    for (const region of regions) {
      if (!(region > 0)) continue;
      if (adj === false) {
        out.add(region);
        continue;
      }
      let ring = ringCache.get(region);
      if (!ring) {
        ring = regionsWithin(adj, region, A.nearRegionHops);
        ringCache.set(region, ring);
      }
      for (const r of ring) out.add(r);
    }
    return out;
  }

  function staleWar(rec) {
    warStale.add(rec.allianceId);
    const mine = relsOf.get(rec.allianceId);
    if (mine) for (const [other, rel] of mine) if (rel.state === RELATION.WAR) warStale.add(other);
  }

  function refresh(rec) {
    const list = [];
    for (const corpId of [...rec.members].sort(byNumber)) {
      const v = corps.allianceOf(corpId) === rec.allianceId ? corps.corp(corpId) : null;
      if (!v) {
        rec.members.delete(corpId);
        continue;
      }
      list.push({ corpId, members: v.members, profile: v.profile, regionId: v.regionId, homeId: v.homeId,
        goal: v.goal });
    }
    if (goalsOn) rec.goal = rules.allianceGoalOf(list);
    const ex = rules.executorOf(list);
    rec.executorCorpId = ex.corpId;
    if (ex.corpId > 0) rec.profile = ex.profile;
    rec.pilots = ex.pilots;
    rec.corps = list.length;
    rec.homes.clear();
    rec.regions.clear();
    for (const c of list) {
      rec.homes.set(c.corpId, c.homeId);
      rec.regions.add(c.regionId);
    }
    rec.reach = reachOf(rec.regions);
    staleWar(rec);
    return list;
  }

  function adjust(rec, state, d) {
    if (!rec) return;
    if (state === RELATION.NAP) rec.naps += d;
    else if (state === RELATION.WAR) rec.wars += d;
  }

  function link(x, y, rel) {
    let m = relsOf.get(x);
    if (!m) {
      m = new Map();
      relsOf.set(x, m);
    }
    m.set(y, rel);
  }

  function unlink(x, y) {
    const m = relsOf.get(x);
    if (!m) return;
    m.delete(y);
    if (m.size === 0) relsOf.delete(x);
  }

  function setRelation(x, y, next, now, diplomatic) {
    const a = Math.min(x, y);
    const b = Math.max(x, y);
    const key = pairKey(a, b);
    const cur = relations.get(key);
    const prev = cur ? cur.state : RELATION.NEUTRAL;
    if (prev === next) return false;
    const ra = alliances.get(a);
    const rb = alliances.get(b);
    const version = cur ? cur.version + 1 : 1;
    if (cur) {
      adjust(ra, prev, -1);
      adjust(rb, prev, -1);
    }
    if (next === RELATION.NEUTRAL) {
      relations.delete(key);
      unlink(a, b);
      unlink(b, a);
      relDirty.set(key, Object.freeze({ a, b, state: RELATION.NEUTRAL, since: now, version }));
    } else {
      const rel = { a, b, state: next, since: now, version };
      relations.set(key, rel);
      link(a, b, rel);
      link(b, a, rel);
      adjust(ra, next, 1);
      adjust(rb, next, 1);
      relDirty.set(key, Object.freeze({ ...rel }));
    }
    if (prev === RELATION.WAR || next === RELATION.WAR) {
      warStale.add(a);
      warStale.add(b);
    }
    if (diplomatic) {
      for (const rec of [ra, rb]) {
        rec.relChangedAt = now;
        touch(rec);
      }
    }
    if (onEvent !== null) {
      if (next === RELATION.WAR) {
        emit({ key: `paw:${a}:${b}:${now}`, kind: NEWS_EVENT.ALLIANCE_WAR, at: now, a: nameOf(ra), b: nameOf(rb) });
      } else if (prev === RELATION.WAR && diplomatic) {
        emit({ key: `pap:${a}:${b}:${cur.since}`, kind: NEWS_EVENT.ALLIANCE_PEACE, at: now, a: nameOf(ra),
          b: nameOf(rb) });
      }
    }
    return true;
  }

  function loadRelations(rows, now) {
    const list = (Array.isArray(rows) ? rows : []).filter(validRelation)
      .sort((p, q) => p.since - q.since || p.a - q.a || p.b - q.b);
    let trimmed = 0;
    for (const r of list) {
      const key = pairKey(r.a, r.b);
      const ra = alliances.get(r.a);
      const rb = alliances.get(r.b);
      const live = ra && rb && ra.state === ALLIANCE_STATE.ACTIVE && rb.state === ALLIANCE_STATE.ACTIVE;
      const room = live && !relations.has(key) && ra.naps + ra.wars < A.relationsMax
        && rb.naps + rb.wars < A.relationsMax
        && (r.state !== RELATION.WAR || (ra.wars < A.warsMax && rb.wars < A.warsMax));
      if (!room) {
        if (live) trimmed += 1;
        relDirty.set(key, Object.freeze({ a: r.a, b: r.b, state: RELATION.NEUTRAL, since: now,
          version: Number.isSafeInteger(r.version) ? r.version + 1 : 1 }));
        continue;
      }
      const rel = { a: r.a, b: r.b, state: r.state, since: r.since,
        version: Number.isSafeInteger(r.version) && r.version >= 1 ? r.version : 1 };
      relations.set(key, rel);
      link(r.a, r.b, rel);
      link(r.b, r.a, rel);
      adjust(ra, r.state, 1);
      adjust(rb, r.state, 1);
    }
    if (trimmed > 0) bump("alliances.loadTrimmed", trimmed);
  }

  function openCorpsBound() {
    return typeof corps.size === "function" ? Math.max(0, corps.size()) : 0;
  }

  function load(rows, relationRows, now) {
    alliances.clear();
    nameKeys.clear();
    dirty.clear();
    relations.clear();
    relsOf.clear();
    relDirty.clear();
    warSets.clear();
    warStale.clear();
    recruitCursor.clear();
    queue.clear();
    dissolvedQueue = [];
    open = 0;
    maxIdSeen = 0;
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row || !Number.isSafeInteger(row.allianceId) || row.allianceId <= 0 || alliances.has(row.allianceId)) {
        continue;
      }
      const rec = newRec(row);
      alliances.set(rec.allianceId, rec);
      nameKeys.add(nameKeyOf(rec.name));
      if (rec.allianceId > maxIdSeen) maxIdSeen = rec.allianceId;
      if (rec.state === ALLIANCE_STATE.ACTIVE) open += 1;
      else dissolvedQueue.push(rec);
    }
    persistedTop = maxIdSeen;
    dissolvedQueue.sort((a, b) => a.endedAt - b.endedAt || a.allianceId - b.allianceId);
    rebuildActive();
    const claims = [];
    corps.scanOpen(0, openCorpsBound(), (v) => {
      if (v.allianceId > 0) claims.push(v.corpId, v.allianceId);
    });
    let orphans = 0;
    for (let k = 0; k < claims.length; k += 2) {
      const rec = alliances.get(claims[k + 1]);
      if (rec && rec.state === ALLIANCE_STATE.ACTIVE) {
        rec.members.add(claims[k]);
      } else {
        corps.setAlliance(claims[k], 0);
        orphans += 1;
      }
    }
    if (orphans > 0) bump("alliances.loadOrphan", orphans);
    loadRelations(relationRows, now);
    for (const id of activeIds) {
      const rec = alliances.get(id);
      const before = [rec.executorCorpId, rec.profile, rec.pilots, rec.corps];
      refresh(rec);
      const after = [rec.executorCorpId, rec.profile, rec.pilots, rec.corps];
      if (before.some((v, k) => v !== after[k])) touch(rec);
      if (rec.members.size === 0) rec.nextAt = now;
      schedule(rec);
    }
    nextFoundingAt = now;
    foundCursor = 0;
    lastNow = now;
    loaded = true;
    return { ok: true, orphans };
  }

  function externalFree(g) {
    if (orgNameTaken === null) return true;
    let r = null;
    try {
      r = orgNameTaken({ kind: "alliance", name: g.name, ticker: g.ticker });
    } catch (_err) {
      r = null;
    }
    if (!r || r.ok !== true) {
      bump("alliances.nameExternalUnchecked");
      return true;
    }
    if (r.taken !== true) return true;
    bump("alliances.nameExternalTaken");
    return false;
  }

  function pickName(allianceId) {
    for (let attempt = 0; attempt < A.maxNameAttempts; attempt += 1) {
      let g = null;
      try {
        g = allianceNameOf({ worldSeed, allianceId, attempt });
      } catch (_err) {
        g = null;
      }
      if (validName(g) && !nameKeys.has(nameKeyOf(g.name)) && externalFree(g)
        && (orgNames === null || orgNames.reserve(g.name, allianceId) === true)) return g;
    }
    return null;
  }

  function found(founder, partner, now) {
    const allianceId = maxIdSeen + 1;
    maxIdSeen = allianceId;
    const g = pickName(allianceId);
    if (!g) {
      bump("alliances.nameRefused");
      return false;
    }
    if (corps.setAlliance(founder.corpId, allianceId).ok !== true) {
      if (orgNames !== null) orgNames.release(allianceId);
      return false;
    }
    if (corps.setAlliance(partner.corpId, allianceId).ok !== true) {
      corps.setAlliance(founder.corpId, 0);
      if (orgNames !== null) orgNames.release(allianceId);
      return false;
    }
    const rng = createRng(deriveSeed(worldSeed, "palliance-found", allianceId));
    const rec = newRec({ allianceId, name: g.name, ticker: g.ticker, state: ALLIANCE_STATE.ACTIVE,
      executorCorpId: founder.corpId, profile: founder.profile, corps: 2, pilots: 0, seq: 0, foundedAt: now,
      nextAt: now + 1 + Math.floor(rng.nextFloat() * A.reviewMs), lowSince: 0, endedAt: 0, relChangedAt: 0, isk: 0,
      iskReceived: 0, iskSpent: 0, version: 0 });
    rec.members.add(founder.corpId);
    rec.members.add(partner.corpId);
    alliances.set(allianceId, rec);
    nameKeys.add(nameKeyOf(rec.name));
    open += 1;
    rebuildActive();
    refresh(rec);
    if (rec.members.size < A.minCorps) rec.lowSince = now;
    touch(rec);
    schedule(rec);
    bump("alliances.founded");
    if (onEvent !== null) {
      emit({ key: `paf:${allianceId}:${now}`, kind: NEWS_EVENT.ALLIANCE_FOUNDED, at: now, a: rec.name,
        n: rec.members.size });
    }
    return true;
  }

  function tryFound(now) {
    const cands = [];
    const r = corps.scanOpen(foundCursor, A.foundScanPerPass, (v) => {
      if (v.allianceId === 0 && v.members > 0) {
        cands.push({ corpId: v.corpId, allianceId: 0, members: v.members, profile: v.profile, regionId: v.regionId,
          homeId: v.homeId });
      }
    });
    foundCursor = r && Number.isSafeInteger(r.next) ? r.next : 0;
    for (const f of cands) {
      if (!rules.founderOk(f, A)) continue;
      const reach = reachOf([f.regionId]);
      const partner = cands.find((p) => p !== f
        && rules.joinOk(p, standings.distance(p.profile, f.profile), reach.has(p.regionId), A));
      if (partner) return found(f, partner, now);
    }
    return false;
  }

  function dissolve(rec, now) {
    for (const corpId of [...rec.members].sort(byNumber)) corps.setAlliance(corpId, 0);
    rec.members.clear();
    const mine = relsOf.get(rec.allianceId);
    if (mine) {
      for (const other of [...mine.keys()].sort(byNumber)) setRelation(rec.allianceId, other, RELATION.NEUTRAL, now, false);
    }
    queue.remove(keyOf(rec.allianceId));
    recruitCursor.delete(rec.allianceId);
    warSets.delete(rec.allianceId);
    warStale.delete(rec.allianceId);
    if (rec.isk > 0) bump("alliances.econ.dissolvedLost", rec.isk);
    rec.state = ALLIANCE_STATE.DISSOLVED;
    rec.endedAt = now;
    rec.corps = 0;
    rec.pilots = 0;
    rec.homes.clear();
    rec.regions.clear();
    rec.reach = new Set();
    open -= 1;
    dissolvedQueue.push(rec);
    rebuildActive();
    bump("alliances.dissolved");
    if (onEvent !== null) {
      emit({ key: `pad:${rec.allianceId}:${now}`, kind: NEWS_EVENT.ALLIANCE_DISSOLVED, at: now, a: rec.name });
    }
  }

  function recruit(rec) {
    const room = Math.min(A.recruitsPerReview, A.corpsPerAllianceMax - rec.members.size);
    if (room <= 0) return 0;
    const picked = [];
    const r = corps.scanOpen(recruitCursor.get(rec.allianceId) || 0, A.scanPerReview, (v) => {
      if (picked.length >= room) return;
      if (rules.joinOk(v, standings.distance(v.profile, rec.profile), rec.reach.has(v.regionId), A)) {
        picked.push(v.corpId);
      }
    });
    recruitCursor.set(rec.allianceId, r && Number.isSafeInteger(r.next) ? r.next : 0);
    let joined = 0;
    for (const corpId of picked) {
      if (corps.setAlliance(corpId, rec.allianceId).ok !== true) continue;
      rec.members.add(corpId);
      joined += 1;
    }
    if (joined > 0) bump("alliances.joined", joined);
    return joined;
  }

  function isNear(x, y) {
    for (const region of y.regions) if (x.reach.has(region)) return true;
    return false;
  }

  function commonEnemy(x, y) {
    const mx = relsOf.get(x);
    const my = relsOf.get(y);
    if (!mx || !my) return false;
    for (const [z, rel] of mx) {
      if (rel.state !== RELATION.WAR) continue;
      const other = my.get(z);
      if (other && other.state === RELATION.WAR) return true;
    }
    return false;
  }

  function relationsReview(rec, rng, now) {
    const id = rec.allianceId;
    const mine = relsOf.get(id);
    if (mine) {
      for (const other of [...mine.keys()].sort(byNumber)) {
        const rel = mine.get(other);
        if (rel.state === RELATION.WAR && now - rel.since >= A.warMaxMs
          && setRelation(id, other, RELATION.NEUTRAL, now, true)) bump("alliances.relation.peace");
      }
    }
    if (!(A.relationChangesPerReview > 0) || now - rec.relChangedAt < A.relationDwellMs) return;
    let changes = 0;
    for (const other of activeIds) {
      if (changes >= A.relationChangesPerReview) break;
      if (other === id) continue;
      const y = alliances.get(other);
      const u = rng.nextFloat();
      if (now - y.relChangedAt < A.relationDwellMs) continue;
      const rel = relations.get(pairKey(Math.min(id, other), Math.max(id, other)));
      const r = rules.relationStep({ state: rel ? rel.state : RELATION.NEUTRAL, since: rel ? rel.since : 0, now,
        distance: standings.distance(rec.profile, y.profile), near: isNear(rec, y), commonEnemy: commonEnemy(id, other),
        xRelations: rec.naps + rec.wars, yRelations: y.naps + y.wars, xWars: rec.wars, yWars: y.wars,
        xPilots: rec.pilots, yPilots: y.pilots }, u, A);
      if (r.event === "capRefused") {
        bump("alliances.relation.capRefused");
        continue;
      }
      if (r.event === null || !setRelation(id, other, r.next, now, true)) continue;
      bump(`alliances.relation.${r.event}`);
      changes += 1;
    }
  }

  const flowOpen = (rec) => flow !== null && rec.state === ALLIANCE_STATE.ACTIVE && rec.factionId > 0
    && rec.factionOpen === true && flowActive();

  function addEscrow(rec, isk, hulls, minerals) {
    if (!hasEscrow(rec)) rec.escrowSeq += 1;
    rec.escrowIsk += isk;
    for (let k = 0; k < ESCROW_HULL_CLASSES; k += 1) rec.escrowHulls[k] += hulls[k] || 0;
    rec.escrowMinerals += minerals || 0;
  }

  function sweep(rec) {
    if (!flowOpen(rec) || rec.escrowIsk > 0) return;
    const amount = Math.floor((rec.isk * flow.sweepPermille) / PERMILLE);
    if (!(amount > 0)) return;
    rec.isk -= amount;
    addEscrow(rec, amount, EMPTY_LIST);
  }

  function levyTerms(allianceId) {
    const rec = alliances.get(allianceId);
    if (!rec || !flowOpen(rec) || !(flow.hullLevyPermille > 0)) return null;
    return { permille: flow.hullLevyPermille, keep: flow.levyKeepPerClass };
  }

  function levy(allianceId, corpId, take) {
    const rec = alliances.get(allianceId);
    if (!rec || !flowOpen(rec) || !Array.isArray(take) || take.length !== ESCROW_HULL_CLASSES
      || !take.every(isCount) || hullsOf(take) <= 0) return false;
    addEscrow(rec, 0, take);
    rec.owed.add(corpId);
    touch(rec);
    return true;
  }

  function mineralLevyTerms(allianceId) {
    const rec = alliances.get(allianceId);
    if (!rec || !flowOpen(rec) || !(flow.mineralLevyPermille > 0)) return null;
    return { permille: flow.mineralLevyPermille };
  }

  function levyMinerals(allianceId, corpId, qty) {
    const rec = alliances.get(allianceId);
    if (!rec || !flowOpen(rec) || !Number.isSafeInteger(qty) || qty <= 0) return false;
    addEscrow(rec, 0, EMPTY_LIST, qty);
    rec.owed.add(corpId);
    touch(rec);
    return true;
  }

  function review(allianceId, now) {
    const rec = alliances.get(allianceId);
    if (!rec || rec.state !== ALLIANCE_STATE.ACTIVE) return;
    rec.seq += 1;
    const rng = createRng(deriveSeed(worldSeed, "palliance", allianceId, rec.seq));
    let list = refresh(rec);
    const up = rules.upkeepOf(rec.isk, list.length, A);
    if (up.paid > 0) {
      rec.isk -= up.paid;
      rec.iskSpent += up.paid;
      bump("alliances.econ.upkeep", up.paid);
    }
    if (up.unpaid > 0) bump("alliances.econ.upkeepUnpaid", up.unpaid);
    let left = 0;
    for (const c of list) {
      const reason = rules.leaveOf(standings.distance(c.profile, rec.profile), rng.nextFloat(), A);
      if (reason === null || corps.setAlliance(c.corpId, 0).ok !== true) continue;
      rec.members.delete(c.corpId);
      left += 1;
    }
    if (left > 0) {
      bump("alliances.left", left);
      list = refresh(rec);
    }
    if (rec.members.size < A.corpsPerAllianceMax && recruit(rec) > 0) list = refresh(rec);
    const d = rules.shouldDissolve(rec, list.length, now, A);
    if (d.dissolve) {
      dissolve(rec, now);
      touch(rec);
      return;
    }
    rec.lowSince = d.lowSince;
    relationsReview(rec, rng, now);
    sweep(rec);
    rec.nextAt = now + A.reviewMs;
    schedule(rec);
    touch(rec);
  }

  function foundingDue(now) {
    return open < A.maxAlliances && now >= nextFoundingAt;
  }

  function pending(now) {
    if (!loaded) return false;
    const head = queue.peek();
    return foundingDue(now) || Boolean(head && head.dueAtMs <= now);
  }

  function totals() {
    let members = 0;
    let pilots = 0;
    let isk = 0;
    for (const id of activeIds) {
      const rec = alliances.get(id);
      members += rec.members.size;
      pilots += rec.pilots;
      isk += rec.isk;
    }
    let naps = 0;
    let wars = 0;
    for (const rel of relations.values()) {
      if (rel.state === RELATION.WAR) wars += 1;
      else naps += 1;
    }
    return { corps: members, pilots, isk, naps, wars };
  }

  function step(now) {
    if (!loaded) return { ok: true, work: 0, founded: 0, reviewed: 0 };
    lastNow = now;
    const t0 = nowMs();
    let work = 0;
    let founded = 0;
    let reviewed = 0;
    if (foundingDue(now)) {
      work += 1;
      if (tryFound(now)) founded += 1;
      nextFoundingAt = now + A.foundingIntervalMs;
    }
    while (reviewed < A.maxAlliancesPerPass) {
      const head = queue.peek();
      if (!head || head.dueAtMs > now) break;
      queue.remove(head.key);
      review(head.payload, now);
      reviewed += 1;
      work += 1;
    }
    const ms = Math.max(0, nowMs() - t0);
    lastStep = Object.freeze({ founded, reviewed, ms });
    metric("observe", "population.alliancesStepMs", ms);
    const t = totals();
    metric("gauge", "population.alliances.open", open);
    metric("gauge", "population.alliances.corps", t.corps);
    metric("gauge", "population.alliances.pilots", t.pilots);
    metric("gauge", "population.alliances.naps", t.naps);
    metric("gauge", "population.alliances.wars", t.wars);
    metric("gauge", "population.alliances.isk", t.isk);
    if (goalsOn) {
      for (const [name, n] of Object.entries(goalCounts())) metric("gauge", `population.alliances.goal.${name}`, n);
    }
    return { ok: true, work, founded, reviewed };
  }

  function credit(allianceId, corpId, amount) {
    const rec = alliances.get(allianceId);
    if (!rec || rec.state !== ALLIANCE_STATE.ACTIVE || !Number.isSafeInteger(amount) || amount <= 0) return false;
    rec.isk += amount;
    rec.iskReceived += amount;
    rec.owed.add(corpId);
    touch(rec);
    return true;
  }

  function corpGone(corpId, allianceId) {
    const rec = alliances.get(allianceId);
    if (!rec || rec.state !== ALLIANCE_STATE.ACTIVE || !rec.members.delete(corpId)) return;
    staleWar(rec);
    rec.homes.delete(corpId);
    rec.corps = rec.members.size;
    touch(rec);
    if (rec.members.size === 0 && rec.nextAt > lastNow) {
      rec.nextAt = lastNow;
      schedule(rec);
    }
  }

  function atWar(allianceId) {
    const rec = allianceId > 0 ? alliances.get(allianceId) : undefined;
    return rec !== undefined && rec.state === ALLIANCE_STATE.ACTIVE && rec.wars > 0;
  }

  function goalCounts() {
    const out = Object.fromEntries(GOAL_NAMES.map((name) => [name, 0]));
    for (const id of activeIds) {
      const g = alliances.get(id).goal;
      if (g >= 1 && g <= GOAL_NAMES.length) out[GOAL_NAMES[g - 1]] += 1;
    }
    return out;
  }

  function warSystemsOf(allianceId) {
    const rec = allianceId > 0 ? alliances.get(allianceId) : undefined;
    if (!rec || rec.state !== ALLIANCE_STATE.ACTIVE || rec.wars <= 0) return null;
    if (warStale.has(allianceId) || !warSets.has(allianceId)) {
      const set = new Set();
      const mine = relsOf.get(allianceId);
      if (mine) {
        for (const [other, rel] of mine) {
          if (rel.state !== RELATION.WAR) continue;
          const enemy = alliances.get(other);
          if (enemy) for (const homeId of enemy.homes.values()) set.add(homeId);
        }
      }
      warSets.set(allianceId, set);
      warStale.delete(allianceId);
    }
    return warSets.get(allianceId);
  }

  function owedPending(rec, isCorpPending) {
    if (rec.owed.size === 0 || typeof isCorpPending !== "function") return false;
    for (const corpId of rec.owed) if (isCorpPending(corpId)) return true;
    return false;
  }

  function takeDirty(limit, isCorpPending, factionLimit) {
    const out = [];
    let deferred = 0;
    let factionLeft = Number.isSafeInteger(factionLimit) && factionLimit >= 0 ? factionLimit : Infinity;
    for (const id of dirty) {
      if (out.length >= limit) break;
      const rec = alliances.get(id);
      if (!rec) {
        dirty.delete(id);
        continue;
      }
      if (owedPending(rec, isCorpPending)) {
        deferred += 1;
        continue;
      }
      if (hasEscrow(rec) || refundDue(rec)) {
        if (factionLeft <= 0) continue;
        factionLeft -= 1;
      }
      dirty.delete(id);
      out.push(rowOf(rec));
    }
    if (deferred > 0) bump("alliances.flushDeferred", deferred);
    const ops = [];
    for (const [key, op] of relDirty) {
      if (ops.length >= limit) break;
      relDirty.delete(key);
      ops.push(op);
    }
    return { alliances: out, relations: ops };
  }

  function written(batch) {
    if (!batch || !Array.isArray(batch.alliances)) return;
    for (const row of batch.alliances) {
      if (row.allianceId > persistedTop) persistedTop = row.allianceId;
      const rec = alliances.get(row.allianceId);
      if (rec && !dirty.has(rec.allianceId)) rec.owed.clear();
    }
  }

  function markDirty(batch) {
    if (!batch) return;
    for (const row of Array.isArray(batch.alliances) ? batch.alliances : EMPTY_LIST) {
      if (alliances.has(row.allianceId)) dirty.add(row.allianceId);
    }
    for (const op of Array.isArray(batch.relations) ? batch.relations : EMPTY_LIST) {
      const key = pairKey(op.a, op.b);
      if (!relDirty.has(key)) relDirty.set(key, op);
    }
  }

  function expiredIds(beforeAt, limit) {
    const out = [];
    for (const rec of dissolvedQueue) {
      if (out.length >= limit || rec.endedAt >= beforeAt) break;
      if (rec.allianceId === persistedTop) continue;
      if (!dirty.has(rec.allianceId)) out.push(rec.allianceId);
    }
    return out;
  }

  function forget(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return;
    const gone = new Set(ids);
    for (const id of gone) {
      const rec = alliances.get(id);
      if (!rec || rec.state !== ALLIANCE_STATE.DISSOLVED) continue;
      alliances.delete(id);
      nameKeys.delete(nameKeyOf(rec.name));
      if (orgNames !== null) orgNames.release(id);
    }
    dissolvedQueue = dissolvedQueue.filter((rec) => !gone.has(rec.allianceId));
  }

  function affiliationRowOf(allianceId) {
    const rec = alliances.get(allianceId);
    if (!rec) return null;
    return Object.freeze({ allianceId: rec.allianceId, name: rec.name, ticker: rec.ticker,
      state: rec.state === ALLIANCE_STATE.ACTIVE ? "ACTIVE" : "DISSOLVED" });
  }

  function affiliationRows() {
    return [...alliances.keys()].sort(byNumber).map(affiliationRowOf);
  }

  function setFaction(allianceId, factionId, gen, open) {
    const rec = alliances.get(allianceId);
    if (!rec) return { ok: false, reason: "ALLIANCE_NOT_FOUND" };
    if (!Number.isSafeInteger(factionId) || factionId < 0 || !Number.isSafeInteger(gen) || gen < 0) {
      return { ok: false, reason: "INVALID_INPUT" };
    }
    const nextOpen = open === true && factionId > 0;
    const bound = rec.factionId !== factionId || rec.factionGen !== gen;
    const opened = rec.factionOpen !== nextOpen;
    rec.factionOpen = nextOpen;
    if (bound) {
      rec.factionId = factionId;
      rec.factionGen = gen;
      rec.refundGen = 0;
      touch(rec);
    }
    return { ok: true, changed: bound, opened };
  }

  function offerRefund(allianceId, gen, isk) {
    const rec = alliances.get(allianceId);
    if (!rec) return { ok: false, reason: "ALLIANCE_NOT_FOUND" };
    if (!Number.isSafeInteger(gen) || gen < 1 || !isCount(isk)) return { ok: false, reason: "INVALID_INPUT" };
    if (rec.state !== ALLIANCE_STATE.ACTIVE) return { ok: false, reason: "ALLIANCE_NOT_ACTIVE" };
    let credited = false;
    if (rec.refundGen < gen) {
      rec.isk += isk;
      rec.iskReceived += isk;
      rec.refundGen = gen;
      credited = true;
    }
    if (!dirty.has(rec.allianceId)) touch(rec);
    return { ok: true, credited };
  }

  function escrowSettled(list) {
    let settled = 0;
    for (const e of Array.isArray(list) ? list : EMPTY_LIST) {
      const rec = e ? alliances.get(e.allianceId) : undefined;
      if (!rec || !isCount(e.isk) || !Array.isArray(e.hulls)) continue;
      const isk = Math.min(rec.escrowIsk, e.isk);
      rec.escrowIsk -= isk;
      for (let k = 0; k < ESCROW_HULL_CLASSES; k += 1) {
        rec.escrowHulls[k] = Math.max(0, rec.escrowHulls[k] - (isCount(e.hulls[k]) ? e.hulls[k] : 0));
      }
      const minerals = Math.min(rec.escrowMinerals, isCount(e.minerals) ? e.minerals : 0);
      rec.escrowMinerals -= minerals;
      if (e.outcome === RETURNED) {
        rec.isk += isk;
        if (minerals > 0) bump("alliances.econ.mineralsReturnedLost", minerals);
      } else {
        rec.iskSpent += isk;
      }
      if (hasEscrow(rec)) {
        rec.escrowSeq += 1;
        dirty.add(rec.allianceId);
      }
      settled += 1;
    }
    return settled;
  }

  function factionRows() {
    return [...alliances.keys()].sort(byNumber).map((id) => {
      const rec = alliances.get(id);
      return Object.freeze({ allianceId: id, active: rec.state === ALLIANCE_STATE.ACTIVE, pilots: rec.pilots,
        corps: rec.members.size, isk: rec.isk, foundedAt: rec.foundedAt, factionId: rec.factionId,
        factionGen: rec.factionGen, factionOpen: rec.factionOpen, refundGen: rec.refundGen,
        executorCorpId: rec.executorCorpId,
        members: Object.freeze([...rec.members].sort(byNumber)) });
    });
  }

  function markDirtyIds(ids) {
    for (const id of Array.isArray(ids) ? ids : EMPTY_LIST) if (alliances.has(id)) dirty.add(id);
  }

  function view(allianceId) {
    const rec = alliances.get(allianceId);
    if (!rec) return null;
    return Object.freeze({ ...rowOf(rec), members: Object.freeze([...rec.members].sort(byNumber)), naps: rec.naps,
      wars: rec.wars, ...(goalsOn ? { goal: rec.goal } : {}) });
  }

  function relationOf(x, y) {
    const rel = relations.get(pairKey(Math.min(x, y), Math.max(x, y)));
    return rel ? rel.state : RELATION.NEUTRAL;
  }

  function panelRows(topN) {
    const n = Number.isSafeInteger(topN) && topN > 0 ? topN : 0;
    const top = activeIds.map((id) => alliances.get(id))
      .sort((p, q) => q.pilots - p.pilots || p.allianceId - q.allianceId).slice(0, n);
    const inTop = new Set(top.map((rec) => rec.allianceId));
    const rels = [];
    for (const rec of top) {
      const mine = relsOf.get(rec.allianceId);
      if (!mine) continue;
      for (const [other, rel] of mine) {
        if (rel.state !== RELATION.NAP && rel.state !== RELATION.WAR) continue;
        if (inTop.has(other) && other < rec.allianceId) continue;
        rels.push(Object.freeze({ a: rel.a, b: rel.b, state: rel.state === RELATION.WAR ? "WAR" : "NAP",
          since: rel.since }));
      }
    }
    rels.sort((p, q) => p.a - q.a || p.b - q.b);
    return Object.freeze({
      alliances: Object.freeze(top.map((rec) => Object.freeze({ allianceId: rec.allianceId, name: rec.name,
        ticker: rec.ticker, corps: rec.members.size, pilots: rec.pilots, isk: rec.isk, iskReceived: rec.iskReceived,
        iskSpent: rec.iskSpent, executorCorpId: rec.executorCorpId,
        goal: goalsOn && rec.goal > 0 ? GOAL_NAMES[rec.goal - 1] : null, naps: rec.naps, wars: rec.wars }))),
      relations: Object.freeze(rels) });
  }

  function getStatus() {
    const t = totals();
    const top = activeIds.map((id) => alliances.get(id))
      .sort((p, q) => q.pilots - p.pilots || p.allianceId - q.allianceId).slice(0, TOP_N)
      .map((rec) => Object.freeze({ allianceId: rec.allianceId, name: rec.name, ticker: rec.ticker,
        corps: rec.members.size, pilots: rec.pilots, isk: rec.isk, naps: rec.naps, wars: rec.wars,
        ...(goalsOn ? { goal: rec.goal > 0 ? GOAL_NAMES[rec.goal - 1] : null } : {}) }));
    return Object.freeze({ enabled: true, loaded, open, dissolvedKept: dissolvedQueue.length, dirty: dirty.size,
      relDirty: relDirty.size, maxIdSeen, queue: queue.size, corps: t.corps, pilots: t.pilots, isk: t.isk,
      naps: t.naps, wars: t.wars, lastStep, reachReason, top: Object.freeze(top),
      ...(goalsOn ? { goals: Object.freeze(goalCounts()) } : {}) });
  }

  function approxBytes() {
    const K = MEMORY_ESTIMATE;
    let members = 0;
    let warEntries = 0;
    for (const rec of alliances.values()) members += rec.members.size + rec.owed.size + rec.homes.size;
    for (const set of warSets.values()) warEntries += set.size;
    return alliances.size * (K.MAP_ENTRY_BYTES + ALLIANCE_REC_BYTES) + members * K.SET_ENTRY_BYTES
      + (relations.size + relDirty.size) * RELATION_ENTRY_BYTES + warEntries * K.SET_ENTRY_BYTES
      + nameKeys.size * K.NAME_ENTRY_BYTES + queue.size * K.QUEUE_ENTRY_BYTES
      + (recruitCursor.size + warSets.size + ringCache.size) * K.MAP_ENTRY_BYTES;
  }

  return Object.freeze({ load, pending, step, credit, corpGone, atWar, warSystemsOf, takeDirty, written, markDirty,
    expiredIds, forget, view, relationOf, getStatus, panelRows, approxBytes, affiliationRowOf, affiliationRows, markDirtyIds,
    setFaction, factionRows, levyTerms, levy, mineralLevyTerms, levyMinerals, escrowSettled, offerRefund,
    dirtyCount: () => dirty.size + relDirty.size,
    activeIds: () => activeIds, persistedTop: () => persistedTop, isDirty: (id) => dirty.has(id),
    size: () => alliances.size });
}

module.exports = { createAlliancesService };
