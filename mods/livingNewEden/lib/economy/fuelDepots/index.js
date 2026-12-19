"use strict";

const { createRng, deriveSeed } = require("../../util/rng");
const { createFuelDepotsRepository } = require("./repository");
const { createFuelDepotsService } = require("./service");
const { createQuoteBook } = require("./quotes");
const { createFuelWindow } = require("./window");
const S = require("./schema");
const { textsFor, textsOfLang } = require("../../i18n/index");
const { MAX_LINE: NOTICE_MAX_LINE } = require("../../notices/schema");
const { startPayers } = require("../payers");

const START_FAILED = "FUEL_DEPOTS_START_FAILED";
const DISABLED_REASON = "FUEL_DEPOTS_DISABLED";
const SCHEDULER_READY = "ready";
const QUOTE_STREAM = "fuelDepots.quote";
const MAX_CODE_TRIES = 8;
const POSITIVE_KEYS = Object.freeze(["accessRangeMeters", "quoteTtlMs", "maxUnitsPerSale", "minUnitPriceIsk",
  "maxUnitPriceIsk", "maxDepotLines", "listLimit", "maxSaleAttempts", "retryBackoffMs", "quoteMinIntervalMs",
  "sweepIntervalMs", "sweepPageSize", "saleRetentionMs"]);
const COUNT_KEYS = Object.freeze(["maxDepotsPerCharacter", "maxOpenDepots"]);
const NPC_BUY_KEYS = Object.freeze(["maxUnitPricePermille", "maxDailyIskPerOwner", "maxDailyIskGalaxy"]);
const FACADE_METHODS = Object.freeze(["openDepot", "setPrice", "closeDepot", "quote", "confirm", "viewForCharacter",
  "ownerView", "describeItem", "pilotSystemOf", "listOpenNear", "planStopBuyInTx", "noteStranded",
  "planFactionBuysInTx", "clearStranded", "pendingReserveBuysInTx", "onSaleSettled", "getStatus", "stop"]);
const NO_STOP = Object.freeze({ ok: true, stop: null });
const NO_BUYS = Object.freeze({ ok: true, units: 0, isk: 0, sales: 0, systemIds: Object.freeze([]) });
const NO_PENDING = Object.freeze({ ok: true, units: 0, isk: 0, sales: 0, truncated: false });
const PERMILLE = 1000;
const PLACEMENT_TEXT_KEYS = Object.freeze({
  FUEL_STATION_TOO_CLOSE: "notice.fuelStation.tooClose",
  FUEL_STATION_SYSTEM_FULL: "notice.fuelStation.systemFull",
});
const PLACEMENT_COUNT_PARAMS = Object.freeze({ FUEL_STATION_SYSTEM_FULL: "max" });
const VIEW_ID = "fuel-depots";
const VIEW_TITLE = "Fuel depots";
const SOLD_KIND = "FUEL_DEPOT_SOLD";
const SOLD_TEXT_KEY = "notice.fuelDepot.sold";

const isId = (v) => Number.isSafeInteger(v) && v > 0;

const messageOf = (err) => String((err && err.message) || err);

function swallow(fn) {
  try {
    fn();
  } catch (_err) {
  }
}

function createUnavailableFuelDepots(reason, detail) {
  const refusal = Object.freeze({ ok: false, reason: reason === DISABLED_REASON ? "DISABLED" : "UNAVAILABLE",
    detail: String(reason) + (detail ? `: ${detail}` : "") });
  const status = Object.freeze({ state: "unavailable", reason: String(reason) });
  const out = { getStatus: () => status, planStopBuyInTx: () => NO_STOP, noteStranded() {},
    planFactionBuysInTx: () => NO_BUYS, clearStranded() {}, pendingReserveBuysInTx: () => NO_PENDING, stop() {} };
  for (const name of FACADE_METHODS) if (!out[name]) out[name] = () => refusal;
  return Object.freeze(out);
}

function settingsRefusal(C) {
  for (const key of POSITIVE_KEYS) {
    if (!Number.isSafeInteger(C[key]) || C[key] < 1) return `fuelDepots.${key}`;
  }
  for (const key of COUNT_KEYS) {
    if (!Number.isSafeInteger(C[key]) || C[key] < 0) return `fuelDepots.${key}`;
  }
  const F = C.fleets;
  if (F && F.enabled === true) {
    if (!Number.isSafeInteger(F.tankJumps) || F.tankJumps < 0) return "fuelDepots.fleets.tankJumps";
    if (!Number.isSafeInteger(F.refuelBelowPermille) || F.refuelBelowPermille < 0 || F.refuelBelowPermille > PERMILLE) {
      return "fuelDepots.fleets.refuelBelowPermille";
    }
    if (!Number.isFinite(F.minOwnerStanding)) return "fuelDepots.fleets.minOwnerStanding";
    if (!Number.isSafeInteger(F.maxSystemsPerFaction) || F.maxSystemsPerFaction < 1) {
      return "fuelDepots.fleets.maxSystemsPerFaction";
    }
    if (!Number.isSafeInteger(F.maxDepotsPerPurchase) || F.maxDepotsPerPurchase < 1) {
      return "fuelDepots.fleets.maxDepotsPerPurchase";
    }
    if (!C.visits || !Number.isSafeInteger(C.visits.holdMs) || C.visits.holdMs < 0) return "fuelDepots.visits.holdMs";
  }
  const N = C.npcBuys;
  if (N) {
    for (const key of NPC_BUY_KEYS) {
      if (!Number.isSafeInteger(N[key]) || N[key] < 0) return `fuelDepots.npcBuys.${key}`;
    }
  }
  if (C.minUnitPriceIsk > C.maxUnitPriceIsk) {
    return `fuelDepots.minUnitPriceIsk ${C.minUnitPriceIsk} > fuelDepots.maxUnitPriceIsk ${C.maxUnitPriceIsk}`;
  }
  return null;
}

function maxSpendPermilleOf(config) {
  const F = config && config.survival && config.survival.fuel;
  return F && Number.isSafeInteger(F.maxSpendPermille) ? F.maxSpendPermille : 0;
}

function unitVolumeReader(adapter) {
  const cache = new Map();
  return (typeId) => {
    if (cache.has(typeId)) return cache.get(typeId);
    if (!adapter || typeof adapter.readItemTypeFacts !== "function") return null;
    const r = adapter.readItemTypeFacts([typeId]);
    const fact = r && r.ok === true && r.facts instanceof Map ? r.facts.get(typeId) : null;
    const volume = fact && typeof fact.volume === "number" && fact.volume > 0 ? fact.volume : null;
    if (volume !== null) cache.set(typeId, volume);
    return volume;
  };
}

function standingReader(adapter) {
  if (!adapter || typeof adapter.readCharacterStanding !== "function") return null;
  return (characterId, factionId) => adapter.readCharacterStanding(characterId, factionId);
}

function stationTypeIdsOf(C) {
  const L = C && C.look;
  if (!L || typeof L.typeIds !== "string") return null;
  const typeIds = L.typeIds.split(",").map((s) => s.trim()).filter((s) => s !== "").map(Number);
  if (typeIds.length === 0 || !typeIds.every((id) => Number.isSafeInteger(id) && id > 0)) return null;
  return [...new Set(typeIds)];
}

function lookOf(C) {
  const L = C && C.look;
  const typeIds = stationTypeIdsOf(C);
  if (typeIds === null) return null;
  const graphicId = Number.isSafeInteger(L.graphicId) && L.graphicId > 0 ? L.graphicId : 0;
  const global = L.global === true;
  if (graphicId === 0 && !global) return null;
  return { typeIds, graphicId, global };
}

function placementOf(C, getI18n) {
  const P = C && C.placement;
  const typeIds = stationTypeIdsOf(C);
  if (!P || typeIds === null) return null;
  const anywhere = P.anywhere === true;
  const maxPerSystem = Number.isSafeInteger(P.maxPerSystem) && P.maxPerSystem > 0 ? P.maxPerSystem : 0;
  if (!anywhere && maxPerSystem === 0) return null;
  const minSurfaceMeters = Number.isSafeInteger(P.minSurfaceMeters) && P.minSurfaceMeters > 0 ? P.minSurfaceMeters : 0;
  const message = (session, code, params) => {
    const key = PLACEMENT_TEXT_KEYS[code];
    if (!key) return null;
    const tx = textsFor(typeof getI18n === "function" ? getI18n() : null, session);
    const countParam = PLACEMENT_COUNT_PARAMS[code];
    return countParam ? tx.tn(key, params && params[countParam], params) : tx.t(key, params);
  };
  return { typeIds, anywhere, minSurfaceMeters, maxPerSystem, message };
}

function bindPlacement(seam, placement, logger) {
  if (placement === null || typeof seam.bindPlacement !== "function") return { ok: true, bound: false };
  let r;
  try {
    r = seam.bindPlacement(placement);
  } catch (err) {
    r = { ok: false, reason: "FUEL_STATION_PLACEMENT_FAILED", detail: messageOf(err) };
  }
  if (!r || r.ok !== true) {
    logger.log(`fuelDepots: station placement off (${String((r && (r.detail || r.reason)) || "no result")})`);
    return { ok: false };
  }
  return { ok: true, bound: r.bound === true };
}

function bindLook(seam, look, logger) {
  if (look === null || typeof seam.bindLook !== "function") return { ok: true, bound: false };
  let r;
  try {
    r = seam.bindLook(look);
  } catch (err) {
    r = { ok: false, reason: "FUEL_STATION_LOOK_FAILED", detail: messageOf(err) };
  }
  if (!r || r.ok !== true) {
    logger.log(`fuelDepots: station look off (${String((r && (r.detail || r.reason)) || "no result")})`);
    return { ok: false };
  }
  return { ok: true, bound: r.bound === true };
}

function refreshLoadedLook(seam, maxEntities, logger) {
  if (maxEntities <= 0 || typeof seam.refreshLoadedLook !== "function") return;
  let r;
  try {
    r = seam.refreshLoadedLook(maxEntities);
  } catch (err) {
    r = { ok: false, reason: "FUEL_STATION_LOOK_REFRESH_FAILED", detail: messageOf(err) };
  }
  if (!r || r.ok !== true) {
    logger.log(`fuelDepots: station look refresh skipped (${String((r && (r.detail || r.reason)) || "no result")})`);
    return;
  }
  logger.log(`fuelDepots: station look refreshed=${r.refreshed} failed=${r.failed} scenes=${r.scenes}`
    + `${r.truncated ? ` truncated at ${maxEntities}` : ""}`);
}

function seamOf(adapter) {
  let seam = null;
  let check;
  try {
    seam = adapter ? adapter.fuelDepotSpace : null;
    check = seam && typeof seam.checkSeams === "function" ? seam.checkSeams() : { ok: false, detail: "fuelDepotSpace" };
  } catch (err) {
    check = { ok: false, detail: messageOf(err) };
  }
  if (check && check.ok === true) return { ok: true, seam };
  return { ok: false, reason: "FUEL_DEPOT_SEAM_UNAVAILABLE", detail: String((check && (check.detail || check.reason))
    || "?") };
}

function systemNameOf(getGraph, systemId) {
  try {
    const g = typeof getGraph === "function" ? getGraph() : null;
    let system = g && typeof g.getSystem === "function" ? g.getSystem(systemId) : null;
    if (!system && g && typeof g.getGraph === "function") {
      const r = g.getGraph();
      system = r && r.ok && r.graph && typeof r.graph.getSystem === "function" ? r.graph.getSystem(systemId) : null;
    }
    return system && typeof system.name === "string" && system.name !== "" ? system.name : String(systemId);
  } catch (_err) {
    return String(systemId);
  }
}

function soldLineOf(deps, e) {
  const i18n = typeof deps.getI18n === "function" ? deps.getI18n() : null;
  const lang = i18n && typeof i18n.forCharacter === "function" ? i18n.forCharacter(e.ownerCharacterId) : null;
  const text = textsOfLang(i18n, lang).t(SOLD_TEXT_KEY, { units: e.units, isk: e.isk,
    system: systemNameOf(deps.getGraph, e.systemId) });
  return String(text).slice(0, NOTICE_MAX_LINE);
}

function ownerMailListener(deps, store, clock, logger) {
  const getNotices = typeof deps.getNotices === "function" ? deps.getNotices : () => null;
  return (e) => {
    if (e.state !== S.DONE || !isId(e.ownerCharacterId) || !(e.units > 0)) return;
    const notices = getNotices();
    if (!notices || typeof notices.enqueueItemsInTx !== "function" || typeof notices.getStatus !== "function"
      || notices.getStatus().state !== "running") return;
    const at = clock.now();
    const item = { eventKey: `fdep:sold:${e.saleId}`, characterId: e.ownerCharacterId, kind: SOLD_KIND,
      systemId: isId(e.systemId) ? e.systemId : 0, line: soldLineOf(deps, e), eventAt: at };
    const r = store.transaction("fuelDepots.mail", (db) => notices.enqueueItemsInTx(db, [item], at));
    const v = r && r.ok === true ? r.value : r;
    if (!v || v.ok !== true) {
      logger.log(`fuelDepots: owner mail for sale ${e.saleId} not queued (${String((v && v.reason) || "no result")})`);
    }
  };
}

function registerView(views, getStatus, logger) {
  if (!views || typeof views.registerView !== "function") return null;
  let r;
  try {
    r = views.registerView(VIEW_ID, { title: VIEW_TITLE,
      getData: () => ({ available: true, status: getStatus() }) });
  } catch (err) {
    r = { ok: false, reason: messageOf(err) };
  }
  if (r && r.ok === true) return r;
  logger.log(`fuelDepots: view ${VIEW_ID} not registered - ${String((r && r.reason) || "no result")}`);
  return null;
}

function startWindow(deps, service, logger) {
  try {
    const w = createFuelWindow({ adapter: deps.adapter || null, service, config: deps.config, clock: deps.clock,
      world: deps.world || null, graph: deps.getGraph, i18n: deps.getI18n, log: (line) => logger.log(line) });
    const r = w.start();
    if (!r || r.ok !== true) logger.log(`fuelDepots: window off (${String((r && r.reason) || "no result")})`);
    return w;
  } catch (err) {
    logger.log(`fuelDepots: window off (${messageOf(err)})`);
    return null;
  }
}

function startFuelDepots(deps) {
  try {
    const { config, persistence, clock, scheduler } = deps || {};
    const C = config && config.fuelDepots;
    if (!C || C.enabled !== true) return { ok: false, reason: "disabled_by_config" };
    if (!persistence || persistence.ok !== true || !persistence.store || !persistence.journal) {
      return { ok: false, reason: "dependency_disabled:persistence" };
    }
    const survival = typeof deps.getSurvival === "function" ? deps.getSurvival() : null;
    if (!survival || typeof survival.fuelOn !== "function" || typeof survival.fuelTypeIds !== "function") {
      return { ok: false, reason: "dependency_disabled:survival" };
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
    const bad = settingsRefusal(C);
    if (bad) return { ok: false, reason: START_FAILED, detail: bad };
    const worldSeed = Number.isSafeInteger(persistence.worldSeed) ? persistence.worldSeed : null;
    if (worldSeed === null) return { ok: false, reason: START_FAILED, detail: "worldSeed" };
    const s = seamOf(deps.adapter);
    if (!s.ok) return s;
    const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    const store = persistence.store;
    const repo = createFuelDepotsRepository({ journal: persistence.journal, limits: () => ({
      maxDepotsPerCharacter: C.maxDepotsPerCharacter, maxOpenDepots: C.maxOpenDepots,
      maxDepotLines: C.maxDepotLines }) });
    const bootAt = clock.now();
    const quotes = createQuoteBook({ rng: createRng(deriveSeed(worldSeed, "stream", QUOTE_STREAM, bootAt)),
      ttlMs: () => C.quoteTtlMs, maxCodeTries: MAX_CODE_TRIES,
      isCodeTaken: (characterId, code) => {
        const r = store.transaction("fuelDepots.code", (db) => repo.getSaleInTx(db, S.playerSaleId(characterId, code)));
        return !r || r.ok !== true || !r.value || r.value.ok !== true || r.value.sale !== null;
      } });
    const service = createFuelDepotsService({ store, repo, scheduler, seam: s.seam, survival, settings: C, clock,
      quotes, unitVolumeOf: unitVolumeReader(deps.adapter), telemetry: deps.telemetry || null,
      log: (line) => logger.log(line), worldSeed,
      payers: startPayers({ config, journal: persistence.journal, clock,
        getTreasury: typeof deps.getTreasury === "function" ? deps.getTreasury : null }),
      maxSpendPermille: maxSpendPermilleOf(config),
      getFuel: typeof deps.getFuel === "function" ? deps.getFuel : null,
      readStanding: standingReader(deps.adapter) });

    let registration;
    try {
      registration = scheduler.registerHandler(S.SALE_EVENT_TYPE, service.onSaleStep);
    } catch (err) {
      registration = { ok: false, reason: messageOf(err) };
    }
    if (!registration || !registration.ok) {
      return { ok: false, reason: START_FAILED,
        detail: `handler ${S.SALE_EVENT_TYPE}: ${(registration && registration.reason) || "no result"}` };
    }
    let sweepRegistration;
    try {
      sweepRegistration = scheduler.registerHandler(S.SWEEP_EVENT_TYPE, service.onSweep);
    } catch (err) {
      sweepRegistration = { ok: false, reason: messageOf(err) };
    }
    if (!sweepRegistration || !sweepRegistration.ok) {
      if (typeof registration.unregister === "function") swallow(() => registration.unregister());
      return { ok: false, reason: START_FAILED,
        detail: `handler ${S.SWEEP_EVENT_TYPE}: ${(sweepRegistration && sweepRegistration.reason) || "no result"}` };
    }
    const sweep = service.scheduleSweep(clock.now());
    if (!sweep.ok) logger.log(`fuelDepots: sweep not scheduled (${sweep.reason}); held sales wait for the next boot`);
    const look = bindLook(s.seam, lookOf(C), logger);
    if (look.bound === true) refreshLoadedLook(s.seam, C.look.refreshMax, logger);
    const lookStatus = () => (typeof s.seam.lookStats === "function" ? s.seam.lookStats() : null);
    const placement = bindPlacement(s.seam, placementOf(C, deps.getI18n), logger);
    const placementStatus = () => (typeof s.seam.placementStats === "function" ? s.seam.placementStats() : null);
    logger.log(`fuelDepots: running fuel=${service.getStatus().fuelOn ? "on" : "off"} range=${C.accessRangeMeters}m `
      + `price=${C.minUnitPriceIsk}-${C.maxUnitPriceIsk} look=${look.bound === true ? "on" : "off"} `
      + `placement=${placement.bound === true ? "on" : "off"}`);

    const mail = service.onSaleSettled(ownerMailListener(deps, store, clock, logger));
    let fuelWindow = null;
    let viewHandle = null;
    const facade = {
      openDepot: service.openDepot,
      setPrice: service.setPrice,
      closeDepot: service.closeDepot,
      quote: service.quote,
      confirm: service.confirm,
      viewForCharacter: service.viewForCharacter,
      ownerView: service.ownerView,
      describeItem: service.describeItem,
      pilotSystemOf: service.pilotSystemOf,
      listOpenNear: service.listOpenNear,
      planStopBuyInTx: service.planStopBuyInTx,
      noteStranded: service.noteStranded,
      planFactionBuysInTx: service.planFactionBuysInTx,
      clearStranded: service.clearStranded,
      pendingReserveBuysInTx: service.pendingReserveBuysInTx,
      onSaleSettled: service.onSaleSettled,
      getStatus: () => Object.freeze({ ...service.getStatus(), look: lookStatus(), placement: placementStatus(),
        window: fuelWindow ? fuelWindow.getStatus() : null, ownerMail: mail.ok === true, view: viewHandle !== null }),
      stop() {
        if (service.isStopped()) return;
        if (viewHandle) {
          const handle = viewHandle;
          viewHandle = null;
          swallow(() => handle.unregister());
        }
        if (fuelWindow) swallow(() => fuelWindow.stop());
        service.stop();
        if (look.bound === true) swallow(() => s.seam.bindLook(null));
        if (placement.bound === true) swallow(() => s.seam.bindPlacement(null));
        if (typeof registration.unregister === "function") swallow(() => registration.unregister());
        if (typeof sweepRegistration.unregister === "function") swallow(() => sweepRegistration.unregister());
      },
    };
    fuelWindow = startWindow(deps, service, logger);
    viewHandle = registerView(deps.views, facade.getStatus, logger);
    return { ok: true, fuelDepots: Object.freeze(facade), service };
  } catch (err) {
    return { ok: false, reason: START_FAILED, detail: messageOf(err) };
  }
}

module.exports = { startFuelDepots, createUnavailableFuelDepots, lookOf, placementOf, FACADE_METHODS };
