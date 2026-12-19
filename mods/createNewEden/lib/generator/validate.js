"use strict";

const { isDeepStrictEqual } = require("node:util");
const { adjacencyOf, componentsOf } = require("./graph");
const { measureGalaxy } = require("./metrics");
const { resolveParams } = require("./params");
const { factionStationBands, ownsStation, securityClass, ZONE_CLASS } = require("./skins");
const { CAPITAL_ZONES, ZONES } = require("./territory");
const { METERS_PER_LIGHT_YEAR } = require("./units");

const SCHEMA_VERSION = 1;
const ZARZAKH_LINK_KINDS = Object.freeze(["low", "low", "null", "null"]);
const SHOWN_SYSTEMS = 10;
const LISTS = Object.freeze(["factions", "systems", "links", "pochven"]);
const SHAPE_NUMBERS = Object.freeze(["arms", "pitchDeg", "armWidth", "interarmDensity", "coreRadius", "barLength",
  "coreDensity", "diskFalloff", "clumpiness", "rotation", "noiseSeed", "radius"]);

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const hasPosition = ({ x, y, z }) => [x, y, z].every(Number.isFinite);

function missingParts(galaxy) {
  const missing = LISTS.filter((name) => !Array.isArray(galaxy[name]) || !galaxy[name].every(isObject));
  if (typeof galaxy.seed !== "string" || galaxy.seed === "") missing.push("seed");
  const resolved = isObject(galaxy.params) ? resolveParams(galaxy.params) : { ok: false };
  if (!resolved.ok || !isDeepStrictEqual(resolved.params, galaxy.params)) missing.push("params");
  if (!isObject(galaxy.shape) || !SHAPE_NUMBERS.every((name) => Number.isFinite(galaxy.shape[name]))) missing.push("shape");
  if (!isObject(galaxy.metrics)) missing.push("metrics");
  if (galaxy.zarzakh !== undefined && !isObject(galaxy.zarzakh)) missing.push("zarzakh");
  return missing;
}

function checkSystems({ systems, params }, real, report) {
  const incomplete = systems.filter(({ strength, tier, distCenter, distCapital, capital }) => !(strength >= 0 && strength <= 1)
    || !Number.isSafeInteger(tier) || tier < 1 || tier > params.tiers || !isCount(distCenter) || !isCount(distCapital)
    || typeof capital !== "boolean").map((system) => system.id);
  if (incomplete.length > 0) {
    report("SYSTEM_DATA", `${incomplete.length} systems have no valid strength, tier, distance or capital mark.`, incomplete);
  }
  const mixed = systems.filter(({ id, zone, security }) => !Number.isFinite(security) || Math.abs(security) > 1
    || securityClass(security) !== ZONE_CLASS[zone] || securityClass(real.get(id).security) !== ZONE_CLASS[zone])
    .map((system) => system.id);
  if (mixed.length > 0) report("SECURITY_MIXED", `${mixed.length} systems do not fit the security of their zone.`, mixed);
}

function checkPositions({ systems, pochven, zarzakh }, universe, report) {
  const nowhere = systems.filter((system) => !hasPosition(system)).map((system) => system.id);
  if (nowhere.length > 0) report("POSITION_INVALID", `${nowhere.length} systems have no valid position.`, nowhere);
  const expected = new Set(universe.pochven.systems.map((system) => system.id));
  const listed = new Set(pochven.map((system) => system.id));
  if (listed.size !== pochven.length || listed.size !== expected.size || [...listed].some((id) => !expected.has(id))
    || !pochven.every(hasPosition)) {
    report("POCHVEN_INVALID", "The systems of Pochven are not complete or have no valid position.");
  }
  const taken = new Set();
  const shared = [...systems, ...pochven, ...(zarzakh ? [zarzakh] : [])].filter((system) => {
    const place = [system.x, system.y, system.z].join();
    const isTaken = hasPosition(system) && taken.has(place);
    taken.add(place);
    return isTaken;
  }).map((system) => system.id);
  if (shared.length > 0) report("POSITION_SHARED", `${shared.length} systems are at the same point as another one.`, shared);
}

function checkLinks(galaxy, real, indexOf, report) {
  const usedGates = new Set();
  const usedPairs = new Set();
  const needed = new Map();
  const links = [];
  const broken = [];
  for (const { a, b, gateA, gateB } of galaxy.links) {
    const sides = [[a, gateA], [b, gateB]];
    const pair = [a, b].sort().join("-");
    const valid = a !== b && !usedPairs.has(pair) && gateA !== gateB
      && sides.every(([id, gate]) => indexOf.has(id) && !usedGates.has(gate) && real.get(id).gates.includes(gate));
    usedPairs.add(pair);
    for (const [id, gate] of sides) {
      needed.set(id, (needed.get(id) || 0) + 1);
      usedGates.add(gate);
    }
    if (valid) links.push({ a: indexOf.get(a), b: indexOf.get(b) });
    else broken.push(a, b);
  }
  const short = [...needed].filter(([id, count]) => indexOf.has(id) && real.get(id).gates.length < count).map(([id]) => id);
  if (short.length > 0) report("GATES_MISSING", `${short.length} systems need more stargates than they have.`, short);
  if (broken.length > 0) {
    report("LINK_BROKEN", `${broken.length / 2} connections use a stargate that is not in that system or is taken, or are there twice.`, broken);
  }
  return links;
}

function checkZarzakhPlace({ zarzakh, systems, pochven, params }, report) {
  if (!hasPosition(zarzakh)) {
    report("ZARZAKH_INVALID", "Zarzakh has no valid position.");
    return;
  }
  const gapOf = (other) => Math.hypot(zarzakh.x - other.x, zarzakh.y - other.y, zarzakh.z - other.z);
  const near = systems.filter((system) => hasPosition(system)
    && gapOf(system) < params.pochvenDepthLy * METERS_PER_LIGHT_YEAR).map((system) => system.id);
  const onPochven = pochven.some((system) => hasPosition(system) && gapOf(system) === 0);
  if (near.length > 0 || onPochven) {
    report("ZARZAKH_INVALID", `Zarzakh is closer than ${params.pochvenDepthLy} ly to ${near.length} systems `
      + "or at the same point as Pochven.", near);
  }
}

/** @returns {number[]|null} the systems with a wrong connection to Zarzakh, 0 for a problem of the whole list */
function zarzakhLinksWrong({ zarzakh, systems, links: galaxyLinks }, { universe, real, indexOf }) {
  const { links } = zarzakh;
  if (!Array.isArray(links) || links.length !== ZARZAKH_LINK_KINDS.length || !links.every(isObject)) return [0];
  const wrong = [];
  const expected = new Set(universe.zarzakh.gates);
  const gates = new Set(links.map((link) => link.gate));
  if (gates.size !== expected.size || [...gates].some((gate) => !expected.has(gate))) wrong.push(0);
  const usedGates = new Set(galaxyLinks.flatMap(({ gateA, gateB }) => [gateA, gateB]));
  const seenSystems = new Set();
  const seenGates = new Set();
  const kinds = [];
  for (const { system, systemGate } of links) {
    const shown = indexOf.has(system) ? systems[indexOf.get(system)] : null;
    kinds.push(shown ? ZONE_CLASS[shown.zone] : null);
    if (!shown || shown.capital === true || seenSystems.has(system) || seenGates.has(systemGate)
      || usedGates.has(systemGate) || !real.get(system).gates.includes(systemGate)) wrong.push(system);
    seenSystems.add(system);
    seenGates.add(systemGate);
  }
  if ([...kinds].sort().join() !== ZARZAKH_LINK_KINDS.join()) wrong.push(0);
  return wrong.length > 0 ? wrong : null;
}

function checkZarzakh(galaxy, context, report) {
  const { universe, requireZarzakh } = context;
  const { zarzakh } = galaxy;
  if (zarzakh === undefined) {
    if (universe.zarzakh && requireZarzakh) report("ZARZAKH_MISSING", "The galaxy has no Zarzakh.");
    return;
  }
  if (!universe.zarzakh || zarzakh.id !== universe.zarzakh.id) {
    report("ZARZAKH_INVALID", "Zarzakh in the galaxy does not fit the game data.");
    return;
  }
  checkZarzakhPlace(galaxy, report);
  const wrong = zarzakhLinksWrong(galaxy, context);
  if (wrong) {
    report("ZARZAKH_LINKS", "The stargates of Zarzakh must lead to two low-sec and two null-sec systems that are not "
      + "capitals, each through its own free stargate.", wrong.filter((id) => id !== 0));
  }
}

function checkGraph({ systems }, links, { adjacency, indexesWhere }, report) {
  const cut = componentsOf(adjacency, indexesWhere(() => true)).slice(1).flat().map((index) => systems[index].id);
  if (cut.length > 0) report("DISCONNECTED", `${cut.length} systems have no way to the rest of the galaxy.`, cut);
  const skips = links.filter(({ a, b }) => Math.abs(ZONES.indexOf(systems[a].zone) - ZONES.indexOf(systems[b].zone)) > 1)
    .map(({ a }) => systems[a].id);
  if (skips.length > 0) report("ZONE_SKIPPED", `${skips.length} connections skip a security zone.`, skips);
  if (componentsOf(adjacency, indexesWhere((system) => system.zone === "high")).length > 1) {
    report("HIGH_SPLIT", "High-sec is in more than one piece. Try another seed or more empires.");
  }
}

function checkFactions(galaxy, context, report) {
  const { universe, real, indexOf, adjacency, indexesWhere, ownCapitalStations } = context;
  const listed = new Set(galaxy.factions.map((faction) => faction.factionId));
  const known = new Set(universe.factions.map((faction) => faction.id));
  const homeless = galaxy.systems.filter((system) => !listed.has(system.factionId)).map((system) => system.id);
  if (listed.size !== galaxy.factions.length || [...listed].some((id) => !known.has(id)) || homeless.length > 0
    || !galaxy.factions.some((faction) => faction.group === "empire")) {
    report("FACTIONS_INVALID", "The list of factions has no empire, has a faction twice or one that does not exist, "
      + "or misses the owner of a system.", homeless);
  }
  for (const { factionId, group, capitalId } of galaxy.factions) {
    const faction = universe.factions.find((row) => row.id === factionId);
    const name = faction ? faction.name : `Faction ${factionId}`;
    const members = indexesWhere((system) => system.factionId === factionId);
    const capital = galaxy.systems[indexOf.get(capitalId)];
    if (members.length === 0) {
      report("FACTION_EMPTY", `${name} has no systems.`);
      continue;
    }
    if (!capital || capital.factionId !== factionId || real.get(capitalId).stations === 0) {
      report("CAPITAL_WITHOUT_STATION", `${name} has no capital with a station.`);
    } else {
      const capitalSystem = real.get(capitalId);
      if (ownCapitalStations && !ownsStation(capitalSystem, factionId)
        && factionStationBands(universe, factionId).has(securityClass(capitalSystem.security))) {
        report("CAPITAL_WITHOUT_OWN_STATION", `The capital of ${name} has no station of ${name}.`, [capitalId]);
      }
      if (capital.zone !== CAPITAL_ZONES[group]) {
        report("CAPITAL_ZONE", `The capital of ${name} is in the wrong security zone.`, [capitalId]);
      }
      const marked = members.map((index) => galaxy.systems[index]).filter((system) => system.capital === true);
      if (marked.length !== 1 || marked[0] !== capital) {
        report("CAPITAL_MARK", `The system marked as the capital of ${name} is not the one in the list of factions.`,
          [capitalId]);
      }
    }
    if (componentsOf(adjacency, members).length > 1) {
      report("FACTION_SPLIT", `The space of ${name} is in more than one piece.`);
    }
  }
}

/**
 * Checks a finished galaxy against the real game data. Every problem has a message for the player.
 * ownCapitalStations false keeps seasons approved before that rule playable.
 * requireZarzakh false keeps seasons approved before Zarzakh playable; a Zarzakh that is there is always checked.
 * @returns {{ok:boolean, problems:Array<{code:string, message:string, systems?:number[]}>}}
 */
function validateGalaxy(galaxy, universe, { ownCapitalStations = true, requireZarzakh = true } = {}) {
  const problems = [];
  const report = (code, message, systems = []) => problems.push({ code, message,
    ...(systems.length > 0 ? { systems: systems.slice(0, SHOWN_SYSTEMS) } : {}) });
  const finish = () => ({ ok: problems.length === 0, problems });
  if (!isObject(galaxy)) {
    report("INCOMPLETE", "This is not a galaxy file.");
    return finish();
  }
  if (galaxy.schemaVersion !== SCHEMA_VERSION) {
    report("VERSION", `The galaxy file has version ${galaxy.schemaVersion}, but this mod reads version ${SCHEMA_VERSION}.`);
    return finish();
  }
  const missing = missingParts(galaxy);
  if (missing.length > 0) {
    report("INCOMPLETE", `The galaxy file has missing or damaged parts: ${missing.join(", ")}.`);
    return finish();
  }
  if (galaxy.sdeBuild !== universe.sdeBuild) {
    report("SDE_MISMATCH", `The galaxy was made for game data ${galaxy.sdeBuild}, but this mod has ${universe.sdeBuild}.`);
  }
  const { systems } = galaxy;
  const real = new Map(universe.systems.map((system) => [system.id, system]));
  const indexOf = new Map(systems.map((system, index) => [system.id, index]));
  const wrong = systems.filter((system, index) => !real.has(system.id) || indexOf.get(system.id) !== index)
    .map((system) => system.id);
  if (systems.length === 0 || wrong.length > 0) {
    report("SYSTEMS_INVALID", "The galaxy is empty, or a system does not exist in the game or is there twice.", wrong);
    return finish();
  }
  checkPositions(galaxy, universe, report);
  checkSystems(galaxy, real, report);
  const links = checkLinks(galaxy, real, indexOf, report);
  const context = { universe, real, indexOf, ownCapitalStations, requireZarzakh,
    adjacency: adjacencyOf(systems.length, links),
    indexesWhere: (test) => systems.flatMap((system, index) => (test(system) ? [index] : [])) };
  checkZarzakh(galaxy, context, report);
  checkGraph(galaxy, links, context, report);
  checkFactions(galaxy, context, report);
  if (problems.length === 0 && !isDeepStrictEqual(measureGalaxy(galaxy, universe), galaxy.metrics)) {
    report("METRICS_WRONG", "The numbers in the summary of the galaxy do not fit its systems.");
  }
  return finish();
}

module.exports = { SCHEMA_VERSION, validateGalaxy };
