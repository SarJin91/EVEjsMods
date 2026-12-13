"use strict";

const PERMILLE = 1000;
const TABLES = Object.freeze({ PROFILES: "npcProfiles", LOADOUTS: "npcLoadouts" });

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isPositiveInt = (value) => Number.isSafeInteger(value) && value > 0;
const fail = (detail) => ({ ok: false, reason: "INVALID_INPUT", detail });

function validDoctrines(d) {
  return isObject(d) && typeof d.PROFILE_PREFIX === "string" && d.PROFILE_PREFIX !== ""
    && isPositiveInt(d.MAX_TIER) && isObject(d.FACTIONS) && isObject(d.BY_SIZE) && isObject(d.BEHAVIOR_BY_GROUP)
    && typeof d.FALLBACK_LOOT_TABLE_ID === "string" && typeof d.HARDWARE_FAMILY === "string";
}

function checkInput(input) {
  if (!isObject(input)) return "input is not an object";
  const { catalog, doctrines, factions, reference } = input;
  if (!catalog || typeof catalog.list !== "function" || typeof catalog.hull !== "function"
    || typeof catalog.hullGroups !== "function") return "catalog accessor missing";
  if (!validDoctrines(doctrines)) return "doctrines malformed";
  if (!Array.isArray(factions) || !factions.every(isPositiveInt)) return "factions is not a list of ids";
  for (const key of ["maxFitsPerGroup", "maxRows", "maxChargesPerModule"]) {
    if (!isPositiveInt(input[key])) return `${key} is not a positive integer`;
  }
  if (reference !== undefined && reference !== null && typeof reference.get !== "function") {
    return "reference accessor missing";
  }
  const min = input.minDpsPermille;
  if (min !== undefined && (!Number.isSafeInteger(min) || min < 0 || min > PERMILLE)) {
    return "minDpsPermille out of 0..1000";
  }
  return null;
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function belongsTo(fit, factionId, faction, doctrines) {
  if (fit.tier > doctrines.MAX_TIER) return false;
  if (fit.factionId === factionId) return true;
  if (fit.factionId > 0 && hasOwn(doctrines.FACTIONS, String(fit.factionId))) return false;
  return hasOwn(faction.races, String(fit.raceId));
}

function loadoutRowOf(fit, hullName, doctrines, maxChargesPerModule) {
  return Object.freeze({
    loadoutID: `${doctrines.PROFILE_PREFIX}${fit.fitKey}`,
    name: `${hullName} ${fit.fitKey}`,
    description: `Living New Eden real fit ${fit.fitKey} (${fit.hullGroup}, tier ${fit.tier}).`,
    modules: Object.freeze(fit.modules.map((m) => Object.freeze({ typeID: m.typeId, flagID: m.flagId, quantity: 1 }))),
    charges: Object.freeze(fit.charges.map((c) => Object.freeze({ typeID: c.typeId,
      quantityPerModule: Math.min(c.cap, maxChargesPerModule) }))),
    cargo: Object.freeze([]),
  });
}

function profileRowOf(fit, factionId, faction, hullName, doctrines) {
  const size = hasOwn(doctrines.BY_SIZE, String(fit.sizeClass)) ? doctrines.BY_SIZE[String(fit.sizeClass)] : null;
  const behaviorProfileID = hasOwn(doctrines.BEHAVIOR_BY_GROUP, fit.hullGroup)
    ? doctrines.BEHAVIOR_BY_GROUP[fit.hullGroup] : (size ? size.behaviorProfileId : null);
  const name = `${faction.label} ${hullName}`;
  return Object.freeze({
    profileID: `${doctrines.PROFILE_PREFIX}${factionId}_${fit.fitKey}`,
    name,
    description: `Living New Eden ${faction.label} ${fit.hullGroup} with real fit ${fit.fitKey}.`,
    aliases: Object.freeze([]),
    entityType: doctrines.NPC_ENTITY_TYPE,
    shipTypeID: fit.shipTypeId,
    presentationTypeID: fit.shipTypeId,
    corporationID: faction.corporationId,
    allianceID: 0,
    factionID: factionId,
    behaviorProfileID,
    loadoutID: `${doctrines.PROFILE_PREFIX}${fit.fitKey}`,
    hardwareFamily: doctrines.HARDWARE_FAMILY,
    lootTableID: size ? size.lootTableId : doctrines.FALLBACK_LOOT_TABLE_ID,
    shipNameTemplate: name,
    securityStatus: faction.securityStatus,
    bounty: size ? size.bounty : 0,
    spawnDistanceMeters: doctrines.SPAWN_DISTANCE_METERS,
    preferredTargetMode: doctrines.PREFERRED_TARGET_MODE,
  });
}

function candidatesOf(input, factionId, faction, group, tally) {
  const { catalog, doctrines } = input;
  const reference = input.reference || null;
  const fits = catalog.list(group).filter((fit) => belongsTo(fit, factionId, faction, doctrines));
  if (reference === null) return fits;
  const withRef = [];
  for (const fit of fits) {
    const ref = reference.get(fit.fitKey);
    if (ref) withRef.push({ fit, dps: ref.dps.total });
    else tally.skippedNoRef += 1;
  }
  const min = Number.isSafeInteger(input.minDpsPermille) ? input.minDpsPermille : 0;
  if (min === 0) return withRef.map((x) => x.fit);
  const mid = median(withRef.map((x) => x.dps));
  const kept = [];
  for (const x of withRef) {
    if (x.dps * PERMILLE < mid * min) tally.skippedLowDps += 1;
    else kept.push(x.fit);
  }
  return kept;
}

/**
 * Orders fits so that every hull gives its first fit before any hull gives a second one.
 * @param {{fitKey:string, shipTypeId:number}[]} fits
 * @returns {object[]}
 */
function hullsInTurn(fits) {
  const sorted = [...fits].sort((a, b) => (a.fitKey < b.fitKey ? -1 : a.fitKey > b.fitKey ? 1 : 0));
  const perHull = new Map();
  const rounds = [];
  for (const fit of sorted) {
    const round = perHull.get(fit.shipTypeId) || 0;
    perHull.set(fit.shipTypeId, round + 1);
    if (!rounds[round]) rounds[round] = [];
    rounds[round].push(fit);
  }
  return rounds.flat();
}

/**
 * @param {{catalog:object, doctrines:object, factions:number[], maxFitsPerGroup:number, maxRows:number,
 *   maxChargesPerModule:number, reference?:object|null, minDpsPermille?:number}} input
 * @returns {{ok:true, rows:{npcProfiles:object[], npcLoadouts:object[]}, index:Map<string,string[]>,
 *   skipped:number, skippedNoRef:number, skippedLowDps:number, samples:string[]}
 *   | {ok:false, reason:"INVALID_INPUT", detail:string}}
 */
function buildFitRows(input) {
  const problem = checkInput(input);
  if (problem !== null) return fail(problem);
  const { catalog, doctrines, maxFitsPerGroup, maxRows, maxChargesPerModule } = input;
  const profiles = [];
  const loadouts = [];
  const loadoutKeys = new Set();
  const index = new Map();
  const samples = new Map();
  const tally = { skipped: 0, skippedNoRef: 0, skippedLowDps: 0 };
  const factions = input.factions.filter((id) => hasOwn(doctrines.FACTIONS, String(id)));
  for (const [turn, factionId] of factions.entries()) {
    const faction = doctrines.FACTIONS[String(factionId)];
    const rowLimit = Math.floor((maxRows * (turn + 1)) / factions.length);
    let full = false;
    for (const group of catalog.hullGroups()) {
      const fits = hullsInTurn(candidatesOf(input, factionId, faction, group, tally));
      const ids = [];
      for (let i = 0; i < fits.length; i += 1) {
        const fit = fits[i];
        const needed = loadoutKeys.has(fit.fitKey) ? 1 : 2;
        if (full || i >= maxFitsPerGroup || profiles.length + loadouts.length + needed > rowLimit) {
          if (i < maxFitsPerGroup) full = true;
          tally.skipped += 1;
          continue;
        }
        const hull = catalog.hull(fit.shipTypeId);
        const hullName = hull ? hull.name : String(fit.shipTypeId);
        if (needed === 2) {
          loadoutKeys.add(fit.fitKey);
          loadouts.push(loadoutRowOf(fit, hullName, doctrines, maxChargesPerModule));
        }
        const row = profileRowOf(fit, factionId, faction, hullName, doctrines);
        profiles.push(row);
        ids.push(row.profileID);
        if (!samples.has(group)) samples.set(group, row.profileID);
      }
      if (ids.length > 0) index.set(`${factionId}:${group}`, Object.freeze(ids));
    }
  }
  return {
    ok: true,
    rows: Object.freeze({ [TABLES.PROFILES]: Object.freeze(profiles), [TABLES.LOADOUTS]: Object.freeze(loadouts) }),
    index,
    skipped: tally.skipped,
    skippedNoRef: tally.skippedNoRef,
    skippedLowDps: tally.skippedLowDps,
    samples: [...samples.values()],
  };
}

module.exports = { TABLES, buildFitRows };
