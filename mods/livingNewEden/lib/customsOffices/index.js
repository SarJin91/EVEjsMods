"use strict";

const { createCustomsOfficesService } = require("./service");
const { normalizeCustomsConfig, normalizeSkyhookConfig } = require("./policy");
const { normalizeIncomeConfig } = require("./taxIncome");
const { normalizePresentationConfig } = require("./presentation");
const { normalizeCaptureConfig } = require("./capture");
const { normalizeContestConfig } = require("./contest");
const { buildCustomsOfficesStatusView, STATUS_VIEW_ID } = require("./statusView");

const STATE_UNAVAILABLE = "unavailable";
const NOT_AVAILABLE_TAX = Object.freeze({ ok: false, allowed: false, rate: null, reason: "UNAVAILABLE" });

function createUnavailableCustomsOffices(reason) {
  const refusal = Object.freeze({ ok: false, reason: String(reason) });
  return Object.freeze({
    start: () => {},
    stop: () => {},
    rebuild: () => refusal,
    lookupSystem: () => null,
    taxFor: () => NOT_AVAILABLE_TAX,
    isActive: () => false,
    getStatus: () => Object.freeze({ state: STATE_UNAVAILABLE, reason: refusal.reason, active: false, ownedSystems: 0,
      lastRebuildAt: null, lastError: null }),
  });
}

function registerStatusView(d, service) {
  const views = d.views;
  if (!views || typeof views.registerView !== "function") return null;
  let r;
  try {
    r = views.registerView(STATUS_VIEW_ID, buildCustomsOfficesStatusView({ getStatus: service.getStatus,
      listOwners: service.listOwners, getPresentation: service.getPresentation, listClaims: service.listClaims,
      listContestOffices: service.listContestOffices, factionName: d.factionName }));
  } catch (err) {
    r = { ok: false, reason: err && err.message };
  }
  if (r && r.ok && typeof r.unregister === "function") return r;
  d.logger?.log?.(`[customsOffices] view ${STATUS_VIEW_ID} not registered - ${(r && r.reason) || "no result"}`);
  return null;
}

function startCustomsOffices(deps) {
  const d = deps || {};
  const cfg = normalizeCustomsConfig(d.cfg);
  if (cfg.enabled !== true) {
    return { ok: false, reason: "DISABLED", service: createUnavailableCustomsOffices("DISABLED") };
  }
  try {
    const service = createCustomsOfficesService({ ...d, cfg, presentationCfg: normalizePresentationConfig(d.cfg),
      captureCfg: normalizeCaptureConfig(d.cfg), contestCfg: normalizeContestConfig(d.cfg),
      skyhookCfg: normalizeSkyhookConfig(d.cfg), incomeCfg: normalizeIncomeConfig(d.cfg) });
    service.start();
    const view = registerStatusView(d, service);
    d.logger?.log?.("[customsOffices] started");
    if (!view) return { ok: true, service };
    return { ok: true, service: Object.freeze({ ...service, stop() {
      service.stop();
      try {
        view.unregister();
      } catch (_err) {
      }
    } }) };
  } catch (err) {
    const reason = `START_FAILED: ${err && err.message}`;
    d.logger?.log?.(`[customsOffices] ${reason}`);
    return { ok: false, reason, service: createUnavailableCustomsOffices(reason) };
  }
}

module.exports = { startCustomsOffices, createUnavailableCustomsOffices };
