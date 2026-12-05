"use strict";

const { performance } = require("node:perf_hooks");
const { createAbortSentinel } = require("../../persistence/store");
const { getCoreIndex } = require("../../world/core");
const { distancesFrom } = require("../../graph/jumpReach");
const { DESTROYED_STATE: FLEET_DESTROYED, FLEET_STATES } = require("../../fleets/schema");
const { STATION_STATES, DESTROYED_STATION_STATE } = require("../../stations/schema");
const { STRUCTURE_TYPE_IDS } = require("../../stations/data/structureTypes");
const S = require("./schema");
const rules = require("./rules");
const { createBindingRepository, AGGREGATE_TYPE } = require("./repository");
const { createMineralSupply } = require("./supply");

const COUNTER_NAMES = Object.freeze(["activated", "deactivated.low", "deactivated.dissolved", "deactivated.missing",
  "refused.homeBusy", "refused.noHome", "refused.gap", "refused.maxActive", "refused.noSlot", "refused.failed",
  "released", "fleetsDisbanded", "forfeitIsk", "forfeitRu", "retired", "retireDeferred", "frozen", "failed",
  "stationCorpChanged", "stationsRetired", "sovRequeued", "mineralBuys", "mineralBuyIsk", "mineralBuyRefused",
  "doctrineSynced"]);

const LIVE_FLEET_STATES = Object.freeze(FLEET_STATES.filter((s) => s !== FLEET_DESTROYED));
const STABLE = "STABLE";
const NULLSEC = "nullsec";
const HQ_FAMILY = "astrahus";
const LIVE_STATION_STATES = Object.freeze(STATION_STATES.filter((s) => s !== DESTROYED_STATION_STATE));
const HQ_ORIGIN = "alliance";
const WAITING_RELEASE = Object.freeze(["OCCUPATION_IN_PROGRESS", "IN_MACHINE", "CORE_PROTECTED"]);
const CLEANUP_TABLES = Object.freeze(["world_faction_intel", "world_faction_recon_losses",
  "world_faction_attack_losses", "world_faction_player_activity"]);
const MS_DECIMALS = 10;
const REFUSED = createAbortSentinel("strategy.allianceFactions.refused");

const messageOf = (err) => String((err && err.message) || err);
const refusalOf = (r) => (r && r.reason === "APPLY_REFUSED" && r.refusal ? r.refusal : r);

function call(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function createAllianceFactionsService(deps) {
  const { store, journal, clock, config, strategy } = deps;
  const cfg = config.strategy.allianceFactions;
  const maxRows = config.persistence.maxRowsPerTransaction;
  const baseline = config.occupation.stableBaselineScore;
  const maxBfs = config.strategy.maxBfsSystems;
  const log = deps.logger && typeof deps.logger.log === "function" ? (m) => deps.logger.log(m) : () => {};
  const telemetry = deps.telemetry || null;
  const retireHooks = Array.isArray(deps.retireHooks) ? deps.retireHooks.filter((h) => typeof h === "function") : [];
  const bindings = createBindingRepository({ journal });
  const counters = Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]));
  let stopped = false;
  let lastCheck = null;
  let lastRefusal = null;
  let active = 0;
  const pendingReviews = new Set();
  const doctrineMarks = new Map();
  const identities = new Map();
  /** @type {Map<number, Set<number>|null>} null = all systems of the slot */
  const pendingSov = new Map();

  function metric(kind, name, v) {
    if (!telemetry || typeof telemetry[kind] !== "function") return;
    call(() => telemetry[kind](name, v), null);
  }

  function bump(name, n = 1) {
    if (!Object.prototype.hasOwnProperty.call(counters, name)) return;
    counters[name] += n;
    metric("count", `strategy.allianceFactions.${name}`, n);
  }

  const getter = (fn) => (typeof fn === "function" ? call(fn, null) : null);
  const population = () => getter(deps.getPopulation);
  const worldRepo = () => {
    const w = getter(deps.getWorld);
    return w && w.repository ? w.repository : null;
  };
  const stationRepo = () => {
    const st = getter(deps.getStations);
    return st && st.repository && typeof st.repository.retireStationInTx === "function" ? st.repository : null;
  };
  const fleetRepo = () => {
    const f = getter(deps.getFleets);
    return f && f.repository ? f.repository : null;
  };
  const treasury = () => getter(deps.getTreasury);
  const occupation = () => {
    const occ = getter(deps.getOccupation);
    if (!occ || typeof occ.abandonInTx !== "function") return null;
    return call(() => occ.getStatus().state, null) === "ready" ? occ : null;
  };
  const graph = () => {
    const g = deps.graph;
    const r = g && typeof g.getGraph === "function" ? call(() => g.getGraph(), null) : null;
    return r && r.ok === true && r.graph ? r.graph : null;
  };

  function runTx(label, fn) {
    let refusal = null;
    const tx = store.transaction(`strategy.allianceFactions.${label}`, (db) => {
      const r = fn(db);
      if (!r || r.ok !== true) {
        refusal = refusalOf(r) || { ok: false, reason: "NO_RESULT" };
        throw REFUSED;
      }
      return r;
    });
    if (tx.ok) return tx.value;
    if (tx.reason === "TX_ABORTED" && tx.error === REFUSED && refusal) return refusal;
    return { ok: false, reason: String(tx.reason || "TX_FAILED"), ...(tx.detail ? { detail: String(tx.detail) } : {}) };
  }

  const supply = createMineralSupply({ journal, runTx, cfg: cfg.mineralBuy || {}, stationRepo, treasury, bump });

  function readBindings() {
    const tx = store.transaction("strategy.allianceFactions.read", (db) => bindings.listInTx(db));
    return tx.ok ? tx.value : { ok: false, reason: String(tx.reason || "TX_FAILED") };
  }

  function ensureSlots() {
    return runTx("ensureSlots", (db) => bindings.ensureSlotsInTx(db));
  }

  const isLive = (b) => b.state === S.STATE.ACTIVE || b.state === S.STATE.DEACTIVATING;

  function refreshOverlay(list, stats) {
    const byAlliance = new Map();
    if (stats && Array.isArray(stats.alliances)) for (const a of stats.alliances) byAlliance.set(a.allianceId, a);
    const map = new Map();
    let linked = 0;
    for (const b of list) {
      if (!isLive(b) || !(b.allianceId > 0) || !(b.homeSystemId > 0) || !(b.regionId > 0)) continue;
      const a = byAlliance.get(b.allianceId) || null;
      const ally = a && Number.isSafeInteger(a.evejsAllianceId) && a.evejsAllianceId > 0 ? a.evejsAllianceId : 0;
      const corp = a && Number.isSafeInteger(a.evejsCorporationId) && a.evejsCorporationId > 0
        ? a.evejsCorporationId : 0;
      const both = ally > 0 && corp > 0;
      if (both) linked += 1;
      const identity = both ? `${corp}:${ally}` : "0:0";
      if ((identities.get(b.factionId) || "0:0") !== identity) pendingSov.set(b.factionId, null);
      identities.set(b.factionId, identity);
      map.set(b.factionId, { allianceId: b.allianceId, gen: b.gen, homeSystemId: b.homeSystemId,
        regionId: b.regionId, corporationId: both ? corp : null, evejsAllianceId: both ? ally : null,
        name: a && typeof a.name === "string" && a.name !== "" ? a.name : null });
    }
    for (const id of [...identities.keys()]) if (!map.has(id)) identities.delete(id);
    active = map.size;
    metric("gauge", "strategy.allianceFactions.active", active);
    metric("gauge", "strategy.allianceFactions.identityLinked", linked);
    const slots = strategy.allianceSlots;
    if (!slots || typeof slots.replace !== "function") return { ok: false, reason: "SLOTS_UNAVAILABLE" };
    return slots.replace(map);
  }

  function reconcile(list, stats, pop) {
    const live = new Map();
    for (const b of list) if (isLive(b) && b.allianceId > 0) live.set(b.allianceId, b);
    let bound = 0;
    let unbound = 0;
    for (const a of stats.alliances) {
      const b = live.get(a.allianceId);
      if (b) {
        const open = b.state === S.STATE.ACTIVE;
        if (a.factionId !== b.factionId || a.factionGen !== b.gen || (a.factionOpen === true) !== open) {
          const r = call(() => pop.bindFaction(a.allianceId, b.factionId, b.gen, open), null);
          if (r && r.ok === true && r.changed === true) bound += 1;
        }
      } else if (a.factionId !== 0) {
        const r = call(() => pop.unbindFaction(a.allianceId), null);
        if (r && r.ok === true && r.changed === true) unbound += 1;
      }
    }
    return { bound, unbound };
  }

  function homeCandidates(alliance, excluded) {
    const g = graph();
    if (!g) return [];
    const out = new Map();
    const nullsec = (id) => {
      const sys = g.getSystem(id);
      return Boolean(sys) && sys.secClass === NULLSEC;
    };
    for (const id of alliance.holdingSystemIds) {
      if (nullsec(id)) out.set(id, { systemId: id, holding: true, jumps: 0 });
    }
    const sources = alliance.holdingSystemIds.length > 0 ? [...alliance.holdingSystemIds]
      : alliance.executorRegionId > 0 ? [...g.getSystemsInRegion(alliance.executorRegionId)] : [];
    if (sources.length > 0) {
      const d = distancesFrom(g, sources, { maxJumps: cfg.homeMaxJumps, maxSystems: maxBfs, accept: nullsec });
      if (d && d.ok === true) {
        for (const [id, jumps] of d.dist) if (!out.has(id)) out.set(id, { systemId: id, holding: false, jumps });
      }
    }
    return rules.pickHome([...out.values()], excluded);
  }

  function excludedSystems() {
    const out = new Set();
    const core = call(() => getCoreIndex(config), null);
    if (core && core.systems) for (const id of core.systems.keys()) out.add(id);
    const reg = strategy.registry;
    const campaigns = reg && typeof reg.listCampaigns === "function" ? call(() => reg.listCampaigns(), []) : [];
    for (const c of campaigns || []) for (const id of c.systemIds || []) out.add(id);
    return out;
  }

  function freeHome(ranked) {
    const repo = worldRepo();
    if (!repo) return null;
    const g = graph();
    const tx = store.transaction("strategy.allianceFactions.homeRead", (db) => {
      for (const c of ranked) {
        const r = repo.getSystem(db, c.systemId);
        if (!r.ok || !r.system) continue;
        const s = r.system;
        if (s.occupationState !== STABLE || s.controllerFactionId !== null || s.occupierFactionId !== null
          || (s.homeFactionId !== null && s.homeFactionId !== undefined)) continue;
        const sys = g ? g.getSystem(c.systemId) : null;
        if (!sys || !(sys.regionId > 0)) continue;
        return { systemId: c.systemId, regionId: sys.regionId };
      }
      return null;
    });
    return tx.ok ? tx.value : null;
  }

  function activateTx(db, slot, alliance, home, now) {
    const gen = slot.gen + 1;
    const key = S.KEY.activate(slot.factionId, gen);
    const entry = strategy.registry.getFaction(slot.factionId);
    if (!entry) return { ok: false, reason: "UNKNOWN_SLOT" };
    const repo = worldRepo();
    if (!repo) return { ok: false, reason: "WORLD_UNAVAILABLE" };
    return journal.applyOnce(db, { key, aggregate: { type: AGGREGATE_TYPE, id: slot.factionId },
      eventType: "ALLIANCE_FACTION_ACTIVATED", payload: { factionId: slot.factionId, gen,
        allianceId: alliance.allianceId, homeSystemId: home.systemId } }, (inner) => {
      const b = bindings.applyInTx(inner, { factionId: slot.factionId, expectedVersion: slot.version, patch: { gen,
        state: S.STATE.ACTIVE, allianceId: alliance.allianceId, homeSystemId: home.systemId, regionId: home.regionId,
        reason: S.REASON.NONE, activatedAt: now, stateSince: now, lowSince: 0, sweptIsk: 0, refundIsk: 0,
        refundState: S.REFUND.NONE } }, `${key}:binding`);
      if (!b.ok) return refusalOf(b);
      const factions = strategy.repository;
      const fr = factions.getFaction(inner, slot.factionId);
      if (!fr.ok) return fr;
      const f = fr.record
        ? factions.applyFactionChange(inner, { factionId: slot.factionId, expectedVersion: fr.record.version,
          key: `${key}:faction`, reason: "ALLIANCE_ACTIVATE", at: now, patch: { status: "ACTIVE",
            homeSystemId: home.systemId, doctrineId: entry.doctrineId, frontLimit: 1 } })
        : factions.createFaction(inner, { factionId: slot.factionId, status: "ACTIVE", homeSystemId: home.systemId,
          doctrineId: entry.doctrineId, resourceUnits: 0, reserveUnits: 0, frontLimit: 1,
          registryVersion: strategy.registry.version.factions, createdAt: now, updatedAt: now },
        S.KEY.faction(slot.factionId));
      if (!f.ok) return f;
      const t = treasury();
      if (t && typeof t.seedAllianceInTx === "function") {
        const sd = t.seedAllianceInTx(inner, slot.factionId, now);
        if (!sd.ok && sd.reason !== "TREASURY_OFF") return sd;
      }
      const read = repo.getSystem(inner, home.systemId);
      if (!read.ok) return read;
      const sys = read.system;
      if (!sys || sys.occupationState !== STABLE || sys.controllerFactionId !== null
        || sys.occupierFactionId !== null) {
        return { ok: false, reason: "BUSY" };
      }
      const own = (sys.influence || []).find((i) => i.factionId === slot.factionId);
      const w = repo.applyChange(inner, { systemId: home.systemId, expectedVersion: sys.version,
        reason: "ALLIANCE_HOME", state: { controllerFactionId: slot.factionId, occupierFactionId: null,
          capturedAt: null, detachedSinceAt: null },
        influence: [{ factionId: slot.factionId, influenceScore: Math.max(own ? own.influenceScore : 0, baseline) }] },
      `${key}:world`);
      if (!w.ok) return w;
      const h = repo.setHomeInTx(inner, home.systemId, slot.factionId);
      if (!h.ok) return h;
      const st = stationRepo();
      if (st) {
        const hq = st.createStation(inner, { stationId: S.hqStationId(slot.factionId, home.systemId, gen),
          kind: "upwell", typeId: STRUCTURE_TYPE_IDS[HQ_FAMILY], structureFamily: HQ_FAMILY, systemId: home.systemId,
          ownerFactionId: slot.factionId, ownerCorporationId: slot.factionId, origin: HQ_ORIGIN, at: now },
        `${key}:hq`);
        if (!hq.ok) return hq;
      }
      return { ok: true, gen };
    });
  }

  function tryActivate(list, stats, now) {
    const gate = rules.activationGate(list, cfg, now);
    const boundIds = new Set(list.filter(isLive).map((b) => b.allianceId));
    const cands = rules.candidates(stats.alliances, cfg, now, boundIds);
    if (cands.length === 0) return null;
    if (!gate.ok) {
      bump(`refused.${gate.reason}`);
      return null;
    }
    const slot = rules.pickSlot(list, cfg, now);
    if (!slot) {
      bump("refused.noSlot");
      return null;
    }
    const excluded = excludedSystems();
    for (const alliance of cands) {
      const home = freeHome(homeCandidates(alliance, excluded));
      if (!home) {
        bump("refused.noHome");
        continue;
      }
      const r = runTx("activate", (db) => activateTx(db, slot, alliance, home, now));
      if (!r.ok) {
        const busy = r.reason === "BUSY";
        bump(busy ? "refused.homeBusy" : "refused.failed");
        lastRefusal = `activate ${slot.factionId}: ${r.reason}${r.detail ? ` ${r.detail}` : ""}`;
        log(`strategy: alliance faction ${slot.factionId} activation refused - ${r.reason}`);
        return null;
      }
      bump("activated");
      log(`strategy: alliance faction ${slot.factionId} gen ${slot.gen + 1} active for alliance `
        + `${alliance.allianceId} home ${home.systemId}`);
      return { slot: slot.factionId, gen: slot.gen + 1, allianceId: alliance.allianceId };
    }
    return null;
  }

  function lowStep(b, alliance, now) {
    const next = rules.lowSince(b, alliance, cfg, now);
    if (next === b.lowSince) return null;
    const key = next > 0 ? S.KEY.low(b.factionId, b.gen, next) : `${S.KEY.low(b.factionId, b.gen, b.lowSince)}:0`;
    return runTx("low", (db) => bindings.applyInTx(db, { factionId: b.factionId, expectedVersion: b.version,
      patch: { lowSince: next } }, key));
  }

  function deactivate(b, reason, now) {
    const key = S.KEY.deact(b.factionId, b.gen);
    const r = runTx("deactivate", (db) => {
      const u = bindings.applyInTx(db, { factionId: b.factionId, expectedVersion: b.version,
        patch: { state: S.STATE.DEACTIVATING, reason, stateSince: now } }, key);
      if (!u.ok) return u;
      if (u.duplicate) return u;
      const fr = strategy.repository.getFaction(db, b.factionId);
      if (!fr.ok) return fr;
      if (!fr.record || fr.record.status === "DORMANT") return { ok: true };
      return strategy.repository.applyFactionChange(db, { factionId: b.factionId,
        expectedVersion: fr.record.version, key: `${key}:faction`, reason: "ALLIANCE_DEACTIVATE", at: now,
        patch: { status: "DORMANT" } });
    });
    if (r.ok) {
      bump(`deactivated.${S.REASON_NAMES[reason]}`);
      log(`strategy: alliance faction ${b.factionId} gen ${b.gen} deactivating (${S.REASON_NAMES[reason]})`);
    }
    return r;
  }

  function capStep(b, now) {
    const repo = worldRepo();
    if (!repo) return null;
    const read = store.transaction("strategy.allianceFactions.capRead", (db) => {
      const c = repo.countControlledByFaction(db, b.factionId);
      const f = strategy.repository.getFaction(db, b.factionId);
      return { count: c.ok ? c.count : 0, record: f.ok ? f.record : null };
    });
    if (!read.ok || !read.value.record) return null;
    const limit = read.value.count >= cfg.maxSystems ? 0 : 1;
    const rec = read.value.record;
    if (rec.frontLimit === limit) return null;
    return runTx("cap", (db) => strategy.repository.applyFactionChange(db, { factionId: b.factionId,
      expectedVersion: rec.version, key: S.KEY.cap(b.factionId, b.gen, limit, rec.version), reason: "ALLIANCE_CAP",
      at: now, patch: { frontLimit: limit } }));
  }

  function disbandFleets(b) {
    const repo = fleetRepo();
    if (!repo) return { live: 0, disbanded: 0 };
    const read = store.transaction("strategy.allianceFactions.fleetRead", (db) => repo.listFleetsByFaction(db,
      b.factionId, { limit: maxRows, states: LIVE_FLEET_STATES }));
    const page = read.ok ? read.value : null;
    if (!page || page.ok !== true) return { live: 1, disbanded: 0 };
    let disbanded = 0;
    for (const fl of page.fleets) {
      if (fl.state !== "IDLE" || fl.operationId !== null || !(fl.currentSystemId > 0)) continue;
      const r = runTx("fleet", (db) => repo.disband(db, { fleetId: fl.fleetId, expectedVersion: fl.version,
        systemId: fl.currentSystemId, fleetRole: fl.fleetRole, allowRefitPending: true },
      S.KEY.fleet(b.factionId, b.gen, fl.fleetId)));
      if (r.ok) disbanded += 1;
    }
    if (disbanded > 0) bump("fleetsDisbanded", disbanded);
    return { live: page.fleets.length - disbanded, disbanded };
  }

  function releaseSystems(b, now) {
    const repo = worldRepo();
    const occ = occupation();
    if (!repo || !occ) return { controlled: 1, released: 0 };
    const read = store.transaction("strategy.allianceFactions.systemsRead", (db) => repo.listControlledByFaction(db,
      b.factionId, { limit: maxRows }));
    const page = read.ok ? read.value : null;
    if (!page || page.ok !== true) return { controlled: 1, released: 0 };
    let released = 0;
    for (const s of page.systems) {
      if (released >= cfg.releasePerStep) break;
      const r = runTx("release", (db) => {
        const a = occ.abandonInTx(db, { systemId: s.systemId, at: now, factionId: b.factionId, allowClaim: true },
          S.KEY.release(b.factionId, b.gen, s.systemId));
        if (!a.ok) return a;
        const h = repo.clearHomeInTx(db, s.systemId, b.factionId);
        if (!h.ok) return h;
        return a;
      });
      if (r.ok) released += 1;
      else if (!WAITING_RELEASE.includes(r.reason)) {
        lastRefusal = `release ${b.factionId} ${s.systemId}: ${r.reason}`;
      }
    }
    if (released > 0) bump("released", released);
    return { controlled: page.systems.length - released, released };
  }

  function readSlotStations(repo, slot) {
    if (typeof repo.listStationsOfFaction !== "function") return null;
    const read = store.transaction("strategy.allianceFactions.stationsRead", (db) => repo.listStationsOfFaction(db,
      slot, { states: LIVE_STATION_STATES }));
    const page = read.ok ? read.value : null;
    return page && page.ok === true ? page.records : null;
  }

  const hqIdOf = (b) => (b.homeSystemId > 0 ? S.hqStationId(b.factionId, b.homeSystemId, b.gen) : null);

  function retireStations(b, now) {
    const repo = stationRepo();
    if (!repo) return true;
    const live = readSlotStations(repo, b.factionId);
    if (live === null) return false;
    const hqId = hqIdOf(b);
    let left = 0;
    let retired = 0;
    for (const rec of live) {
      const key = rec.stationId === hqId ? S.KEY.hq(b.factionId, b.gen) : S.KEY.station(b.factionId, b.gen,
        rec.stationId);
      const r = runTx("station", (db) => repo.retireStationInTx(db, { stationId: rec.stationId,
        expectedVersion: rec.version, key, reason: "ALLIANCE_RETIRED", at: now }));
      if (r.ok === true && r.duplicate !== true) retired += 1;
      if (r.ok !== true) {
        left += 1;
        lastRefusal = `station ${b.factionId} ${rec.stationId}: ${r.reason}`;
      }
    }
    if (retired > 0) bump("stationsRetired", retired);
    return left === 0;
  }

  function openBuildsOf(slot) {
    const c = getter(deps.getConstruction);
    if (!c || typeof c.readOpen !== "function") return 0;
    const read = store.transaction("strategy.allianceFactions.buildsRead", (db) => c.readOpen(db, slot,
      { limit: 0 }));
    const r = read.ok ? read.value : null;
    if (r && r.ok === true) return r.truncated === true ? 1 : 0;
    if (r && r.reason === "CONSTRUCTION_UNAVAILABLE") return 0;
    lastRefusal = `builds ${slot}: ${(r && r.reason) || read.reason || "no result"}`;
    return 1;
  }

  /** @returns {{ok:boolean, reason?:string, duplicate?:boolean}|null} null = nothing to do */
  function doctrineStep(b, now) {
    const entry = strategy.registry.getFaction(b.factionId);
    if (!entry || typeof entry.doctrineId !== "string") return null;
    const mark = `${b.gen}:${entry.doctrineId}`;
    if (doctrineMarks.get(b.factionId) === mark) return null;
    const read = store.transaction("strategy.allianceFactions.doctrineRead", (db) => strategy.repository
      .getFaction(db, b.factionId));
    const fr = read.ok ? read.value : null;
    if (!fr || fr.ok !== true || !fr.record) return null;
    if (fr.record.doctrineId === entry.doctrineId) {
      doctrineMarks.set(b.factionId, mark);
      return null;
    }
    const r = runTx("doctrine", (db) => strategy.repository.applyFactionChange(db, { factionId: b.factionId,
      expectedVersion: fr.record.version, key: S.KEY.doctrine(b.factionId, b.gen, entry.doctrineId),
      reason: "ALLIANCE_DOCTRINE", at: now, patch: { doctrineId: entry.doctrineId } }));
    if (!r.ok) {
      lastRefusal = `doctrine ${b.factionId}: ${r.reason}`;
      return r;
    }
    doctrineMarks.set(b.factionId, mark);
    pendingReviews.add(b.factionId);
    if (r.duplicate !== true) {
      bump("doctrineSynced");
      log(`strategy: alliance faction ${b.factionId} gen ${b.gen} doctrine ${fr.record.doctrineId} -> `
        + `${entry.doctrineId}`);
    }
    return r;
  }

  function stationCorpStep(b, now) {
    const repo = stationRepo();
    if (!repo || typeof repo.setOwnerCorporationInTx !== "function") return null;
    const slots = strategy.allianceSlots;
    const bound = slots && typeof slots.bindingOf === "function" ? call(() => slots.bindingOf(b.factionId), null) : null;
    const target = bound && bound.corporationId > 0 ? bound.corporationId : b.factionId;
    const live = readSlotStations(repo, b.factionId);
    if (live === null) return null;
    const hqId = hqIdOf(b);
    let failed = 0;
    let changed = 0;
    for (const rec of live) {
      if (rec.ownerCorporationId === target) continue;
      const key = rec.stationId === hqId ? S.KEY.hqCorp(b.factionId, b.gen, target, rec.version)
        : S.KEY.stationCorp(b.factionId, b.gen, rec.stationId, target, rec.version);
      const r = runTx("stationCorp", (db) => repo.setOwnerCorporationInTx(db, { stationId: rec.stationId,
        expectedVersion: rec.version, ownerCorporationId: target, key, reason: "ALLIANCE_IDENTITY", at: now }));
      if (!r.ok) {
        failed += 1;
        lastRefusal = `stationCorp ${b.factionId} ${rec.stationId}: ${r.reason}`;
      } else if (!r.duplicate) changed += 1;
    }
    if (changed > 0) bump("stationCorpChanged", changed);
    return { ok: failed === 0, changed };
  }

  function requeueSov() {
    if (pendingSov.size === 0) return 0;
    const sov = getter(deps.getSovProjection);
    const repo = worldRepo();
    if (!sov || typeof sov.requestReproject !== "function" || !repo) return 0;
    let queued = 0;
    for (const [slot, only] of [...pendingSov]) {
      pendingSov.delete(slot);
      if (!identities.has(slot)) continue;
      let systemIds;
      if (only === null) {
        const read = store.transaction("strategy.allianceFactions.sovRead", (db) => repo.listControlledByFaction(db,
          slot, { limit: maxRows }));
        const page = read.ok ? read.value : null;
        if (!page || page.ok !== true) {
          if (!pendingSov.has(slot)) pendingSov.set(slot, only);
          continue;
        }
        systemIds = page.systems.map((s) => s.systemId);
      } else {
        systemIds = [...only];
      }
      const refused = new Set();
      for (const systemId of systemIds) {
        const q = call(() => sov.requestReproject(systemId, "ALLIANCE_IDENTITY"), null);
        if (q && q.ok === true) queued += 1;
        else refused.add(systemId);
      }
      if (refused.size > 0 && !pendingSov.has(slot)) pendingSov.set(slot, refused);
    }
    if (queued > 0) bump("sovRequeued", queued);
    return queued;
  }

  function countCleanupRows(db, slot) {
    let n = 0;
    for (const t of CLEANUP_TABLES) n += Number(db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE faction_id = ?`)
      .get(slot).n);
    n += Number(db.prepare("SELECT COUNT(*) AS n FROM world_war_pairs WHERE faction_lo = ? OR faction_hi = ?")
      .get(slot, slot).n);
    return n;
  }

  function clearHomesTx(db, factionId, limit) {
    const repo = worldRepo();
    if (!repo || typeof repo.listLostHome !== "function") return { ok: true, cleared: 0, more: false };
    const lh = repo.listLostHome(db, factionId, { limit });
    if (!lh.ok) return lh;
    for (const s of lh.systems) {
      const h = repo.clearHomeInTx(db, s.systemId, factionId);
      if (!h.ok) return h;
    }
    return { ok: true, cleared: lh.systems.length, more: lh.nextAfterSystemId !== null };
  }

  function pruneCleanupTx(db, factionId, now) {
    let budget = maxRows;
    for (const t of CLEANUP_TABLES) {
      if (budget <= 0) break;
      budget -= Number(db.prepare(`DELETE FROM ${t} WHERE faction_id = ? AND system_id IN (SELECT system_id FROM ${t}
        WHERE faction_id = ? ORDER BY system_id LIMIT ?)`).run(factionId, factionId, budget).changes);
    }
    if (budget > 0) {
      budget -= Number(db.prepare(`DELETE FROM world_war_pairs WHERE (faction_lo, faction_hi) IN (SELECT faction_lo,
        faction_hi FROM world_war_pairs WHERE faction_lo = ? OR faction_hi = ? ORDER BY faction_lo, faction_hi LIMIT ?)`)
        .run(factionId, factionId, budget).changes);
    }
    if (budget > 0) {
      const h = clearHomesTx(db, factionId, budget);
      if (!h.ok) return h;
      budget -= h.cleared;
    }
    for (const hook of retireHooks) {
      if (budget <= 0) break;
      const h = hook(db, factionId, now, budget);
      if (!h || h.ok !== true) return h || { ok: false, reason: "RETIRE_HOOK_FAILED" };
      budget -= Number(h.retired) || 0;
    }
    return { ok: true, pruned: maxRows - budget };
  }

  function settleTx(db, b, allianceActive, now) {
    const key = S.KEY.settle(b.factionId, b.gen);
    const t = treasury();
    let forfeitIsk = 0;
    let balance = 0;
    if (t && typeof t.forfeitAllInTx === "function") {
      const tr = t.forfeitAllInTx(db, { factionId: b.factionId, at: now, keepIsk: 0 }, `${key}:treasury`);
      if (!tr.ok && tr.reason !== "TREASURY_OFF") return tr;
      if (tr.ok) {
        forfeitIsk = tr.forfeitIsk;
        balance = tr.balanceIsk;
      }
    }
    const split = rules.refundSplit(balance, b.sweptIsk, allianceActive);
    forfeitIsk = Math.max(0, forfeitIsk - split.refund);
    let forfeitRu = 0;
    const fr = strategy.repository.getFaction(db, b.factionId);
    if (!fr.ok) return fr;
    if (fr.record && (fr.record.resourceUnits > 0 || fr.record.reserveUnits > 0)) {
      forfeitRu = fr.record.resourceUnits + fr.record.reserveUnits;
      const c = strategy.repository.applyFactionChange(db, { factionId: b.factionId,
        expectedVersion: fr.record.version, key: `${key}:faction`, reason: "ALLIANCE_SETTLE", at: now,
        deltas: { resourceUnits: -fr.record.resourceUnits, reserveUnits: -fr.record.reserveUnits } });
      if (!c.ok) return c;
    }
    const u = bindings.applyInTx(db, { factionId: b.factionId, expectedVersion: b.version, patch: {
      refundIsk: split.refund, refundState: split.refund > 0 ? S.REFUND.PENDING : S.REFUND.DONE } }, key);
    if (!u.ok) return u;
    return { ok: true, binding: u.binding || null, forfeitIsk, forfeitRu };
  }

  function retireTx(db, b, now) {
    const key = S.KEY.retire(b.factionId, b.gen);
    let budget = maxRows - countCleanupRows(db, b.factionId);
    if (budget < 0) return { ok: false, reason: "RETIRE_DEFERRED" };
    return journal.applyOnce(db, { key, aggregate: { type: AGGREGATE_TYPE, id: b.factionId },
      eventType: "ALLIANCE_FACTION_RETIRED", payload: { factionId: b.factionId, gen: b.gen } }, (inner) => {
      for (const t of CLEANUP_TABLES) inner.prepare(`DELETE FROM ${t} WHERE faction_id = ?`).run(b.factionId);
      inner.prepare("DELETE FROM world_war_pairs WHERE faction_lo = ? OR faction_hi = ?").run(b.factionId,
        b.factionId);
      const homes = clearHomesTx(inner, b.factionId, Math.max(1, budget));
      if (!homes.ok) return homes;
      budget -= homes.cleared;
      if (homes.more) return { ok: false, reason: "RETIRE_DEFERRED" };
      for (const hook of retireHooks) {
        if (budget < 1) return { ok: false, reason: "RETIRE_DEFERRED" };
        const h = hook(inner, b.factionId, now, budget);
        if (!h || h.ok !== true) return h || { ok: false, reason: "RETIRE_HOOK_FAILED" };
        budget -= Number(h.retired) || 0;
        if (h.remaining > 0) return { ok: false, reason: "RETIRE_DEFERRED" };
      }
      const cur = bindings.getInTx(inner, b.factionId).binding;
      if (!cur) return { ok: false, reason: "ROW_NOT_FOUND" };
      return bindings.applyInTx(inner, { factionId: b.factionId, expectedVersion: cur.version,
        patch: { state: S.STATE.RETIRED, stateSince: now, lowSince: 0 } }, `${key}:binding`);
    });
  }

  function finish(b, stats, now) {
    const alliance = stats.alliances.find((a) => a.allianceId === b.allianceId) || null;
    const allianceActive = Boolean(alliance && alliance.state === "ACTIVE");
    let settled = null;
    let retired = null;
    let lapsed = 0;
    let offer = null;
    const r = runTx("settle", (db) => {
      let cur = b;
      if (cur.refundState !== S.REFUND.DONE && cur.refundState !== S.REFUND.PENDING) {
        settled = settleTx(db, cur, allianceActive, now);
        if (!settled.ok) return settled;
        cur = bindings.getInTx(db, b.factionId).binding;
      }
      if (cur.refundState === S.REFUND.PENDING) {
        if (allianceActive) {
          offer = { allianceId: cur.allianceId, gen: cur.gen, isk: cur.refundIsk };
          return { ok: true };
        }
        const u = bindings.applyInTx(db, { factionId: cur.factionId, expectedVersion: cur.version,
          patch: { refundState: S.REFUND.DONE } }, S.KEY.refund(cur.factionId, cur.gen));
        if (!u.ok) return u;
        const credited = Boolean(alliance && alliance.factionId === cur.factionId && alliance.refundGen === cur.gen);
        if (!u.duplicate && !credited) lapsed = cur.refundIsk;
        cur = u.binding;
      }
      if (cur.refundState !== S.REFUND.DONE) return { ok: true };
      const rt = retireTx(db, cur, now);
      if (!rt.ok && refusalOf(rt).reason === "RETIRE_DEFERRED") {
        retired = { deferred: true };
        return { ok: true };
      }
      if (!rt.ok) return rt;
      retired = { deferred: false };
      return { ok: true };
    });
    if (!r.ok) {
      lastRefusal = `settle ${b.factionId}: ${r.reason}`;
      bump("failed");
      return false;
    }
    if (settled && settled.ok) {
      if (settled.forfeitIsk > 0) bump("forfeitIsk", settled.forfeitIsk);
      if (settled.forfeitRu > 0) bump("forfeitRu", settled.forfeitRu);
    }
    if (lapsed > 0) bump("forfeitIsk", lapsed);
    if (offer !== null) {
      const pop = population();
      const o = pop && typeof pop.offerRefund === "function"
        ? call(() => pop.offerRefund(offer.allianceId, offer.gen, offer.isk), null) : null;
      if (!o || o.ok !== true) lastRefusal = `refund ${b.factionId}: ${(o && o.reason) || "no result"}`;
    }
    if (retired && retired.deferred) bump("retireDeferred");
    if (retired && !retired.deferred) {
      bump("retired");
      log(`strategy: alliance faction ${b.factionId} gen ${b.gen} retired`);
      return true;
    }
    return false;
  }

  function stepDeactivation(b, stats, now) {
    const fleets = disbandFleets(b);
    const systems = releaseSystems(b, now);
    if (fleets.live > 0 || systems.controlled > 0) return false;
    const stationsGone = retireStations(b, now);
    if (!stationsGone || openBuildsOf(b.factionId) > 0) return false;
    const pruned = runTx("prune", (db) => pruneCleanupTx(db, b.factionId, now));
    if (!pruned.ok) {
      lastRefusal = `prune ${b.factionId}: ${pruned.reason}`;
      return false;
    }
    return finish(b, stats, now);
  }

  function enqueueReviews(list) {
    for (const slot of [...pendingReviews]) {
      const b = list.find((x) => x.factionId === slot);
      if (!b || b.state !== S.STATE.ACTIVE) {
        pendingReviews.delete(slot);
        continue;
      }
      const q = call(() => strategy.enqueueReview(slot), null);
      if (q && q.ok === true) {
        pendingReviews.delete(slot);
        continue;
      }
      log(`strategy: alliance faction ${slot} review not enqueued - ${(q && q.reason) || "no result"}, retry next check`);
    }
  }

  function check(nowArg) {
    if (stopped) return { ok: false, reason: "STOPPED" };
    const t0 = performance.now();
    const now = Number.isSafeInteger(nowArg) ? nowArg : clock.now();
    try {
      const pop = population();
      const stats = pop && typeof pop.allianceFactionStats === "function"
        ? call(() => pop.allianceFactionStats(), null) : null;
      if (!stats || stats.ok !== true) {
        bump("frozen");
        lastCheck = Object.freeze({ at: now, frozen: true, reason: (stats && stats.reason) || "POPULATION_NOT_RUNNING" });
        return { ok: true, frozen: true };
      }
      const listed = readBindings();
      if (!listed.ok) return listed;
      let list = listed.bindings;
      const byAlliance = new Map(stats.alliances.map((a) => [a.allianceId, a]));
      let changed = false;
      for (const b of list) {
        if (b.state === S.STATE.ACTIVE) {
          const alliance = byAlliance.get(b.allianceId) || null;
          const low = lowStep(b, alliance, now);
          const cur = low && low.ok && low.binding ? low.binding : b;
          const reason = rules.deactivationReason(cur, alliance, cfg, now);
          if (reason !== S.REASON.NONE) {
            if (deactivate(cur, reason, now).ok) changed = true;
          } else {
            capStep(cur, now);
          }
        } else if (b.state === S.STATE.DEACTIVATING) {
          if (stepDeactivation(b, stats, now)) changed = true;
        }
      }
      if (changed) {
        const again = readBindings();
        if (again.ok) list = again.bindings;
      }
      const activated = tryActivate(list, stats, now);
      if (activated) {
        const again = readBindings();
        if (again.ok) list = again.bindings;
        changed = true;
      }
      refreshOverlay(list, stats);
      for (const b of list) {
        if (b.state !== S.STATE.ACTIVE) continue;
        doctrineStep(b, now);
        stationCorpStep(b, now);
        supply.step(b, now);
      }
      requeueSov();
      const rec = reconcile(list, stats, pop);
      if (activated) pendingReviews.add(activated.slot);
      enqueueReviews(list);
      const ms = Math.round((performance.now() - t0) * MS_DECIMALS) / MS_DECIMALS;
      metric("observe", "strategy.allianceFactions.checkMs", ms);
      lastCheck = Object.freeze({ at: now, frozen: false, active, changed, bound: rec.bound, unbound: rec.unbound,
        ms });
      return { ok: true, frozen: false, active, activated: activated || null, bound: rec.bound,
        unbound: rec.unbound };
    } catch (err) {
      bump("failed");
      lastRefusal = `check threw: ${messageOf(err)}`;
      return { ok: false, reason: "CHECK_THREW", detail: messageOf(err) };
    }
  }

  function boot() {
    const e = ensureSlots();
    if (!e.ok) return e;
    const listed = readBindings();
    if (!listed.ok) return listed;
    const r = refreshOverlay(listed.bindings, null);
    return { ok: true, inserted: e.inserted, active, overlay: r && r.ok === true };
  }

  return Object.freeze({
    boot,
    check,
    listBindings: readBindings,
    getStatus: () => Object.freeze({ state: stopped ? "stopped" : "running", active,
      counters: Object.freeze({ ...counters }), lastCheck, lastRefusal }),
    isStopped: () => stopped,
    stop() {
      stopped = true;
    },
  });
}

module.exports = { createAllianceFactionsService, COUNTER_NAMES };
