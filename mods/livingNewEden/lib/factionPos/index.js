"use strict";

const { createFactionPosRepository } = require("./repo");
const { createFactionPosService } = require("./service");
const S = require("./schema");
const { planSettingsOf } = require("./settings");
const { createPoller } = require("../presence/poller");

const SCHEDULER_READY = "ready";
const START_FAILED = "FPOS_START_FAILED";
const COUNT_KEYS = Object.freeze(["maxWorld", "maxPerFaction", "maxPerSystem", "buildCostIsk", "fuelDays",
  "reinforceHours", "reviewBatch", "maxDeploysPerPass", "pendingGraceMs", "reconcileIntervalMs", "elitePct",
  "maxBuildsPerReview", "maxCandidateSystems", "maxAnchorsRead", "reserveIsk", "anchorGapMeters",
  "escortEliteBattleships", "escortCapitalCostIsk"]);
const POSITIVE_KEYS = Object.freeze(["fuelDays", "reviewBatch", "maxDeploysPerPass", "pendingGraceMs",
  "reconcileIntervalMs", "maxCandidateSystems", "maxAnchorsRead"]);
const FACADE_METHODS = Object.freeze(["getStatus", "reconcile", "requestBuildInTx", "noteCommitted",
  "readForReview", "readGuardAnchor", "readGuardAnchorEndedInTx", "closeEndedGuard", "stop"]);

const messageOf = (err) => String((err && err.message) || err);
const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isPoint = (p) => Boolean(p) && [p.x, p.y, p.z].every((v) => typeof v === "number" && Number.isFinite(v));

function createUnavailableFactionPos(reason) {
  const status = Object.freeze({ state: "unavailable", reason: String(reason) });
  const refusal = Object.freeze({ ok: false, reason: "FPOS_OFF", detail: String(reason) });
  return Object.freeze({ getStatus: () => status, reconcile: () => refusal, requestBuildInTx: () => refusal,
    noteCommitted() {}, readForReview: () => refusal, readGuardAnchor: () => refusal,
    readGuardAnchorEndedInTx: () => refusal, closeEndedGuard: () => refusal, stop() {} });
}

function readGuardAnchorOf(store, repository, seam, towerId) {
  if (!isId(towerId)) return { ok: false, reason: "INVALID_INPUT", detail: "towerId" };
  const read = store.transaction("factionPos.guardAnchor", (db) => repository.getById(db, towerId));
  const got = read && read.ok === true ? read.value : read;
  if (!got || got.ok !== true) return { ok: false, reason: (got && got.reason) || "FPOS_READ_FAILED" };
  const t = got.tower;
  if (!t || !S.STANDING_STATES.includes(t.state) || !isId(t.itemId)) return { ok: false, reason: "TOWER_NOT_STANDING" };
  let live;
  try {
    live = seam.readTower(t.itemId);
  } catch (err) {
    return { ok: false, reason: "FPOS_SEAM_FAILED", detail: messageOf(err) };
  }
  if (!live || live.ok !== true) return { ok: false, reason: (live && live.reason) || "FPOS_SEAM_FAILED" };
  if (live.exists !== true) return { ok: false, reason: "TOWER_NOT_IN_SPACE" };
  const position = isPoint(live.position) ? live.position : t.position;
  const radius = typeof live.forceFieldRadiusMeters === "number" && live.forceFieldRadiusMeters > 0
    ? live.forceFieldRadiusMeters : 0;
  return { ok: true, itemId: t.itemId, systemId: t.systemId, position: { x: position.x, y: position.y, z: position.z },
    radiusMeters: radius };
}

function seamOf(adapter) {
  if (!adapter || typeof adapter.factionPosSeams !== "function") return { ok: false, detail: "adapter" };
  let r;
  try {
    r = adapter.factionPosSeams();
  } catch (err) {
    return { ok: false, detail: messageOf(err) };
  }
  if (!r || r.ok !== true || !r.seam) return { ok: false, detail: String((r && (r.detail || r.reason)) || "?") };
  return { ok: true, seam: r.seam };
}

function checkSettings(C) {
  for (const key of COUNT_KEYS) {
    if (!Number.isSafeInteger(C[key]) || C[key] < 0) return `factionPos.${key}`;
  }
  for (const key of POSITIVE_KEYS) if (C[key] <= 0) return `factionPos.${key}`;
  if (!Number.isFinite(C.fireStanding)) return "factionPos.fireStanding";
  if (!(C.batteryRingFraction > 0 && C.batteryRingFraction < 1)) return "factionPos.batteryRingFraction";
  const plan = planSettingsOf(C);
  if (!plan.ok) return `factionPos.${plan.detail}`;
  return null;
}

function startFactionPos(deps) {
  try {
    const { config, persistence, clock, scheduler } = deps || {};
    const C = config && config.factionPos;
    if (!C || C.enabled !== true) return { ok: false, reason: "disabled_by_config" };
    if (!persistence || persistence.ok !== true || !persistence.store || !persistence.journal) {
      return { ok: false, reason: "dependency_disabled:persistence" };
    }
    let schedulerState = null;
    try {
      schedulerState = scheduler && typeof scheduler.getStatus === "function" ? scheduler.getStatus().state : null;
    } catch (_err) {
      schedulerState = null;
    }
    if (!scheduler || typeof scheduler.registerHandler !== "function" || typeof scheduler.enqueue !== "function"
      || schedulerState !== SCHEDULER_READY) {
      return { ok: false, reason: "SCHEDULER_UNAVAILABLE" };
    }
    if (!clock || typeof clock.now !== "function") return { ok: false, reason: START_FAILED, detail: "clock" };
    const bad = checkSettings(C);
    if (bad !== null) return { ok: false, reason: START_FAILED, detail: bad };
    const seam = seamOf(deps.adapter);
    if (!seam.ok) return { ok: false, reason: "FPOS_SEAM_UNAVAILABLE", detail: seam.detail };
    const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    const repository = createFactionPosRepository({ journal: persistence.journal });
    const service = createFactionPosService({ store: persistence.store, repository, seam: seam.seam, scheduler,
      config, clock, getTreasury: typeof deps.getTreasury === "function" ? deps.getTreasury : null,
      getGuardPosts: typeof deps.getGuardPosts === "function" ? deps.getGuardPosts : null,
      telemetry: deps.telemetry || null, logger });
    let registration;
    try {
      registration = scheduler.registerHandler(S.DEPLOY_EVENT_TYPE, service.onDeploy,
        { maxPerPass: C.maxDeploysPerPass });
    } catch (err) {
      registration = { ok: false, reason: messageOf(err) };
    }
    if (!registration || !registration.ok) {
      return { ok: false, reason: START_FAILED, detail: `handler ${S.DEPLOY_EVENT_TYPE}: `
        + `${(registration && registration.reason) || "no result"}` };
    }
    const rec = service.reconcile(clock.now());
    if (!rec.ok) logger.log(`factionPos: reconcile failed ${rec.reason}; the next pass retries`);
    const poller = createPoller({
      runPass: () => {
        const r = service.reconcile(clock.now());
        if (r && r.ok === true && r.next !== null) poller.arm(0);
      },
      intervalMs: C.reconcileIntervalMs,
      now: () => clock.now(),
      setTimer: deps.setTimer,
      onError: (err) => logger.log(`factionPos: reconcile pass threw - ${messageOf(err)}`),
    });
    const started = poller.start();
    if (!started.ok) {
      service.stop();
      try {
        registration.unregister();
      } catch (_err) {
      }
      return { ok: false, reason: START_FAILED, detail: `poller ${started.reason}` };
    }
    logger.log(`factionPos: running maxWorld=${C.maxWorld} maxPerFaction=${C.maxPerFaction} `
      + `reviewBatch=${C.reviewBatch} reconcileIntervalMs=${C.reconcileIntervalMs}`);
    const facade = {
      getStatus: service.getStatus,
      reconcile: (at) => service.reconcile(Number.isSafeInteger(at) ? at : clock.now()),
      requestBuildInTx: service.requestBuildInTx,
      noteCommitted: service.noteCommitted,
      readForReview: service.readForReview,
      readGuardAnchor: (towerId) => (service.isStopped() ? { ok: false, reason: "FPOS_OFF" }
        : readGuardAnchorOf(persistence.store, repository, seam.seam, towerId)),
      readGuardAnchorEndedInTx: service.readGuardAnchorEndedInTx,
      closeEndedGuard: service.closeEndedGuard,
      stop() {
        if (service.isStopped()) return;
        poller.stop();
        service.stop();
        try {
          registration.unregister();
        } catch (_err) {
        }
      },
    };
    return { ok: true, factionPos: Object.freeze(facade), service };
  } catch (err) {
    return { ok: false, reason: START_FAILED, detail: messageOf(err) };
  }
}

module.exports = { startFactionPos, createUnavailableFactionPos, readGuardAnchorOf, FACADE_METHODS };
