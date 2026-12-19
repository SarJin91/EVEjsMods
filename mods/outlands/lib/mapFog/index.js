"use strict";

const { createKnowledge, positiveInt } = require("../fogOfWar/knowledge");

const TELEMETRY = "services/map/mapTelemetryState";
const VISIT_ROWS = "listSolarSystemVisitRows";
const WORLD = "space/worldData";
const GATES = "getStargatesForSystem";
const NEIGHBORS = "neighbors";
const STALE_INTERVALS = 10;

function emptyState() {
  return { calls: 0, served: 0, refused: {}, readErrors: 0, maxSystems: 0 };
}

function loadVisitReader(adapter) {
  const loaded = adapter && typeof adapter.requireGame === "function" ? adapter.requireGame(TELEMETRY) : null;
  if (!loaded || loaded.ok !== true) {
    return { ok: false, reason: "UNAVAILABLE", detail: `${TELEMETRY}: ${(loaded && loaded.reason) || "not_loaded"}` };
  }
  const telemetry = loaded.exports;
  if (!telemetry || typeof telemetry[VISIT_ROWS] !== "function") {
    return { ok: false, reason: "UNAVAILABLE", detail: `${TELEMETRY}.${VISIT_ROWS}` };
  }
  return { ok: true, readVisitRows: (characterID) => telemetry[VISIT_ROWS](characterID) };
}

function loadGateReader(adapter) {
  const loaded = adapter && typeof adapter.requireGame === "function" ? adapter.requireGame(WORLD) : null;
  const world = loaded && loaded.ok === true ? loaded.exports : null;
  if (!world || typeof world[GATES] !== "function") {
    return { ok: false, detail: `${WORLD}.${GATES}: ${(loaded && loaded.ok !== true && loaded.reason) || "missing"}` };
  }
  return { ok: true, readGates: (systemID) => world[GATES](systemID) };
}

function neighborSystems(known, readGates) {
  const found = new Set();
  for (const systemID of known) {
    const gates = readGates(systemID);
    if (!Array.isArray(gates)) continue;
    for (const gate of gates) {
      const destination = positiveInt(gate && gate.destinationSolarSystemID);
      if (destination !== 0 && !known.has(destination)) found.add(destination);
    }
  }
  return [...found].sort((a, b) => a - b);
}

function createFetchLimit(intervalMs) {
  const last = new Map();
  const staleMs = intervalMs * STALE_INTERVALS;

  function prune(at) {
    for (const [characterID, previous] of last) {
      if (at - previous < staleMs) break;
      last.delete(characterID);
    }
  }

  return Object.freeze({
    check(characterID, at) {
      prune(at);
      const previous = last.get(characterID);
      if (previous !== undefined && at - previous < intervalMs) return { ok: false, retryMs: intervalMs - (at - previous) };
      return { ok: true };
    },
    served(characterID, at) {
      last.delete(characterID);
      last.set(characterID, at);
    },
    size: () => last.size,
  });
}

function startMapFog(deps) {
  const settings = (deps && deps.settings) || {};
  const logger = deps && deps.logger;
  const now = deps && typeof deps.now === "function" ? deps.now : () => Date.now();
  const counters = emptyState();
  const intervalMs = Number(settings.mapVisitedOnlyFetchMinIntervalMs) || 0;
  const limit = createFetchLimit(intervalMs);
  let reason = null;
  let detail = null;
  let knowledge = null;
  let gates = null;
  let gatesDetail = null;
  let gateErrors = 0;

  if (settings.mapVisitedOnlyEnabled !== true) {
    reason = "disabled";
  } else {
    const loaded = loadVisitReader(deps && deps.adapter);
    if (loaded.ok) knowledge = createKnowledge({ readVisitRows: loaded.readVisitRows });
    else ({ reason, detail } = loaded);
    if (loaded.ok && settings.mapVisitedOnlyStyle === NEIGHBORS) {
      const gateReader = loadGateReader(deps && deps.adapter);
      if (gateReader.ok) gates = gateReader.readGates;
      else gatesDetail = gateReader.detail;
    }
  }

  function log(line) {
    try {
      if (logger && typeof logger.log === "function") logger.log(line);
    } catch (_err) {
    }
  }

  function refuse(code, extra) {
    counters.refused[code] = (counters.refused[code] || 0) + 1;
    return extra ? { ok: false, reason: code, ...extra } : { ok: false, reason: code };
  }

  function getKnownSystems(session) {
    counters.calls += 1;
    if (reason === "disabled") return refuse("DISABLED");
    const characterID = positiveInt(session && (session.characterID || session.charid));
    if (characterID === 0) return refuse("NO_CHARACTER");
    if (knowledge === null) return refuse("UNAVAILABLE");
    const at = now();
    const admitted = limit.check(characterID, at);
    if (!admitted.ok) return refuse("RATE_LIMIT", { retryMs: admitted.retryMs });
    const current = positiveInt(session.solarsystemid2 || session.solarsystemid);
    let result;
    try {
      result = knowledge.knownSystems(characterID, current);
    } catch (_err) {
      result = null;
    }
    if (!result || result.ok !== true) {
      counters.readErrors += 1;
      if (counters.readErrors === 1) log(`map fog: visits unreadable - ${(result && result.reason) || "READ_FAILED"}`);
      return refuse("READ_FAILED");
    }
    limit.served(characterID, at);
    const systems = [...result.known].sort((a, b) => a - b);
    counters.served += 1;
    if (systems.length > counters.maxSystems) counters.maxSystems = systems.length;
    const neighbors = gates === null ? null : readNeighbors(result.known);
    return neighbors === null ? { ok: true, systems, current } : { ok: true, systems, current, neighbors };
  }

  function readNeighbors(known) {
    try {
      return neighborSystems(known, gates);
    } catch (err) {
      gateErrors += 1;
      if (gateErrors === 1) log(`map fog: stargates unreadable - ${(err && err.message) || err}`);
      return null;
    }
  }

  return Object.freeze({
    ok: reason === null,
    reason,
    detail,
    style: settings.mapVisitedOnlyStyle,
    gatesDetail,
    intervalMs,
    getKnownSystems,
    getState: () => ({ ...counters, refused: { ...counters.refused }, tracked: limit.size() }),
  });
}

function describeMapFog(controller, windowReady) {
  if (controller && controller.ok === true && windowReady === true) {
    const gates = controller.gatesDetail ? ` - stargates unavailable, neighbors drawn as dim: ${controller.gatesDetail}` : "";
    return `map fog: on (${controller.style}, min ${controller.intervalMs} ms)${gates}`;
  }
  if (controller && controller.ok === true) return "map fog: off - STATIONS_WINDOW_OFF";
  const reason = (controller && controller.reason) || "STATIONS_WINDOW_OFF";
  const detail = controller && controller.detail ? `: ${controller.detail}` : "";
  return `map fog: off - ${reason}${detail}`;
}

module.exports = { TELEMETRY, VISIT_ROWS, WORLD, startMapFog, describeMapFog, neighborSystems };
