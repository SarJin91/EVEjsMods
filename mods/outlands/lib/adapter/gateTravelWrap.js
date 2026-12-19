"use strict";

const { wrapClassMethod } = require("./methodWrap");
const { quoteGateToll, formatIsk, tollKey } = require("../travel/gateToll");
const { quoteGateFuel, pickFuel, fuelRefusalText } = require("../travel/gateFuel");

const METHOD = "Handle_CmdStargateJump";
const JUMP_KIND = "stargate-jump";
const SOURCE = "outlands.gateToll";
const WATCH_INTERVAL_MS = 1000;
const WATCH_MAX_CHECKS = 600;
const MODULES = Object.freeze({
  beyonce: "services/ship/beyonceService",
  wallet: "services/account/walletState",
  characters: "services/character/characterState",
  items: "services/inventory/itemStore",
  types: "services/inventory/itemTypeRegistry",
  errors: "common/machoErrors",
  fuel: "space/modules/sharedFuelRuntime",
});

function messageOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function positiveInt(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function loadGateTravelSeams(requireGame) {
  const seams = {};
  for (const [key, relPath] of Object.entries(MODULES)) {
    const loaded = typeof requireGame === "function" ? requireGame(relPath) : null;
    if (!loaded || loaded.ok !== true || !loaded.exports) {
      const why = (loaded && loaded.reason) || "not_loaded";
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${relPath}: ${why}` };
    }
    seams[key] = loaded.exports;
  }
  const { beyonce, ...game } = seams;
  return { ok: true, BeyonceService: beyonce, game };
}

function fuelMode(settings) {
  if (settings.gateFuelEnabled !== true) return "disabled";
  return settings.gateFuelTypeIds.length > 0 ? "on" : "NO_FUEL_TYPES";
}

function installGateTravel(BeyonceService, deps) {
  const { game, settings, logger } = deps;
  const now = typeof deps.now === "function" ? deps.now : Date.now;
  const timers = deps.timers || { setTimeout, clearTimeout };
  const counters = { burned: 0, units: 0, refusedFuel: 0, refusedToll: 0, restored: 0, restoreFailed: 0, free: 0,
    massUnknown: 0, charged: 0, unpaid: 0, unreadable: 0, arrived: 0, cancelled: 0, watchFailed: 0 };
  const inFlight = new Set();
  const stats = () => ({ ...counters, pending: inFlight.size });
  const fuel = fuelMode(settings);
  const fuelOn = fuel === "on";
  const tollOn = settings.gateTollEnabled === true;
  const entryTypeID = tollOn && game && game.wallet && game.wallet.JOURNAL_ENTRY_TYPE
    && positiveInt(game.wallet.JOURNAL_ENTRY_TYPE.STRUCTURE_GATE_JUMP);
  if (tollOn && !entryTypeID) {
    return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "JOURNAL_ENTRY_TYPE", fuel, toll: tollOn,
      restore: () => false, stats };
  }
  const fuelTypeIds = settings.gateFuelTypeIds.slice();
  const fuelMassLogged = new Set();
  const tollMassLogged = new Set();
  let unreadableLogged = false;

  function safeLog(level, message) {
    try {
      logger[level](message);
    } catch (_ignored) {
    }
  }

  function shipOfType(rawTypeID) {
    const typeID = positiveInt(rawTypeID);
    if (typeID && game.items.isCapsuleTypeID(typeID)) return { typeID, groupID: 0, capsule: true, massKg: null };
    const type = typeID ? game.types.resolveItemByTypeID(typeID) : null;
    return { typeID, groupID: type ? Number(type.groupID) || 0 : 0, capsule: false,
      massKg: type ? type.mass : null };
  }

  function shipOf(charID) {
    const ship = game.characters.getActiveShipRecord(charID);
    return { itemID: positiveInt(ship && ship.itemID), ...shipOfType(ship && ship.typeID) };
  }

  const quoteForType = (typeID) => (fuelOn ? quoteGateFuel(shipOfType(typeID), settings)
    : { ok: false, reason: "OFF" });

  function fuelCallbacks(charID) {
    return { resolveCharacterID: () => charID };
  }

  function readFuel(charID, entity) {
    const available = new Map();
    for (const typeID of fuelTypeIds) {
      const stacks = game.fuel.getFuelStacksForShipStorage(entity, typeID, fuelCallbacks(charID));
      available.set(typeID, Number(game.fuel.getFuelQuantityFromStacks(stacks)) || 0);
    }
    return available;
  }

  function noMass(seen, label, typeID) {
    if (seen.has(typeID)) return;
    seen.add(typeID);
    safeLog("log", `${label}: no mass for ship type ${typeID || "none"} - jump is free`);
  }

  function assessFuel(charID, ship) {
    const quote = quoteGateFuel(ship, settings);
    if (!quote.ok) {
      noMass(fuelMassLogged, "gate fuel", ship.typeID);
      return { state: "massUnknown" };
    }
    if (quote.free || !ship.itemID) return { state: "free" };
    const entity = { kind: "ship", itemID: ship.itemID };
    const pick = pickFuel(readFuel(charID, entity), quote.units, fuelTypeIds);
    return { state: "due", need: { units: quote.units, entity, pick } };
  }

  function assessToll(charID, ship) {
    const quote = quoteGateToll(ship, settings);
    if (!quote.ok) {
      noMass(tollMassLogged, "gate toll", ship.typeID);
      return { state: "massUnknown" };
    }
    if (quote.fee <= 0) return { state: "free" };
    const wallet = game.wallet.getCharacterWallet(charID);
    const balance = wallet ? Number(wallet.balance) : Number.NaN;
    if (!Number.isFinite(balance)) {
      counters.unreadable += 1;
      if (!unreadableLogged) {
        unreadableLogged = true;
        safeLog("log", `gate toll: wallet of ${charID} unreadable - jump is free`);
      }
      return { state: "unreadable" };
    }
    return { state: "due", need: { charID, fee: quote.fee, balance } };
  }

  function assess(session) {
    const charID = positiveInt(session && (session.characterID || session.charid));
    if (!charID) return null;
    const ship = shipOf(charID);
    const fuelPart = fuelOn ? assessFuel(charID, ship) : null;
    const tollPart = tollOn ? assessToll(charID, ship) : null;
    const parts = [fuelPart, tollPart].filter(Boolean);
    if (parts.some((part) => part.state === "massUnknown")) counters.massUnknown += 1;
    else if (parts.some((part) => part.state === "free")) counters.free += 1;
    const plan = { charID, fuel: fuelPart && fuelPart.state === "due" ? fuelPart.need : null,
      toll: tollPart && tollPart.state === "due" ? tollPart.need : null };
    return plan.fuel || plan.toll ? plan : null;
  }

  function fuelNames() {
    return fuelTypeIds.map((typeID) => {
      const type = game.types.resolveItemByTypeID(typeID);
      return (type && type.name) || `type ${typeID}`;
    });
  }

  function refuseFuel(charID, units, have) {
    counters.refusedFuel += 1;
    safeLog("debug", `gate fuel: ${charID} refused - needs ${units}, has ${have}`);
    game.errors.throwWrappedUserError("CustomInfo", { info: fuelRefusalText(units, have, fuelNames()) });
  }

  function refuseToll(toll) {
    counters.refusedToll += 1;
    safeLog("debug", `gate toll: ${toll.charID} refused - fee ${toll.fee}, balance ${toll.balance}`);
    game.errors.throwWrappedUserError("CustomInfo", {
      info: `Stargate toll is ${formatIsk(toll.fee)} ISK. Your wallet has ${formatIsk(toll.balance)} ISK.`,
    });
  }

  function syncChanges(session, changes) {
    for (const change of Array.isArray(changes) ? changes : []) {
      if (!change || !change.item) continue;
      try {
        game.characters.syncInventoryItemForSession(session, change.item, change.previousData || {},
          { emitCfgLocation: false });
      } catch (err) {
        safeLog("debug", `gate fuel: inventory sync failed - ${messageOf(err)}`);
      }
    }
  }

  function largestStack(charID, fuel) {
    try {
      return pickFuel(readFuel(charID, fuel.entity), Number.MAX_SAFE_INTEGER, fuelTypeIds).have;
    } catch (_ignored) {
      return 0;
    }
  }

  function burn(session, charID, fuel) {
    let used;
    try {
      used = game.fuel.consumeFuelFromShipStorage(fuel.entity, fuel.pick.typeID, fuel.units, fuelCallbacks(charID));
    } catch (err) {
      used = { success: false, errorMsg: messageOf(err) };
    }
    if (!used || used.success !== true) {
      safeLog("debug", `gate fuel: ${charID} burn failed - ${(used && used.errorMsg) || "no result"}`);
      refuseFuel(charID, fuel.units, largestStack(charID, fuel));
    }
    counters.burned += 1;
    counters.units += fuel.units;
    syncChanges(session, used.changes);
    return used;
  }

  function restore(session, charID, fuel, used) {
    let reason;
    try {
      const result = game.fuel.restoreFuelConsumption(fuel.entity, used);
      if (result && result.success === true) {
        counters.restored += 1;
        syncChanges(session, result.changes);
        return;
      }
      reason = (result && result.errorMsg) || "no result";
    } catch (err) {
      reason = messageOf(err);
    }
    counters.restoreFailed += 1;
    safeLog("log", `gate fuel: ${charID} fuel not restored - ${reason}`);
  }

  async function charge(toll, sourceGateID, attemptMs) {
    const key = tollKey(toll.charID, sourceGateID, attemptMs);
    let reason;
    try {
      const result = await game.wallet.adjustCharacterBalanceAsync(toll.charID, -toll.fee, {
        description: "Stargate toll",
        idempotencyKey: key,
        entryTypeID,
        referenceID: sourceGateID,
        ownerID1: toll.charID,
      }, { commandID: key, idempotencyKey: key, source: SOURCE });
      if (result && result.success === true) {
        counters.charged += 1;
        safeLog("debug", `gate toll: ${toll.charID} paid ${toll.fee}`);
        return;
      }
      reason = (result && result.errorMsg) || "no result";
    } catch (err) {
      reason = messageOf(err);
    }
    counters.unpaid += 1;
    safeLog("log", `gate toll: ${toll.charID} not charged - ${reason}`);
  }

  function systemOf(session, charID) {
    try {
      const record = game.characters.peekCharacterRecord(charID);
      const fromRecord = positiveInt(record && record.solarSystemID);
      if (fromRecord) return fromRecord;
    } catch (_ignored) {
    }
    return positiveInt(session && (session.solarsystemid2 || session.solarsystemid));
  }

  function finishJump(jump) {
    if (!inFlight.delete(jump)) return;
    const current = systemOf(jump.session, jump.plan.charID);
    const arrived = !jump.sourceSystemID || (current > 0 && current !== jump.sourceSystemID);
    if (arrived) {
      counters.arrived += 1;
      if (jump.plan.toll) charge(jump.plan.toll, jump.sourceGateID, jump.attemptMs).catch(() => {});
      return;
    }
    counters.cancelled += 1;
    safeLog("debug", `gate travel: ${jump.plan.charID} jump did not complete - fuel returned, no toll`);
    if (jump.used) restore(jump.session, jump.plan.charID, jump.plan.fuel, jump.used);
  }

  function armWatch(jump) {
    const handle = timers.setTimeout(() => watchJump(jump), WATCH_INTERVAL_MS);
    if (handle && typeof handle.unref === "function") handle.unref();
  }

  function watchJump(jump) {
    try {
      jump.checks += 1;
      if (jump.session._transitionState === jump.transition && jump.checks < WATCH_MAX_CHECKS) {
        armWatch(jump);
        return;
      }
      finishJump(jump);
    } catch (err) {
      inFlight.delete(jump);
      counters.watchFailed += 1;
      safeLog("log", `gate travel: ${jump.plan.charID} jump watch failed - ${messageOf(err)}`);
    }
  }

  function awaitHandoff(jump) {
    inFlight.add(jump);
    try {
      armWatch(jump);
    } catch (err) {
      safeLog("log", `gate travel: ${jump.plan.charID} jump watch not armed - ${messageOf(err)}`);
      finishJump(jump);
    }
  }

  const makeWrapper = (original) => async function outlandsStargateJump(args, session) {
    let plan = null;
    try {
      plan = assess(session);
    } catch (err) {
      safeLog("log", `gate travel: check failed - ${messageOf(err)}`);
    }
    if (plan === null) return original.apply(this, arguments);
    if (plan.fuel && !plan.fuel.pick.ok) refuseFuel(plan.charID, plan.fuel.units, plan.fuel.pick.have);
    if (plan.toll && plan.toll.balance < plan.toll.fee) refuseToll(plan.toll);
    const used = plan.fuel ? burn(session, plan.charID, plan.fuel) : null;
    const sourceGateID = Number(args && args[0]) || 0;
    const attemptMs = now();
    const sourceSystemID = systemOf(session, plan.charID);
    const before = session._transitionState || null;
    let result;
    try {
      result = await original.apply(this, arguments);
    } catch (err) {
      if (used) restore(session, plan.charID, plan.fuel, used);
      throw err;
    }
    const after = session._transitionState || null;
    const jumped = Boolean(after && after !== before && after.kind === JUMP_KIND);
    if (!jumped) {
      if (used) restore(session, plan.charID, plan.fuel, used);
    } else {
      awaitHandoff({ session, transition: after, plan, used, sourceGateID, attemptMs, sourceSystemID, checks: 0 });
    }
    return result;
  };
  const wrapped = wrapClassMethod(BeyonceService, METHOD, makeWrapper);
  if (!wrapped.ok) {
    return { ok: false, reason: wrapped.reason === "already_wrapped" ? "already_wrapped" : "SEAM_UNAVAILABLE",
      detail: wrapped.reason, fuel, toll: tollOn, restore: () => false, stats };
  }
  return { ok: true, reason: null, fuel, toll: tollOn, restore: wrapped.restore, stats, quoteForType };
}

module.exports = { METHOD, MODULES, WATCH_INTERVAL_MS, WATCH_MAX_CHECKS, loadGateTravelSeams, installGateTravel };
