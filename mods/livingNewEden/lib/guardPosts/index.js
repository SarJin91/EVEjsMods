"use strict";

const { createGuardPostsRepository } = require("./repo");
const { createGuardPostsService } = require("./service");
const idx = require("./posted");
const { createPoller } = require("../presence/poller");

const START_FAILED = "GPOST_START_FAILED";
const COUNT_KEYS = Object.freeze(["orbitMarginMeters", "leashMeters", "refillHours", "refillLossPct", "reviewBatch",
  "reconcileIntervalMs", "maxMobilizationsPerReview", "moveWindowMs", "anchorGoneMaxMs", "anchorAggressionMs"]);
const POSITIVE_KEYS = Object.freeze(["refillLossPct", "reviewBatch", "reconcileIntervalMs", "moveWindowMs",
  "anchorAggressionMs"]);
const PCT = 100;
const FACADE_METHODS = Object.freeze(["getStatus", "reconcile", "openPostInTx", "attachFleetInTx", "noteAttached",
  "closeForAnchorInTx", "noteClosed", "readForReview", "isPosted", "listGuardedInTx", "stop"]);

const messageOf = (err) => String((err && err.message) || err);

function createUnavailableGuardPosts(reason) {
  const status = Object.freeze({ state: "unavailable", reason: String(reason) });
  const refusal = Object.freeze({ ok: false, reason: "GPOST_OFF", detail: String(reason) });
  return Object.freeze({ getStatus: () => status, reconcile: () => refusal, openPostInTx: () => refusal,
    attachFleetInTx: () => refusal, noteAttached() {}, closeForAnchorInTx: () => refusal, noteClosed() {},
    readForReview: () => refusal, isPosted: () => false, listGuardedInTx: () => refusal, stop() {} });
}

function checkSettings(C) {
  for (const key of COUNT_KEYS) {
    if (!Number.isSafeInteger(C[key]) || C[key] < 0) return `guardPosts.${key}`;
  }
  for (const key of POSITIVE_KEYS) if (C[key] <= 0) return `guardPosts.${key}`;
  if (C.refillLossPct > PCT) return "guardPosts.refillLossPct";
  return null;
}

function startGuardPosts(deps) {
  idx.clearPosted();
  try {
    const { config, persistence, clock } = deps || {};
    const C = config && config.guardPosts;
    if (!C || C.enabled !== true) return { ok: false, reason: "disabled_by_config" };
    if (!persistence || persistence.ok !== true || !persistence.store || !persistence.journal) {
      return { ok: false, reason: "dependency_disabled:persistence" };
    }
    if (!clock || typeof clock.now !== "function") return { ok: false, reason: START_FAILED, detail: "clock" };
    const bad = checkSettings(C);
    if (bad !== null) return { ok: false, reason: START_FAILED, detail: bad };
    const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    const repository = createGuardPostsRepository({ journal: persistence.journal });
    const service = createGuardPostsService({ store: persistence.store, repository, config, clock, logger,
      getFleets: typeof deps.getFleets === "function" ? deps.getFleets : null,
      getFactionPos: typeof deps.getFactionPos === "function" ? deps.getFactionPos : null });
    const built = service.rebuildIndex();
    if (!built.ok) return { ok: false, reason: START_FAILED, detail: `index ${built.reason}` };
    const poller = createPoller({
      runPass: () => {
        const r = service.reconcile(clock.now());
        if (r && r.ok === true && r.next !== null) poller.arm(0);
      },
      intervalMs: C.reconcileIntervalMs,
      now: () => clock.now(),
      setTimer: deps.setTimer,
      onError: (err) => logger.log(`guardPosts: reconcile pass threw - ${messageOf(err)}`),
    });
    const started = poller.start();
    if (!started.ok) {
      service.stop();
      return { ok: false, reason: START_FAILED, detail: `poller ${started.reason}` };
    }
    logger.log(`guardPosts: running posted=${built.posted} reviewBatch=${C.reviewBatch} `
      + `refillHours=${C.refillHours} reconcileIntervalMs=${C.reconcileIntervalMs}`);
    const facade = {
      getStatus: service.getStatus,
      reconcile: (at) => service.reconcile(Number.isSafeInteger(at) ? at : clock.now()),
      openPostInTx: service.openPostInTx,
      attachFleetInTx: service.attachFleetInTx,
      noteAttached: service.noteAttached,
      closeForAnchorInTx: service.closeForAnchorInTx,
      noteClosed: service.noteClosed,
      readForReview: service.readForReview,
      isPosted: service.isPosted,
      listGuardedInTx: (db, systemId) => (service.isStopped() ? { ok: false, reason: "GPOST_OFF" }
        : repository.listGuardedInSystem(db, systemId, C.reviewBatch)),
      stop() {
        if (service.isStopped()) return;
        poller.stop();
        service.stop();
      },
    };
    return { ok: true, guardPosts: Object.freeze(facade), service };
  } catch (err) {
    idx.clearPosted();
    return { ok: false, reason: START_FAILED, detail: messageOf(err) };
  }
}

module.exports = { startGuardPosts, createUnavailableGuardPosts, FACADE_METHODS };
