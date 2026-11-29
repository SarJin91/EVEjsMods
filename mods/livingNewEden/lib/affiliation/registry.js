"use strict";

const { ORG_KINDS, ORIGINS, PILOT_ORIGINS, STATES, COUNTER_NAMES, MEMORY_ESTIMATE, KEY_RE, KEY_MIN, KEY_MAX, NAME_MAX,
  TICKER_MAX, DEFAULT_MEMBERS_LIMIT, MAX_MEMBERS_LIMIT, MAX_DETAIL_LENGTH, nameKeyOf } = require("./schema");
const { factionFor } = require("./rules");
const repo = require("./repository");

const TX_NAME = "affiliation.write";
const SYNC_TX_NAME = "affiliation.sync";
const ORG_SYNC_FIELDS = Object.freeze(["name", "nameKey", "ticker", "allianceOrgId", "factionId", "relation",
  "homeRegionId", "homeSystemId", "evejsId", "state"]);
const PILOT_SYNC_FIELDS = Object.freeze(["name", "nameKey", "orgId", "factionId", "relation", "homeRegionId",
  "evejsCharacterId", "state"]);
const STOPPED = Object.freeze({ ok: false, reason: "STOPPED" });

class VersionConflict extends Error {}

const mustChange = (changedRow, what) => {
  if (changedRow !== true) throw new VersionConflict(`version changed: ${what}`);
};
const BAD_REF = Object.freeze({ ok: false, reason: "BAD_REF" });
const NOT_FOUND_CHAIN = Object.freeze({ ok: true, found: false });

const isId = (x) => Number.isSafeInteger(x) && x > 0;
const isNonNeg = (x) => Number.isSafeInteger(x) && x >= 0;
const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL_LENGTH);
const optId = (x) => x === undefined || x === 0 || isId(x);
const optNonNeg = (x) => x === undefined || isNonNeg(x);
const optBool = (x) => x === undefined || typeof x === "boolean";
const optTicker = (t) => t === undefined || t === null
  || (typeof t === "string" && t.length >= 1 && t.length <= TICKER_MAX);

function keyOk(key) {
  return typeof key === "string" && key.length >= KEY_MIN && key.length <= KEY_MAX && KEY_RE.test(key);
}

function nameOk(name) {
  return typeof name === "string" && name.length >= 1 && name.length <= NAME_MAX && nameKeyOf(name) !== null;
}

function createRegistry(deps) {
  const store = deps.store;
  const settings = deps.settings;
  const clock = deps.clock;
  const ctx = Object.freeze({ regionFaction: deps.regionFaction instanceof Map ? deps.regionFaction : new Map(),
    capsuleerFactionId: isId(deps.capsuleerFactionId) ? deps.capsuleerFactionId : 0 });

  const orgs = new Map();
  const orgByKey = new Map();
  const orgByEve = new Map();
  const orgNames = new Set();
  const pilots = new Map();
  const pilotByKey = new Map();
  const pilotByChar = new Map();
  const pilotNames = new Set();
  const members = new Map();
  const byFaction = new Map();
  const pilotShare = new Map();
  const counters = Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]));
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => Date.now();
  let loadTruncated = false;
  let loadMs = 0;
  let stopped = false;
  let keyChars = 0;
  let rev = 0;
  let charRev = 0;
  let stage = null;
  let stageLastRows = 0;
  let stageMaxRows = 0;
  const savepoints = new WeakMap();
  const reserved = new Map();
  const reservedBy = new Map();

  const bump = (name) => {
    counters[name] += 1;
  };
  const refuse = (reason, counter, detail) => {
    if (counter) bump(counter);
    return detail === undefined ? { ok: false, reason } : { ok: false, reason, detail: String(detail) };
  };
  const badSpec = (detail) => refuse("BAD_SPEC", "badSpec", detail);
  const eveKeyOf = (kind, id) => `${kind}:${id}`;

  const bucketOf = (factionId) => {
    const key = String(factionId);
    let b = byFaction.get(key);
    if (!b) {
      b = { pilots: 0, orgs: 0, members: 0, aligned: 0 };
      byFaction.set(key, b);
    }
    return b;
  };

  const addMember = (parentId, childId) => {
    if (!isId(parentId)) return;
    let set = members.get(parentId);
    if (!set) {
      set = new Set();
      members.set(parentId, set);
    }
    set.add(childId);
  };
  const dropMember = (parentId, childId) => {
    const set = isId(parentId) ? members.get(parentId) : undefined;
    if (!set) return;
    set.delete(childId);
    if (set.size === 0) members.delete(parentId);
  };

  function chainLinks(pilot, corp) {
    const alliance = corp && isId(corp.allianceOrgId) ? orgs.get(corp.allianceOrgId) || null : null;
    let factionId = 0;
    let relation = "NONE";
    for (const link of [corp, alliance, pilot]) {
      if (link && link.factionId > 0) {
        factionId = link.factionId;
        relation = link.relation;
        break;
      }
    }
    return { corp, alliance, factionId, relation };
  }

  const corpOfPilot = (pilot) => {
    const corp = pilot && isId(pilot.orgId) ? orgs.get(pilot.orgId) : undefined;
    return corp && corp.kind === "corporation" ? corp : null;
  };

  function sharePilot(pilotId) {
    const old = pilotShare.get(pilotId);
    if (old) {
      const b = bucketOf(old.factionId);
      b.pilots -= 1;
      if (old.relation === "MEMBER") b.members -= 1;
      if (old.relation === "ALIGNED") b.aligned -= 1;
      pilotShare.delete(pilotId);
    }
    const pilot = pilots.get(pilotId);
    if (!pilot || pilot.state !== "ACTIVE") return;
    const link = chainLinks(pilot, corpOfPilot(pilot));
    const b = bucketOf(link.factionId);
    b.pilots += 1;
    if (link.relation === "MEMBER") b.members += 1;
    if (link.relation === "ALIGNED") b.aligned += 1;
    pilotShare.set(pilotId, { factionId: link.factionId, relation: link.relation });
  }

  function indexOrg(view) {
    orgs.set(view.orgId, view);
    rev += 1;
    charRev += 1;
    orgByKey.set(view.orgKey, view.orgId);
    if (view.evejsId > 0) orgByEve.set(eveKeyOf(view.kind, view.evejsId), view.orgId);
    if (view.nameKey !== null) orgNames.add(view.nameKey);
    if (view.kind === "corporation") addMember(view.allianceOrgId, view.orgId);
    if (view.state === "ACTIVE") bucketOf(view.factionId).orgs += 1;
    keyChars += view.orgKey.length;
  }

  function indexPilot(view) {
    pilots.set(view.pilotId, view);
    rev += 1;
    if (view.origin === "character") charRev += 1;
    pilotByKey.set(view.identityKey, view.pilotId);
    keyChars += view.identityKey.length;
    if (view.evejsCharacterId > 0) pilotByChar.set(view.evejsCharacterId, view.pilotId);
    if (view.nameKey !== null) pilotNames.add(view.nameKey);
    addMember(view.orgId, view.pilotId);
  }

  function load() {
    const startedAt = nowMs();
    const loaded = store.transaction("affiliation.load",
      (tx) => repo.loadAll(tx, settings.maxOrgs + 1, settings.maxPilots + 1));
    if (!loaded.ok) return { ok: false, reason: "AFFILIATION_LOAD_FAILED", detail: loaded.reason };
    const { orgs: orgRows, pilots: pilotRows } = loaded.value;
    const orgCut = orgRows.length > settings.maxOrgs;
    const pilotCut = pilotRows.length > settings.maxPilots;
    for (const o of orgCut ? orgRows.slice(0, settings.maxOrgs) : orgRows) indexOrg(o);
    for (const p of pilotCut ? pilotRows.slice(0, settings.maxPilots) : pilotRows) indexPilot(p);
    for (const pilotId of pilots.keys()) sharePilot(pilotId);
    if (orgCut || pilotCut) {
      loadTruncated = true;
      bump("loadTruncated");
    }
    loadMs = Math.max(0, nowMs() - startedAt);
    return { ok: true, truncated: loadTruncated };
  }

  function write(fn) {
    let r;
    try {
      r = store.transaction(TX_NAME, fn);
    } catch (err) {
      r = { ok: false, reason: "TX_FAILED", detail: messageOf(err) };
    }
    if (r && r.ok === true) return r;
    bump("txFailed");
    return { ok: false, reason: "TX_FAILED", detail: String((r && (r.detail || r.reason)) || "no result") };
  }

  function heldByOther(nameKey, holder) {
    if (holder === undefined || reserved.size === 0) return false;
    const h = reserved.get(nameKey);
    return h !== undefined && h !== holder;
  }

  function nameSlot(name, names, allowNameClash, holder) {
    const key = nameKeyOf(name);
    if (!names.has(key) && !heldByOther(key, holder)) return { ok: true, nameKey: key, clash: false };
    if (allowNameClash === true) return { ok: true, nameKey: null, clash: true };
    return { ok: false };
  }

  function createOrg(spec) {
    if (stopped) return STOPPED;
    try {
      const s = spec || {};
      if (!keyOk(s.orgKey)) return badSpec("orgKey");
      if (!ORG_KINDS.includes(s.kind)) return badSpec("kind");
      if (!ORIGINS.includes(s.origin)) return badSpec("origin");
      if (!nameOk(s.name)) return badSpec("name");
      if (s.ticker !== undefined && !(typeof s.ticker === "string" && s.ticker.length >= 1
        && s.ticker.length <= TICKER_MAX)) return badSpec("ticker");
      if (!optId(s.ownerFactionId)) return badSpec("ownerFactionId");
      if (s.origin === "faction" && !isId(s.ownerFactionId)) return badSpec("ownerFactionId");
      if (!optNonNeg(s.homeRegionId) || !optNonNeg(s.homeSystemId)) return badSpec("home");
      if (!optId(s.allianceOrgId)) return badSpec("allianceOrgId");
      if (s.kind === "alliance" && isId(s.allianceOrgId)) return badSpec("an alliance has no alliance");
      if (!optId(s.evejsId)) return badSpec("evejsId");
      if (typeof s.durable !== "boolean") return badSpec("durable");
      if (s.state !== undefined && !STATES.ORG.includes(s.state)) return badSpec("state");
      if (!optBool(s.allowNameClash)) return badSpec("allowNameClash");
      const existing = orgByKey.get(s.orgKey);
      if (existing !== undefined) {
        bump("existing");
        return { ok: true, orgId: existing, created: false };
      }
      if (loadTruncated || orgs.size >= settings.maxOrgs) return refuse("ORG_CAP", "capRefused");
      if (isId(s.allianceOrgId)) {
        const alliance = orgs.get(s.allianceOrgId);
        if (!alliance) return refuse("ORG_NOT_FOUND");
        if (alliance.kind !== "alliance") return badSpec("allianceOrgId is not an alliance");
        if (alliance.state !== "ACTIVE") return badSpec("allianceOrgId is closed");
      }
      if (isId(s.evejsId) && orgByEve.has(eveKeyOf(s.kind, s.evejsId))) return refuse("EVE_ID_TAKEN");
      const slot = nameSlot(s.name, orgNames, s.allowNameClash, s.orgKey);
      if (!slot.ok) return refuse("NAME_TAKEN", "nameTaken");
      const f = factionFor({ origin: s.origin, ownerFactionId: s.ownerFactionId, homeRegionId: s.homeRegionId }, ctx);
      const now = clock.now();
      const row = { orgKey: s.orgKey, kind: s.kind, origin: s.origin, name: s.name, nameKey: slot.nameKey,
        ticker: s.ticker === undefined ? null : s.ticker, allianceOrgId: isId(s.allianceOrgId) ? s.allianceOrgId : 0,
        factionId: f.factionId, relation: f.relation, homeRegionId: s.homeRegionId || 0,
        homeSystemId: s.homeSystemId || 0, evejsId: isId(s.evejsId) ? s.evejsId : 0, durable: s.durable,
        state: s.state || "ACTIVE", createdAt: now, updatedAt: now, version: 1 };
      const r = write((tx) => repo.insertOrg(tx, row));
      if (!r.ok) return r;
      indexOrg(Object.freeze({ orgId: r.value, ...row }));
      releaseOrgName(s.orgKey);
      bump("created.org");
      if (slot.clash) {
        bump("nameClash");
        return { ok: true, orgId: r.value, created: true, nameClash: true };
      }
      return { ok: true, orgId: r.value, created: true };
    } catch (err) {
      return refuse("TX_FAILED", "txFailed", messageOf(err));
    }
  }

  function createPilot(spec) {
    if (stopped) return STOPPED;
    try {
      const s = spec || {};
      if (!keyOk(s.identityKey)) return badSpec("identityKey");
      if (!PILOT_ORIGINS.includes(s.origin)) return badSpec("origin");
      if (!nameOk(s.name)) return badSpec("name");
      if (!optId(s.orgId)) return badSpec("orgId");
      if (!optNonNeg(s.homeRegionId)) return badSpec("homeRegionId");
      if (!optId(s.evejsCharacterId)) return badSpec("evejsCharacterId");
      if (typeof s.durable !== "boolean") return badSpec("durable");
      if (!optBool(s.allowNameClash)) return badSpec("allowNameClash");
      const existing = pilotByKey.get(s.identityKey);
      if (existing !== undefined) {
        bump("existing");
        return { ok: true, pilotId: existing, created: false };
      }
      if (loadTruncated || pilots.size >= settings.maxPilots) return refuse("PILOT_CAP", "capRefused");
      if (isId(s.orgId)) {
        const corp = orgs.get(s.orgId);
        if (!corp) return refuse("ORG_NOT_FOUND");
        if (corp.kind !== "corporation") return badSpec("orgId is not a corporation");
        if (corp.state !== "ACTIVE") return badSpec("orgId is closed");
      }
      if (isId(s.evejsCharacterId) && pilotByChar.has(s.evejsCharacterId)) return refuse("EVE_ID_TAKEN");
      const slot = nameSlot(s.name, pilotNames, s.allowNameClash);
      if (!slot.ok) return refuse("NAME_TAKEN", "nameTaken");
      const f = factionFor({ origin: s.origin, homeRegionId: s.homeRegionId }, ctx);
      const now = clock.now();
      const row = { identityKey: s.identityKey, origin: s.origin, name: s.name, nameKey: slot.nameKey,
        orgId: isId(s.orgId) ? s.orgId : 0, factionId: f.factionId, relation: f.relation,
        homeRegionId: s.homeRegionId || 0, evejsCharacterId: isId(s.evejsCharacterId) ? s.evejsCharacterId : 0,
        durable: s.durable, state: "ACTIVE", createdAt: now, updatedAt: now, version: 1 };
      const r = write((tx) => repo.insertPilot(tx, row));
      if (!r.ok) return r;
      const view = Object.freeze({ pilotId: r.value, ...row });
      indexPilot(view);
      sharePilot(view.pilotId);
      bump("created.pilot");
      if (slot.clash) {
        bump("nameClash");
        return { ok: true, pilotId: r.value, created: true, nameClash: true };
      }
      return { ok: true, pilotId: r.value, created: true };
    } catch (err) {
      return refuse("TX_FAILED", "txFailed", messageOf(err));
    }
  }

  function targetOf(targetOrgId, kind) {
    if (targetOrgId === 0) return { ok: true, id: 0 };
    if (!isId(targetOrgId)) return refuse("ORG_NOT_FOUND");
    const target = orgs.get(targetOrgId);
    if (!target) return refuse("ORG_NOT_FOUND");
    if (target.kind !== kind) return refuse("WRONG_KIND");
    if (target.state !== "ACTIVE") return refuse("ORG_CLOSED");
    return { ok: true, id: targetOrgId };
  }

  function applyAssign(pilot, orgId, now) {
    const view = Object.freeze({ ...pilot, orgId, updatedAt: now, version: pilot.version + 1 });
    dropMember(pilot.orgId, pilot.pilotId);
    addMember(view.orgId, view.pilotId);
    pilots.set(view.pilotId, view);
    rev += 1;
    if (view.origin === "character") charRev += 1;
    sharePilot(view.pilotId);
    return view;
  }

  function assignPilot(pilot, targetOrgId, expectedVersion) {
    const target = targetOf(targetOrgId, "corporation");
    if (!target.ok) return target;
    if (expectedVersion !== undefined && expectedVersion !== pilot.version) {
      return refuse("CAS_CONFLICT", "casConflict");
    }
    if (pilot.orgId === target.id) {
      bump("assignNoop");
      return { ok: true, changed: false, version: pilot.version };
    }
    const now = clock.now();
    const r = write((tx) => repo.updatePilotOrg(tx, pilot.pilotId, target.id, pilot.version, now));
    if (!r.ok) return r;
    if (r.value !== true) return refuse("CAS_CONFLICT", "casConflict");
    const view = applyAssign(pilot, target.id, now);
    bump("assigned");
    return { ok: true, changed: true, version: view.version };
  }

  function assignCorp(corp, targetOrgId, expectedVersion) {
    if (corp.kind !== "corporation") return refuse("WRONG_KIND");
    const target = targetOf(targetOrgId, "alliance");
    if (!target.ok) return target;
    if (expectedVersion !== undefined && expectedVersion !== corp.version) return refuse("CAS_CONFLICT", "casConflict");
    if (corp.allianceOrgId === target.id) {
      bump("assignNoop");
      return { ok: true, changed: false, version: corp.version };
    }
    const now = clock.now();
    const r = write((tx) => repo.updateOrgAlliance(tx, corp.orgId, target.id, corp.version, now));
    if (!r.ok) return r;
    if (r.value !== true) return refuse("CAS_CONFLICT", "casConflict");
    const view = Object.freeze({ ...corp, allianceOrgId: target.id, updatedAt: now, version: corp.version + 1 });
    dropMember(corp.allianceOrgId, corp.orgId);
    addMember(view.allianceOrgId, view.orgId);
    orgs.set(view.orgId, view);
    rev += 1;
    charRev += 1;
    for (const pilotId of members.get(view.orgId) || []) sharePilot(pilotId);
    bump("assigned");
    return { ok: true, changed: true, version: view.version };
  }

  function assign(ref, targetOrgId, opts) {
    if (stopped) return STOPPED;
    try {
      const expectedVersion = opts && opts.expectedVersion !== undefined ? opts.expectedVersion : undefined;
      if (ref && ref.pilotId !== undefined) {
        const pilot = isId(ref.pilotId) ? pilots.get(ref.pilotId) : undefined;
        return pilot ? assignPilot(pilot, targetOrgId, expectedVersion) : refuse("NOT_FOUND");
      }
      if (ref && ref.orgId !== undefined) {
        const corp = isId(ref.orgId) ? orgs.get(ref.orgId) : undefined;
        return corp ? assignCorp(corp, targetOrgId, expectedVersion) : refuse("NOT_FOUND");
      }
      return refuse("NOT_FOUND");
    } catch (err) {
      return refuse("TX_FAILED", "txFailed", messageOf(err));
    }
  }

  function bindPilot(pilot, evejsId) {
    if (pilot.evejsCharacterId === evejsId) return { ok: true, changed: false };
    if (pilot.evejsCharacterId > 0) return refuse("EVE_ID_FIXED");
    if (pilotByChar.has(evejsId)) return refuse("EVE_ID_TAKEN");
    const now = clock.now();
    const r = write((tx) => repo.bindEvePilot(tx, pilot.pilotId, evejsId, pilot.version, now));
    if (!r.ok) return r;
    if (r.value !== true) return refuse("CAS_CONFLICT", "casConflict");
    const view = Object.freeze({ ...pilot, evejsCharacterId: evejsId, updatedAt: now, version: pilot.version + 1 });
    pilots.set(view.pilotId, view);
    rev += 1;
    if (view.origin === "character") charRev += 1;
    pilotByChar.set(evejsId, view.pilotId);
    bump("bound");
    return { ok: true, changed: true };
  }

  function applyBind(org, evejsId, now) {
    const view = Object.freeze({ ...org, evejsId, updatedAt: now, version: org.version + 1 });
    orgs.set(view.orgId, view);
    rev += 1;
    charRev += 1;
    orgByEve.set(eveKeyOf(org.kind, evejsId), view.orgId);
  }

  function bindOrg(org, evejsId) {
    if (org.evejsId === evejsId) return { ok: true, changed: false };
    if (org.evejsId > 0) return refuse("EVE_ID_FIXED");
    if (orgByEve.has(eveKeyOf(org.kind, evejsId))) return refuse("EVE_ID_TAKEN");
    const now = clock.now();
    const r = write((tx) => repo.bindEveOrg(tx, org.orgId, evejsId, org.version, now));
    if (!r.ok) return r;
    if (r.value !== true) return refuse("CAS_CONFLICT", "casConflict");
    applyBind(org, evejsId, now);
    bump("bound");
    return { ok: true, changed: true };
  }

  function bindEve(ref, evejsId) {
    if (stopped) return STOPPED;
    try {
      if (!isId(evejsId)) return badSpec("evejsId");
      if (ref && ref.pilotId !== undefined) {
        const pilot = isId(ref.pilotId) ? pilots.get(ref.pilotId) : undefined;
        return pilot ? bindPilot(pilot, evejsId) : refuse("NOT_FOUND");
      }
      if (ref && ref.orgId !== undefined) {
        const org = isId(ref.orgId) ? orgs.get(ref.orgId) : undefined;
        return org ? bindOrg(org, evejsId) : refuse("NOT_FOUND");
      }
      return refuse("NOT_FOUND");
    } catch (err) {
      return refuse("TX_FAILED", "txFailed", messageOf(err));
    }
  }

  function pilotChain(pilotId) {
    const pilot = pilotId === undefined ? undefined : pilots.get(pilotId);
    if (!pilot) return NOT_FOUND_CHAIN;
    const link = chainLinks(pilot, corpOfPilot(pilot));
    return { ok: true, found: true, pilot, corp: link.corp, alliance: link.alliance, factionId: link.factionId,
      relation: link.relation };
  }

  function orgChain(orgId) {
    const org = orgId === undefined ? undefined : orgs.get(orgId);
    if (!org) return NOT_FOUND_CHAIN;
    if (org.kind === "alliance") {
      return { ok: true, found: true, pilot: null, corp: null, alliance: org, factionId: org.factionId,
        relation: org.factionId > 0 ? org.relation : "NONE" };
    }
    const link = chainLinks(null, org);
    return { ok: true, found: true, pilot: null, corp: org, alliance: link.alliance, factionId: link.factionId,
      relation: link.relation };
  }

  function chainOf(ref) {
    if (stopped) return STOPPED;
    if (!ref || typeof ref !== "object") return BAD_REF;
    if (ref.pilotId !== undefined) return isId(ref.pilotId) ? pilotChain(ref.pilotId) : BAD_REF;
    if (ref.identityKey !== undefined) {
      return typeof ref.identityKey === "string" && ref.identityKey !== ""
        ? pilotChain(pilotByKey.get(ref.identityKey)) : BAD_REF;
    }
    if (ref.characterId !== undefined) return isId(ref.characterId) ? pilotChain(pilotByChar.get(ref.characterId)) : BAD_REF;
    if (ref.orgId !== undefined) return isId(ref.orgId) ? orgChain(ref.orgId) : BAD_REF;
    if (ref.orgKey !== undefined) {
      return typeof ref.orgKey === "string" && ref.orgKey !== "" ? orgChain(orgByKey.get(ref.orgKey)) : BAD_REF;
    }
    if (ref.evejsCorporationId !== undefined) {
      return isId(ref.evejsCorporationId)
        ? orgChain(orgByEve.get(eveKeyOf("corporation", ref.evejsCorporationId))) : BAD_REF;
    }
    return BAD_REF;
  }

  function membersOf(orgId, opts) {
    if (stopped) return STOPPED;
    const org = isId(orgId) ? orgs.get(orgId) : undefined;
    if (!org) return { ok: false, reason: "ORG_NOT_FOUND" };
    const want = opts && opts.limit;
    const limit = Number.isSafeInteger(want) && want > 0 ? Math.min(want, MAX_MEMBERS_LIMIT) : DEFAULT_MEMBERS_LIMIT;
    const source = org.kind === "corporation" ? pilots : orgs;
    const ids = [...(members.get(orgId) || [])].filter((id) => {
      const m = source.get(id);
      return m !== undefined && m.state === "ACTIVE";
    }).sort((a, b) => a - b);
    const out = { ok: true, total: ids.length, ids: ids.slice(0, limit) };
    if (opts && opts.characters === true) {
      out.characterIds = org.kind === "corporation" ? sortedIds(characterIdsOf(orgId)).slice(0, limit) : [];
    }
    return out;
  }

  function writeSync(fn) {
    let r;
    try {
      r = store.transaction(SYNC_TX_NAME, fn);
    } catch (err) {
      r = { ok: false, reason: "TX_FAILED", error: err };
    }
    if (r && r.ok === true) return r;
    if (r && r.error instanceof VersionConflict) return refuse("CAS_CONFLICT", "casConflict", messageOf(r.error));
    bump("txFailed");
    const detail = r && r.error ? messageOf(r.error) : String((r && (r.detail || r.reason)) || "no result");
    return { ok: false, reason: "TX_FAILED", detail };
  }

  function newBatch() {
    const tally = new Map();
    return { tally, keys: new Set(), claimed: new Set(), freed: new Set(), eve: new Set(), inserts: 0,
      first: null, res: { inserted: 0, updated: 0, noop: 0, skipped: 0 },
      note: (name) => tally.set(name, (tally.get(name) || 0) + 1) };
  }

  function skip(b, key, detail) {
    b.res.skipped += 1;
    bump("badSpec");
    if (b.first === null) b.first = `${String(key).slice(0, KEY_MAX)} ${detail}`;
    return { ok: false };
  }

  function finishBatch(b, wrote) {
    for (const [name, n] of b.tally) counters[name] += n;
    if (wrote) counters["sync.batches"] += 1;
    counters["sync.inserted"] += b.res.inserted;
    counters["sync.updated"] += b.res.updated;
    counters["sync.noop"] += b.res.noop;
    return b.first === null ? { ok: true, ...b.res } : { ok: true, ...b.res, skippedDetail: b.first };
  }

  function refOf(key, kind, fallback, b) {
    if (key === undefined) return fallback;
    if (key === null) return 0;
    const id = orgByKey.get(key);
    if (id === undefined && b.staged) {
      const staged = b.staged.get(key);
      if (staged && staged.kind === kind) return staged.orgId;
    }
    const target = id === undefined ? undefined : orgs.get(id);
    if (!target || target.kind !== kind || target.state !== "ACTIVE") {
      b.note("sync.refPending");
      return 0;
    }
    return id;
  }

  function syncName(name, prev, names, b, holder) {
    if (prev && name === prev.name) return { nameKey: prev.nameKey, clash: false };
    const key = nameKeyOf(name);
    if (prev && prev.nameKey !== null && key === prev.nameKey) return { nameKey: key, clash: false };
    if (names.has(key) || b.claimed.has(key) || b.freed.has(key) || heldByOther(key, holder)) {
      return { nameKey: null, clash: true };
    }
    return { nameKey: key, clash: false };
  }

  function syncEveId(want, prevId, taken, b) {
    if (!isId(want) || want === prevId) return prevId;
    if (prevId > 0) {
      b.note("sync.eveIdFixed");
      return prevId;
    }
    if (taken(want)) {
      b.note("sync.eveIdTaken");
      return 0;
    }
    return want;
  }

  function syncState(want, prev, durable, b) {
    if (!prev || want === prev.state) return want;
    if (want !== "ACTIVE") return want;
    if (durable) {
      b.note("sync.reopened");
      return want;
    }
    b.note("sync.reopenRefused");
    return prev.state;
  }

  function claimName(slot, prev, b) {
    if (slot.nameKey !== null && (!prev || slot.nameKey !== prev.nameKey)) b.claimed.add(slot.nameKey);
    if (prev && prev.nameKey !== null && prev.nameKey !== slot.nameKey) b.freed.add(prev.nameKey);
    if (slot.clash) b.note("nameClash");
  }

  function closedNewcomer(s, key, b) {
    if (s.durable !== false || s.state === "ACTIVE") return false;
    b.keys.add(key);
    b.note("sync.closedSkipped");
    return true;
  }

  function planOrgSync(s, b) {
    if (!s || typeof s !== "object") return skip(b, "?", "spec");
    if (typeof s.orgKey === "string" && s.orgKey.length > KEY_MAX) return skip(b, s.orgKey, "key too long");
    if (!keyOk(s.orgKey)) return skip(b, s.orgKey, "orgKey");
    if (b.keys.has(s.orgKey)) return skip(b, s.orgKey, "duplicate key");
    if (!ORG_KINDS.includes(s.kind)) return skip(b, s.orgKey, "kind");
    if (!ORIGINS.includes(s.origin)) return skip(b, s.orgKey, "origin");
    if (typeof s.durable !== "boolean") return skip(b, s.orgKey, "durable");
    if (!STATES.ORG.includes(s.state)) return skip(b, s.orgKey, "state");
    if (s.name !== undefined && !nameOk(s.name)) return skip(b, s.orgKey, "name");
    if (!optTicker(s.ticker)) return skip(b, s.orgKey, "ticker");
    if (!optId(s.ownerFactionId)) return skip(b, s.orgKey, "ownerFactionId");
    if (!optNonNeg(s.homeRegionId) || !optNonNeg(s.homeSystemId)) return skip(b, s.orgKey, "home");
    if (!(s.allianceOrgKey === undefined || s.allianceOrgKey === null || keyOk(s.allianceOrgKey))) {
      return skip(b, s.orgKey, "allianceOrgKey");
    }
    if (s.kind === "alliance" && typeof s.allianceOrgKey === "string") {
      return skip(b, s.orgKey, "an alliance has no alliance");
    }
    if (!optId(s.evejsId)) return skip(b, s.orgKey, "evejsId");
    const prevId = orgByKey.get(s.orgKey);
    const prev = prevId === undefined ? null : orgs.get(prevId);
    if (prev && (prev.kind !== s.kind || prev.origin !== s.origin || prev.durable !== s.durable)) {
      return skip(b, s.orgKey, "immutable field");
    }
    if (!prev && closedNewcomer(s, s.orgKey, b)) return { ok: true, noop: true };
    if (!prev) {
      if (s.name === undefined) return skip(b, s.orgKey, "name");
      if (s.origin === "faction" && !isId(s.ownerFactionId)) return skip(b, s.orgKey, "ownerFactionId");
      if (loadTruncated || orgs.size + b.inserts >= settings.maxOrgs) {
        b.res.skipped += 1;
        bump("capRefused");
        return { ok: false };
      }
    }
    b.keys.add(s.orgKey);
    const held = s.bindOnly === true && prev !== null;
    if (held && ((s.name !== undefined && s.name !== prev.name) || s.state !== prev.state)) b.note("sync.bindOnlyHeld");
    const name = held || s.name === undefined ? prev.name : s.name;
    const slot = held ? { nameKey: prev.nameKey, clash: false } : syncName(name, prev, orgNames, b, s.orgKey);
    const allianceOrgId = s.kind === "alliance" ? 0 : refOf(s.allianceOrgKey, "alliance", prev ? prev.allianceOrgId : 0, b);
    const ownerFactionId = s.ownerFactionId !== undefined ? s.ownerFactionId : prev ? prev.factionId : 0;
    const homeRegionId = s.homeRegionId !== undefined ? s.homeRegionId : prev ? prev.homeRegionId : 0;
    const homeSystemId = s.homeSystemId !== undefined ? s.homeSystemId : prev ? prev.homeSystemId : 0;
    const f = factionFor({ origin: s.origin, ownerFactionId, homeRegionId }, ctx);
    const eveKind = (id) => eveKeyOf(s.kind, id);
    const evejsId = syncEveId(s.evejsId, prev ? prev.evejsId : 0,
      (id) => orgByEve.has(eveKind(id)) || b.eve.has(eveKind(id)), b);
    const fields = { name, nameKey: slot.nameKey, ticker: s.ticker !== undefined ? s.ticker : prev ? prev.ticker : null,
      allianceOrgId, factionId: f.factionId, relation: f.relation, homeRegionId, homeSystemId, evejsId,
      state: held ? prev.state : syncState(s.state, prev, s.durable, b) };
    if (prev && ORG_SYNC_FIELDS.every((k) => prev[k] === fields[k])) return { ok: true, noop: true };
    claimName(slot, prev, b);
    if (evejsId > 0 && (!prev || prev.evejsId !== evejsId)) b.eve.add(eveKind(evejsId));
    if (!prev) b.inserts += 1;
    return { ok: true, noop: false, prev, spec: s, fields };
  }

  function planPilotSync(s, b) {
    if (!s || typeof s !== "object") return skip(b, "?", "spec");
    const key = s.identityKey;
    if (typeof key === "string" && key.length > KEY_MAX) return skip(b, key, "key too long");
    if (!keyOk(key)) return skip(b, key, "identityKey");
    if (b.keys.has(key)) return skip(b, key, "duplicate key");
    if (!PILOT_ORIGINS.includes(s.origin)) return skip(b, key, "origin");
    if (typeof s.durable !== "boolean") return skip(b, key, "durable");
    if (!STATES.PILOT.includes(s.state)) return skip(b, key, "state");
    if (s.name !== undefined && !nameOk(s.name)) return skip(b, key, "name");
    if (!(s.orgKey === undefined || s.orgKey === null || keyOk(s.orgKey))) return skip(b, key, "orgKey");
    if (!optNonNeg(s.homeRegionId)) return skip(b, key, "homeRegionId");
    if (!optId(s.evejsCharacterId)) return skip(b, key, "evejsCharacterId");
    const prevId = pilotByKey.get(key);
    const prev = prevId === undefined ? null : pilots.get(prevId);
    if (prev && (prev.origin !== s.origin || prev.durable !== s.durable)) return skip(b, key, "immutable field");
    if (!prev && closedNewcomer(s, key, b)) return { ok: true, noop: true };
    if (!prev) {
      if (s.name === undefined) return skip(b, key, "name");
      if (loadTruncated || pilots.size + b.inserts >= settings.maxPilots) {
        b.res.skipped += 1;
        bump("capRefused");
        return { ok: false };
      }
    }
    b.keys.add(key);
    const name = s.name === undefined ? prev.name : s.name;
    const slot = syncName(name, prev, pilotNames, b);
    const pinned = s.bindOnly === true && prev !== null;
    if (pinned && s.orgKey !== undefined
      && (s.orgKey === null ? 0 : orgByKey.get(s.orgKey) || 0) !== (prev.orgId || 0)) b.note("sync.bindOnlyHeld");
    const orgId = pinned ? prev.orgId : refOf(s.orgKey, "corporation", prev ? prev.orgId : 0, b);
    const homeRegionId = s.homeRegionId !== undefined ? s.homeRegionId : prev ? prev.homeRegionId : 0;
    const f = factionFor({ origin: s.origin, homeRegionId }, ctx);
    const charKey = (id) => `c:${id}`;
    const evejsCharacterId = syncEveId(s.evejsCharacterId, prev ? prev.evejsCharacterId : 0,
      (id) => pilotByChar.has(id) || b.eve.has(charKey(id)), b);
    const fields = { name, nameKey: slot.nameKey, orgId, factionId: f.factionId, relation: f.relation, homeRegionId,
      evejsCharacterId, state: syncState(s.state, prev, s.durable, b) };
    if (prev && PILOT_SYNC_FIELDS.every((k) => prev[k] === fields[k])) return { ok: true, noop: true };
    claimName(slot, prev, b);
    if (evejsCharacterId > 0 && (!prev || prev.evejsCharacterId !== evejsCharacterId)) b.eve.add(charKey(evejsCharacterId));
    if (!prev) b.inserts += 1;
    return { ok: true, noop: false, prev, spec: s, fields };
  }

  function reshareOrg(org) {
    const ids = members.get(org.orgId);
    if (!ids) return;
    if (org.kind === "corporation") {
      for (const pilotId of ids) sharePilot(pilotId);
      return;
    }
    for (const corpId of ids) for (const pilotId of members.get(corpId) || []) sharePilot(pilotId);
  }

  function reindexName(names, before, after) {
    if (before === after) return;
    if (before !== null) names.delete(before);
    if (after !== null) names.add(after);
  }

  function applyOrg(p, orgId, now) {
    releaseOrgName(p.spec.orgKey);
    if (!p.prev) {
      indexOrg(Object.freeze({ orgId, orgKey: p.spec.orgKey, kind: p.spec.kind, origin: p.spec.origin, ...p.fields,
        durable: p.spec.durable, createdAt: now, updatedAt: now, version: 1 }));
      return;
    }
    const prev = p.prev;
    const view = Object.freeze({ ...prev, ...p.fields, updatedAt: now, version: prev.version + 1 });
    orgs.set(view.orgId, view);
    rev += 1;
    charRev += 1;
    reindexName(orgNames, prev.nameKey, view.nameKey);
    if (view.evejsId > 0 && view.evejsId !== prev.evejsId) orgByEve.set(eveKeyOf(view.kind, view.evejsId), view.orgId);
    if (view.kind === "corporation" && view.allianceOrgId !== prev.allianceOrgId) {
      dropMember(prev.allianceOrgId, view.orgId);
      addMember(view.allianceOrgId, view.orgId);
    }
    if (prev.state === "ACTIVE") bucketOf(prev.factionId).orgs -= 1;
    if (view.state === "ACTIVE") bucketOf(view.factionId).orgs += 1;
    if (prev.factionId !== view.factionId || prev.relation !== view.relation || prev.state !== view.state
      || prev.allianceOrgId !== view.allianceOrgId) reshareOrg(view);
  }

  function applyPilot(p, pilotId, now) {
    if (!p.prev) {
      indexPilot(Object.freeze({ pilotId, identityKey: p.spec.identityKey, origin: p.spec.origin, ...p.fields,
        durable: p.spec.durable, createdAt: now, updatedAt: now, version: 1 }));
      sharePilot(pilotId);
      return;
    }
    const prev = p.prev;
    const view = Object.freeze({ ...prev, ...p.fields, updatedAt: now, version: prev.version + 1 });
    pilots.set(view.pilotId, view);
    rev += 1;
    if (view.origin === "character") charRev += 1;
    reindexName(pilotNames, prev.nameKey, view.nameKey);
    if (view.evejsCharacterId > 0 && view.evejsCharacterId !== prev.evejsCharacterId) {
      pilotByChar.set(view.evejsCharacterId, view.pilotId);
    }
    if (view.orgId !== prev.orgId) {
      dropMember(prev.orgId, view.pilotId);
      addMember(view.orgId, view.pilotId);
    }
    sharePilot(view.pilotId);
  }

  function planAll(specs, b, planOne) {
    const plans = [];
    for (const s of Array.isArray(specs) ? specs : []) {
      const p = planOne(s, b);
      if (!p.ok) continue;
      if (p.noop) b.res.noop += 1;
      else plans.push(p);
    }
    return plans;
  }

  function writeOrgs(tx, plans, now) {
    return plans.map((p) => {
      if (!p.prev) {
        return repo.insertOrg(tx, { orgKey: p.spec.orgKey, kind: p.spec.kind, origin: p.spec.origin, ...p.fields,
          durable: p.spec.durable, createdAt: now, updatedAt: now, version: 1 });
      }
      mustChange(repo.updateOrgSync(tx, { ...p.prev, ...p.fields, updatedAt: now }, p.prev.version), p.prev.orgKey);
      return p.prev.orgId;
    });
  }

  function writePilots(tx, plans, now) {
    return plans.map((p) => {
      if (!p.prev) {
        return repo.insertPilot(tx, { identityKey: p.spec.identityKey, origin: p.spec.origin, ...p.fields,
          durable: p.spec.durable, createdAt: now, updatedAt: now, version: 1 });
      }
      mustChange(repo.updatePilotSync(tx, { ...p.prev, ...p.fields, updatedAt: now }, p.prev.version),
        p.prev.identityKey);
      return p.prev.pilotId;
    });
  }

  function tallyPlans(plans, res) {
    for (const p of plans) {
      if (p.prev) res.updated += 1;
      else res.inserted += 1;
    }
  }

  const ORG_TABLE = Object.freeze({ plan: planOrgSync, write: writeOrgs, apply: applyOrg });
  const PILOT_TABLE = Object.freeze({ plan: planPilotSync, write: writePilots, apply: applyPilot });

  function syncTable(specs, table) {
    if (stopped) return STOPPED;
    if (stage !== null) return refuse("STAGE_OPEN", "stage.refused");
    try {
      const b = newBatch();
      const plans = planAll(specs, b, table.plan);
      if (plans.length === 0) return finishBatch(b, false);
      const now = clock.now();
      const r = writeSync((tx) => table.write(tx, plans, now));
      if (!r.ok) return r;
      plans.forEach((p, i) => table.apply(p, r.value[i], now));
      tallyPlans(plans, b.res);
      return finishBatch(b, true);
    } catch (err) {
      return refuse("TX_FAILED", "txFailed", messageOf(err));
    }
  }

  function syncOrgs(specs) {
    return syncTable(specs, ORG_TABLE);
  }

  function syncPilots(specs) {
    return syncTable(specs, PILOT_TABLE);
  }

  function activeViews(keys, byKey, views) {
    const out = [];
    const seen = new Set();
    for (const key of Array.isArray(keys) ? keys : []) {
      const id = byKey.get(key);
      const view = id === undefined ? undefined : views.get(id);
      if (!view || view.state !== "ACTIVE" || seen.has(id)) continue;
      seen.add(id);
      out.push(view);
    }
    return out;
  }

  function planClose(keys) {
    return { orgList: activeViews(keys && keys.orgKeys, orgByKey, orgs),
      pilotList: activeViews(keys && keys.pilotKeys, pilotByKey, pilots) };
  }

  function writeClose(tx, plan, now) {
    for (const o of plan.orgList) mustChange(repo.closeOrg(tx, o.orgId, o.version, now), o.orgKey);
    for (const p of plan.pilotList) mustChange(repo.retirePilot(tx, p.pilotId, p.version, now), p.identityKey);
    return true;
  }

  function applyClose(plan, now) {
    for (const o of plan.orgList) {
      const view = Object.freeze({ ...o, state: "CLOSED", updatedAt: now, version: o.version + 1 });
      orgs.set(view.orgId, view);
      bucketOf(o.factionId).orgs -= 1;
      reshareOrg(view);
    }
    for (const p of plan.pilotList) {
      pilots.set(p.pilotId, Object.freeze({ ...p, state: "RETIRED", updatedAt: now, version: p.version + 1 }));
      sharePilot(p.pilotId);
    }
    rev += 1;
    if (plan.orgList.length > 0 || plan.pilotList.some((p) => p.origin === "character")) charRev += 1;
  }

  function closeBatch(keys) {
    if (stopped) return STOPPED;
    if (stage !== null) return refuse("STAGE_OPEN", "stage.refused");
    try {
      const plan = planClose(keys);
      const { orgList, pilotList } = plan;
      if (orgList.length === 0 && pilotList.length === 0) return { ok: true, closed: 0, retired: 0 };
      const now = clock.now();
      const r = writeSync((tx) => writeClose(tx, plan, now));
      if (!r.ok) return r;
      applyClose(plan, now);
      counters["sync.batches"] += 1;
      counters["sync.closed"] += orgList.length;
      counters["sync.retired"] += pilotList.length;
      return { ok: true, closed: orgList.length, retired: pilotList.length };
    } catch (err) {
      return refuse("TX_FAILED", "txFailed", messageOf(err));
    }
  }

  function expired(row, before, closedBefore) {
    if (row.state === "ACTIVE") return false;
    if (row.durable) return closedBefore !== null && row.updatedAt < closedBefore;
    return row.updatedAt < before;
  }

  function purgeCandidates(before, limit, closedBefore) {
    const pilotList = [];
    for (const p of pilots.values()) {
      if (pilotList.length >= limit) break;
      if (expired(p, before, closedBefore)) pilotList.push(p);
    }
    const gone = new Set(pilotList.map((p) => p.pilotId));
    const orgList = [];
    for (const o of orgs.values()) {
      if (pilotList.length + orgList.length >= limit) break;
      if (!expired(o, before, closedBefore)) continue;
      const set = members.get(o.orgId);
      if (set && (o.kind !== "corporation" || [...set].some((id) => !gone.has(id)))) continue;
      orgList.push(o);
    }
    return { pilotList, orgList };
  }

  function dropPilot(p) {
    pilots.delete(p.pilotId);
    pilotByKey.delete(p.identityKey);
    keyChars -= p.identityKey.length;
    if (p.evejsCharacterId > 0) pilotByChar.delete(p.evejsCharacterId);
    if (p.nameKey !== null) pilotNames.delete(p.nameKey);
    dropMember(p.orgId, p.pilotId);
    sharePilot(p.pilotId);
    if (p.origin === "character") charRev += 1;
  }

  function dropOrg(o) {
    orgs.delete(o.orgId);
    charRev += 1;
    orgByKey.delete(o.orgKey);
    keyChars -= o.orgKey.length;
    if (o.evejsId > 0) orgByEve.delete(eveKeyOf(o.kind, o.evejsId));
    if (o.nameKey !== null) orgNames.delete(o.nameKey);
    if (o.kind === "corporation") dropMember(o.allianceOrgId, o.orgId);
    members.delete(o.orgId);
    if (o.state === "ACTIVE") bucketOf(o.factionId).orgs -= 1;
  }

  function purgeBatch(q) {
    if (stopped) return STOPPED;
    if (stage !== null) return refuse("STAGE_OPEN", "stage.refused");
    try {
      const before = q && q.before;
      const limit = q && q.limit;
      const closedBefore = q && q.closedBefore !== undefined ? q.closedBefore : null;
      if (!Number.isSafeInteger(before) || !isId(limit)) return badSpec("purge query");
      if (closedBefore !== null && !Number.isSafeInteger(closedBefore)) return badSpec("purge query");
      // A truncated load misses members, so a durable row cannot be proven empty.
      const skipClosed = loadTruncated && closedBefore !== null;
      if (skipClosed) counters["sync.purgeClosedSkipped"] += 1;
      const { pilotList, orgList } = purgeCandidates(before, limit, skipClosed ? null : closedBefore);
      if (pilotList.length === 0 && orgList.length === 0) return { ok: true, pilots: 0, orgs: 0 };
      const r = writeSync((tx) => {
        for (const p of pilotList) mustChange(repo.deletePilot(tx, p.pilotId, p.version), p.identityKey);
        for (const o of orgList) mustChange(repo.deleteOrg(tx, o.orgId, o.version), o.orgKey);
        return true;
      });
      if (!r.ok) return r;
      for (const p of pilotList) dropPilot(p);
      for (const o of orgList) dropOrg(o);
      rev += 1;
      counters["sync.batches"] += 1;
      counters["sync.purged"] += pilotList.length + orgList.length;
      counters["sync.purgedClosed"] += pilotList.filter((p) => p.durable).length + orgList.filter((o) => o.durable).length;
      return { ok: true, pilots: pilotList.length, orgs: orgList.length };
    } catch (err) {
      return refuse("TX_FAILED", "txFailed", messageOf(err));
    }
  }

  function inSavepoint(tx, fn) {
    let run = savepoints.get(tx);
    if (!run) {
      run = tx.transaction((body) => body());
      savepoints.set(tx, run);
    }
    try {
      return { ok: true, value: run(fn) };
    } catch (err) {
      if (tx.inTransaction !== true) throw err;
      return { ok: false, error: err };
    }
  }

  function markOf(b) {
    return { keys: [...b.keys], claimed: [...b.claimed], freed: [...b.freed], eve: [...b.eve], tally: [...b.tally],
      inserts: b.inserts, first: b.first, res: { ...b.res } };
  }

  function restoreBatch(b, m) {
    for (const name of ["keys", "claimed", "freed", "eve"]) {
      b[name].clear();
      for (const v of m[name]) b[name].add(v);
    }
    b.tally.clear();
    for (const [name, n] of m.tally) b.tally.set(name, n);
    b.inserts = m.inserts;
    b.first = m.first;
    b.res = m.res;
  }

  function stageFailed(detail) {
    bump("stage.opFailed");
    return { ok: false, reason: "TX_FAILED", detail: String(detail).slice(0, MAX_DETAIL_LENGTH) };
  }

  function stageOp(st, tx, run) {
    if (stopped) return STOPPED;
    if (stage !== st) return stageFailed("stage closed");
    if (!tx || tx.inTransaction !== true || typeof tx.transaction !== "function") {
      return stageFailed("no caller transaction");
    }
    return run();
  }

  function stageUpsert(st, tx, specs, table) {
    return stageOp(st, tx, () => {
      const b = table === ORG_TABLE ? st.orgs : st.pilots;
      const mark = markOf(b);
      let plans;
      try {
        plans = planAll(specs, b, table.plan);
      } catch (err) {
        restoreBatch(b, mark);
        return stageFailed(messageOf(err));
      }
      const counts = { inserted: 0, updated: 0, noop: b.res.noop - mark.res.noop,
        skipped: b.res.skipped - mark.res.skipped };
      if (plans.length === 0) return { ok: true, ...counts };
      const now = clock.now();
      const w = inSavepoint(tx, () => table.write(tx, plans, now));
      if (!w.ok) {
        restoreBatch(b, mark);
        return stageFailed(messageOf(w.error));
      }
      plans.forEach((p, i) => {
        const id = w.value[i];
        if (table === ORG_TABLE && !p.prev) st.inserted.set(p.spec.orgKey, { orgId: id, kind: p.spec.kind });
        st.applies.push(() => table.apply(p, id, now));
      });
      tallyPlans(plans, counts);
      tallyPlans(plans, b.res);
      st.rows += plans.length;
      return { ok: true, ...counts };
    });
  }

  function stageRetire(st, tx, keys) {
    return stageOp(st, tx, () => {
      const listOf = (list, taken) => (Array.isArray(list) ? list : []).filter((k) => !taken.has(k));
      const plan = planClose({ orgKeys: listOf(keys && keys.orgKeys, st.orgs.keys),
        pilotKeys: listOf(keys && keys.pilotKeys, st.pilots.keys) });
      if (plan.orgList.length === 0 && plan.pilotList.length === 0) return { ok: true, closed: 0, retired: 0 };
      const now = clock.now();
      const w = inSavepoint(tx, () => writeClose(tx, plan, now));
      if (!w.ok) return stageFailed(messageOf(w.error));
      for (const o of plan.orgList) {
        st.orgs.keys.add(o.orgKey);
        st.closedOrgs.add(o.orgId);
      }
      for (const p of plan.pilotList) st.pilots.keys.add(p.identityKey);
      st.applies.push(() => applyClose(plan, now));
      st.rows += plan.orgList.length + plan.pilotList.length;
      return { ok: true, closed: plan.orgList.length, retired: plan.pilotList.length };
    });
  }

  function stageCreateOrg(st, tx, spec) {
    return stageOp(st, tx, () => {
      const s = spec && typeof spec === "object" ? spec : {};
      if (!optBool(s.allowNameClash)) return badSpec("allowNameClash");
      const staged = keyOk(s.orgKey) ? st.inserted.get(s.orgKey) : undefined;
      const existing = keyOk(s.orgKey) ? orgByKey.get(s.orgKey) : undefined;
      if (existing !== undefined || staged !== undefined) {
        return { ok: true, orgId: existing !== undefined ? existing : staged.orgId, created: false };
      }
      const b = st.orgs;
      if (loadTruncated || orgs.size + b.inserts >= settings.maxOrgs) return refuse("ORG_CAP", "capRefused");
      const { allowNameClash, ...rest } = s;
      const mark = markOf(b);
      let p;
      try {
        p = planOrgSync({ ...rest, state: "ACTIVE" }, b);
      } catch (err) {
        restoreBatch(b, mark);
        return stageFailed(messageOf(err));
      }
      if (!p.ok || p.noop) {
        const detail = b.first !== mark.first ? b.first : "spec";
        restoreBatch(b, mark);
        return refuse("BAD_SPEC", undefined, detail);
      }
      if (isId(rest.evejsId) && p.fields.evejsId !== rest.evejsId) {
        restoreBatch(b, mark);
        return refuse("EVE_ID_TAKEN");
      }
      if (p.fields.nameKey === null && allowNameClash !== true) {
        restoreBatch(b, mark);
        b.note("nameTaken");
        return refuse("NAME_TAKEN");
      }
      const now = clock.now();
      const w = inSavepoint(tx, () => writeOrgs(tx, [p], now));
      if (!w.ok) {
        restoreBatch(b, mark);
        return stageFailed(messageOf(w.error));
      }
      const orgId = w.value[0];
      st.inserted.set(p.spec.orgKey, { orgId, kind: p.spec.kind });
      st.applies.push(() => applyOrg(p, orgId, now));
      b.note("created.org");
      st.rows += 1;
      return p.fields.nameKey === null ? { ok: true, orgId, created: true, nameClash: true }
        : { ok: true, orgId, created: true };
    });
  }

  function stagedOrgIdOf(st, orgId) {
    for (const v of st.inserted.values()) if (v.orgId === orgId) return v;
    return null;
  }

  function stageTargetOf(st, target) {
    if (target === 0) return { ok: true, id: 0 };
    if (!target || typeof target !== "object") return refuse("ORG_NOT_FOUND");
    let id;
    if (target.orgKey !== undefined) {
      const staged = typeof target.orgKey === "string" ? st.inserted.get(target.orgKey) : undefined;
      if (staged) return staged.kind === "corporation" ? { ok: true, id: staged.orgId } : refuse("WRONG_KIND");
      id = typeof target.orgKey === "string" ? orgByKey.get(target.orgKey) : undefined;
    } else {
      id = target.orgId;
      const staged = isId(id) ? stagedOrgIdOf(st, id) : null;
      if (staged) return staged.kind === "corporation" ? { ok: true, id } : refuse("WRONG_KIND");
    }
    if (!isId(id)) return refuse("ORG_NOT_FOUND");
    if (st.closedOrgs.has(id)) return refuse("ORG_CLOSED");
    return targetOf(id, "corporation");
  }

  function pilotOfRef(ref) {
    if (!ref || typeof ref !== "object") return undefined;
    let id;
    if (ref.characterId !== undefined) id = isId(ref.characterId) ? pilotByChar.get(ref.characterId) : undefined;
    else if (ref.pilotId !== undefined) id = isId(ref.pilotId) ? ref.pilotId : undefined;
    else if (typeof ref.identityKey === "string") id = pilotByKey.get(ref.identityKey);
    return id === undefined ? undefined : pilots.get(id);
  }

  function stageAssign(st, tx, ref, target) {
    return stageOp(st, tx, () => {
      const pilot = pilotOfRef(ref);
      if (!pilot) return refuse("NOT_FOUND");
      if (st.pilots.keys.has(pilot.identityKey)) return refuse("DUPLICATE_IN_STAGE");
      const t = stageTargetOf(st, target);
      if (!t.ok) return t;
      if (pilot.orgId === t.id) {
        st.pilots.note("assignNoop");
        return { ok: true, changed: false };
      }
      const now = clock.now();
      const w = inSavepoint(tx, () => repo.updatePilotOrg(tx, pilot.pilotId, t.id, pilot.version, now));
      if (!w.ok) return stageFailed(messageOf(w.error));
      if (w.value !== true) return stageFailed(`version changed: ${pilot.identityKey}`);
      st.pilots.keys.add(pilot.identityKey);
      st.applies.push(() => applyAssign(pilot, t.id, now));
      st.pilots.note("assigned");
      st.rows += 1;
      return { ok: true, changed: true };
    });
  }

  function stageBindEve(st, tx, ref, evejsId) {
    return stageOp(st, tx, () => {
      if (!isId(evejsId)) return refuse("BAD_SPEC", undefined, "evejsId");
      const key = ref && typeof ref.orgKey === "string" ? ref.orgKey : null;
      if (key !== null && st.inserted.has(key)) return refuse("DUPLICATE_IN_STAGE");
      const id = key !== null ? orgByKey.get(key) : ref && isId(ref.orgId) ? ref.orgId : undefined;
      if (id !== undefined && stagedOrgIdOf(st, id)) return refuse("DUPLICATE_IN_STAGE");
      const org = id === undefined ? undefined : orgs.get(id);
      if (!org) return refuse("NOT_FOUND");
      if (st.orgs.keys.has(org.orgKey) || st.closedOrgs.has(org.orgId)) return refuse("DUPLICATE_IN_STAGE");
      if (org.evejsId === evejsId) return { ok: true, changed: false };
      if (org.evejsId > 0) return refuse("EVE_ID_FIXED");
      const eveKey = eveKeyOf(org.kind, evejsId);
      if (orgByEve.has(eveKey) || st.orgs.eve.has(eveKey)) return refuse("EVE_ID_TAKEN");
      const now = clock.now();
      const w = inSavepoint(tx, () => repo.bindEveOrg(tx, org.orgId, evejsId, org.version, now));
      if (!w.ok) return stageFailed(messageOf(w.error));
      if (w.value !== true) return stageFailed(`version changed: ${org.orgKey}`);
      st.orgs.keys.add(org.orgKey);
      st.orgs.eve.add(eveKey);
      st.applies.push(() => applyBind(org, evejsId, now));
      st.orgs.note("bound");
      st.rows += 1;
      return { ok: true, changed: true };
    });
  }

  function orgNameTaken(name, st) {
    const key = typeof name === "string" ? nameKeyOf(name) : null;
    if (key === null) return false;
    if (orgNames.has(key) || reserved.has(key)) return true;
    return Boolean(st) && (st.orgs.claimed.has(key) || st.orgs.freed.has(key));
  }

  function commitStage(st) {
    if (st.rows === 0 && st.applies.length === 0) {
      bump("stage.empty");
      return;
    }
    try {
      for (const apply of st.applies) apply();
      for (const b of [st.orgs, st.pilots]) for (const [name, n] of b.tally) counters[name] += n;
    } catch (_err) {
      bump("txFailed");
    }
    stageLastRows = st.rows;
    if (st.rows > stageMaxRows) stageMaxRows = st.rows;
    bump("stage.commits");
  }

  function withStage(run) {
    if (stopped) return STOPPED;
    if (stage !== null) return refuse("STAGE_OPEN", "stage.refused");
    if (typeof run !== "function") return badSpec("run");
    const inserted = new Map();
    const st = { orgs: newBatch(), pilots: newBatch(), inserted, closedOrgs: new Set(), applies: [], rows: 0 };
    st.orgs.staged = inserted;
    st.pilots.staged = inserted;
    const api = Object.freeze({
      upsertOrgsInTx: (tx, specs) => stageUpsert(st, tx, specs, ORG_TABLE),
      upsertPilotsInTx: (tx, specs) => stageUpsert(st, tx, specs, PILOT_TABLE),
      retireInTx: (tx, keys) => stageRetire(st, tx, keys),
      createOrgInTx: (tx, spec) => stageCreateOrg(st, tx, spec),
      assignInTx: (tx, ref, target) => stageAssign(st, tx, ref, target),
      bindEveInTx: (tx, ref, evejsId) => stageBindEve(st, tx, ref, evejsId),
      closeOrgInTx: (tx, orgKeys) => stageRetire(st, tx, { orgKeys }),
      orgNameTaken: (name) => orgNameTaken(name, st),
      pilotNameTaken: (nameKey) => pilotNames.has(nameKey) || st.pilots.claimed.has(nameKey)
        || st.pilots.freed.has(nameKey),
    });
    stage = st;
    let r;
    try {
      r = run(api);
    } catch (err) {
      r = { ok: false, reason: "TX_FAILED", detail: messageOf(err) };
    } finally {
      stage = null;
    }
    if (!r || r.ok !== true) {
      bump("stage.discards");
      return r || { ok: false, reason: "TX_FAILED", detail: "no result" };
    }
    commitStage(st);
    return r;
  }

  function reserveOrgName(name, holderKey) {
    if (stopped) return STOPPED;
    if (!nameOk(name) || !keyOk(holderKey)) return badSpec("reserve");
    const key = nameKeyOf(name);
    if (reservedBy.get(holderKey) === key) return { ok: true };
    const ownId = orgByKey.get(holderKey);
    const own = ownId === undefined ? undefined : orgs.get(ownId);
    if (own && own.nameKey === key) return { ok: true };
    if (orgNames.has(key) || heldByOther(key, holderKey)) return refuse("NAME_TAKEN", "nameReserveRefused");
    if (!reservedBy.has(holderKey) && reservedBy.size >= settings.maxOrgs) {
      return refuse("RESERVE_CAP", "nameReserveRefused");
    }
    releaseOrgName(holderKey);
    reserved.set(key, holderKey);
    reservedBy.set(holderKey, key);
    bump("nameReserved");
    return { ok: true };
  }

  function releaseOrgName(holderKey) {
    if (reservedBy.size === 0) return;
    const key = reservedBy.get(holderKey);
    if (key === undefined) return;
    reservedBy.delete(holderKey);
    if (reserved.get(key) === holderKey) reserved.delete(key);
  }

  function keyReader() {
    const viewOf = (byKey, views, key) => {
      const id = byKey.get(key);
      return id === undefined ? null : views.get(id) || null;
    };
    return Object.freeze({
      pilot: (key) => viewOf(pilotByKey, pilots, key),
      org: (key) => viewOf(orgByKey, orgs, key),
      orgKeyOf(orgId) {
        const o = isId(orgId) ? orgs.get(orgId) : undefined;
        return o ? o.orgKey : null;
      },
      listKeys: (q) => listKeys(q),
    });
  }

  function listKeys(q) {
    const table = q && q.table;
    const prefix = q && typeof q.prefix === "string" ? q.prefix : null;
    const byKey = table === "orgs" ? orgByKey : table === "pilots" ? pilotByKey : null;
    if (byKey === null || prefix === null) return [];
    const views = table === "orgs" ? orgs : pilots;
    const out = [];
    for (const [key, id] of byKey) {
      if (key.startsWith(prefix) && views.get(id).state === "ACTIVE") out.push(key);
    }
    return out;
  }

  function hasKey(table, key) {
    if (table === "orgs") return orgByKey.has(key);
    if (table === "pilots") return pilotByKey.has(key);
    return false;
  }

  function approxBytes() {
    const K = MEMORY_ESTIMATE;
    return orgs.size * (K.ORG_VIEW_BYTES + 2 * K.MAP_ENTRY_BYTES + K.SET_ENTRY_BYTES)
      + pilots.size * (K.PILOT_VIEW_BYTES + 2 * K.MAP_ENTRY_BYTES + K.SET_ENTRY_BYTES)
      + (orgByEve.size + pilotByChar.size + members.size + byFaction.size) * K.MAP_ENTRY_BYTES
      + (orgNames.size + pilotNames.size) * K.SET_ENTRY_BYTES + pilotShare.size * K.SHARE_ENTRY_BYTES
      + keyChars * K.KEY_CHAR_BYTES;
  }

  function note(name, n) {
    const by = Number.isSafeInteger(n) && n > 0 ? n : 1;
    if (Object.prototype.hasOwnProperty.call(counters, name)) counters[name] += by;
  }

  const sortedIds = (list) => list.sort((a, b) => a - b);

  function characterIdsOf(orgId) {
    const out = [];
    for (const id of members.get(orgId) || []) {
      const p = pilots.get(id);
      if (p && p.state === "ACTIVE" && p.origin === "character" && p.evejsCharacterId > 0) out.push(p.evejsCharacterId);
    }
    return out;
  }

  let civCache = { rev: -1, byFaction: new Map() };

  function civilianCharactersByFaction() {
    if (civCache.rev === charRev) return civCache.byFaction;
    const byFactionId = new Map();
    for (const org of orgs.values()) {
      if (org.kind !== "corporation" || org.origin !== "civilian" || org.state !== "ACTIVE") continue;
      const factionId = chainLinks(null, org).factionId;
      if (!(factionId > 0)) continue;
      const ids = characterIdsOf(org.orgId);
      if (ids.length === 0) continue;
      const list = byFactionId.get(factionId);
      if (list) list.push(...ids);
      else byFactionId.set(factionId, ids);
    }
    for (const list of byFactionId.values()) sortedIds(list);
    civCache = { rev: charRev, byFaction: byFactionId };
    return byFactionId;
  }

  function presentReader() {
    const activePilot = (pilotId) => {
      const p = pilots.get(pilotId);
      return p && p.state === "ACTIVE" ? p : null;
    };
    return Object.freeze({
      get rev() {
        return rev;
      },
      pilotIdOfKey: (identityKey) => pilotByKey.get(identityKey) || 0,
      isActive: (pilotId) => activePilot(pilotId) !== null,
      factionOf(pilotId) {
        const p = pilots.get(pilotId);
        return p ? chainLinks(p, corpOfPilot(p)).factionId : 0;
      },
      orgOf(pilotId) {
        const p = pilots.get(pilotId);
        return p ? p.orgId : 0;
      },
      ownOrgCharacters(orgId) {
        const org = isId(orgId) ? orgs.get(orgId) : undefined;
        return org && org.kind === "corporation" && org.state === "ACTIVE" ? sortedIds(characterIdsOf(orgId)) : [];
      },
      civilianCharactersByFaction,
      characterInfo(characterId) {
        const id = pilotByChar.get(characterId);
        const p = id === undefined ? undefined : pilots.get(id);
        if (!p) return null;
        const corp = corpOfPilot(p);
        return { name: p.name, orgId: p.orgId, corporationId: corp ? corp.evejsId : 0 };
      },
      pilotName(pilotId) {
        const p = pilots.get(pilotId);
        return p ? p.name : null;
      },
    });
  }

  function factionOfRegion(regionId) {
    return isId(regionId) ? ctx.regionFaction.get(regionId) || 0 : 0;
  }

  function getStatus() {
    const factions = {};
    for (const [key, b] of [...byFaction.entries()].sort((a, b) => Number(a[0]) - Number(b[0]))) {
      if (b.pilots !== 0 || b.orgs !== 0) factions[key] = { ...b };
    }
    return { state: stopped ? "stopped" : "running", pilots: pilots.size, orgs: orgs.size, loadMs, loadTruncated,
      byFaction: factions, counters: { ...counters },
      stage: { open: stage !== null, lastRows: stageLastRows, maxRows: stageMaxRows, reserved: reserved.size } };
  }

  function stop() {
    stopped = true;
  }

  return Object.freeze({ load, createOrg, createPilot, assign, bindEve, chainOf, membersOf, factionOfRegion,
    getStatus, stop, syncOrgs, syncPilots, closeBatch, purgeBatch, listKeys, hasKey, approxBytes, note,
    presentReader, withStage, reserveOrgName, releaseOrgName, keyReader, isStopped: () => stopped,
    revision: () => ({ characters: charRev }), orgNameTaken: (name) => orgNameTaken(name, null) });
}

module.exports = { createRegistry };
