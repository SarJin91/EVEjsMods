"use strict";

const { buildStationsView } = require("./stationView");
const { usageOf } = require("../hangar/usage");
const { installClientServiceFromGame, sendOpen: defaultSendOpen } = require("../adapter/clientService");
const { installChatFromGame } = require("../adapter/chatHook");

const MODULES = Object.freeze({
  worldData: "space/worldData",
  items: "services/inventory/itemStore",
  constants: "services/structure/structureConstants",
  structures: "services/structure/structureState",
});
const FUNCTIONS = Object.freeze({ structures: "peekStructures" });
const OPTIONAL_HANDLERS = Object.freeze(["getKnownSystems", "getRingGalaxyProbe", "reportRingGalaxyProbe"]);
const MAX_TRACKED_CHARACTERS = 4096;
const COMMAND = /^!(stations|outlands)(?:\s|$)/i;

const TEXT = Object.freeze({
  noCharacter: "No character.",
  opened: "Stations window opened.",
  noClient: "Client code not loaded, relog.",
  unavailable: "The stations window is unavailable right now.",
  usage: "Usage: !stations",
});

function numberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function positiveInt(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function characterOf(session) {
  return positiveInt(session && (session.characterID || session.charid));
}

function clientIdOf(session) {
  return positiveInt(session && (session.clientID || session.clientId));
}

function messageOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function loadModules(adapter) {
  const loaded = {};
  for (const [key, relPath] of Object.entries(MODULES)) {
    const result = adapter && typeof adapter.requireGame === "function" ? adapter.requireGame(relPath) : null;
    if (!result || result.ok !== true || result.exports === null || typeof result.exports !== "object") {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${relPath}: ${(result && result.reason) || "not_loaded"}` };
    }
    if (FUNCTIONS[key] && typeof result.exports[FUNCTIONS[key]] !== "function") {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${relPath}: ${FUNCTIONS[key]}` };
    }
    loaded[key] = result.exports;
  }
  return { ok: true, modules: loaded };
}

function createRateLimit(intervalMs) {
  const last = new Map();
  return function admit(characterID, at) {
    if (!(intervalMs > 0)) return { ok: true };
    const previous = last.get(characterID);
    if (previous !== undefined && at - previous < intervalMs) {
      return { ok: false, retryMs: intervalMs - (at - previous) };
    }
    last.delete(characterID);
    last.set(characterID, at);
    if (last.size > MAX_TRACKED_CHARACTERS) last.delete(last.keys().next().value);
    return { ok: true };
  };
}

function systemReader(worldData) {
  return (solarSystemID) => {
    const system = solarSystemID ? worldData.getSolarSystemByID(solarSystemID) : null;
    if (!system || typeof system !== "object") return null;
    return { name: String(system.solarSystemName || system.name || ""), regionID: positiveInt(system.regionID),
      regionName: String(system.regionName || ""), security: numberOrNull(system.security ?? system.securityStatus) };
  };
}

function startStationsWindow(deps) {
  const { adapter, world, settings, logger, delivery } = deps;
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const sendOpen = typeof deps.sendOpen === "function" ? deps.sendOpen : defaultSendOpen;
  const buildView = typeof deps.buildView === "function" ? deps.buildView : buildStationsView;
  const admit = createRateLimit(settings.rpcMinIntervalMs);
  let unavailable = deps.unavailable || null;
  let modules = null;
  let chat = null;
  let stopped = false;

  function say(level, line) {
    try {
      logger[level](line);
    } catch (_ignored) {
    }
  }

  function getStations(session) {
    const characterID = characterOf(session);
    if (stopped) return { ok: false, reason: "DISABLED" };
    if (!characterID) return { ok: false, reason: "NO_CHARACTER" };
    if (unavailable !== null || modules === null) return { ok: false, reason: "UNAVAILABLE" };
    const at = now();
    const admitted = admit(characterID, at);
    if (!admitted.ok) return { ok: false, reason: "RATE_LIMIT", retryMs: admitted.retryMs };
    try {
      const itemStore = modules.items;
      const view = buildView({
        characterID,
        nowMs: at,
        structures: modules.structures.peekStructures({ includeDestroyed: true }),
        settings,
        constants: { STRUCTURE_STATE: modules.constants.STRUCTURE_STATE,
          STRUCTURE_UPKEEP_STATE: modules.constants.STRUCTURE_UPKEEP_STATE },
        systemOf: systemReader(modules.worldData),
        usageOf: (structureID) => usageOf(itemStore, characterID, structureID,
          { depth: settings.hangarContainerDepth }),
      });
      return view && view.ok === true ? view : { ok: false, reason: (view && view.reason) || "INTERNAL" };
    } catch (err) {
      say("debug", `window: stations read failed - ${messageOf(err)}`);
      return { ok: false, reason: "INTERNAL" };
    }
  }

  function handleChat(session, message) {
    if (!characterOf(session)) return TEXT.noCharacter;
    const words = String(message).trim().split(/\s+/);
    const verb = words[0].toLowerCase();
    const rest = words.slice(1).map((word) => word.toLowerCase());
    const valid = verb === "!stations" ? rest.length === 0
      : rest.length === 0 || (rest.length === 1 && rest[0] === "stations");
    if (!valid) return TEXT.usage;
    if (unavailable !== null) return TEXT.unavailable;
    const clientId = clientIdOf(session);
    if (!delivery || delivery.isReady() !== true || !clientId || !delivery.hasClient(clientId)) return TEXT.noClient;
    const sent = sendOpen(session, { pollSeconds: settings.stationsWindowPollSeconds });
    return sent && sent.ok ? TEXT.opened : TEXT.unavailable;
  }

  function stop() {
    stopped = true;
    if (delivery) delivery.setReady(false);
    if (chat) chat.uninstall();
    chat = null;
  }

  if (unavailable === null) {
    const loaded = loadModules(adapter);
    if (!loaded.ok) unavailable = `${loaded.reason}: ${loaded.detail}`;
    else modules = loaded.modules;
  }
  if (unavailable === null) {
    const handlers = { getStations };
    for (const name of OPTIONAL_HANDLERS) {
      if (typeof deps[name] !== "function") continue;
      handlers[name] = (...args) => (stopped ? { ok: false, reason: "DISABLED" } : deps[name](...args));
    }
    const installed = installClientServiceFromGame(adapter, world, handlers, { log: logger });
    if (!installed.ok) unavailable = installed.reason;
  }
  const hooked = installChatFromGame(adapter, { match: (text) => COMMAND.test(text), handle: handleChat, logger });
  if (hooked.ok) chat = hooked.hook;
  else say("log", `window: chat command off - ${hooked.reason}`);

  if (unavailable !== null) {
    if (delivery) delivery.setReady(false);
    return { ok: false, reason: unavailable, getStations, handleChat, stop };
  }
  if (delivery) delivery.setReady(true);
  return { ok: true, getStations, handleChat, stop };
}

module.exports = { MODULES, TEXT, COMMAND, startStationsWindow };
