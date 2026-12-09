"use strict";

const { BANDS } = require("./schema");

const MAX_STATIONS = 32767;
const MAX_JUMPS = 32767;

function jumpsOf(hubJumpsOf, id) {
  const j = hubJumpsOf(id);
  return Number.isSafeInteger(j) && j >= 0 ? Math.min(MAX_JUMPS, j) : -1;
}

function buildSystemTable({ graph, stationCountOf, hubDistance, S, hubIds: registryHubIds, hubJumpsOf }) {
  const fromRegistry = Array.isArray(registryHubIds) && typeof hubJumpsOf === "function";
  const hubList = fromRegistry ? registryHubIds : S.hubSystemIds;
  const ids = [];
  const bandCodes = [];
  for (let b = 0; b < BANDS.length; b += 1) {
    for (const id of graph.getSystemsBySecClass(BANDS[b]) || []) {
      ids.push(id);
      bandCodes.push(b);
    }
  }
  const n = ids.length;
  const systemIds = new Int32Array(n);
  const band = new Uint8Array(n);
  const stations = new Int16Array(n);
  const regionId = new Int32Array(n);
  const hubJumps = new Int16Array(n);
  const homeWeight = new Float32Array(n);
  const indexOf = new Map();
  const hubSet = new Set(hubList);
  const maxHub = Math.max(1, S.maxHubJumps);
  const byRegion = new Map();
  const homesByBand = BANDS.map(() => []);
  for (let i = 0; i < n; i += 1) {
    const id = ids[i];
    const v = graph.getSystem(id);
    const count = Math.max(0, Math.min(MAX_STATIONS, Math.floor(Number(stationCountOf(id)) || 0)));
    const jumps = fromRegistry ? jumpsOf(hubJumpsOf, id)
      : hubDistance && hubDistance.has(id) ? hubDistance.get(id) : -1;
    systemIds[i] = id;
    band[i] = bandCodes[i];
    stations[i] = count;
    regionId[i] = v && Number.isSafeInteger(v.regionId) ? v.regionId : 0;
    hubJumps[i] = jumps;
    indexOf.set(id, i);
    homeWeight[i] = count * (jumps >= 0 ? 1 + (maxHub - Math.min(maxHub, jumps)) / maxHub : 1);
    if (count > 0) {
      homesByBand[bandCodes[i]].push(i);
      const list = byRegion.get(regionId[i]);
      if (list) list.push(id);
      else byRegion.set(regionId[i], [id]);
    }
  }
  const homes = homesByBand.map((list) => {
    const idx = Int32Array.from(list);
    const cum = new Float64Array(idx.length);
    let sum = 0;
    for (let k = 0; k < idx.length; k += 1) {
      sum += homeWeight[idx[k]];
      cum[k] = sum;
    }
    return Object.freeze({ idx, cum, total: sum });
  });
  const stationSystemsByRegion = new Map();
  for (const [r, list] of byRegion) stationSystemsByRegion.set(r, Int32Array.from(list.sort((a, b) => a - b)));
  const hubIds = Object.freeze(hubList.filter((id) => indexOf.has(id)));

  function sys(systemId) {
    const i = indexOf.get(systemId);
    if (i === undefined) return null;
    return { systemId, band: BANDS[band[i]], stations: stations[i], regionId: regionId[i], isHub: hubSet.has(systemId) };
  }

  function bandOf(systemId) {
    const i = indexOf.get(systemId);
    return i === undefined ? null : BANDS[band[i]];
  }

  return Object.freeze({ size: n, systemIds, band, stations, regionId, hubJumps, homeWeight, indexOf, homes,
    stationSystemsByRegion, hubIds, sys, bandOf });
}

const REGIONAL_HUB_WEIGHT = 1000;
const PRIMARY_TIER = "PRIMARY";

function buildHubWeights(hubIds, tierOf, inflowOf, H) {
  const ids = Int32Array.from(hubIds);
  const cum = new Float64Array(ids.length);
  let total = 0;
  for (let k = 0; k < ids.length; k += 1) {
    const inflow = Number(inflowOf(ids[k]));
    const share = inflow > 0 && H.flowRefIsk > 0 ? Math.min(1, inflow / H.flowRefIsk) : 0;
    total += (tierOf(ids[k]) === PRIMARY_TIER ? H.primaryHubWeight : REGIONAL_HUB_WEIGHT)
      + H.flowWeightPermille * share;
    cum[k] = total;
  }
  return Object.freeze({ ids, cum, total });
}

module.exports = { buildSystemTable, buildHubWeights, REGIONAL_HUB_WEIGHT };
