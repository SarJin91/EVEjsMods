"use strict";

const C = require("../civil/schema");
const { SEAM_REASONS } = require("./schema");
const { createStructuresService, MODE } = require("./structuresService");
const { createCivilProjectionSource, MAX_PROJECTED_CAP } = require("./civilSource");
const { createCivilFitOut, fitOutSettingsOf, serviceStatesOfRole, rigReceiptPrefix } = require("./civilFitOut");
const { RIGS_DATA_VERSION } = require("../civil/data/rigs");
const { CIVIL_PROJECTION_TICK_WARN_TOTAL: TICK_WARN_TOTAL } = require("../../../config");

const PREFIX = "civilStructures.projection";
const START_FAILED = "CIVIL_PROJECTION_START_FAILED";
const STATIONS_READY = "ready";
const MAX_UINT32 = 0xffffffff;
const MODES = Object.freeze([MODE.PROJECT, MODE.CLEANUP]);
const DOCKING_POLICIES = Object.freeze(["public", "alliance", "corp", "owner", "none"]);

const RANGES = Object.freeze({ maxProjected: [0, MAX_PROJECTED_CAP], passMs: [5000, 600000],
  fullReconcileMs: [60000, 86400000], maxWritesPerPass: [1, 16], placementChecksPerPass: [1, 16],
  placementAttempts: [1, 64], placementClearanceM: [1000000, 50000000] });

const CIVIL_METHODS = Object.freeze({ listTaggedStructures: "listCivilTaggedStructures",
  getStructure: "getCivilStructure", createTaggedStructure: "createCivilTaggedStructure",
  updateTaggedStructure: "updateCivilTaggedStructure", destroyTaggedStructure: "destroyCivilTaggedStructure",
  removeTaggedStructure: "removeCivilTaggedStructure" });
const SHARED_METHODS = Object.freeze(["checkStructureSeams", "readStructureStates", "isStructureTypeKnown",
  "listPlacementAnchors", "validatePlacement", "flushStructures"]);

const messageOf = (err) => String((err && err.message) || err);
const refusalOf = (r, what) => ({ ok: false, reason: SEAM_REASONS.UNAVAILABLE,
  detail: `${what}: ${String((r && (r.detail || r.reason)) || "no result")}` });

function projectionSettingsOf(config) {
  const invalid = (detail) => ({ ok: false, reason: "CIVIL_PROJECTION_SETTINGS_INVALID", detail });
  const civil = config && config.civilStructures;
  const group = civil && civil.projection && typeof civil.projection === "object" ? civil.projection : {};
  const value = (key) => group[key];
  const out = { enabled: value("enabled") === true, quantumCore: value("quantumCore") === true };
  if (!MODES.includes(value("mode"))) return invalid(`${PREFIX}.mode`);
  out.mode = value("mode");
  for (const key of Object.keys(RANGES)) {
    const v = value(key);
    const [min, max] = RANGES[key];
    if (!Number.isSafeInteger(v) || v < min || v > max) return invalid(`${PREFIX}.${key}`);
    out[key] = v;
  }
  for (const key of ["dockingEmpire", "dockingPirate"]) {
    if (!DOCKING_POLICIES.includes(value(key))) return invalid(`${PREFIX}.${key}`);
    out[key] = value(key);
  }
  return { ok: true, settings: Object.freeze(out) };
}

function createCivilSeamView(seam, servicesFor = () => null) {
  const stationTag = (tag) => (tag && typeof tag === "object"
    ? Object.freeze({ stationId: tag.civilId, world: tag.world }) : null);
  const civilTag = (tag) => (tag && typeof tag === "object" ? { civilId: tag.stationId, world: tag.world } : tag);
  const viewOf = (v) => (v && typeof v === "object" ? Object.freeze({ ...v, tag: stationTag(v.tag) }) : v);
  const view = {};
  for (const name of SHARED_METHODS) view[name] = (...args) => seam[name](...args);
  view.listTaggedStructures = () => {
    const r = seam[CIVIL_METHODS.listTaggedStructures]();
    return r && r.ok === true ? { ok: true, rows: (r.rows || []).map(viewOf) } : r;
  };
  view.getStructure = (id, options) => {
    const r = seam[CIVIL_METHODS.getStructure](id, options);
    return r && r.ok === true ? { ok: true, row: viewOf(r.row) } : r;
  };
  view.createTaggedStructure = (input) => {
    if (!input || typeof input !== "object") return seam[CIVIL_METHODS.createTaggedStructure](input);
    const services = input.tag && typeof input.tag === "object" ? servicesFor(input.tag.stationId) : null;
    return seam[CIVIL_METHODS.createTaggedStructure]({ ...input, tag: civilTag(input.tag),
      ...(services ? { serviceStates: services } : {}) });
  };
  view.updateTaggedStructure = (id, tag, patch) => seam[CIVIL_METHODS.updateTaggedStructure](id, civilTag(tag), patch);
  view.destroyTaggedStructure = (id, tag, at) => seam[CIVIL_METHODS.destroyTaggedStructure](id, civilTag(tag), at);
  view.removeTaggedStructure = (id, tag) => (tag && typeof tag === "object"
    ? seam[CIVIL_METHODS.removeTaggedStructure](id, civilTag(tag), { ownRigs: {
      receiptKeyPrefix: rigReceiptPrefix(tag.stationId, id), maxDataVersion: RIGS_DATA_VERSION } })
    : seam[CIVIL_METHODS.removeTaggedStructure](id, civilTag(tag)));
  view.subscribeStructureChanges = () => ({ ok: false, reason: SEAM_REASONS.UNAVAILABLE,
    detail: "civil change listener" });
  return Object.freeze(view);
}

function hasCivilSeam(seam) {
  return Boolean(seam) && [...SHARED_METHODS, ...Object.values(CIVIL_METHODS)]
    .every((name) => typeof seam[name] === "function");
}

function startCivilProjection(deps) {
  try {
    const { config, persistence, clock } = deps || {};
    const read = projectionSettingsOf(config);
    if (read.ok && read.settings.enabled !== true) return { ok: false, reason: "disabled_by_config" };
    if (!config || !config.civilStructures || config.civilStructures.enabled !== true) {
      return { ok: false, reason: "disabled_by_config" };
    }
    if (!read.ok) return { ok: false, reason: START_FAILED, detail: read.detail };
    const P = read.settings;
    const fitRead = fitOutSettingsOf(config);
    if (!fitRead.ok) return { ok: false, reason: START_FAILED, detail: fitRead.detail };
    const F = fitRead.settings;
    const civil = C.civilSettingsOf(config);
    if (!civil.ok) return { ok: false, reason: START_FAILED, detail: civil.detail };
    if (!persistence || persistence.ok !== true || !persistence.store) {
      return { ok: false, reason: "dependency_disabled:persistence" };
    }
    const worldSeed = persistence.worldSeed;
    if (P.mode === MODE.PROJECT && !(Number.isSafeInteger(worldSeed) && worldSeed >= 0 && worldSeed <= MAX_UINT32)) {
      return { ok: false, reason: START_FAILED, detail: "worldSeed" };
    }
    if (!clock || typeof clock.now !== "function") return { ok: false, reason: START_FAILED, detail: "clock" };
    const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    const adapter = deps.adapter;
    const seam = adapter && typeof adapter.getStructureSeam === "function" ? adapter.getStructureSeam() : null;
    if (!hasCivilSeam(seam)) return { ok: false, reason: SEAM_REASONS.UNAVAILABLE, detail: "adapter" };
    const checked = seam.checkStructureSeams();
    if (!checked || !checked.ok) return refusalOf(checked, "check");
    const states = seam.readStructureStates();
    if (!states || !states.ok) return refusalOf(states, "states");

    const stationsMax = config.structures && Number.isSafeInteger(config.structures.maxProjected)
      ? config.structures.maxProjected : 0;
    if (P.maxProjected + stationsMax > TICK_WARN_TOTAL) {
      logger.log(`${PREFIX}: warning - vendor structure tick grows linearly; measure first (civil ${P.maxProjected} `
        + `+ stations ${stationsMax} > ${TICK_WARN_TOTAL})`);
    }
    const getPresence = typeof deps.getPresence === "function" ? deps.getPresence : () => null;
    const source = createCivilProjectionSource({ store: persistence.store, txName: PREFIX,
      settings: { maxProjected: P.maxProjected, excludeSystemIds: civil.settings.excludeSystemIds,
        dockingEmpire: P.dockingEmpire, dockingPirate: P.dockingPirate },
      kindOfFaction: deps.kindOfFaction,
      getPlayerSystemIds: () => {
        const presence = getPresence();
        return presence && typeof presence.observedSystems === "function" ? presence.observedSystems() : [];
      } });
    const roles = new Map();
    const remember = (rec) => {
      if (rec && typeof rec.stationId === "string" && typeof rec.role === "string") roles.set(rec.stationId, rec.role);
    };
    const repository = Object.freeze({ ...source,
      listLiveStations: (db) => {
        const r = source.listLiveStations(db);
        if (r && r.ok === true) {
          roles.clear();
          for (const rec of r.records) remember(rec);
        }
        return r;
      },
      getStation: (db, civilId) => {
        const r = source.getStation(db, civilId);
        if (r && r.ok === true) remember(r.record);
        return r;
      } });
    const servicesFor = F.services.enabled ? (stationId) => serviceStatesOfRole(roles.get(stationId)) : () => null;
    const stations = Object.freeze({ getMode: () => STATIONS_READY, repository });
    const siege = Object.freeze({ applyNativeDestruction: source.applyNativeDestruction });
    const service = createStructuresService({ seam: createCivilSeamView(seam, servicesFor), states,
      store: persistence.store,
      getStations: () => stations, getSiege: () => siege, clock,
      worldSeed: P.mode === MODE.PROJECT ? worldSeed : null,
      settings: { passMs: P.passMs, fullReconcileMs: P.fullReconcileMs, maxWritesPerPass: P.maxWritesPerPass,
        maxProjected: P.maxProjected, placementAttempts: P.placementAttempts,
        placementChecksPerPass: P.placementChecksPerPass, placementClearanceM: P.placementClearanceM,
        dockingAccess: P.dockingEmpire, quantumCore: P.quantumCore, nativeDestructionEnabled: true },
      mode: P.mode, telemetry: deps.telemetry || null, logger, getGovernor: deps.getGovernor,
      setTimer: deps.setTimer, nowMs: deps.nowMs, metricPrefix: PREFIX, logTag: PREFIX, tracksPosition: false,
      gaugeProjected: true });
    const started = service.start();
    if (!started.ok) {
      service.stop();
      return { ok: false, reason: START_FAILED, detail: started.reason };
    }
    let fitOut = null;
    if (P.mode === MODE.PROJECT && (F.rigs.enabled || F.services.enabled)) {
      fitOut = createCivilFitOut({ store: persistence.store, seam, clock, worldSeed, settings: F, logger,
        passMs: P.passMs, setTimer: deps.setTimer });
      const fit = fitOut.start();
      if (!fit.ok) {
        fitOut.stop();
        service.stop();
        return { ok: false, reason: START_FAILED, detail: fit.reason };
      }
    }
    logger.log(`${PREFIX}: running mode=${P.mode} pass=${P.passMs}ms full=${P.fullReconcileMs}ms `
      + `writes=${P.maxWritesPerPass} max=${P.maxProjected} checks=${P.placementChecksPerPass} `
      + `docking=${P.dockingEmpire}/${P.dockingPirate} rigs=${F.rigs.enabled ? F.rigs.perStructure : "off"} `
      + `services=${F.services.enabled ? "on" : "off"}`);
    return { ok: true, civilProjection: Object.freeze({ getMode: service.getMode, getStatus: service.getStatus,
      nudge: service.nudge, getProjection: service.getProjection, runPass: service.runPass,
      stop: () => {
        if (fitOut) fitOut.stop();
        service.stop();
      } }) };
  } catch (err) {
    return { ok: false, reason: START_FAILED, detail: messageOf(err) };
  }
}

module.exports = { startCivilProjection, projectionSettingsOf, createCivilSeamView, RANGES, PREFIX,
  TICK_WARN_TOTAL };
