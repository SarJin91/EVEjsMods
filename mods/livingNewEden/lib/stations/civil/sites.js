"use strict";

const { EMPIRE_KIND, PIRATE_KIND, PIRATE_BAND, STABLE_STATE, PERMILLE, STRUCTURE_TYPE_IDS } = require("./schema");
const { CIVIL_ROLES, LARGE_FAMILY } = require("./data/roles");

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const bandCache = new WeakMap();
const homeCache = new WeakMap();

function ownBandSystems(graph, factionId, band) {
  let byKey = bandCache.get(graph);
  if (!byKey) {
    byKey = new Map();
    bandCache.set(graph, byKey);
  }
  const key = `${factionId}|${band}`;
  if (byKey.has(key)) return byKey.get(key);
  const list = [];
  for (const id of graph.getSystemsBySecClass(band) || []) {
    const v = graph.getSystem(id);
    if (v && v.factionId === factionId) list.push(id);
  }
  const out = Object.freeze(list.sort((a, b) => a - b));
  byKey.set(key, out);
  return out;
}

function pirateHomeSystems(graph, factionId, regionIds, territoryBySystem = false) {
  if (territoryBySystem) return ownBandSystems(graph, factionId, PIRATE_BAND);
  const regions = (Array.isArray(regionIds) ? regionIds : []).filter(isId);
  let byKey = homeCache.get(graph);
  if (!byKey) {
    byKey = new Map();
    homeCache.set(graph, byKey);
  }
  const key = `${factionId}|${regions.join(",")}`;
  if (byKey.has(key)) return byKey.get(key);
  const list = new Set();
  for (const regionId of regions) {
    for (const id of graph.getSystemsInRegion(regionId) || []) {
      const v = graph.getSystem(id);
      if (v && v.secClass === PIRATE_BAND) list.add(id);
    }
  }
  const out = Object.freeze([...list].sort((a, b) => a - b));
  byKey.set(key, out);
  return out;
}

function pirateCandidates(input, graph, excluded) {
  if (typeof graph.getSystemsInRegion !== "function") return { ok: false, reason: "GRAPH_NOT_READY" };
  if (!(input.homeRows instanceof Map)) return { ok: false, reason: "WORLD_NOT_READY" };
  const candidates = [];
  for (const systemId of pirateHomeSystems(graph, input.factionId, input.homeRegionIds, input.territoryBySystem)) {
    const row = input.homeRows.get(systemId);
    if (excluded.has(systemId) || !row) continue;
    if (row.controllerFactionId === input.factionId && row.occupationState === STABLE_STATE) {
      candidates.push({ systemId, band: PIRATE_BAND });
    }
  }
  return { ok: true, candidates };
}

/**
 * @returns {{ok:true, candidates:{systemId:number, band:string}[]}|{ok:false, reason:string}}
 */
function siteCandidates(input) {
  if (!input || !isId(input.factionId)) return { ok: false, reason: "INVALID_INPUT" };
  if (input.kind !== EMPIRE_KIND && input.kind !== PIRATE_KIND) return { ok: false, reason: "KIND_UNSUPPORTED" };
  const graph = input.graph;
  if (!graph || typeof graph.getSystemsBySecClass !== "function" || typeof graph.getSystem !== "function") {
    return { ok: false, reason: "GRAPH_NOT_READY" };
  }
  const excluded = input.excludeSystemIds instanceof Set ? input.excludeSystemIds : new Set();
  if (input.kind === PIRATE_KIND) return pirateCandidates(input, graph, excluded);
  const candidates = [];
  for (const band of Array.isArray(input.bands) ? input.bands : []) {
    for (const systemId of ownBandSystems(graph, input.factionId, band)) {
      if (!excluded.has(systemId)) candidates.push({ systemId, band });
    }
  }
  return { ok: true, candidates };
}

function pickRole(band, rng, largePermille) {
  const rows = CIVIL_ROLES.filter((r) => Number.isSafeInteger(r.weights[band]) && r.weights[band] > 0);
  const total = rows.reduce((n, r) => n + r.weights[band], 0);
  if (total <= 0) return null;
  let roll = rng.nextInt(0, total - 1);
  let row = rows[rows.length - 1];
  for (const r of rows) {
    if (roll < r.weights[band]) {
      row = r;
      break;
    }
    roll -= r.weights[band];
  }
  const large = rng.nextInt(0, PERMILLE - 1) < largePermille && Object.prototype.hasOwnProperty.call(LARGE_FAMILY,
    row.family);
  const family = large ? LARGE_FAMILY[row.family] : row.family;
  return { role: row.role, family, typeId: STRUCTURE_TYPE_IDS[family] };
}

module.exports = { siteCandidates, ownBandSystems, pirateHomeSystems, pickRole };
