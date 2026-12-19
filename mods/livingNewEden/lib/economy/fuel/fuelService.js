"use strict";

const { FLEET_STATES, DESTROYED_STATE, parseFleetRoleList } = require("../../fleets/schema");
const S = require("./schema");
const { fuelCardOf } = require("./fuelView");
const { isotopesFromIce } = require("./iceYield");
const { ITEM_KIND_PI } = require("../trade/schema");
const { SCHEMA } = require("../../../config");

const PERMILLE = 1000;
const MILLI = 1000;
const MODE_RETREAT = "retreat";
const TRADE_MODE_RUN = "run";
const STATIONS_READY = "ready";
const STATION_ONLINE = "ONLINE";
const STATION_KIND_NPC = "npc";
const FUEL_PRICE_SOURCE = "base";
const ICE_READ_FAILED = "ICE_READ_FAILED";
const ICE_UNREADABLE = "ICE_UNREADABLE";
const ICE_READER_MISSING = "ICE_READER_MISSING";
const ICE_SOURCE = "ice";
const WALLET_FACTION = "faction";
const WALLET_NONE = "none";
const WALLET_FLOW = "fuel";
const WALLET_NO_FUNDS = "NO_FUNDS";
const WALLET_KEY_PREFIX = "lne-pay:fuel:";
const DEFAULT_MAX_ICE_FAILURES = (SCHEMA.find((r) => r.key === "trade.localResourcesMaxFailures") || {}).default;
const LIVE_STATES = Object.freeze(FLEET_STATES.filter((st) => st !== DESTROYED_STATE));
const METRICS = Object.freeze({
  charged: "survival.fuel.charged",
  units: "survival.fuel.units",
  refused: "survival.fuel.refused",
  exempt: "survival.fuel.exempt",
  shortfallUnits: "survival.fuel.shortfallUnits",
  seeded: "survival.fuel.seeded",
  boughtUnits: "survival.fuel.boughtUnits",
  boughtIsk: "survival.fuel.boughtIsk",
  noPrice: "survival.fuel.noPrice",
  noTreasury: "survival.fuel.noTreasury",
  errors: "survival.fuel.errors",
  unscheduled: "survival.fuel.unscheduled",
  iceUnits: "survival.fuel.iceUnits",
  offered: "survival.fuel.offered",
  deliveredUnits: "survival.fuel.deliveredUnits",
  iceReadFailed: "survival.fuel.iceReadFailed",
  tankEmpty: "survival.fuel.tankEmpty",
  tankCredited: "survival.fuel.tankCredited",
});

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const messageOf = (err) => String((err && err.message) || err);
const MAX_FLEET_ID = 64;
const isFleetId = (v) => typeof v === "string" && v.length > 0 && v.length <= MAX_FLEET_ID;
const countOf = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);
const openUnitsOf = (offer) => Math.max(0, countOf(offer.quantity) - countOf(offer.deliveredQuantity));

/**
 * @param {{survival:object, journal:object, repository:object, fleetRepository:object, scheduler:object|null,
 *   getTreasury:()=>object|null, config:object, telemetry?:object}} deps
 */
function createFuelService(deps) {
  const { survival, journal, repository, fleetRepository, config } = deps;
  const scheduler = deps.scheduler || null;
  const getTreasury = typeof deps.getTreasury === "function" ? deps.getTreasury : () => null;
  const payers = deps.payers && deps.payers.enabled === true && typeof deps.payers.debitInTx === "function"
    ? deps.payers : null;
  const telemetry = deps.telemetry && typeof deps.telemetry.count === "function" ? deps.telemetry : null;
  const F = config.survival.fuel;
  const listLimit = config.fleets.maxListLimit;
  const unrefusedRoles = parseFleetRoleList(F.unrefusedRoles) || Object.freeze([]);
  const exemptKinds = Object.freeze(String(F.exemptKinds || "").split(",").map((k) => k.trim()).filter(Boolean));
  const getRegistry = typeof deps.getRegistry === "function" ? deps.getRegistry : () => null;
  const getDepotChannel = typeof deps.getDepotChannel === "function" ? deps.getDepotChannel : () => null;
  const FD = config.fuelDepots || null;
  const routeMaxJumps = config.graph && Number.isSafeInteger(config.graph.routeMaxJumps) ? config.graph.routeMaxJumps
    : 0;
  const seedJumps = Math.max(F.seedJumps, routeMaxJumps);
  const targetJumps = Math.max(F.reserveTargetJumps, routeMaxJumps);
  const refusedByFaction = new Map();
  const totals = { charged: 0, refused: 0, exempt: 0, seeded: 0, purchases: 0, errors: 0 };
  let lastError = null;

  function count(name, n = 1) {
    if (telemetry === null || !(n > 0)) return;
    try {
      telemetry.count(METRICS[name], n);
    } catch (_err) {
    }
  }

  function noteError(reason) {
    totals.errors += 1;
    lastError = String(reason);
    count("errors");
  }

  function fuelActive() {
    try {
      return survival.fuelOn() === true && F.enabled === true;
    } catch (_err) {
      return false;
    }
  }

  function nextSlot(at) {
    const interval = F.purchaseIntervalMs;
    return (Math.floor(at / interval) + 1) * interval;
  }

  function needPerJumpOfFaction(tx, factionId) {
    const page = fleetRepository.listFleetsByFaction(tx, factionId, { states: [...LIVE_STATES], limit: listLimit });
    if (!page || page.ok !== true) return page || { ok: false, reason: "FLEETS_READ_FAILED" };
    let need = 0;
    for (const f of page.fleets) need += survival.unitsPerJumpForComposition(f.composition, factionId);
    return { ok: true, need };
  }

  function schedulePurchase(tx, factionId, at) {
    if (!scheduler || typeof scheduler.enqueue !== "function") {
      count("unscheduled");
      return;
    }
    const due = nextSlot(at);
    let r = null;
    try {
      r = scheduler.enqueue(S.PURCHASE_EVENT, factionId, due, { factionId }, S.purchaseEventKey(factionId, due),
        { tx, chained: true });
    } catch (_err) {
      r = null;
    }
    if (!r || r.ok !== true) count("unscheduled");
  }

  function ensureReserve(tx, factionId, at) {
    const g = repository.getInTx(tx, factionId);
    if (!g.ok || g.reserve) return g;
    const need = needPerJumpOfFaction(tx, factionId);
    if (!need.ok) return need;
    const units = Math.min(F.maxUnits, S.MAX_UNITS, Math.max(F.seedMinUnits, seedJumps * need.need));
    const seeded = repository.seedIfMissingInTx(tx, { factionId, units, at }, S.seedKey(factionId));
    if (!seeded.ok) return seeded;
    return { ok: true, reserve: seeded.reserve, seeded: seeded.seeded };
  }

  function exempt(leg) {
    return leg.mode === MODE_RETREAT || (leg.homeSystemId !== null && leg.targetSystemId === leg.homeSystemId)
      || unrefusedRoles.includes(leg.fleetRole);
  }

  function kindExempt(factionId) {
    if (exemptKinds.length === 0) return false;
    try {
      const registry = getRegistry();
      const entry = registry && typeof registry.getFaction === "function" ? registry.getFaction(factionId) : null;
      return Boolean(entry) && exemptKinds.includes(entry.kind);
    } catch (_err) {
      return false;
    }
  }

  const strandedByFaction = new Map();

  function treasuryAccountInTx(tx, factionId, at) {
    const treasury = treasuryOf();
    return treasury === null ? null : treasury.readMarketAccountInDb(tx, factionId, at);
  }

  const canBuyFromTreasury = (account) => Boolean(account) && account.ok === true && account.mode === "ready"
    && account.seeded === true;

  function hasOfferStationInTx(tx, factionId) {
    if (fuelTypeIds().length === 0 || !(F.maxOpenBuyOffers > 0)) return { ok: true, found: false };
    const ch = tradeChannelOf();
    if (ch === null) return { ok: true, found: false };
    const listed = offerStationsInTx(tx, ch, factionId);
    return listed.ok ? { ok: true, found: listed.stations.length > 0 } : listed;
  }

  const treasuryConfigOff = Boolean(config.treasury) && config.treasury.enabled !== true;

  function strandedInTx(tx, factionId, at) {
    const cached = strandedByFaction.get(factionId);
    if (cached && at >= cached.at && at - cached.at < F.purchaseIntervalMs) return cached.stranded;
    try {
      const account = treasuryConfigOff ? null : treasuryAccountInTx(tx, factionId, at);
      if (account && account.ok === false) {
        noteError(`FUEL_TREASURY_READ_FAILED: ${account.reason}`);
        return false;
      }
      let stranded = false;
      if (!canBuyFromTreasury(account)) {
        const offer = hasOfferStationInTx(tx, factionId);
        if (!offer.ok) return false;
        stranded = offer.found === false;
      }
      const settled = treasuryConfigOff || (Boolean(account) && account.ok === true && account.mode === "ready");
      if (settled) strandedByFaction.set(factionId, { at, stranded });
      else strandedByFaction.delete(factionId);
      return stranded;
    } catch (err) {
      noteError(`FUEL_SOURCES_READ_FAILED: ${messageOf(err)}`);
      return false;
    }
  }

  function exemptLeg() {
    totals.exempt += 1;
    count("exempt");
    return { ok: true };
  }

  function reserveShortInTx(tx, factionId, units) {
    const g = repository.getInTx(tx, factionId);
    return g.ok === true && (!g.reserve || g.reserve.units < units);
  }

  function tankActive() {
    return Boolean(FD) && FD.enabled === true && Boolean(FD.fleets) && FD.fleets.enabled === true
      && Number.isSafeInteger(FD.fleets.tankJumps) && FD.fleets.tankJumps > 0;
  }

  function depotChannelOf() {
    try {
      const ch = getDepotChannel();
      return ch && typeof ch.planStopBuyInTx === "function" ? ch : null;
    } catch (_err) {
      return null;
    }
  }

  function buyChannelOf() {
    try {
      const ch = getDepotChannel();
      return ch && typeof ch.noteStranded === "function" && typeof ch.planFactionBuysInTx === "function" ? ch : null;
    } catch (_err) {
      return null;
    }
  }

  function noteStranded(leg) {
    if (!isId(leg.startSystemId)) return;
    const ch = buyChannelOf();
    if (ch === null) return;
    try {
      ch.noteStranded(leg.factionId, leg.startSystemId);
    } catch (err) {
      noteError(`FUEL_STRANDED_NOTE_FAILED: ${messageOf(err)}`);
    }
  }

  function depotBuysInTx(tx, spec) {
    const none = { units: 0, isk: 0, systemIds: [] };
    const ch = buyChannelOf();
    if (ch === null) return none;
    let r;
    try {
      r = ch.planFactionBuysInTx(tx, spec);
    } catch (err) {
      r = { ok: false, reason: `FUEL_DEPOT_BUY_FAILED: ${messageOf(err)}` };
    }
    if (!r || r.ok !== true) {
      noteError((r && r.reason) || "FUEL_DEPOT_BUY_NO_RESULT");
      return none;
    }
    return { units: Math.max(0, r.units || 0), isk: Math.max(0, r.isk || 0),
      systemIds: Array.isArray(r.systemIds) ? r.systemIds.filter(isId) : [] };
  }

  function pendingDepotBuysInTx(tx, factionId) {
    const none = { ok: true, units: 0, isk: 0, truncated: false };
    let ch = null;
    try {
      const got = getDepotChannel();
      ch = got && typeof got.pendingReserveBuysInTx === "function" ? got : null;
    } catch (_err) {
      ch = null;
    }
    if (ch === null) return none;
    let r;
    try {
      r = ch.pendingReserveBuysInTx(tx, factionId);
    } catch (err) {
      r = { ok: false, reason: `FUEL_DEPOT_PENDING_FAILED: ${messageOf(err)}` };
    }
    if (!r || r.ok !== true) {
      noteError((r && r.reason) || "FUEL_DEPOT_PENDING_NO_RESULT");
      return { ok: false };
    }
    return { ok: true, units: Math.max(0, r.units || 0), isk: Math.max(0, r.isk || 0), truncated: r.truncated === true };
  }

  function clearBoughtSystems(factionId, systemIds) {
    if (!Array.isArray(systemIds) || systemIds.length === 0) return;
    try {
      const ch = getDepotChannel();
      if (ch && typeof ch.clearStranded === "function") ch.clearStranded(factionId, systemIds);
    } catch (err) {
      noteError(`FUEL_STRANDED_CLEAR_FAILED: ${messageOf(err)}`);
    }
  }

  function stopBudgetIsk(tx, factionId, at) {
    try {
      const account = treasuryConfigOff ? null : treasuryAccountInTx(tx, factionId, at);
      if (!canBuyFromTreasury(account)) return 0;
      return Math.max(0, Math.floor((account.balanceIsk * F.maxSpendPermille) / PERMILLE));
    } catch (err) {
      noteError(`FUEL_STOP_BUDGET_FAILED: ${messageOf(err)}`);
      return 0;
    }
  }

  function firstLowIndex(leg, startTank, capacity, perJump) {
    const below = FD.fleets.refuelBelowPermille;
    for (let i = 0; i < leg.systems.length - 1; i += 1) {
      const t = startTank - perJump * i;
      if (t < perJump || t * PERMILLE < below * capacity) return i;
    }
    return -1;
  }

  function planStopInTx(tx, leg, startTank, endTank, capacity, perJump) {
    if (leg.mode === MODE_RETREAT || leg.wormholes === true || !Array.isArray(leg.systems) || leg.systems.length - 1 !== leg.gateJumps
      || !isTime(leg.departAt) || !isId(leg.jumpMs) || !Number.isSafeInteger(leg.legSeq)) return 0;
    const ch = depotChannelOf();
    if (ch === null) return 0;
    const first = firstLowIndex(leg, startTank, capacity, perJump);
    if (first < 0) return 0;
    let r;
    try {
      r = ch.planStopBuyInTx(tx, { fleetId: leg.fleetId, factionId: leg.factionId,
        systemIds: leg.systems.slice(first, -1), firstIndex: first, tank: endTank, capacity, perJump,
        legSeq: leg.legSeq, at: leg.at, departAt: leg.departAt, jumpMs: leg.jumpMs,
        budgetIsk: stopBudgetIsk(tx, leg.factionId, leg.at) });
    } catch (err) {
      r = { ok: false, reason: `FUEL_STOP_FAILED: ${messageOf(err)}` };
    }
    if (!r || r.ok !== true) {
      noteError((r && r.reason) || "FUEL_STOP_NO_RESULT");
      return 0;
    }
    return r.stop ? FD.visits.holdMs : 0;
  }

  function refillAtHomeInTx(tx, leg, room) {
    const reserve = ensureReserve(tx, leg.factionId, leg.at);
    if (!reserve.ok) {
      noteError(reserve.reason);
      return 0;
    }
    if (reserve.seeded === true) {
      totals.seeded += 1;
      count("seeded");
      schedulePurchase(tx, leg.factionId, leg.at);
    }
    const units = Math.min(room, reserve.reserve.units);
    if (units < 1) return 0;
    const d = repository.debitInTx(tx, { factionId: leg.factionId, units, partial: true, at: leg.at });
    if (!d.ok) {
      noteError(d.reason);
      return 0;
    }
    count("units", d.paid);
    return d.paid;
  }

  function walletPayerInTx(tx, leg) {
    if (payers === null) return null;
    try {
      const r = payers.resolveFleetPayerInTx(tx, { fleetId: leg.fleetId, factionId: leg.factionId });
      if (!r || r.ok !== true) {
        noteError(`FUEL_PAYER_FAILED: ${(r && r.reason) || "no result"}`);
        return null;
      }
      return r.payer.kind === WALLET_FACTION || r.payer.kind === WALLET_NONE ? null : r.payer;
    } catch (err) {
      noteError(`FUEL_PAYER_FAILED: ${messageOf(err)}`);
      return null;
    }
  }

  function walletKeyOf(leg) {
    return `${WALLET_KEY_PREFIX}${leg.fleetId}:${Number.isSafeInteger(leg.legSeq) ? leg.legSeq : `t${leg.at}`}`;
  }

  function walletCost(tx, leg, units, payer) {
    if (!isTime(leg.at) || !isFleetId(leg.fleetId)) return { ok: true };
    const unitIsk = survival.isotopeUnitIsk();
    if (!(unitIsk > 0)) {
      count("noPrice");
      return { ok: true };
    }
    const isk = Math.ceil(units * unitIsk);
    if (!Number.isSafeInteger(isk) || isk < 1) return { ok: true };
    let d;
    try {
      d = payers.debitInTx(tx, payer, { isk, at: leg.at, flow: WALLET_FLOW }, walletKeyOf(leg));
    } catch (err) {
      d = { ok: false, reason: `DEBIT_FAILED: ${messageOf(err)}` };
    }
    if (d && d.ok === true) {
      totals.charged += 1;
      count("charged");
      count("units", units);
      return { ok: true };
    }
    if (d && d.reason === WALLET_NO_FUNDS && !exempt(leg)) {
      totals.refused += 1;
      count("refused");
      return { ok: false, reason: S.GATE_FUEL_SHORT, detail: `isk=${isk} payer=${payer.kind}:${payer.id}` };
    }
    if (!d || d.reason !== WALLET_NO_FUNDS) noteError((d && d.reason) || "FUEL_PAYER_NO_RESULT");
    return { ok: true };
  }

  function tankLegCost(tx, leg, perJump, need) {
    const capacity = Math.min(S.MAX_UNITS, perJump * FD.fleets.tankJumps);
    const payer = walletPayerInTx(tx, leg);
    const g = repository.getTankInTx(tx, leg.fleetId);
    if (!g.ok) {
      noteError(g.reason);
      return payer === null ? reserveCost(tx, leg, Math.min(need, S.MAX_UNITS)) : walletCost(tx, leg,
        Math.min(need, S.MAX_UNITS), payer);
    }
    let tank = g.tank ? Math.min(g.tank.units, capacity) : capacity;
    if (payer === null && tank < capacity && leg.homeSystemId !== null && leg.startSystemId === leg.homeSystemId) {
      tank += refillAtHomeInTx(tx, leg, capacity - tank);
    }
    const startTank = tank;
    const fromTank = Math.min(tank, need);
    if (need > fromTank) {
      const units = Math.min(need - fromTank, S.MAX_UNITS);
      const rest = payer === null ? reserveCost(tx, leg, units) : walletCost(tx, leg, units, payer);
      if (!rest.ok) return rest;
    }
    tank -= fromTank;
    const w = repository.writeTankInTx(tx, { fleetId: leg.fleetId, units: tank, capacity, at: leg.at });
    if (!w.ok) {
      noteError(w.reason);
      return { ok: true };
    }
    if (tank === 0) count("tankEmpty");
    const holdMs = planStopInTx(tx, leg, startTank, tank, capacity, perJump);
    return holdMs > 0 ? { ok: true, holdMs } : { ok: true };
  }

  function legCost(tx, leg) {
    if (!fuelActive()) return { ok: true };
    if (!leg || !isId(leg.factionId) || !Number.isSafeInteger(leg.gateJumps) || leg.gateJumps < 1) return { ok: true };
    if (kindExempt(leg.factionId)) return exemptLeg();
    const perJump = survival.unitsPerJumpForComposition(leg.composition, leg.factionId);
    const need = perJump * leg.gateJumps;
    if (!(need > 0)) return { ok: true };
    if (tankActive() && isFleetId(leg.fleetId) && isTime(leg.at) && Number.isSafeInteger(perJump)) {
      return tankLegCost(tx, leg, perJump, need);
    }
    const payer = isFleetId(leg.fleetId) ? walletPayerInTx(tx, leg) : null;
    if (payer !== null) return walletCost(tx, leg, Math.min(need, S.MAX_UNITS), payer);
    return reserveCost(tx, leg, Math.min(need, S.MAX_UNITS));
  }

  function reserveCost(tx, leg, units) {
    if (isTime(leg.at) && reserveShortInTx(tx, leg.factionId, units) && strandedInTx(tx, leg.factionId, leg.at)) {
      return exemptLeg();
    }
    const reserve = ensureReserve(tx, leg.factionId, leg.at);
    if (!reserve.ok) {
      noteError(reserve.reason);
      return { ok: true };
    }
    const partial = exempt(leg);
    let d;
    try {
      d = repository.debitInTx(tx, { factionId: leg.factionId, units, partial, at: leg.at });
    } catch (err) {
      d = { ok: false, reason: `DEBIT_FAILED: ${messageOf(err)}` };
    }
    if (!d.ok && d.reason === S.GATE_FUEL_SHORT) {
      totals.refused += 1;
      refusedByFaction.set(leg.factionId, (refusedByFaction.get(leg.factionId) || 0) + 1);
      count("refused");
      noteStranded(leg);
      return { ok: false, reason: S.GATE_FUEL_SHORT, detail: `need=${d.need} have=${d.have}` };
    }
    if (reserve.seeded === true) {
      totals.seeded += 1;
      count("seeded");
      schedulePurchase(tx, leg.factionId, leg.at);
    }
    if (!d.ok) {
      noteError(d.reason);
      return { ok: true };
    }
    totals.charged += 1;
    count("charged");
    count("units", d.paid);
    count("shortfallUnits", d.short);
    return { ok: true };
  }

  function fuelTypeIds() {
    try {
      const list = survival.fuelTypeIds();
      return Array.isArray(list) ? [...new Set(list.filter(isId))].sort((a, b) => a - b) : [];
    } catch (_err) {
      return [];
    }
  }

  function isFuelType(typeId) {
    return isId(typeId) && fuelActive() && fuelTypeIds().includes(typeId);
  }

  const iceBySystem = new Map();
  const iceFailures = new Map();
  const materialsByType = new Map();
  const tradeCfg = config.trade || {};
  const maxIceFailures = Number.isSafeInteger(tradeCfg.localResourcesMaxFailures)
    && tradeCfg.localResourcesMaxFailures > 0 ? tradeCfg.localResourcesMaxFailures : DEFAULT_MAX_ICE_FAILURES;

  function iceFailureDetail(r, systemId) {
    if (!r || r.ok !== true) return (r && r.reason) || "READ_FAILED";
    const hit = Array.isArray(r.issues) ? r.issues.find((i) => i && i.source === ICE_SOURCE && i.systemId === systemId)
      : null;
    return hit ? String(hit.detail) : "ICE_UNKNOWN";
  }

  function iceTypesOf(systemId) {
    if (iceBySystem.has(systemId)) return { ok: true, typeIds: iceBySystem.get(systemId) };
    const failed = iceFailures.get(systemId) || 0;
    if (failed >= maxIceFailures) return { ok: false, reason: ICE_UNREADABLE };
    const adapter = deps.adapter;
    if (!adapter || typeof adapter.readLocalResources !== "function") return { ok: false, reason: ICE_READER_MISSING };
    let r;
    try {
      r = adapter.readLocalResources([systemId], []);
    } catch (err) {
      r = { ok: false, reason: messageOf(err) };
    }
    const sys = r && r.ok === true && r.systems instanceof Map ? r.systems.get(systemId) : null;
    const ice = sys && sys.ice && Array.isArray(sys.ice.typeIds) ? sys.ice.typeIds.filter(isId) : null;
    if (ice === null) {
      iceFailures.set(systemId, failed + 1);
      count("iceReadFailed");
      noteError(`${ICE_READ_FAILED}: ${iceFailureDetail(r, systemId)}`);
      return { ok: false, reason: ICE_READ_FAILED };
    }
    iceFailures.delete(systemId);
    iceBySystem.set(systemId, ice);
    return { ok: true, typeIds: ice };
  }

  function materialsReady(typeIds) {
    const missing = typeIds.filter((id) => !materialsByType.has(id));
    if (missing.length === 0) return true;
    const adapter = deps.adapter;
    if (!adapter || typeof adapter.readTypeMaterials !== "function") return false;
    const r = adapter.readTypeMaterials(missing);
    if (!r || r.ok !== true || !(r.materials instanceof Map)) return false;
    for (const id of missing) materialsByType.set(id, r.materials.get(id) || []);
    return true;
  }

  function iceYieldOf(systemId, units) {
    if (!fuelActive() || !isId(systemId) || !isId(units) || !(F.iceYieldPermille > 0)) return null;
    try {
      const ice = iceTypesOf(systemId);
      if (!ice.ok || ice.typeIds.length === 0 || !materialsReady(ice.typeIds)) return null;
      const c = isotopesFromIce({ iceTypeIds: ice.typeIds, materialsOf: (id) => materialsByType.get(id) || [],
        fuelTypeIds: fuelTypeIds(), units, yieldPermille: F.iceYieldPermille });
      return c.isotopes > 0 ? c : null;
    } catch (err) {
      noteError(`ICE_YIELD_FAILED: ${messageOf(err)}`);
      return null;
    }
  }

  function creditReserveInTx(tx, spec, key, metric) {
    if (!fuelActive()) return { ok: false, reason: "FUEL_OFF" };
    const s0 = spec || {};
    if (!isId(s0.factionId) || !isId(s0.units) || !isTime(s0.at)) return { ok: false, reason: "FUEL_CREDIT_INVALID" };
    const reserve = ensureReserve(tx, s0.factionId, s0.at);
    if (!reserve.ok) return reserve;
    if (reserve.seeded === true) schedulePurchase(tx, s0.factionId, s0.at);
    const c = repository.creditInTx(tx, { factionId: s0.factionId, units: Math.min(s0.units, S.MAX_UNITS), at: s0.at,
      cap: F.maxUnits }, key);
    if (c.ok && c.duplicate !== true) count(metric, c.added);
    return c;
  }

  const creditIceInTx = (tx, spec, key) => creditReserveInTx(tx, spec, key, "iceUnits");
  const creditDeliveryInTx = (tx, spec, key) => creditReserveInTx(tx, spec, key, "deliveredUnits");

  function readFleetTankInTx(tx, fleetId) {
    if (!isFleetId(fleetId)) return { ok: false, reason: "FUEL_TANK_INVALID" };
    const g = repository.getTankInTx(tx, fleetId);
    if (!g.ok || g.tank === null) return g;
    const f = fleetRepository.getFleet(tx, fleetId);
    if (!f || f.ok !== true) return { ok: false, reason: (f && f.reason) || "FLEET_READ_FAILED" };
    if (f.fleet === null || f.fleet.state === DESTROYED_STATE) return { ok: true, tank: null };
    return g;
  }

  function dropFleetTankInTx(tx, ev) {
    if (!ev || !isFleetId(ev.fleetId)) return { ok: false, reason: "FUEL_TANK_INVALID" };
    return repository.deleteTankInTx(tx, ev.fleetId);
  }

  function pruneOrphanTanksInTx(tx, spec) {
    const s0 = spec || {};
    if (typeof s0.after !== "string" || !isId(s0.limit)) return { ok: false, reason: "FUEL_TANK_PRUNE_INVALID" };
    const page = repository.listTankIdsAfterInTx(tx, s0.after, s0.limit);
    if (!page.ok) return page;
    let deleted = 0;
    for (const fleetId of page.fleetIds) {
      const f = fleetRepository.getFleet(tx, fleetId);
      if (!f || f.ok !== true) return { ok: false, reason: (f && f.reason) || "FLEET_READ_FAILED" };
      if (f.fleet !== null && f.fleet.state !== DESTROYED_STATE) continue;
      const d = repository.deleteTankInTx(tx, fleetId);
      if (!d.ok) return d;
      deleted += d.deleted;
    }
    const next = page.truncated ? page.fleetIds[page.fleetIds.length - 1] : "";
    return { ok: true, deleted, next };
  }

  function creditFleetTankInTx(tx, spec, key) {
    const s0 = spec || {};
    if (!isFleetId(s0.fleetId) || !isId(s0.units) || !isTime(s0.at)) return { ok: false, reason: "FUEL_TANK_CREDIT_INVALID" };
    const c = repository.creditTankInTx(tx, { fleetId: s0.fleetId, units: Math.min(s0.units, S.MAX_UNITS), at: s0.at },
      key);
    if (c.ok && c.duplicate !== true) count("tankCredited", c.added);
    return c;
  }

  function tradeChannelOf() {
    let trade = null;
    let stations = null;
    try {
      trade = typeof deps.getTrade === "function" ? deps.getTrade() : null;
      stations = typeof deps.getStations === "function" ? deps.getStations() : null;
    } catch (_err) {
      return null;
    }
    if (!trade || typeof trade.getMode !== "function" || trade.getMode() !== TRADE_MODE_RUN
      || typeof trade.planOfferInTx !== "function" || !trade.offers
      || typeof trade.offers.listOpenBuysOfTypes !== "function") return null;
    if (!stations || typeof stations.getMode !== "function" || stations.getMode() !== STATIONS_READY
      || !stations.repository || typeof stations.repository.listStationsOfFaction !== "function") return null;
    return { trade, stationRepository: stations.repository };
  }

  function offerStationsInTx(tx, ch, factionId) {
    const listed = ch.stationRepository.listStationsOfFaction(tx, factionId, { states: [STATION_ONLINE] });
    if (!listed || listed.ok !== true) return { ok: false, reason: (listed && listed.reason) || "STATIONS_READ_FAILED" };
    const stations = listed.records.filter((s) => s.kind === STATION_KIND_NPC && isId(s.systemId)
      && isId(s.ownerCorporationId)).sort((a, b) => (a.stationId < b.stationId ? -1 : a.stationId > b.stationId ? 1 : 0));
    return { ok: true, stations };
  }

  function maintainOffersInTx(tx, factionId, dueAt, at, deficit, price) {
    const none = { channel: false, created: 0, units: 0 };
    const types = fuelTypeIds();
    if (types.length === 0 || !(F.maxOpenBuyOffers > 0)) return none;
    const ch = tradeChannelOf();
    if (ch === null) return none;
    const listed = offerStationsInTx(tx, ch, factionId);
    if (!listed.ok) return none;
    const stations = listed.stations;
    if (stations.length === 0) return none;
    const open = ch.trade.offers.listOpenBuysOfTypes(tx, factionId, ITEM_KIND_PI, types, F.maxOpenBuyOffers);
    if (!open || open.ok !== true) return none;
    let openCount = open.offers.length;
    let units = 0;
    for (const o of open.offers) units += openUnitsOf(o);
    const busy = new Set(open.offers.map((o) => o.stationId));
    const unitPriceMilli = Math.ceil(price * F.buyPremiumPermille);
    const refPriceMilli = Math.max(1, Math.ceil(price * MILLI));
    const quantity = Math.min(F.buyOfferQuantity, deficit);
    const iskTotal = Math.ceil((quantity * unitPriceMilli) / MILLI);
    let created = 0;
    for (let i = 0; i < stations.length && openCount < F.maxOpenBuyOffers; i += 1) {
      const st = stations[i];
      if (busy.has(st.stationId)) continue;
      const typeId = types[i % types.length];
      const r = ch.trade.planOfferInTx(tx, { factionId, stationId: st.stationId, systemId: st.systemId,
        issuerCorporationId: st.ownerCorporationId, itemKind: ITEM_KIND_PI, itemKey: `type:${typeId}`, typeId, quantity,
        unitPriceMilli, iskTotal, refPriceMilli, capPriceMilli: null, priceSource: FUEL_PRICE_SOURCE,
        expiresAt: at + config.trade.offerTtlMs, at }, S.offerKey(factionId, dueAt, st.stationId));
      if (r && r.ok === true) {
        openCount += 1;
        if (r.duplicate !== true) {
          created += 1;
          units += quantity;
        }
      }
    }
    return { channel: openCount > 0, created, units };
  }

  function treasuryOf() {
    try {
      const t = getTreasury();
      return t && typeof t.settleMarketInTx === "function" && typeof t.readMarketAccountInDb === "function" ? t : null;
    } catch (_err) {
      return null;
    }
  }

  function purchaseInTx(tx, factionId, dueAt, at) {
    strandedByFaction.delete(factionId);
    const key = S.buyKey(factionId, dueAt);
    const seen = journal.findByKey(tx, key);
    if (!seen.ok) return seen;
    if (seen.found) return { ok: true, duplicate: true, units: 0, isk: 0 };
    const g = repository.getInTx(tx, factionId);
    if (!g.ok) return g;
    if (!g.reserve) return { ok: true, units: 0, isk: 0 };
    const need = needPerJumpOfFaction(tx, factionId);
    if (!need.ok) return need;
    const pending = pendingDepotBuysInTx(tx, factionId);
    if (!pending.ok || pending.truncated) return { ok: true, units: 0, isk: 0 };
    const deficit = Math.min(targetJumps * need.need, F.maxUnits) - g.reserve.units - pending.units;
    if (deficit < 1) return { ok: true, units: 0, isk: 0 };
    const price = survival.isotopeUnitIsk();
    if (!(price > 0)) return { ok: true, units: 0, isk: 0, noPrice: true };
    const offers = maintainOffersInTx(tx, factionId, dueAt, at, deficit, price);
    const offered = offers.created;
    const uncovered = deficit - offers.units;
    if (uncovered < 1) return { ok: true, units: 0, isk: 0, offered };
    const unitIsk = Math.max(1, Math.ceil(price));
    const treasury = treasuryOf();
    const account = treasury ? treasury.readMarketAccountInDb(tx, factionId, at) : null;
    if (!account || account.ok !== true || account.mode !== "ready" || account.seeded !== true) {
      return { ok: true, units: 0, isk: 0, offered, noTreasury: true };
    }
    const fullBudget = Math.max(0, Math.floor((account.balanceIsk * F.maxSpendPermille) / PERMILLE) - pending.isk);
    const depots = depotBuysInTx(tx, { factionId, deficit: uncovered, budgetIsk: fullBudget, dueAt, at });
    const bought = { factionId, offered, depotSystems: depots.systemIds };
    const budget = Math.max(0, fullBudget - depots.isk);
    const units = Math.min(uncovered - depots.units, Math.floor(budget / unitIsk));
    if (units < 1) return { ok: true, units: 0, isk: 0, ...bought };
    const isk = units * unitIsk;
    const r = journal.applyOnce(tx, { key, aggregate: { type: S.AGGREGATE, id: factionId }, eventType: S.EVENT_BUY,
      payload: { factionId, dueAt } }, (db) => {
      const paid = treasury.settleMarketInTx(db, { factionId, salesIsk: 0, buysIsk: isk, at }, `${key}:isk`);
      if (!paid || paid.ok !== true) return paid || { ok: false, reason: "TREASURY_SETTLE_FAILED" };
      const c = repository.creditInTx(db, { factionId, units, at, cap: F.maxUnits }, `${key}:units`);
      if (!c.ok) return c;
      return { ok: true };
    });
    if (r.ok) return { ok: true, units, isk, ...bought };
    const refusal = r.reason === "APPLY_REFUSED" && r.refusal ? r.refusal : r;
    if (typeof refusal.reason === "string" && refusal.reason.startsWith("TREASURY_")) {
      return { ok: true, units: 0, isk: 0, noTreasury: true, ...bought };
    }
    return refusal;
  }

  function onPurchaseCommitted(v) {
    if (!v || v.ok !== true) return;
    if (isId(v.factionId)) clearBoughtSystems(v.factionId, v.depotSystems);
    if (v.noPrice) count("noPrice");
    if (v.noTreasury) count("noTreasury");
    if (v.offered > 0) count("offered", v.offered);
    if (v.units > 0) {
      totals.purchases += 1;
      count("boughtUnits", v.units);
      count("boughtIsk", v.isk);
    }
  }

  function onPurchase(ev, hctx) {
    try {
      const p = ev && ev.payload;
      const factionId = p && p.factionId;
      if (!isId(factionId) || !isTime(ev.dueAt)) {
        return { ok: false, reason: "FUEL_PURCHASE_PAYLOAD_INVALID", permanent: true };
      }
      const at = hctx && isTime(hctx.anchorAt) ? hctx.anchorAt : ev.dueAt;
      const due = nextSlot(at);
      const reschedule = { eventType: S.PURCHASE_EVENT, aggregateId: String(factionId), dueAt: due,
        payload: { factionId }, idempotencyKey: S.purchaseEventKey(factionId, due) };
      if (!fuelActive()) return { ok: true, outcome: "FUEL_OFF", reschedule };
      return { ok: true, outcome: "PURCHASE", reschedule, onCommitted: onPurchaseCommitted,
        effect: (tx) => purchaseInTx(tx, factionId, ev.dueAt, at) };
    } catch (err) {
      return { ok: false, reason: `FUEL_PURCHASE_FAILED: ${messageOf(err)}` };
    }
  }

  function readFactionFuelInTx(tx, factionId) {
    const g = repository.getInTx(tx, factionId);
    if (!g.ok) return g;
    if (!g.reserve) return { ok: true, fuel: null };
    let perJump = 0;
    if (fuelActive()) {
      const need = needPerJumpOfFaction(tx, factionId);
      if (!need.ok) return need;
      perJump = need.need;
    }
    return { ok: true, fuel: fuelCardOf(g.reserve, perJump, refusedByFaction.get(factionId) || 0) };
  }

  function bootstrap(store, at) {
    if (!scheduler || typeof scheduler.enqueue !== "function") return { ok: true, scheduled: 0 };
    const read = store.transaction("fuel.bootstrap", (db) => repository.listFactionIdsInTx(db));
    const list = read && read.ok ? read.value : read;
    if (!list || list.ok !== true) return { ok: false, reason: (list && list.reason) || "TX_FAILED" };
    const due = nextSlot(at);
    let scheduled = 0;
    for (const factionId of list.factionIds) {
      const r = scheduler.enqueue(S.PURCHASE_EVENT, factionId, due, { factionId }, S.purchaseEventKey(factionId, due));
      if (r && r.ok === true) scheduled += r.duplicate ? 0 : 1;
      else count("unscheduled");
    }
    return { ok: true, scheduled };
  }

  return Object.freeze({
    legCost,
    onPurchase,
    readFactionFuelInTx,
    isFuelType,
    iceYieldOf,
    creditIceInTx,
    creditDeliveryInTx,
    creditFleetTankInTx,
    readFleetTankInTx,
    dropFleetTankInTx,
    pruneOrphanTanksInTx,
    bootstrap,
    getStatus: () => Object.freeze({ active: fuelActive(), ...totals, lastError }),
  });
}

module.exports = { createFuelService, METRICS };
