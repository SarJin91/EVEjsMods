"use strict";

const { createPilotBook } = require("../realFits/pilotBook");
const { createPoller } = require("../presence/poller");
const { setPilotBook } = require("../adapter/pilotLeases");
const liveLossHook = require("../adapter/liveLossHook");

const NOT_READY = Object.freeze({ ok: false, reason: "NOT_READY" });
const SEAM_THREW = Object.freeze({ ok: false, reason: "SEAM_THREW" });

const positiveId = (v) => (Number.isSafeInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

function describeFrom(ctx, characterId) {
  const adapter = ctx.adapter;
  if (!adapter || typeof adapter.peekCharacterRecord !== "function") return null;
  const r = adapter.peekCharacterRecord(characterId);
  const record = r && r.ok === true ? r.record : null;
  return record ? { name: record.characterName, corporationId: positiveId(record.corporationID),
    allianceId: positiveId(record.allianceID) } : null;
}

function classifyFrom(ctx, systemId, entityIds) {
  const adapter = ctx.adapter;
  const tools = adapter && typeof adapter.getAmbientRatTools === "function" ? adapter.getAmbientRatTools() : null;
  if (tools && tools.ok === true && tools.seam && typeof tools.seam.classifyIds === "function") {
    return tools.seam.classifyIds(systemId, entityIds);
  }
  return tools && tools.ok === false && typeof tools.reason === "string" ? { ok: false, reason: tools.reason } : NOT_READY;
}

/**
 * @param {object} ctx
 * @param {object} limits values of realFits.pilots
 * @param {{setTimer?:Function}} [opts]
 * @returns {{book:object, stop():void}}
 */
function startFitPilotBook(ctx, limits, opts = {}) {
  const now = () => (ctx.clock ? ctx.clock.now() : 0);
  const book = createPilotBook({
    limits,
    clock: { now },
    candidates: () => {
      const vc = ctx.virtualCorps;
      return vc && typeof vc.listPilotCandidates === "function" ? vc.listPilotCandidates() : NOT_READY;
    },
    describe: (characterId) => describeFrom(ctx, characterId),
    shownIn: (characterId) => {
      const local = ctx.localPilots;
      return local && typeof local.shownIn === "function" ? local.shownIn(characterId) : null;
    },
    telemetry: {
      count: (name, value) => ctx.telemetry && ctx.telemetry.count(name, value),
      gauge: (name, value) => ctx.telemetry && ctx.telemetry.gauge(name, value),
    },
  });
  let failed = false;
  let unavailableLogged = false;
  const poller = createPoller({
    label: "realFits.pilots",
    runPass: () => {
      let reason = null;
      book.sweep((systemId, entityIds) => {
        let r;
        try {
          r = classifyFrom(ctx, systemId, entityIds);
        } catch (_err) {
          r = SEAM_THREW;
        }
        if (!r || r.ok !== true) reason = (r && r.reason) || "NO_RESULT";
        return r;
      }, limits.sweepBatch);
      if (reason === null || unavailableLogged) return;
      unavailableLogged = true;
      ctx.logger.log(`realFits: pilot sweep degraded (${reason}) - leases of gone ships stay until death; `
        + "further refusals are counted in realFits.pilots.sweepUnavailable");
    },
    intervalMs: limits.sweepEveryMs,
    now,
    setTimer: opts.setTimer,
    onError: (err) => {
      if (failed) return;
      failed = true;
      ctx.logger.logError("realFits: pilot sweep failed - further failures are not logged", err);
    },
  });
  const deaths = liveLossHook.addListener((entity, destroyResult) => {
    if (!destroyResult || destroyResult.success !== true) return;
    if (entity) book.unmarkFitted(entity.itemID);
    const lease = book.ofEntity(entity);
    if (lease !== null) book.release(lease.leaseId, "KILLED");
  });
  setPilotBook(book);
  poller.start();
  poller.arm(0);
  return { book, stop: () => {
    poller.stop();
    deaths.remove();
    setPilotBook(null);
  } };
}

module.exports = { startFitPilotBook };
