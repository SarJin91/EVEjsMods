"use strict";

const { positiveInt } = require("../fogOfWar/knowledge");

const WORLD = "space/worldData";
const SYSTEM = "getSolarSystemByID";
const GATES = "getStargatesForSystem";
const LOG_TAG = "RING_GALAXY:PROBE";
const SLICE_SYSTEMS = 80;
const SLICE_INTERVAL_MS = 1000;
const REPORT_LINES = 32;
const MAX_CHARACTERS = 256;
const HIGH_SECURITY = 0.45;
const LINE_SEPARATOR = "|";
const LINE_RE = /^(?:start|[a-f](?:\.[a-z]{1,12})?):[ -~]{1,96}$/;

const ID = 0;
const X = 1;
const Z = 3;
const SECURITY = 4;

function bestIndex(systems, accept, score) {
  let best = -1;
  for (let i = 0; i < systems.length; i += 1) {
    if (accept(systems[i]) && (best < 0 || score(systems[i]) < score(systems[best]))) best = i;
  }
  return best;
}

function pickNode(systems, realSecurity) {
  if (realSecurity >= HIGH_SECURITY) {
    return bestIndex(systems, (row) => row[SECURITY] <= 0, (row) => Math.hypot(row[X], row[Z]));
  }
  return bestIndex(systems, () => true, (row) => -row[SECURITY]);
}

function nodesAround(start, edges, limit) {
  const links = new Map();
  for (const [a, b] of edges) {
    if (!links.has(a)) links.set(a, []);
    if (!links.has(b)) links.set(b, []);
    links.get(a).push(b);
    links.get(b).push(a);
  }
  const seen = new Set([start]);
  for (const node of seen) {
    for (const next of links.get(node) || []) {
      if (seen.size >= limit) return seen;
      seen.add(next);
    }
  }
  return seen;
}

function buildSlice(spiral, systemID, realSecurity, limit = SLICE_SYSTEMS) {
  const { systems, edges } = spiral;
  const node = pickNode(systems, realSecurity);
  if (node < 0) return { ok: false, reason: "NO_NODE" };
  const ids = systems.map((row) => row[ID]);
  const own = ids.indexOf(systemID);
  if (own >= 0) ids[own] = ids[node];
  ids[node] = systemID;
  const chosen = nodesAround(node, edges, limit);
  return {
    ok: true,
    current: systemID,
    systems: [...chosen].map((index) => [ids[index], ...systems[index].slice(X)]),
    edges: edges.filter(([a, b]) => chosen.has(a) && chosen.has(b)).map(([a, b]) => [ids[a], ids[b]]),
  };
}

function textOf(value) {
  if (Buffer.isBuffer(value)) return value.toString("latin1");
  if (value !== null && typeof value === "object" && "value" in value) return textOf(value.value);
  return typeof value === "string" ? value : "";
}

function startClientProbe(deps) {
  const { adapter, logger } = deps;
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const spiral = deps.spiral || require("./data/probeSpiral.json");
  const granted = new Map();
  const loaded = adapter.requireGame(WORLD);
  const world = loaded && loaded.ok === true ? loaded.exports : null;
  if (!world || typeof world[SYSTEM] !== "function" || typeof world[GATES] !== "function") {
    return { ok: false, reason: `UNAVAILABLE: ${WORLD}` };
  }

  function getSlice(session) {
    const characterID = positiveInt(session && (session.characterID || session.charid));
    if (characterID === 0) return { ok: false, reason: "NO_CHARACTER" };
    const at = now();
    const previous = granted.get(characterID);
    if (previous && at - previous.at < SLICE_INTERVAL_MS) {
      return { ok: false, reason: "RATE_LIMIT", retryMs: SLICE_INTERVAL_MS - (at - previous.at) };
    }
    const systemID = positiveInt(session.solarsystemid2 || session.solarsystemid);
    const system = systemID === 0 ? null : world[SYSTEM](systemID);
    if (!system) return { ok: false, reason: "NO_SYSTEM" };
    const slice = buildSlice(spiral, systemID, Number(system.security ?? system.securityStatus) || 0);
    if (!slice.ok) return slice;
    granted.delete(characterID);
    granted.set(characterID, { at, lines: REPORT_LINES });
    if (granted.size > MAX_CHARACTERS) granted.delete(granted.keys().next().value);
    logger.log(`${LOG_TAG}:slice:sent ${slice.systems.length} systems and ${slice.edges.length} links to ${characterID}`);
    const gates = (world[GATES](systemID) || []).map((gate) => positiveInt(gate && gate.destinationSolarSystemID));
    return { ...slice, gates: gates.filter((id) => id !== 0) };
  }

  function report(session, value) {
    const characterID = positiveInt(session && (session.characterID || session.charid));
    const grant = granted.get(characterID);
    if (!grant) return { ok: false, reason: "NO_SLICE" };
    const lines = textOf(value).split(LINE_SEPARATOR).filter((line) => LINE_RE.test(line)).slice(0, grant.lines);
    grant.lines -= lines.length;
    for (const line of lines) logger.log(`${LOG_TAG}:${line}`);
    return { ok: true, logged: lines.length };
  }

  return { ok: true, reason: null, getSlice, report };
}

module.exports = { LOG_TAG, REPORT_LINES, SLICE_SYSTEMS, buildSlice, startClientProbe };
