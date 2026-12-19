"use strict";

const crypto = require("node:crypto");

const MANUFACTURING_ACTIVITY_ID = 1;
const MAX_EVENT_KEY_LENGTH = 200;
const SOURCE = Object.freeze({ market: "market", industry: "industry" });

function createNoPointsCounters() {
  return { market: 0, industry: 0, duplicate: 0, skipped: 0, errors: 0, pruned: 0, noKey: 0 };
}

function positiveInt(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function eventKeyOf(source, raw) {
  const key = `${source}:${raw}`;
  if (key.length <= MAX_EVENT_KEY_LENGTH) return key;
  return `${source}:${crypto.createHash("sha256").update(String(raw)).digest("hex")}`;
}

function createNoPointsService(deps) {
  const { store, catalog, cfg, counters, log } = deps;
  const isOn = typeof deps.isOn === "function" ? deps.isOn : () => false;
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  let errorLogged = false;

  function noteError(message) {
    counters.errors += 1;
    if (errorLogged) return;
    errorLogged = true;
    log.log(`no-points: ${message}; further errors are only counted`);
  }

  function record(event) {
    const outcome = store.addNoPoints(event);
    if (!outcome || outcome.ok !== true) {
      noteError(`counter not saved - ${(outcome && outcome.reason) || "STORE_WRITE_FAILED"} `
        + `${(outcome && outcome.detail) || ""}`.trim());
      return outcome || { ok: false, reason: "STORE_WRITE_FAILED" };
    }
    if (outcome.duplicate) counters.duplicate += 1;
    else counters[event.source] += 1;
    return outcome;
  }

  function skip(reason) {
    counters.skipped += 1;
    return { ok: false, reason };
  }

  function onSeedDelivered(command, result) {
    if (!isOn()) return { ok: false, reason: "OFF" };
    if (!result || result.success !== true) return skip("NOT_DELIVERED");
    const c = command || {};
    const characterId = positiveInt(c.ownerID);
    const typeId = positiveInt(c.typeID);
    const quantity = positiveInt(c.quantity);
    if (!characterId || !typeId || !quantity) return skip("BAD_INPUT");
    const entry = catalog.byProduct(typeId);
    if (!entry) return skip("NOT_IN_CATALOG");
    const given = String(c.idempotencyKey === undefined || c.idempotencyKey === null ? "" : c.idempotencyKey).trim();
    let raw = given;
    if (raw === "") {
      counters.noKey += 1;
      raw = `${characterId}:${positiveInt(c.locationID)}:${typeId}:${quantity}:${now()}`;
    }
    return record({ eventKey: eventKeyOf(SOURCE.market, raw), characterId, productTypeId: entry.productTypeId,
      quantity, source: SOURCE.market });
  }

  function onJobDelivered(session, jobID, result) {
    if (!isOn()) return { ok: false, reason: "OFF" };
    if (!result || result.success !== true || !result.data) return skip("NOT_DELIVERED");
    const job = result.data;
    if (Number(job.activityID) !== MANUFACTURING_ACTIVITY_ID) return skip("NOT_MANUFACTURING");
    const product = catalog.byProduct(job.productTypeID);
    if (!product) return skip("NOT_IN_CATALOG");
    const jobBlueprint = typeof catalog.byBlueprint === "function" ? catalog.byBlueprint(job.blueprintTypeID) : null;
    const entry = jobBlueprint && jobBlueprint.productTypeId === product.productTypeId ? jobBlueprint : product;
    const s = session || {};
    const characterId = positiveInt(job.installerID) || positiveInt(s.characterID) || positiveInt(s.charid);
    const id = positiveInt(job.jobID) || positiveInt(jobID);
    if (!characterId || !id) return skip("BAD_INPUT");
    const quantity = Math.max(1, positiveInt(job.runs)) * entry.outputPerRun;
    return record({ eventKey: eventKeyOf(SOURCE.industry, id), characterId, productTypeId: entry.productTypeId,
      quantity, source: SOURCE.industry });
  }

  function onError(err) {
    noteError(`handler failed - vendor result passed through unchanged: ${String((err && err.stack) || err)}`);
  }

  function pruneAtStart() {
    const outcome = store.pruneNoPointsEvents(now() - cfg.noPointsEventRetentionMs, cfg.noPointsPruneBatch);
    if (!outcome || outcome.ok !== true) {
      noteError(`old events not pruned - ${(outcome && outcome.reason) || "STORE_WRITE_FAILED"}`);
      return outcome || { ok: false, reason: "STORE_WRITE_FAILED" };
    }
    counters.pruned += outcome.removed;
    if (outcome.removed > 0) log.log(`no-points: pruned ${outcome.removed} old delivery events`);
    return outcome;
  }

  return Object.freeze({ onSeedDelivered, onJobDelivered, onError, pruneAtStart });
}

module.exports = { MANUFACTURING_ACTIVITY_ID, MAX_EVENT_KEY_LENGTH, createNoPointsCounters, eventKeyOf,
  createNoPointsService };
