"use strict";

const { createPoller } = require("../presence/poller");
const { SYNC_SOURCES, MAX_DETAIL_LENGTH } = require("./schema");
const { vcSpecs, popCorpSpec, popPilotSpec, freeCorpIdOfKey, VC_PREFIX, POP_PREFIX,
  FREE_ORG_PREFIX } = require("./sources");

const PHASE = Object.freeze({ IDLE: "IDLE", VC_ALLIANCES: "VC_ALLIANCES", VC_CORPS: "VC_CORPS",
  VC_CHARACTERS: "VC_CHARACTERS", VC_SWEEP: "VC_SWEEP", POP_CORPS: "POP_CORPS", POP_PILOTS: "POP_PILOTS",
  POP_SWEEP: "POP_SWEEP", PURGE: "PURGE" });
const STOP = "stop";
const NEXT = "next";
const MAX_PHASE_HOPS = 12;

const isId = (x) => Number.isSafeInteger(x) && x > 0;
const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL_LENGTH);

function freshCycle(now) {
  return { startedAt: now, workMs: 0, vc: null, vcCursor: 0, vcKeys: null, sweep: null, popCursor: 0,
    seenOrgs: new Set(), seenPilots: new Set(), graph: undefined,
    refused: Object.fromEntries(SYNC_SOURCES.map((s) => [s, false])),
    stats: { orgs: 0, pilots: 0, updated: 0, retired: 0, badSpec: 0, unnamed: 0, first: null } };
}

function createSync(deps) {
  const registry = deps.registry;
  const S = deps.settings;
  const clock = deps.clock;
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => Date.now();
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const maxOrgs = isId(deps.maxOrgs) ? deps.maxOrgs : S.importBatch;
  const importState = Object.fromEntries(SYNC_SOURCES.map((s) => [s, "pending"]));
  let stopped = false;
  let phase = PHASE.IDLE;
  let nextCycleAt = 0;
  let cyc = null;
  let finished = null;
  let cycles = 0;
  let lastCycleMs = 0;
  let lastBatchMs = 0;
  let maxBatchMs = 0;
  let seenPeak = 0;
  let detail = null;
  let popOwned = false;

  const owner = (name) => {
    const fn = deps[name];
    try {
      return typeof fn === "function" ? fn() || null : null;
    } catch (_err) {
      return null;
    }
  };

  function call(fn) {
    try {
      return fn();
    } catch (err) {
      return { ok: false, reason: "THREW", detail: messageOf(err) };
    }
  }

  function refuseSource(source, reason) {
    registry.note("sync.sourceRefused");
    cyc.refused[source] = true;
    detail = `${source}: ${String(reason || "REFUSED")}`.slice(0, MAX_DETAIL_LENGTH);
  }

  function failSource(source, r) {
    cyc.refused[source] = true;
    detail = `${source}: ${r.reason}${r.detail ? ` ${r.detail}` : ""}`.slice(0, MAX_DETAIL_LENGTH);
  }

  function account(r, table) {
    const st = cyc.stats;
    st[table] += r.inserted;
    st.updated += r.updated;
    st.badSpec += r.skipped;
    if (st.first === null && r.skippedDetail) st.first = r.skippedDetail;
  }

  function regionOf(systemId) {
    if (cyc.graph === undefined) {
      const facade = owner("getGraph");
      const g = facade && typeof facade.getGraph === "function" ? call(() => facade.getGraph()) : null;
      cyc.graph = g && g.ok === true && g.graph && typeof g.graph.getSystem === "function" ? g.graph : null;
    }
    if (cyc.graph === null) return undefined;
    const sys = call(() => cyc.graph.getSystem(systemId));
    return sys && isId(sys.regionId) ? sys.regionId : undefined;
  }

  function enrichment() {
    const bounty = owner("getBounty");
    const gangs = new Map();
    const gangFaction = (gangId) => {
      if (!gangs.has(gangId)) {
        const r = bounty && typeof bounty.gangFactionOf === "function" ? call(() => bounty.gangFactionOf(gangId)) : null;
        gangs.set(gangId, r && r.ok === true && r.found === true && isId(r.factionId) ? r.factionId : undefined);
      }
      return gangs.get(gangId);
    };
    const civilian = new Map();
    const hs = owner("getHighsecLife");
    const civ = hs && typeof hs.civilianHomes === "function" ? call(() => hs.civilianHomes()) : null;
    if (civ && civ.ok === true && Array.isArray(civ.rows)) {
      for (const row of civ.rows) civilian.set(row.slot, { regionId: row.regionId, systemId: row.systemId });
    }
    const free = new Map();
    const openFree = new Set();
    const fc = owner("getFreeCorps");
    const homes = fc && typeof fc.corpHomes === "function" ? call(() => fc.corpHomes(maxOrgs)) : null;
    if (homes && homes.ok === true && Array.isArray(homes.rows)) {
      for (const row of homes.rows) {
        openFree.add(row.corpId);
        const regionId = isId(row.homeSystemId) ? regionOf(row.homeSystemId) : undefined;
        if (regionId !== undefined) free.set(row.corpId, { regionId, systemId: row.homeSystemId });
      }
    }
    const homeOf = (kind, ownerId) => (kind === "civilian" ? civilian.get(ownerId)
      : kind === "free" ? free.get(ownerId) : undefined);
    return { gangFaction, homeOf, openFree, freeBindOnly: S.freeBindOnly === true };
  }

  function bindOnlyCorps(corporations, openFree) {
    let skipped = 0;
    const kept = corporations.filter((s) => {
      if (!s.orgKey.startsWith(FREE_ORG_PREFIX) || registry.hasKey("orgs", s.orgKey)) return true;
      if (openFree.has(freeCorpIdOfKey(s.orgKey))) return true;
      skipped += 1;
      return false;
    });
    if (skipped > 0) registry.note("sync.bindOnlySkipped", skipped);
    return kept;
  }

  function loadVc() {
    const vc = owner("getVirtualCorps");
    if (!vc || typeof vc.listImportRows !== "function") return "VIRTUAL_CORPS_UNAVAILABLE";
    const listed = call(() => vc.listImportRows());
    if (!listed || listed.ok !== true) return (listed && listed.reason) || "NO_RESULT";
    const enrich = enrichment();
    const specs = vcSpecs(listed, enrich);
    if (specs.homeMissing > 0) registry.note("sync.homeMissing", specs.homeMissing);
    if (enrich.freeBindOnly) specs.corporations = bindOnlyCorps(specs.corporations, enrich.openFree);
    const named = specs.characters.filter((s) => s.name !== undefined || registry.hasKey("pilots", s.identityKey));
    const unnamed = specs.characters.length - named.length;
    if (unnamed > 0) {
      registry.note("sync.unnamed", unnamed);
      cyc.stats.unnamed += unnamed;
      specs.characters = named;
    }
    cyc.vc = specs;
    cyc.vcCursor = 0;
    cyc.vcKeys = { orgs: new Set([...specs.alliances, ...specs.corporations].map((s) => s.orgKey)),
      pilots: new Set(specs.characters.map((s) => s.identityKey)) };
    return null;
  }

  function vcBatch(listName, next) {
    if (cyc.vc === null) {
      const refusal = loadVc();
      if (refusal !== null) {
        refuseSource("virtualCorps", refusal);
        phase = PHASE.POP_CORPS;
        return NEXT;
      }
    }
    const list = cyc.vc[listName];
    if (cyc.vcCursor >= list.length) {
      cyc.vcCursor = 0;
      phase = next;
      return NEXT;
    }
    const batch = list.slice(cyc.vcCursor, cyc.vcCursor + S.importBatch);
    cyc.vcCursor += batch.length;
    const pilotsList = listName === "characters";
    const r = pilotsList ? registry.syncPilots(batch) : registry.syncOrgs(batch);
    if (!r || r.ok !== true) {
      failSource("virtualCorps", r || { reason: "NO_RESULT" });
      phase = PHASE.POP_CORPS;
      return STOP;
    }
    account(r, pilotsList ? "pilots" : "orgs");
    return STOP;
  }

  function sweepBatch(source, next) {
    const sw = cyc.sweep;
    if (sw.orgAt >= sw.orgKeys.length && sw.pilotAt >= sw.pilotKeys.length) {
      cyc.sweep = null;
      if (sw.markDone !== false) importState[source] = "done";
      phase = next;
      return NEXT;
    }
    const orgKeys = sw.orgKeys.slice(sw.orgAt, sw.orgAt + S.importBatch);
    sw.orgAt += orgKeys.length;
    const pilotKeys = sw.pilotKeys.slice(sw.pilotAt, sw.pilotAt + S.importBatch - orgKeys.length);
    sw.pilotAt += pilotKeys.length;
    const r = registry.closeBatch({ orgKeys, pilotKeys });
    if (!r || r.ok !== true) {
      failSource(source, r || { reason: "NO_RESULT" });
      cyc.sweep = null;
      phase = next;
      return STOP;
    }
    cyc.stats.retired += r.closed + r.retired;
    return STOP;
  }

  function vcSweep() {
    if (cyc.sweep === null) {
      const orgKeys = registry.listKeys({ table: "orgs", prefix: VC_PREFIX }).filter((k) => !cyc.vcKeys.orgs.has(k)
        && !(S.freeBindOnly === true && k.startsWith(FREE_ORG_PREFIX)));
      const pilotKeys = registry.listKeys({ table: "pilots", prefix: VC_PREFIX })
        .filter((k) => !cyc.vcKeys.pilots.has(k));
      cyc.sweep = { orgKeys, pilotKeys, orgAt: 0, pilotAt: 0 };
      cyc.vc = null;
      cyc.vcKeys = null;
    }
    return sweepBatch("virtualCorps", PHASE.POP_CORPS);
  }

  function popOwner() {
    const o = owner("populationOwner");
    const w = o && typeof o.reconciled === "function" ? o : null;
    if (w !== null) popOwned = true;
    else if (popOwned) {
      popOwned = false;
      importState.population = "pending";
    }
    return w;
  }

  function popImportState() {
    const w = popOwner();
    if (w === null) return importState.population;
    return call(() => w.reconciled()) === true ? "done" : "pending";
  }

  function popPhase(handler) {
    return () => {
      if (popOwner() === null) return handler();
      cyc.sweep = null;
      cyc.popCursor = 0;
      cyc.seenOrgs = new Set();
      cyc.seenPilots = new Set();
      phase = PHASE.PURGE;
      return NEXT;
    };
  }

  function population(method) {
    const pop = owner("getPopulation");
    if (!pop || typeof pop[method] !== "function") {
      refuseSource("population", "POPULATION_UNAVAILABLE");
      phase = PHASE.PURGE;
      return null;
    }
    return pop;
  }

  function notePeak() {
    seenPeak = Math.max(seenPeak, cyc.seenOrgs.size + cyc.seenPilots.size);
  }

  function popCorps() {
    const pop = population("listAffiliationCorps");
    if (pop === null) return NEXT;
    const listed = call(() => pop.listAffiliationCorps(cyc.popCursor, S.importBatch));
    if (!listed || listed.ok !== true || !Array.isArray(listed.rows)) {
      refuseSource("population", (listed && listed.reason) || "NO_RESULT");
      phase = PHASE.PURGE;
      return NEXT;
    }
    const specs = listed.rows.map(popCorpSpec);
    let missing = 0;
    for (const s of specs) {
      cyc.seenOrgs.add(s.orgKey);
      if (s.homeRegionId === undefined) missing += 1;
    }
    if (missing > 0) registry.note("sync.homeMissing", missing);
    notePeak();
    cyc.popCursor = listed.nextAfter;
    if (listed.done === true) {
      cyc.popCursor = 0;
      phase = PHASE.POP_PILOTS;
    }
    if (specs.length === 0) return NEXT;
    const r = registry.syncOrgs(specs);
    if (!r || r.ok !== true) {
      failSource("population", r || { reason: "NO_RESULT" });
      phase = PHASE.PURGE;
      return STOP;
    }
    account(r, "orgs");
    return STOP;
  }

  function popPilots() {
    const pop = population("listAffiliations");
    if (pop === null) return NEXT;
    const needName = (identityKey) => !registry.hasKey("pilots", POP_PREFIX + identityKey);
    const listed = call(() => pop.listAffiliations(cyc.popCursor, S.importBatch, needName));
    if (!listed || listed.ok !== true || !Array.isArray(listed.rows)) {
      refuseSource("population", (listed && listed.reason) || "NO_RESULT");
      phase = PHASE.PURGE;
      return NEXT;
    }
    const specs = listed.rows.map((row) => popPilotSpec(row, regionOf));
    let missing = 0;
    for (const s of specs) {
      cyc.seenPilots.add(s.identityKey);
      if (s.homeRegionId === undefined) missing += 1;
    }
    if (missing > 0) registry.note("sync.homeMissing", missing);
    notePeak();
    cyc.popCursor = listed.nextAfter;
    if (listed.done === true) {
      cyc.popCursor = 0;
      phase = PHASE.POP_SWEEP;
    }
    if (specs.length === 0) return NEXT;
    const r = registry.syncPilots(specs);
    if (!r || r.ok !== true) {
      failSource("population", r || { reason: "NO_RESULT" });
      phase = PHASE.PURGE;
      return STOP;
    }
    account(r, "pilots");
    return STOP;
  }

  function popSweep() {
    if (cyc.sweep === null) {
      const activeOrgs = registry.listKeys({ table: "orgs", prefix: POP_PREFIX });
      const activePilots = registry.listKeys({ table: "pilots", prefix: POP_PREFIX });
      const orgKeys = activeOrgs.filter((k) => !cyc.seenOrgs.has(k));
      const pilotKeys = activePilots.filter((k) => !cyc.seenPilots.has(k));
      cyc.seenOrgs = new Set();
      cyc.seenPilots = new Set();
      const tooMany = (n, of) => n > 0 && n * 1000 > S.sweepMaxRetirePermille * of;
      const orgsRefused = tooMany(orgKeys.length, activeOrgs.length);
      const pilotsRefused = tooMany(pilotKeys.length, activePilots.length);
      const refused = [];
      if (orgsRefused) {
        registry.note("sync.sweepRefused");
        refused.push(`orgs ${orgKeys.length} of ${activeOrgs.length}`);
        log(`affiliation: population sweep refused for orgs - would close ${orgKeys.length} of ${activeOrgs.length}`);
      }
      if (pilotsRefused) {
        registry.note("sync.sweepRefused");
        refused.push(`pilots ${pilotKeys.length} of ${activePilots.length}`);
        log(`affiliation: population sweep refused for pilots - would retire ${pilotKeys.length} of `
          + `${activePilots.length}`);
      }
      if (refused.length > 0) detail = `population: sweep refused ${refused.join(", ")}`;
      if (orgsRefused && pilotsRefused) {
        phase = PHASE.PURGE;
        return NEXT;
      }
      cyc.sweep = { orgKeys: orgsRefused ? [] : orgKeys, pilotKeys: pilotsRefused ? [] : pilotKeys, orgAt: 0,
        pilotAt: 0, markDone: !pilotsRefused };
    }
    return sweepBatch("population", PHASE.PURGE);
  }

  function purge(now) {
    const r = registry.purgeBatch({ before: now - S.retiredRetentionMs, limit: S.importBatch,
      closedBefore: S.closedRetentionMs > 0 ? now - S.closedRetentionMs : null });
    if (r && r.ok === true && r.pilots + r.orgs > 0) return STOP;
    if (!r || r.ok !== true) detail = `purge: ${(r && r.reason) || "NO_RESULT"}`;
    const retry = SYNC_SOURCES.some((s) => cyc.refused[s] && importState[s] === "pending");
    nextCycleAt = cyc.startedAt + (retry ? S.importEveryMs : S.resyncEveryMs);
    finished = cyc;
    cyc = null;
    phase = PHASE.IDLE;
    return STOP;
  }

  function idle(now) {
    if (now < nextCycleAt) return STOP;
    cyc = freshCycle(now);
    phase = PHASE.VC_ALLIANCES;
    return NEXT;
  }

  const HANDLERS = Object.freeze({
    [PHASE.IDLE]: idle,
    [PHASE.VC_ALLIANCES]: () => vcBatch("alliances", PHASE.VC_CORPS),
    [PHASE.VC_CORPS]: () => vcBatch("corporations", PHASE.VC_CHARACTERS),
    [PHASE.VC_CHARACTERS]: () => vcBatch("characters", PHASE.VC_SWEEP),
    [PHASE.VC_SWEEP]: vcSweep,
    [PHASE.POP_CORPS]: popPhase(popCorps),
    [PHASE.POP_PILOTS]: popPhase(popPilots),
    [PHASE.POP_SWEEP]: popPhase(popSweep),
    [PHASE.PURGE]: purge,
  });

  function logCycle(c) {
    const st = c.stats;
    const refused = SYNC_SOURCES.filter((s) => c.refused[s]);
    log(`affiliation: sync cycle orgs+=${st.orgs} pilots+=${st.pilots} updated=${st.updated} retired=${st.retired} `
      + `badSpec=${st.badSpec}${st.first ? ` (first: ${st.first})` : ""}${st.unnamed > 0 ? ` unnamed=${st.unnamed}` : ""}`
      + `${refused.length > 0 ? ` refused=${refused.join(",")}` : ""} ms=${Math.round(c.workMs)}`);
  }

  function step() {
    if (stopped || registry.isStopped()) return;
    const t0 = nowMs();
    let worked = false;
    try {
      const now = clock.now();
      const startPhase = phase;
      for (let hop = 0; hop < MAX_PHASE_HOPS; hop += 1) {
        if (HANDLERS[phase](now) === STOP) break;
      }
      worked = finished !== null || startPhase !== PHASE.IDLE || phase !== PHASE.IDLE;
    } catch (err) {
      detail = messageOf(err);
      log(`affiliation: sync step failed - ${detail}`);
      if (cyc !== null) {
        nextCycleAt = cyc.startedAt + S.importEveryMs;
        finished = cyc;
      }
      cyc = null;
      phase = PHASE.IDLE;
    }
    const ms = Math.max(0, nowMs() - t0);
    if (worked) {
      lastBatchMs = ms;
      if (ms > maxBatchMs) maxBatchMs = ms;
    }
    if (cyc !== null) cyc.workMs += ms;
    if (finished !== null) {
      finished.workMs += ms;
      lastCycleMs = Math.round(finished.workMs);
      cycles += 1;
      logCycle(finished);
      finished = null;
    }
  }

  const poller = createPoller({ runPass: step, intervalMs: S.importEveryMs, now: () => clock.now(),
    setTimer: deps.setTimer, onError: (err) => log(`affiliation: sync pass threw - ${messageOf(err)}`) });

  function start() {
    return poller.start();
  }

  function stop() {
    stopped = true;
    poller.stop();
    cyc = null;
    phase = PHASE.IDLE;
  }

  function getStatus() {
    const state = stopped ? "stopped" : phase === PHASE.IDLE ? "idle" : "running";
    return { import: { ...importState, population: popImportState() }, sync: { state, phase, cycles, lastCycleMs,
      lastBatchMs, maxBatchMs, seenPeak, ...(detail !== null ? { detail } : {}),
      ...(S.freeBindOnly === true ? { freeBindOnly: true } : {}) } };
  }

  function importReady() {
    return { virtualCorps: importState.virtualCorps === "done", population: popImportState() === "done" };
  }

  return Object.freeze({ start, stop, step, getStatus, importReady });
}

module.exports = { createSync, SYNC_PHASES: PHASE };
