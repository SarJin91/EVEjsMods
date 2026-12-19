"use strict";

const { createRpcGuards } = require("../adapter/rpcGuards");
const { idOf, HANGAR_FLAG_ID, isHangarFlag, isCapsule, placeOf, usageOf, incomingOf, assemblyOf } = require("./usage");
const { limitsFor, checkEntry, messageOf } = require("./limits");

const MODULES = Object.freeze({
  broker: "services/inventory/invBrokerService",
  deliveries: "services/structure/structureDeliveriesService",
  cargo: "services/structure/structureCargoDeliveryService",
  docking: "services/structure/structureDockingService",
  ships: "services/ship/shipService",
  items: "services/inventory/itemStore",
  deposit: "services/structure/structureCargoDepositRules",
  helpers: "services/_shared/serviceHelpers",
  errors: "common/machoErrors",
  fitting: "services/fitting/liveFittingState",
  structures: "services/structure/structureState",
});

const FUNCTIONS = Object.freeze({
  items: ["listOwnedItems", "findItemById", "getInventoryItemUnitVolume", "isCargoContainerInventoryItem"],
  deposit: ["isDepositableHold"],
  helpers: ["unwrapMarshalValue"],
  errors: ["throwWrappedUserError"],
  structures: ["getStructureByID", "canCharacterDockAtStructure"],
});

function textOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function loadModules(requireGame) {
  const loaded = {};
  for (const [key, relPath] of Object.entries(MODULES)) {
    const result = typeof requireGame === "function" ? requireGame(relPath) : { ok: false, reason: "no_loader" };
    if (!result || result.ok !== true || result.exports === null || result.exports === undefined) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${relPath}: ${(result && result.reason) || "not_loaded"}` };
    }
    loaded[key] = result.exports;
  }
  for (const [key, names] of Object.entries(FUNCTIONS)) {
    for (const name of names) {
      if (typeof loaded[key][name] !== "function") return { ok: false, reason: "SEAM_UNAVAILABLE", detail: name };
    }
  }
  const slots = loaded.fitting.SLOT_FAMILY_FLAGS;
  if (!slots || !Array.isArray(slots.rig)) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "SLOT_FAMILY_FLAGS" };
  return { ok: true, modules: loaded };
}

function characterOf(session) {
  return session && typeof session === "object" ? idOf(session.characterID || session.charID || session.charid) : 0;
}

function structureOfSession(session) {
  return session && typeof session === "object" ? idOf(session.structureID || session.structureid) : 0;
}

function shipOfSession(session) {
  if (!session || typeof session !== "object") return 0;
  return idOf((session._space && session._space.shipID) || session.activeShipID || session.shipID || session.shipid);
}

function createPlans({ itemStore, deposit, structures, unwrap, stationSizeOf, depth, rigFlags }) {
  const scalarOf = (value) => idOf(unwrap(value));
  const isRig = (item) => rigFlags.includes(Number(item.flagID));

  function shipHangarPlan(shipRecord, ownerID, items) {
    const target = shipRecord && ownerID ? station(idOf(shipRecord.locationID)) : null;
    if (!target || items.length === 0) return null;
    return { ...target, ownerID, incoming: incomingOf(itemStore, items.map((item) => ({ item })),
      target.structureID, { ownerID, depth }) };
  }

  function itemIdsOf(rawValue) {
    const unwrapped = unwrap(rawValue);
    const values = Array.isArray(unwrapped) ? unwrapped
      : unwrapped && typeof unwrapped === "object" ? Object.values(unwrapped) : [unwrapped];
    return [...new Set(values.map(idOf).filter((id) => id > 0))];
  }

  function itemsOf(ids, accept) {
    return ids.map((id) => itemStore.findItemById(id)).filter((item) => item && accept(item)).map((item) => ({ item }));
  }

  function station(structureID) {
    const size = structureID ? stationSizeOf(structureID) : null;
    return size ? { structureID, size } : null;
  }

  function destinationStation(destination) {
    const locationID = idOf(destination.locationID);
    const direct = station(locationID);
    if (direct) return isHangarFlag(destination.flagID) ? direct : null;
    const container = locationID ? itemStore.findItemById(locationID) : null;
    if (!container || !itemStore.isCargoContainerInventoryItem(container)) return null;
    const place = placeOf(itemStore, container, depth);
    return isHangarFlag(place.flagID) ? station(place.locationID) : null;
  }

  return {
    move(_self, callArgs) {
      const [session, descriptor, destination, quantity] = callArgs;
      const item = descriptor && descriptor.item;
      if (!item || !destination) return null;
      const target = destinationStation(destination);
      const ownerID = characterOf(session);
      if (!target || !ownerID) return null;
      return { ...target, ownerID,
        incoming: incomingOf(itemStore, [{ item, quantity }], target.structureID, { ownerID, depth }) };
    },
    strip(self, callArgs) {
      const session = callArgs[1];
      const shipRecord = self._getShipInventoryRecord(session, self._getBoundContext(session));
      if (!shipRecord) return null;
      const fitted = self._listFittedItemsForFitHost(session, shipRecord) || [];
      return shipHangarPlan(shipRecord, characterOf(session), fitted.filter((item) => item && !isRig(item)));
    },
    fit(self, callArgs) {
      const [args, session] = callArgs;
      if (!Array.isArray(args)) return null;
      const shipRecord = itemStore.findItemById(scalarOf(args[0]));
      if (!shipRecord) return null;
      const fitted = self._listFittedItemsForFitHost(session, shipRecord) || [];
      const displaced = [];
      for (const entry of self._normalizeFitFittingModulesByFlag(args.length > 4 ? args[4] : {})) {
        if (fitted.some((item) => item && Number(item.flagID) === entry.flagID
          && Number(item.typeID) === entry.typeID)) continue;
        const occupant = self._findFitFittingSlotOccupant(fitted, entry.flagID);
        if (!occupant || !self._canDisplaceFitFittingSlot(session, shipRecord, entry.flagID)) continue;
        displaced.push(...occupant.charges, occupant.module);
      }
      return shipHangarPlan(shipRecord, characterOf(session), displaced);
    },
    deliver(_self, callArgs) {
      const [args, session] = callArgs;
      if (!Array.isArray(args)) return null;
      const target = station(scalarOf(args[0]));
      const ownerID = scalarOf(args[1]);
      const senderID = characterOf(session);
      if (!target || !ownerID || !senderID || structureOfSession(session) !== target.structureID) return null;
      const entries = itemsOf(itemIdsOf(args[2]), (item) => idOf(item.ownerID) === senderID
        && idOf(item.locationID) === target.structureID && Number(item.flagID) === HANGAR_FLAG_ID);
      return { ...target, ownerID, incoming: incomingOf(itemStore, entries, target.structureID, { ownerID, depth }) };
    },
    dropOff(_self, callArgs) {
      const [args, session] = callArgs;
      if (!Array.isArray(args)) return null;
      const target = station(scalarOf(args[2]));
      const shipID = scalarOf(args[1]);
      const ownerID = characterOf(session);
      if (!target || !shipID || !ownerID) return null;
      const entries = itemsOf(itemIdsOf(args[0]), (item) => idOf(item.ownerID) === ownerID
        && idOf(item.locationID) === shipID && deposit.isDepositableHold(item.flagID) === true);
      return { ...target, ownerID, incoming: incomingOf(itemStore, entries, target.structureID, { ownerID, depth }) };
    },
    dock(_self, callArgs) {
      const [args, session] = callArgs;
      const target = station(scalarOf(Array.isArray(args) ? args[0] : null));
      const ownerID = characterOf(session);
      const shipID = shipOfSession(session);
      if (!target || !ownerID || !shipID) return null;
      const ship = itemStore.findItemById(shipID);
      if (!ship || isCapsule(ship)) return null;
      const structure = structures.getStructureByID(target.structureID, { refresh: false });
      const access = structure ? structures.canCharacterDockAtStructure(session, structure,
        { shipTypeID: session.shipTypeID }) : null;
      if (!access || access.success !== true) return null;
      return { ...target, ownerID, incoming: { ships: 1, volume: 0 } };
    },
    assemble(self, callArgs) {
      const [args, session] = callArgs;
      const target = station(structureOfSession(session));
      const ownerID = characterOf(session);
      if (!target || !ownerID) return null;
      const shipIDs = self._extractShipIds(Array.isArray(args) && args.length > 0 ? args[0] : null);
      return { ...target, ownerID, incoming: assemblyOf(itemStore, shipIDs, ownerID, target.structureID) };
    },
  };
}

const TARGETS = Object.freeze([
  Object.freeze({ module: "broker", method: "_moveSourceItemToDestination", plan: "move", sessionArg: 0,
    insideOperation: "skip" }),
  Object.freeze({ module: "broker", method: "Handle_StripFitting", plan: "strip", sessionArg: 1,
    insideOperation: "mark" }),
  Object.freeze({ module: "broker", method: "Handle_FitFitting", plan: "fit", sessionArg: 1,
    insideOperation: "mark" }),
  Object.freeze({ module: "deliveries", method: "Handle_Deliver", plan: "deliver" }),
  Object.freeze({ module: "cargo", method: "Handle_DropOffItems", plan: "dropOff" }),
  Object.freeze({ module: "docking", method: "Handle_Dock", plan: "dock" }),
  Object.freeze({ module: "ships", method: "Handle_AssembleShip", plan: "assemble" }),
]);

function installHangarGuards({ requireGame, settings, logger, stationSizeOf, rpcGuards }) {
  const loaded = loadModules(requireGame);
  if (!loaded.ok) return loaded;
  const { items: itemStore, deposit, helpers } = loaded.modules;
  const guards = rpcGuards || createRpcGuards({ requireGame, logger });
  const depth = settings.hangarContainerDepth;
  const plans = createPlans({ itemStore, deposit, structures: loaded.modules.structures, unwrap: (value) => helpers.unwrapMarshalValue(value),
    stationSizeOf, depth, rigFlags: loaded.modules.fitting.SLOT_FAMILY_FLAGS.rig.map(Number) });
  const operations = new WeakSet();
  const isObject = (value) => value !== null && typeof value === "object";

  function checkOf(target) {
    return ({ self, args }) => {
      const session = args[target.sessionArg];
      if (target.insideOperation === "skip" && isObject(session) && operations.has(session)) return null;
      const verdict = refusalOf(self, args, target.plan);
      if (verdict.notify !== null) return { refuse: true, message: verdict.notify };
      if (target.insideOperation !== "mark" || !verdict.checked || !isObject(session) || operations.has(session)) {
        return null;
      }
      return { enter() {
        operations.add(session);
        return () => operations.delete(session);
      } };
    };
  }

  function say(level, line) {
    try {
      logger[level](line);
    } catch (_ignored) {
    }
  }

  function refusalOf(self, callArgs, planName) {
    try {
      const plan = plans[planName](self, callArgs);
      const passed = { notify: null, checked: true };
      if (!plan || (plan.incoming.ships <= 0 && plan.incoming.volume <= 0)) return passed;
      const limits = limitsFor(settings, plan.size);
      if (!limits) return passed;
      const usage = usageOf(itemStore, plan.ownerID, plan.structureID, { depth });
      const verdict = checkEntry({ usage, incoming: plan.incoming, limits });
      if (verdict.ok) return passed;
      say("debug", `hangar: ${planName} refused for ${plan.ownerID} at ${plan.structureID} - ${verdict.reason}`);
      return { notify: messageOf(verdict.reason, plan.size, verdict.limit), checked: true };
    } catch (err) {
      say("log", `hangar: ${planName} not checked - ${textOf(err)}`);
      return { notify: null, checked: false };
    }
  }

  const restores = [];
  function rollback() {
    while (restores.length > 0) restores.pop()();
  }
  for (const target of TARGETS) {
    const added = guards.addRule({ modulePath: MODULES[target.module], method: target.method },
      { name: `hangar ${target.plan}`, check: checkOf(target) });
    if (!added.ok) {
      rollback();
      return { ok: false, reason: added.reason, detail: added.detail };
    }
    restores.push(added.remove);
  }
  return { ok: true, wrapped: TARGETS.map((target) => target.method), restore: rollback };
}

module.exports = { MODULES, TARGETS, installHangarGuards };
