"use strict";

const { readAllSystems } = require("../world/readAllSystems");
const { defaultSetTimer } = require("../presence/poller");
const { buildSnapshot } = require("./snapshot");
const policy = require("./policy");
const { runPresentationPass, normalizePresentationConfig } = require("./presentation");
const { planCapture, normalizeCaptureConfig } = require("./capture");
const captureRepository = require("./captureRepository");
const contest = require("./contest");
const { createContestStore } = require("./contestStore");
const { createTaxIncome, normalizeIncomeConfig } = require("./taxIncome");
const { createAbortSentinel } = require("../persistence/store");

const NOT_OWNED = Object.freeze({ ok: false, allowed: false, rate: null, reason: "NOT_OWNED" });
const REBUILD_LABEL = "customsOffices.rebuild";
const CAPTURE_LABEL = "customsOffices.capture";
const CONTEST_LOAD_LABEL = "customsOffices.contest.load";
const CONTEST_FLUSH_LABEL = "customsOffices.contest.flush";
const INCOME_FLUSH_LABEL = "customsOffices.income.flush";
const COUNTER_NAMES = Object.freeze(["started", "completed", "cancelled", "restarted", "deferred"]);
const CAPTURE_ABORT = createAbortSentinel(CAPTURE_LABEL);
const CONTEST_ABORT = createAbortSentinel(CONTEST_FLUSH_LABEL);
const INCOME_ABORT = createAbortSentinel(INCOME_FLUSH_LABEL);
const CONTEST_EVENT_METRICS = Object.freeze([
  ["customsOffices.contest.reinforced", "REINFORCED"],
  ["customsOffices.contest.vulnerable", "VULNERABLE"],
  ["customsOffices.contest.repaired", "REPAIRED"],
  ["customsOffices.contest.lost", "LOST"],
  ["customsOffices.contest.reset", "RESET"],
  ["customsOffices.contest.untracked", "UNTRACKED"],
]);
const METRIC_BY_EVENT = new Map(CONTEST_EVENT_METRICS.map(([metricName, event]) => [event, metricName]));
const LOGGED_EVENTS = Object.freeze(new Set(["REINFORCED", "LOST"]));

function incomeFactionLookup(factions, cfg) {
  const index = policy.corporationFactionIndex(factions, cfg);
  return (corporationId) => index.get(Number(corporationId)) || null;
}

function createCustomsOfficesService(deps) {
  const d = deps || {};
  const cfg = policy.normalizeCustomsConfig(d.cfg);
  const now = typeof d.now === "function" ? d.now : () => Date.now();
  const setTimer = typeof d.setTimer === "function" ? d.setTimer : defaultSetTimer;
  const clearTimer = typeof d.clearTimer === "function" ? d.clearTimer
    : (handle) => { if (handle && typeof handle.cancel === "function") handle.cancel(); };
  const telemetry = d.telemetry || null;
  const logger = d.logger || null;
  const maxListLimit = Number.isSafeInteger(d.maxListLimit) && d.maxListLimit > 0 ? d.maxListLimit
    : policy.WORLD_LIST_LIMIT_DEFAULT;

  let owners = new Map();
  let started = false;
  let stopped = false;
  let timer = null;
  let lastRebuildAt = null;
  let lastError = null;
  let lastCounts = null;
  let overlay = null;
  let overlayReason = null;

  const captureCfg = normalizeCaptureConfig(d.captureCfg ? { capture: d.captureCfg } : d.cfg);
  const repo = d.captureRepository && typeof d.captureRepository.listInTx === "function"
    && typeof d.captureRepository.applyWritesInTx === "function" ? d.captureRepository : captureRepository;
  const capture = { pendingSystems: 0, conflicts: 0, writeFailed: 0, lastCounts: null, lastError: null,
    lastMs: null, claims: [] };

  const contestCfg = contest.normalizeContestConfig(d.contestCfg ? { contest: d.contestCfg } : d.cfg);
  const offices = createContestStore();
  const contestInfo = { ready: false, installed: null, reason: null, flushFailed: 0, lastFlushAt: null,
    lastFlushMs: null, lastError: null, skipped: 0 };
  let contestTimer = null;

  const skyhookCfg = policy.normalizeSkyhookConfig(d.skyhookCfg ? { skyhook: d.skyhookCfg } : d.cfg);
  const skyhook = { installed: null, reason: null };

  const incomeCfg = normalizeIncomeConfig(d.incomeCfg ? { income: d.incomeCfg } : d.cfg);
  const factionOfCorporation = typeof d.factionOfCorporation === "function" ? d.factionOfCorporation
    : incomeFactionLookup(d.factions, cfg);
  const tax = createTaxIncome({ cfg: incomeCfg, factionOfCorporation, now, telemetry });
  const incomeInfo = { installed: null, reason: null, flushFailed: 0, lastFlushAt: null, lastFlushMs: null,
    lastError: null };
  let incomeTimer = null;

  const presentationCfg = normalizePresentationConfig(d.presentationCfg);
  const customsScene = d.customsScene && typeof d.customsScene.applySceneOwners === "function" ? d.customsScene
    : null;
  const knownOwnerIds = d.knownOwnerIds instanceof Set ? d.knownOwnerIds : new Set();
  let presentationTimer = null;
  let cursor = 0;
  const pres = { passes: 0, failed: 0, updated: 0, broadcasts: 0, foreign: 0, lastPassAt: null, lastPassMs: null,
    lastError: null, restored: null };

  const metric = (kind, name, value) => {
    try {
      if (telemetry && typeof telemetry[kind] === "function") telemetry[kind](name, value);
    } catch (_err) {
    }
  };
  const count = (name) => metric("count", name, 1);

  function readRows() {
    if (!d.store || typeof d.store.transaction !== "function" || !d.worldRepository) {
      return { ok: false, reason: "NO_STORE" };
    }
    const tx = readAllSystems(d.store, d.worldRepository, { label: REBUILD_LABEL, maxListLimit, includeInfluence: false });
    if (!tx || tx.ok !== true) return { ok: false, reason: (tx && tx.reason) || "TX_FAILED" };
    const page = tx.value;
    if (!page || page.ok !== true) return { ok: false, reason: (page && page.reason) || "READ_FAILED" };
    return { ok: true, rows: page.systems };
  }

  function storeRowLimit() {
    const limits = d.store && d.store.limits;
    const n = limits && limits.maxRowsPerTransaction;
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }

  function captureWriteCap() {
    const rows = storeRowLimit();
    return rows !== null && rows < captureCfg.maxWrites ? rows : captureCfg.maxWrites;
  }

  function captureFailed(reason) {
    capture.writeFailed += 1;
    capture.lastError = reason;
    count("customsOffices.capture.writeFailed");
    logger?.log?.(`[customsOffices] capture write failed: ${reason}`);
  }

  function captureOwners(derived) {
    const t0 = now();
    let before = null;
    let plan = null;
    let applied = null;
    let refusal = null;
    const tx = d.store.transaction(CAPTURE_LABEL, (db) => {
      const listed = repo.listInTx(db);
      if (!listed || listed.ok !== true) {
        refusal = (listed && listed.reason) || "LIST_FAILED";
        throw CAPTURE_ABORT;
      }
      before = listed.rows;
      plan = planCapture({ derived, rows: before, now: t0, cfg: { ...captureCfg, maxWrites: captureWriteCap() } });
      applied = repo.applyWritesInTx(db, plan.writes, t0);
      if (!applied || applied.ok !== true) {
        refusal = (applied && applied.reason) || "APPLY_FAILED";
        throw CAPTURE_ABORT;
      }
      return true;
    });
    let effective;
    if (tx && tx.ok === true && applied && applied.ok === true) {
      effective = plan.effective;
      capture.pendingSystems = plan.pendingSystems;
      capture.claims = plan.claims;
      capture.lastCounts = Object.freeze({ ...plan.counts });
      capture.lastError = null;
      for (const name of COUNTER_NAMES) {
        if (plan.counts[name] > 0) metric("count", `customsOffices.capture.${name}`, plan.counts[name]);
      }
      if (applied.conflicts > 0) {
        capture.conflicts += applied.conflicts;
        metric("count", "customsOffices.capture.conflicts", applied.conflicts);
      }
    } else {
      captureFailed(refusal || (tx && tx.reason) || "TX_FAILED");
      if (before) {
        const held = planCapture({ derived, rows: before, now: t0, cfg: { ...captureCfg, maxWrites: 0 } });
        effective = held.effective;
        capture.pendingSystems = held.pendingSystems;
        capture.claims = held.claims;
      } else {
        effective = owners;
      }
    }
    capture.lastMs = Math.max(0, now() - t0);
    metric("observe", "customsOffices.capture.ms", capture.lastMs);
    metric("gauge", "customsOffices.capture.pendingSystems", capture.pendingSystems);
    return effective;
  }

  function rebuild() {
    const t0 = now();
    let result;
    try {
      const read = readRows();
      if (!read.ok) {
        result = { ok: false, reason: read.reason };
      } else {
        const snap = buildSnapshot({ rows: read.rows, graph: d.graph, factionById: d.factionById, cfg });
        owners = captureCfg.enabled === true ? captureOwners(snap.owners) : snap.owners;
        lastCounts = Object.freeze({ ...snap.counts });
        result = { ok: true };
      }
    } catch (err) {
      result = { ok: false, reason: `REBUILD_THREW: ${err && err.message}` };
    }
    const ms = Math.max(0, now() - t0);
    if (result.ok) {
      lastRebuildAt = now();
      lastError = null;
      count("customsOffices.rebuild");
      metric("observe", "customsOffices.rebuildMs", ms);
      metric("gauge", "customsOffices.ownedSystems", owners.size);
    } else {
      lastError = result.reason;
      count("customsOffices.rebuildFailed");
      logger?.log?.(`[customsOffices] rebuild failed: ${result.reason}`);
    }
    return { ...result, ms };
  }

  function schedule(delayMs) {
    if (stopped) return;
    timer = setTimer(() => {
      timer = null;
      if (stopped) return;
      rebuild();
      schedule(cfg.refreshMs);
    }, delayMs);
  }

  function isActive() {
    return started && !stopped && cfg.enabled === true;
  }

  function presentationPass(restore) {
    if (!customsScene) return { ok: false, reason: "SEAM_UNAVAILABLE" };
    const t0 = now();
    let r;
    try {
      r = runPresentationPass({ scenes: customsScene, lookup: lookupSystem, knownOwnerIds, cfg: presentationCfg,
        cursor, restore: restore === true });
    } catch (err) {
      r = { ok: false, reason: `PASS_THREW: ${err && err.message}` };
    }
    const ms = Math.max(0, now() - t0);
    pres.lastPassMs = ms;
    metric("observe", "customsOffices.presentation.passMs", ms);
    if (!r || r.ok !== true) {
      pres.failed += 1;
      pres.lastError = (r && r.reason) || "NO_RESULT";
      count("customsOffices.presentation.failed");
      logger?.log?.(`[customsOffices] presentation pass failed: ${pres.lastError}`);
      return { ok: false, reason: pres.lastError };
    }
    if (restore !== true) cursor = r.nextCursor;
    pres.passes += 1;
    pres.lastPassAt = now();
    pres.lastError = r.failed > 0 ? `SCENES_FAILED: ${r.failed}` : null;
    pres.updated += r.updated;
    pres.broadcasts += r.broadcasts;
    pres.foreign = r.foreign;
    if (r.updated > 0) metric("count", "customsOffices.presentation.updated", r.updated);
    if (r.failed > 0) metric("count", "customsOffices.presentation.failed", r.failed);
    return r;
  }

  function schedulePresentation(delayMs) {
    if (stopped || !customsScene) return;
    presentationTimer = setTimer(() => {
      presentationTimer = null;
      if (stopped) return;
      presentationPass(false);
      schedulePresentation(presentationCfg.presentationRefreshMs);
    }, delayMs);
  }

  function getPresentation() {
    return Object.freeze({
      enabled: customsScene !== null,
      refreshMs: presentationCfg.presentationRefreshMs,
      maxScenesPerPass: presentationCfg.maxScenesPerPass,
      ...pres,
    });
  }

  function cancel(handle) {
    if (!handle) return;
    try {
      clearTimer(handle);
    } catch (_err) {
    }
  }

  function lookupSystem(systemId) {
    if (!isActive()) return null;
    return owners.get(Number(systemId)) || null;
  }

  function contestOwnerOf(systemId, officeId) {
    const owner = lookupSystem(systemId);
    if (owner || lastRebuildAt !== null || !isActive()) return owner;
    const st = offices.get(Number(officeId));
    if (!st || st.phase === contest.PHASE.LOST || st.systemId !== Number(systemId)) return null;
    return Object.freeze({ systemId: st.systemId, factionId: st.ownerFactionId, corporationId: st.ownerCorporationId });
  }

  function readStanding(characterId, factionId) {
    if (!Number.isSafeInteger(characterId) || characterId <= 0) return 0;
    let read = null;
    try {
      read = typeof d.readCharacterStanding === "function" ? d.readCharacterStanding(characterId, factionId) : null;
    } catch (_err) {
      read = null;
    }
    if (!read || read.ok !== true || typeof read.standing !== "number" || !Number.isFinite(read.standing)) {
      count("customsOffices.standingReadFailed");
      return 0;
    }
    return read.standing;
  }

  function taxFor(systemId, characterId) {
    const owner = lookupSystem(systemId);
    if (!owner) return NOT_OWNED;
    count("customsOffices.tax.queries");
    const standing = readStanding(Number(characterId), owner.factionId);
    const res = policy.taxFor({ ownerKind: owner.ownerKind, standing, cfg });
    if (!res.allowed) count("customsOffices.tax.denied");
    return { ok: true, allowed: res.allowed, rate: res.rate };
  }

  function contestActive() {
    return isActive() && contestCfg.enabled === true && contestInfo.ready === true;
  }

  function contestEvents(events, office) {
    for (const event of events || []) {
      const metricName = METRIC_BY_EVENT.get(event);
      if (metricName) metric("count", metricName, 1);
      if (LOGGED_EVENTS.has(event)) {
        logger?.log?.(`[customsOffices] office ${office.officeId} in system ${office.systemId}: ${event}`);
      }
    }
  }

  function contestFailed(err) {
    count("customsOffices.contest.error");
    contestInfo.lastError = `CONTEST_THREW: ${err && err.message}`;
  }

  function contestOnHit(input) {
    try {
      const { office, owner, before, after } = input || {};
      if (!office || !Number.isSafeInteger(office.officeId)) return { ok: false, reason: "CONTEST_INVALID_INPUT" };
      const state = offices.get(office.officeId);
      const r = contest.onHit({ state, office, owner, before, after, now: now(), cfg: contestCfg,
        tracked: offices.tracked() });
      if (!r || r.ok !== true) return r || { ok: false, reason: "NO_RESULT" };
      const next = r.next !== state ? offices.put(office.officeId, r.next) : state;
      contestEvents(r.events, office);
      if (r.verdict === contest.VERDICT.HOLD) count("customsOffices.contest.held");
      metric("gauge", "customsOffices.contest.tracked", offices.tracked());
      return { ok: true, verdict: r.verdict, held: next && next.heldCondition ? next.heldCondition : null };
    } catch (err) {
      contestFailed(err);
      return { ok: false, reason: "CONTEST_THREW" };
    }
  }

  function contestOnDestroyed(input) {
    try {
      const { office, owner } = input || {};
      if (!office || !Number.isSafeInteger(office.officeId)) return { ok: false, reason: "CONTEST_INVALID_INPUT" };
      const state = offices.get(office.officeId);
      const r = contest.onDestroyed({ state, office, owner, now: now() });
      if (!r || r.ok !== true) return r || { ok: false, reason: "NO_RESULT" };
      if (r.next !== state) offices.put(office.officeId, r.next);
      contestEvents(r.events, office);
      metric("gauge", "customsOffices.contest.tracked", offices.tracked());
      return { ok: true };
    } catch (err) {
      contestFailed(err);
      return { ok: false, reason: "CONTEST_THREW" };
    }
  }

  function flushContest() {
    if (offices.pending() === 0) return { ok: true, written: 0 };
    if (!d.store || typeof d.store.transaction !== "function") return { ok: false, reason: "NO_STORE" };
    const t0 = now();
    let flushed = null;
    const tx = d.store.transaction(CONTEST_FLUSH_LABEL, (db) => {
      flushed = offices.flushInTx(db, t0, storeRowLimit());
      if (!flushed || flushed.ok !== true) throw CONTEST_ABORT;
      return true;
    });
    contestInfo.lastFlushMs = Math.max(0, now() - t0);
    metric("observe", "customsOffices.contest.flushMs", contestInfo.lastFlushMs);
    if (tx && tx.ok === true && flushed && flushed.ok === true) {
      offices.markFlushed(flushed.ids);
      contestInfo.lastFlushAt = t0;
      return { ok: true, written: flushed.ids.length };
    }
    const reason = (flushed && flushed.ok !== true && flushed.reason) || (tx && tx.reason) || "TX_FAILED";
    contestInfo.flushFailed += 1;
    contestInfo.lastError = reason;
    count("customsOffices.contest.flushFailed");
    logger?.log?.(`[customsOffices] contest flush failed: ${reason}`);
    return { ok: false, reason };
  }

  function drainContest() {
    const limit = storeRowLimit();
    const rounds = limit === null ? 1 : Math.ceil(offices.pending() / limit);
    for (let i = 0; i < rounds && offices.pending() > 0; i += 1) {
      const r = flushContest();
      if (!r || r.ok !== true || r.written === 0) return r;
    }
    return { ok: true, remaining: offices.pending() };
  }

  function contestPass() {
    const t0 = now();
    try {
      const ownerOf = isActive() && lastRebuildAt !== null ? lookupSystem : null;
      const r = contest.sweep({ states: offices.values(), ownerOf, now: t0, cfg: contestCfg });
      for (const c of r.ok === true ? r.changes : []) {
        const state = offices.get(c.officeId);
        offices.put(c.officeId, c.next);
        contestEvents(c.events, state || c.next);
      }
    } catch (err) {
      contestFailed(err);
    }
    metric("gauge", "customsOffices.contest.tracked", offices.tracked());
    return flushContest();
  }

  function scheduleContest(delayMs) {
    if (stopped) return;
    contestTimer = setTimer(() => {
      contestTimer = null;
      if (stopped) return;
      contestPass();
      scheduleContest(contestCfg.flushMs);
    }, delayMs);
  }

  function startContest() {
    if (typeof d.installDamage !== "function") {
      contestInfo.reason = "SEAM_UNAVAILABLE";
      return;
    }
    if (!d.store || typeof d.store.transaction !== "function") {
      contestInfo.reason = "NO_STORE";
      return;
    }
    let loaded = null;
    const tx = d.store.transaction(CONTEST_LOAD_LABEL, (db) => {
      loaded = offices.loadInTx(db);
      if (!loaded || loaded.ok !== true) throw CONTEST_ABORT;
      return true;
    });
    if (!tx || tx.ok !== true || !loaded || loaded.ok !== true) {
      const reason = (loaded && loaded.ok !== true && loaded.reason) || (tx && tx.reason) || "TX_FAILED";
      contestInfo.reason = `LOAD_FAILED: ${reason}`;
      count("customsOffices.contest.error");
      logger?.log?.(`[customsOffices] contest load failed: ${reason}`);
      return;
    }
    contestInfo.skipped = loaded.skipped;
    contestInfo.ready = true;
    let r;
    try {
      r = d.installDamage(Object.freeze({ isActive: contestActive, ownerOf: contestOwnerOf, onHit: contestOnHit,
        onDestroyed: contestOnDestroyed }));
    } catch (err) {
      r = { ok: false, reason: `INSTALL_THREW: ${err && err.message}` };
    }
    if (!r || r.ok !== true) {
      contestInfo.ready = false;
      contestInfo.reason = (r && r.reason) || "NO_RESULT";
      logger?.log?.(`[customsOffices] contest not installed: ${contestInfo.reason}`);
      return;
    }
    contestInfo.installed = r;
    metric("gauge", "customsOffices.contest.tracked", offices.tracked());
    scheduleContest(contestCfg.flushMs);
  }

  function stopContest() {
    cancel(contestTimer);
    contestTimer = null;
    const handle = contestInfo.installed;
    if (!handle) return;
    drainContest();
    contestInfo.installed = null;
    contestInfo.ready = false;
    if (typeof handle.uninstall === "function") {
      try {
        handle.uninstall();
      } catch (err) {
        logger?.log?.(`[customsOffices] contest uninstall failed: ${err && err.message}`);
      }
    }
  }

  function getContestStatus() {
    return Object.freeze({
      enabled: contestCfg.enabled === true,
      installed: contestInfo.installed !== null,
      reason: contestInfo.reason,
      reinforceShield: contestCfg.reinforceShield,
      flushMs: contestCfg.flushMs,
      maxTrackedOffices: contestCfg.maxTrackedOffices,
      tracked: offices.tracked(),
      offices: offices.size(),
      pendingWrites: offices.pending(),
      skippedRows: contestInfo.skipped,
      flushFailed: contestInfo.flushFailed,
      lastFlushAt: contestInfo.lastFlushAt,
      lastFlushMs: contestInfo.lastFlushMs,
      lastError: contestInfo.lastError,
    });
  }

  function uninstallHandle(handle, what) {
    if (!handle || typeof handle.uninstall !== "function") return;
    try {
      handle.uninstall();
    } catch (err) {
      logger?.log?.(`[customsOffices] ${what} uninstall failed: ${err && err.message}`);
    }
  }

  const skyhookActive = () => isActive() && skyhookCfg.blockOnLneOffice === true && skyhook.installed !== null;

  function startSkyhookGuard() {
    if (typeof d.installSkyhookGuard !== "function") {
      skyhook.reason = "SEAM_UNAVAILABLE";
      return;
    }
    let r;
    try {
      r = d.installSkyhookGuard(Object.freeze({ isActive: skyhookActive, ownerOf: lookupSystem }));
    } catch (err) {
      r = { ok: false, reason: `INSTALL_THREW: ${err && err.message}` };
    }
    if (r && r.ok === true) {
      skyhook.installed = r;
      return;
    }
    skyhook.reason = (r && r.reason) || "NO_RESULT";
    logger?.log?.(`[customsOffices] skyhook guard not installed: ${skyhook.reason}`);
  }

  function stopSkyhookGuard() {
    const handle = skyhook.installed;
    skyhook.installed = null;
    uninstallHandle(handle, "skyhook guard");
  }

  const incomeActive = () => isActive() && incomeCfg.enabled === true && incomeInfo.installed !== null;

  function noteSettled(settled) {
    if (!incomeActive()) return { ok: true, queued: false, reason: "INACTIVE" };
    return tax.noteSettled(settled);
  }

  function readTreasury() {
    if (typeof d.getTreasury !== "function") return null;
    try {
      return d.getTreasury() || null;
    } catch (_err) {
      return null;
    }
  }

  function flushIncome() {
    if (tax.pending() === 0) return { ok: true, written: 0 };
    if (!d.store || typeof d.store.transaction !== "function") return { ok: false, reason: "NO_STORE" };
    const treasury = readTreasury();
    const t0 = now();
    let flushed = null;
    const tx = d.store.transaction(INCOME_FLUSH_LABEL, (db) => {
      flushed = tax.flushInTx(db, treasury, storeRowLimit());
      if (!flushed || flushed.ok !== true) throw INCOME_ABORT;
      return true;
    });
    incomeInfo.lastFlushMs = Math.max(0, now() - t0);
    metric("observe", "customsOffices.income.flushMs", incomeInfo.lastFlushMs);
    if (tx && tx.ok === true && flushed && flushed.ok === true) {
      tax.markFlushed(flushed);
      incomeInfo.lastFlushAt = t0;
      incomeInfo.lastError = null;
      return { ok: true, written: flushed.taken };
    }
    const reason = (flushed && flushed.ok !== true && flushed.reason) || (tx && tx.reason) || "TX_FAILED";
    incomeInfo.flushFailed += 1;
    incomeInfo.lastError = reason;
    count("customsOffices.income.flushFailed");
    logger?.log?.(`[customsOffices] tax income flush failed: ${reason}`);
    return { ok: false, reason };
  }

  function drainIncome() {
    const batch = Math.max(1, tax.batchSize(storeRowLimit()));
    const rounds = Math.ceil(tax.pending() / batch);
    for (let i = 0; i < rounds && tax.pending() > 0; i += 1) {
      const r = flushIncome();
      if (!r || r.ok !== true || r.written === 0) return r;
    }
    return { ok: true, remaining: tax.pending() };
  }

  function scheduleIncome(delayMs) {
    if (stopped) return;
    incomeTimer = setTimer(() => {
      incomeTimer = null;
      if (stopped) return;
      flushIncome();
      scheduleIncome(incomeCfg.flushMs);
    }, delayMs);
  }

  function startIncome() {
    if (typeof d.installTaxIncome !== "function") {
      incomeInfo.reason = "SEAM_UNAVAILABLE";
      return;
    }
    let r;
    try {
      r = d.installTaxIncome(Object.freeze({ isActive: incomeActive, noteSettled }));
    } catch (err) {
      r = { ok: false, reason: `INSTALL_THREW: ${err && err.message}` };
    }
    if (!r || r.ok !== true) {
      incomeInfo.reason = (r && r.reason) || "NO_RESULT";
      logger?.log?.(`[customsOffices] tax income not installed: ${incomeInfo.reason}`);
      return;
    }
    incomeInfo.installed = r;
    scheduleIncome(incomeCfg.flushMs);
  }

  function stopIncome() {
    cancel(incomeTimer);
    incomeTimer = null;
    const handle = incomeInfo.installed;
    if (!handle) return;
    incomeInfo.installed = null;
    uninstallHandle(handle, "tax income");
    drainIncome();
  }

  function getIncomeStatus() {
    return Object.freeze({
      enabled: incomeCfg.enabled === true,
      installed: incomeInfo.installed !== null,
      reason: incomeInfo.reason,
      flushFailed: incomeInfo.flushFailed,
      lastFlushAt: incomeInfo.lastFlushAt,
      lastFlushMs: incomeInfo.lastFlushMs,
      lastError: incomeInfo.lastError,
      ...tax.getStatus(),
    });
  }

  const service = {
    start() {
      if (started || stopped) return;
      started = true;
      if (typeof d.installOverlay === "function") {
        try {
          const r = d.installOverlay(Object.freeze({ lookupSystem, taxFor, isActive }));
          if (r && r.ok === true) overlay = r;
          else overlayReason = (r && r.reason) || "NO_RESULT";
        } catch (err) {
          overlayReason = `INSTALL_THREW: ${err && err.message}`;
        }
        if (overlayReason) logger?.log?.(`[customsOffices] overlay not installed: ${overlayReason}`);
      }
      if (contestCfg.enabled === true) startContest();
      if (skyhookCfg.blockOnLneOffice === true) startSkyhookGuard();
      if (incomeCfg.enabled === true) startIncome();
      schedule(cfg.startDelayMs);
      schedulePresentation(presentationCfg.presentationRefreshMs);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      cancel(timer);
      timer = null;
      cancel(presentationTimer);
      presentationTimer = null;
      if (started && customsScene) {
        const r = presentationPass(true);
        pres.restored = r.ok === true ? r.updated : null;
      }
      stopContest();
      stopSkyhookGuard();
      stopIncome();
      if (overlay && typeof overlay.uninstall === "function") {
        try {
          overlay.uninstall();
        } catch (err) {
          logger?.log?.(`[customsOffices] overlay uninstall failed: ${err && err.message}`);
        }
      }
      overlay = null;
    },
    rebuild,
    presentationPass: () => presentationPass(false),
    lookupSystem,
    taxFor,
    isActive,
    listOwners: () => [...owners.values()],
    listClaims: () => [...capture.claims],
    listContestOffices: () => [...offices.values()],
    contestPass,
    flushIncome,
    getPresentation,
    getStatus: () => Object.freeze({
      active: isActive(),
      ownedSystems: owners.size,
      lastRebuildAt,
      lastError,
      counts: lastCounts,
      overlayInstalled: overlay !== null,
      overlayReason,
      presentation: getPresentation(),
      capture: Object.freeze({
        enabled: captureCfg.enabled === true,
        holdMs: captureCfg.holdMs,
        claimMs: captureCfg.claimMs,
        maxWritesPerRebuild: captureCfg.maxWrites,
        effectiveMaxWrites: captureWriteCap(),
        pendingSystems: capture.pendingSystems,
        conflicts: capture.conflicts,
        writeFailed: capture.writeFailed,
        counts: capture.lastCounts,
        lastError: capture.lastError,
        lastMs: capture.lastMs,
      }),
      contest: getContestStatus(),
      skyhook: Object.freeze({ blockOnLneOffice: skyhookCfg.blockOnLneOffice === true,
        installed: skyhook.installed !== null, reason: skyhook.reason }),
      income: getIncomeStatus(),
    }),
  };
  return Object.freeze(service);
}

module.exports = { createCustomsOfficesService };
