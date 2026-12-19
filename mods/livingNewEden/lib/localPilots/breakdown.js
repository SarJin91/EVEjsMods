"use strict";

const EMPTY = Object.freeze([]);

function lengthIn(map, systemId) {
  const list = map instanceof Map ? map.get(systemId) : undefined;
  return Array.isArray(list) ? list.length : 0;
}

function populationCounts(ids, localStateOf) {
  if (typeof localStateOf !== "function") return { docked: null, owned: null };
  let docked = 0;
  let owned = 0;
  for (const id of ids) {
    let s;
    try {
      s = localStateOf(id);
    } catch (_err) {
      s = null;
    }
    if (!s) continue;
    if (s.owned === true) owned += 1;
    else if (s.state === "DOCKED") docked += 1;
  }
  return { docked, owned };
}

function buildBreakdown(input) {
  const systems = Array.isArray(input.systems) ? input.systems : EMPTY;
  const population = input.population instanceof Map ? input.population : null;
  const bySystem = {};
  const totals = { populationDocked: null, populationOwned: null, crewsWithoutShip: null };
  for (const systemId of systems) {
    const pop = population ? population.get(systemId) || EMPTY : null;
    const counts = pop ? populationCounts(pop, input.localStateOf) : { docked: null, owned: null };
    for (const [key, value] of [["populationDocked", counts.docked], ["populationOwned", counts.owned]]) {
      if (value !== null) totals[key] = (totals[key] || 0) + value;
    }
    bySystem[systemId] = Object.freeze({
      crews: lengthIn(input.crews, systemId),
      crewsWithoutShip: null,
      populationDocked: counts.docked,
      populationOwned: counts.owned,
      civilians: lengthIn(input.civilians, systemId),
      residents: lengthIn(input.residents, systemId),
      outlaws: lengthIn(input.outlaws, systemId),
      total: lengthIn(input.listed, systemId),
    });
  }
  return { bySystem: Object.freeze(bySystem), totals: Object.freeze(totals) };
}

module.exports = { buildBreakdown };
