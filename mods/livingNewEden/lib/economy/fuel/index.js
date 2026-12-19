"use strict";

const { createFuelRepository } = require("./fuelRepository");
const { createFuelService } = require("./fuelService");
const { startPayers } = require("../payers");
const S = require("./schema");

const messageOf = (err) => String((err && err.message) || err);

function swallow(fn) {
  try {
    fn();
  } catch (_err) {
  }
}

/**
 * Without the survival rules nothing is registered and travel stays unchanged.
 * @returns {{ok:true, fuel:object|null, reason?:string}|{ok:false, reason:string, detail?:string}}
 */
function createFuel(deps) {
  const { fleets, survival, scheduler, store, journal, config, clock } = deps;
  if (!survival) return { ok: true, fuel: null, reason: "SURVIVAL_ABSENT" };
  const travel = fleets && fleets.travel;
  if (!travel || typeof travel.addLegCostHook !== "function" || !fleets.repository) {
    return { ok: true, fuel: null, reason: "TRAVEL_UNAVAILABLE" };
  }
  if (!store || !journal || !scheduler || typeof scheduler.registerHandler !== "function") {
    return { ok: true, fuel: null, reason: "PERSISTENCE_UNAVAILABLE" };
  }
  const repository = createFuelRepository({ journal });
  const getTreasury = typeof deps.getTreasury === "function" ? deps.getTreasury : () => deps.treasury || null;
  const service = createFuelService({ survival, journal, repository, fleetRepository: fleets.repository, scheduler,
    getTreasury, config, payers: startPayers({ config, journal, clock, getTreasury }),
    telemetry: deps.telemetry || null, adapter: deps.adapter || null,
    getTrade: typeof deps.getTrade === "function" ? deps.getTrade : null,
    getStations: typeof deps.getStations === "function" ? deps.getStations : null,
    getRegistry: typeof deps.getRegistry === "function" ? deps.getRegistry : null,
    getDepotChannel: typeof deps.getDepotChannel === "function" ? deps.getDepotChannel : null });
  const hook = travel.addLegCostHook(service.legCost);
  if (!hook || hook.ok !== true) return { ok: false, reason: "FUEL_HOOK_REFUSED", detail: hook && hook.reason };
  let handler;
  try {
    handler = scheduler.registerHandler(S.PURCHASE_EVENT, service.onPurchase);
  } catch (err) {
    handler = { ok: false, reason: messageOf(err) };
  }
  if (!handler || handler.ok !== true) {
    hook.remove();
    return { ok: false, reason: "FUEL_HANDLER_REFUSED", detail: handler && handler.reason };
  }
  const repo = fleets.repository;
  let dropOnDestroy = false;
  if (typeof repo.setDestroyedListener === "function") {
    try {
      const r = repo.setDestroyedListener(service.dropFleetTankInTx);
      dropOnDestroy = Boolean(r && r.ok === true);
    } catch (_err) {
      dropOnDestroy = false;
    }
  }
  if (!dropOnDestroy && typeof deps.log === "function") {
    swallow(() => deps.log("fuel: fleet tanks are not dropped when a fleet dies; the fuel station sweep removes them"));
  }
  let boot;
  try {
    boot = service.bootstrap(store, clock.now());
  } catch (err) {
    boot = { ok: false, reason: messageOf(err) };
  }
  let stopped = false;
  return { ok: true, fuel: Object.freeze({
    legCost: service.legCost,
    readFactionFuelInTx: service.readFactionFuelInTx,
    isFuelType: (typeId) => !stopped && service.isFuelType(typeId),
    iceYieldOf: (systemId, units) => (stopped ? null : service.iceYieldOf(systemId, units)),
    creditIceInTx: service.creditIceInTx,
    creditDeliveryInTx: service.creditDeliveryInTx,
    creditFleetTankInTx: service.creditFleetTankInTx,
    readFleetTankInTx: service.readFleetTankInTx,
    pruneOrphanTanksInTx: service.pruneOrphanTanksInTx,
    getStatus: () => Object.freeze({ ...service.getStatus(), stopped, dropOnDestroy,
      bootstrap: boot && boot.ok === true
      ? boot.scheduled : `refused:${(boot && boot.reason) || "no result"}` }),
    stop() {
      if (stopped) return;
      stopped = true;
      swallow(() => hook.remove());
      swallow(() => handler.unregister());
      if (dropOnDestroy) swallow(() => repo.setDestroyedListener(null));
    },
  }) };
}

module.exports = { createFuel };
