"use strict";

const { isModuleEnabled } = require("../../config");
const { AFFILIATION_METHODS, COUNTER_NAMES, MAX_DETAIL_LENGTH, settingsOf } = require("./schema");
const { buildRegionFactions } = require("./rules");
const { createRegistry } = require("./registry");
const { createSync } = require("./sync");
const { createPresenter } = require("./present");
const { createPopulationWriter } = require("./popWriter");
const { createFreeCorpsWriter } = require("./freeWriter");
const { registerAffiliationViews } = require("./view");

const SYNC_OFF = Object.freeze({ import: Object.freeze({ virtualCorps: "pending", population: "pending" }),
  sync: Object.freeze({ state: "off" }) });

const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL_LENGTH);

function createUnavailableAffiliation(reason, detail) {
  const why = String(reason || "AFFILIATION_UNAVAILABLE");
  const refusal = Object.freeze({ ok: false, reason: why });
  const status = Object.freeze({ state: why === "AFFILIATION_DISABLED" || why === "disabled_by_config"
    ? "disabled_by_config" : "unavailable", reason: why, ...(detail ? { detail: String(detail) } : {}),
  pilots: 0, orgs: 0, loadMs: 0, loadTruncated: false, byFaction: Object.freeze({}),
  counters: Object.freeze(Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]))) });
  return Object.freeze({
    createOrg: () => refusal,
    createPilot: () => refusal,
    assign: () => refusal,
    bindEve: () => refusal,
    chainOf: () => refusal,
    membersOf: () => refusal,
    factionOfRegion: () => 0,
    getStatus: () => status,
    importReady: () => ({ virtualCorps: false, population: false }),
    presentPilots: () => refusal,
    presentPilot: () => refusal,
    populationWriter: () => refusal,
    freeCorpsWriter: () => ({ ok: false, reason: status.state === "disabled_by_config" ? "AFFILIATION_DISABLED"
      : "AFFILIATION_UNAVAILABLE" }),
    revision: () => ({ characters: 0 }),
    stop() {},
  });
}

function startSync(deps, settings, registry, clock, logger, populationOwner) {
  const S = settings.sync;
  if (S.importBatchClamped > 0) {
    logger.log(`affiliation: importBatch ${S.importBatchClamped} above persistence.maxRowsPerTransaction - `
      + `using ${S.importBatch}`);
  }
  const sync = createSync({ registry, settings: S, maxOrgs: settings.maxOrgs, clock, nowMs: deps.nowMs,
    setTimer: deps.setTimer, log: (line) => logger.log(line), getVirtualCorps: deps.getVirtualCorps,
    getPopulation: deps.getPopulation, getBounty: deps.getBounty, getHighsecLife: deps.getHighsecLife,
    getFreeCorps: deps.getFreeCorps, getGraph: deps.getGraph, populationOwner });
  const started = sync.start();
  if (!started.ok) logger.log(`affiliation: sync not started - ${started.reason}`);
  return sync;
}

function startAffiliation(deps) {
  try {
    const { config, clock, persistence } = deps || {};
    const A = config && config.affiliation;
    if (!A || A.enabled !== true) return { ok: false, reason: "disabled_by_config" };
    if (!isModuleEnabled(config, "world")) return { ok: false, reason: "dependency_disabled:world" };
    if (!persistence || persistence.ok !== true || !persistence.store
      || typeof persistence.store.transaction !== "function") {
      return { ok: false, reason: "dependency_disabled:persistence" };
    }
    if (!clock || typeof clock.now !== "function") {
      return { ok: false, reason: "AFFILIATION_START_FAILED", detail: "clock" };
    }
    const parsed = settingsOf(config);
    if (!parsed.ok) return { ok: false, reason: "INVALID_SETTINGS", detail: parsed.detail };
    const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    const registry = createRegistry({ store: persistence.store, settings: parsed.settings, clock,
      nowMs: deps.nowMs, regionFaction: buildRegionFactions(deps.regionFactions),
      capsuleerFactionId: deps.capsuleerFactionId });
    const loaded = registry.load();
    if (!loaded.ok) return loaded;
    const status = registry.getStatus();
    logger.log(`affiliation: running pilots=${status.pilots} orgs=${status.orgs}`
      + `${loaded.truncated ? " (truncated)" : ""} loadMs=${status.loadMs}`);
    let popWriter = null;
    const populationOwner = () => (popWriter !== null && popWriter.owns() ? popWriter : null);
    const sync = parsed.settings.importEnabled
      ? startSync(deps, parsed.settings, registry, clock, logger, populationOwner) : null;
    const populationWriter = () => {
      if (registry.isStopped()) return { ok: false, reason: "STOPPED" };
      if (!parsed.settings.importEnabled) return { ok: false, reason: "IMPORT_DISABLED" };
      if (loaded.truncated) return { ok: false, reason: "LOAD_TRUNCATED" };
      if (popWriter === null) popWriter = createPopulationWriter({ registry, nowMs: deps.nowMs });
      return { ok: true, writer: popWriter };
    };
    let freeWriter = null;
    const freeCorpsWriter = () => {
      if (registry.isStopped()) return { ok: false, reason: "STOPPED" };
      if (!parsed.settings.importEnabled) return { ok: false, reason: "IMPORT_DISABLED" };
      if (loaded.truncated) return { ok: false, reason: "LOAD_TRUNCATED" };
      if (freeWriter === null) freeWriter = createFreeCorpsWriter({ registry });
      return { ok: true, writer: freeWriter };
    };
    const importReady = () => (sync ? sync.importReady() : { virtualCorps: false, population: false });
    const presenter = createPresenter({ reader: registry.presentReader(), ready: importReady,
      bump: (name, n) => registry.note(name, n), clock, nowMs: deps.nowMs, isStopped: () => registry.isStopped(),
      settings: { presentTtlMs: parsed.settings.presentTtlMs, presentMemory: parsed.settings.presentMemory } });
    let viewHandle = null;
    const facade = {
      createOrg: (spec) => registry.createOrg(spec),
      createPilot: (spec) => registry.createPilot(spec),
      assign: (ref, targetOrgId, opts) => registry.assign(ref, targetOrgId, opts),
      bindEve: (ref, evejsId) => registry.bindEve(ref, evejsId),
      chainOf: (ref) => registry.chainOf(ref),
      membersOf: (orgId, opts) => registry.membersOf(orgId, opts),
      factionOfRegion: (regionId) => registry.factionOfRegion(regionId),
      getStatus: () => ({ ...registry.getStatus(), approxBytes: registry.approxBytes(),
        ...(sync ? sync.getStatus() : SYNC_OFF), present: presenter.status() }),
      importReady,
      presentPilots: (input) => presenter.presentPilots(input),
      presentPilot: (ref) => presenter.presentPilot(ref),
      populationWriter,
      freeCorpsWriter,
      revision: () => registry.revision(),
      stop: () => {
        if (sync) sync.stop();
        presenter.stop();
        if (viewHandle !== null) viewHandle.unregister();
        viewHandle = null;
        registry.stop();
      },
    };
    viewHandle = registerAffiliationViews({ views: deps.views || null, getStatus: facade.getStatus,
      chainOf: facade.chainOf, membersOf: facade.membersOf, log: (line) => logger.log(line) });
    return { ok: true, affiliation: Object.freeze(facade) };
  } catch (err) {
    return { ok: false, reason: "AFFILIATION_START_FAILED", detail: messageOf(err) };
  }
}

module.exports = { startAffiliation, createUnavailableAffiliation, AFFILIATION_METHODS };
