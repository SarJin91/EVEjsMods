"use strict";

const { performance } = require("node:perf_hooks");
const { classifyHull, isSpecialSelection, SELECTION_PREFIX } = require("./empireBelts");
const { pilotOf, spawnWithPilots } = require("./ambientRats");
const { releaseLease } = require("./pilotLeases");

const WRAPPED_NATIVE_BELT_FITS = Symbol.for("livingNewEden.nativeBeltFitsWrapped");
const OWN_OPTION = "spawnNativeDefinitionsInContext";
const NAVY_SELECTION_PREFIX = `${SELECTION_PREFIX}:`;
const BELT_SEED_PREFIX = "native:belt";
const SITE_SEED_PREFIX = "native:site";
const BELT_DEPS = Object.freeze(["getPilots", "getNpcSpawnTools", "resolveSecurityProfile"]);
const SITE_DEPS = Object.freeze(["getPilots", "buildNpcDefinition", "resolveNpcBounty", "resolveSecurityProfile"]);
const GUARD_META_KEYS = Object.freeze(["dungeonObjectiveTargetKey", "objectiveTargetGroup", "dungeonSiteContentRole",
  "dungeonSiteContentKey", "dungeonSpawnEntryKey"]);
const GUARD_OPTION_KEYS = Object.freeze(["slimNameOverride", "nameIDOverride", "ownerIDOverride", "behaviorOverrides"]);

function defaultClockMs() {
  return performance.now();
}

function isObj(value) {
  return value !== null && typeof value === "object";
}

function positiveInt(value) {
  const n = Math.trunc(Number(value));
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function nonEmptyString(value) {
  return typeof value === "string" && value !== "";
}

function filled(value) {
  return value !== undefined && value !== null && value !== "";
}

/**
 * @param {object} options spawn options of an EveJS dungeon wave call
 * @returns {boolean} true when the spawn is an objective target or carries its own identity or behaviour
 */
function isGuardedSpawn(options) {
  if (!isObj(options)) return false;
  if (GUARD_OPTION_KEYS.some((key) => options[key] !== undefined)) return true;
  const meta = isObj(options.entityScopeMetadata) ? options.entityScopeMetadata : {};
  return GUARD_META_KEYS.some((key) => filled(meta[key]));
}

function factionOf(profile, resolveFactionId) {
  const direct = positiveInt(profile.factionID);
  if (direct > 0) return direct;
  if (typeof resolveFactionId !== "function") return null;
  try {
    const id = positiveInt(resolveFactionId({ factionID: profile.factionID, corporationID: profile.corporationID }));
    return id > 0 ? id : null;
  } catch (_err) {
    return null;
  }
}

function withVendorRewards(definition, vendorDefinition, factionId, resolveBounty) {
  if (!isObj(definition) || !isObj(definition.profile)) return null;
  const bounty = Math.round(Number(resolveBounty(vendorDefinition)));
  if (!Number.isFinite(bounty) || bounty <= 0) return null;
  const vendorProfile = vendorDefinition.profile;
  const lootTable = isObj(vendorDefinition.lootTable) ? vendorDefinition.lootTable : null;
  const lootTableID = lootTable && nonEmptyString(lootTable.lootTableID) ? lootTable.lootTableID
    : (vendorProfile.lootTableID === undefined ? null : vendorProfile.lootTableID);
  return { ...definition, lootTable, profile: { ...definition.profile, bounty, lootTableID, factionID: factionId,
    corporationID: vendorProfile.corporationID } };
}

function fitOne(vendorDefinition, got, env) {
  try {
    const factionId = positiveInt(vendorDefinition.profile.factionID)
      || factionOf(vendorDefinition.profile, env.resolveFactionId);
    return withVendorRewards(env.buildNpcDefinition(got.profileId), vendorDefinition, factionId, env.resolveBounty);
  } catch (_err) {
    return null;
  }
}

/**
 * @param {object[]} vendorDefinitions
 * @param {{pilots:{maxPerGroup:number, pick:Function, note:Function}, band:string, seedPrefix:string,
 *   systemId:number, buildNpcDefinition:Function, resolveBounty:Function, resolveFactionId?:Function,
 *   budgetMs?:number, clockMs?:()=>number, guardTypeIds?:Set<number>}} env
 * @returns {{definitions:object[], pilots:Array<{slimName:string|null, ownerId:number, leaseId:number|null}|null>,
 *   replaced:number, overBudget:boolean}}
 */
function fitDefinitions(vendorDefinitions, env) {
  const definitions = [...vendorDefinitions];
  const pilots = vendorDefinitions.map(() => null);
  const limit = Number.isSafeInteger(env.limit) ? Math.min(env.limit, env.pilots.maxPerGroup) : env.pilots.maxPerGroup;
  const offset = Number.isSafeInteger(env.offset) && env.offset > 0 ? env.offset : 0;
  const budgetMs = Number.isFinite(env.budgetMs) && env.budgetMs > 0 ? env.budgetMs : null;
  const clockMs = typeof env.clockMs === "function" ? env.clockMs : defaultClockMs;
  const guardTypeIds = env.guardTypeIds instanceof Set ? env.guardTypeIds : null;
  const startMs = budgetMs === null ? 0 : clockMs();
  let replaced = 0;
  let overBudget = false;
  for (let i = 0; i < vendorDefinitions.length && replaced < limit; i += 1) {
    if (budgetMs !== null && clockMs() - startMs > budgetMs) {
      env.pilots.note("budget");
      overBudget = true;
      break;
    }
    const vendorDefinition = vendorDefinitions[i];
    const profile = isObj(vendorDefinition) && isObj(vendorDefinition.profile) ? vendorDefinition.profile : null;
    if (guardTypeIds && profile && guardTypeIds.has(positiveInt(profile.shipTypeID))) {
      env.pilots.note("guarded");
      continue;
    }
    let got = null;
    try {
      got = env.pilots.pick({ factionId: profile ? factionOf(profile, env.resolveFactionId) : null,
        hullGroup: profile ? classifyHull(vendorDefinition) : null, band: env.band,
        seedKey: `${env.seedPrefix}:${offset + i}`, systemId: env.systemId });
    } catch (_err) {
      got = null;
    }
    if (!isObj(got) || !nonEmptyString(got.profileId)) continue;
    const fitted = profile ? fitOne(vendorDefinition, got, env) : null;
    if (!fitted || (guardTypeIds && guardTypeIds.has(positiveInt(fitted.profile.shipTypeID)))) {
      releaseLease(got.leaseId);
      env.pilots.note("kept");
      continue;
    }
    definitions[i] = fitted;
    pilots[i] = pilotOf(got);
    replaced += 1;
    env.pilots.note("selected");
  }
  return { definitions, pilots, replaced, overBudget };
}

function sitePilotOf(pilot) {
  if (pilot === null || pilot.leaseId === null) return null;
  return pilot.leaseId > 0 ? pilot : { slimName: null, ownerId: 0, leaseId: 0 };
}

function stripOwn(spawnOptions) {
  if (!isObj(spawnOptions)) return spawnOptions;
  const rest = { ...spawnOptions };
  delete rest[OWN_OPTION];
  return rest;
}

function readPilots(getPilots) {
  try {
    const pilots = getPilots();
    return isObj(pilots) && Number.isSafeInteger(pilots.maxPerGroup) && pilots.maxPerGroup > 0
      && typeof pilots.pick === "function" && typeof pilots.note === "function" ? pilots : null;
  } catch (_err) {
    return null;
  }
}

function bandOf(resolveSecurityProfile, systemId) {
  const security = resolveSecurityProfile(systemId);
  return isObj(security) && nonEmptyString(security.band) ? security.band : null;
}

function wrapBeltSpawnForFits(originalFn, deps) {
  if (typeof originalFn !== "function") return { ok: false, reason: "NOT_A_FUNCTION" };
  if (originalFn[WRAPPED_NATIVE_BELT_FITS] === true) return { ok: true, wrapped: originalFn, noop: true };
  const d = deps || {};
  for (const name of BELT_DEPS) if (typeof d[name] !== "function") return { ok: false, reason: `DEP_${name}` };

  function toolsOf() {
    try {
      const tools = d.getNpcSpawnTools();
      return isObj(tools) && tools.ok === true && typeof tools.buildNpcDefinition === "function"
        && typeof tools.spawnNativeDefinitionsInContext === "function" && typeof tools.resolveNpcBounty === "function"
        ? tools : null;
    } catch (_err) {
      return null;
    }
  }

  function planBelt(pilots, tools, systemId, selectionResult, own) {
    const data = isObj(selectionResult) && isObj(selectionResult.data) ? selectionResult.data : null;
    if (!data || !Array.isArray(data.definitions) || data.definitions.length === 0) return null;
    const selectionId = String(data.selectionID || "");
    if (selectionId.startsWith(NAVY_SELECTION_PREFIX) || isSpecialSelection(selectionId)) return null;
    const spawnSiteId = isObj(own) ? own.spawnSiteID : null;
    const band = bandOf(d.resolveSecurityProfile, systemId);
    if (!nonEmptyString(spawnSiteId) || band === null) return null;
    const fitted = fitDefinitions(data.definitions, { pilots, band, seedPrefix: `${BELT_SEED_PREFIX}:${spawnSiteId}`,
      systemId, buildNpcDefinition: tools.buildNpcDefinition, resolveBounty: tools.resolveNpcBounty,
      resolveFactionId: tools.resolveFactionId, budgetMs: pilots.groupBudgetMs, clockMs: d.clockMs });
    if (fitted.replaced === 0) return null;
    return { selection: { ...selectionResult, data: { ...data, definitions: fitted.definitions } },
      pilots: fitted.pilots };
  }

  function livingNewEdenNativeBeltFits(scene, session, shipEntity, options) {
    const pilots = readPilots(d.getPilots);
    const tools = pilots ? toolsOf() : null;
    if (!tools) return originalFn.apply(this, arguments);
    const given = isObj(options) ? options : {};
    const inner = typeof given[OWN_OPTION] === "function" ? given[OWN_OPTION] : tools.spawnNativeDefinitionsInContext;
    const systemId = positiveInt(scene && scene.systemID);

    function livingNewEdenNativeBeltFitsInterceptor(context, selectionResult, spawnOptions) {
      const own = stripOwn(spawnOptions);
      let plan = null;
      try {
        plan = planBelt(pilots, tools, positiveInt(context && context.systemID) || systemId, selectionResult, own);
      } catch (_err) {
        plan = null;
      }
      if (!plan) return inner(context, selectionResult, own);
      return spawnWithPilots(inner, context, plan.selection, plan.pilots, own);
    }

    return originalFn.call(this, scene, session, shipEntity, { ...given,
      [OWN_OPTION]: livingNewEdenNativeBeltFitsInterceptor });
  }

  livingNewEdenNativeBeltFits[WRAPPED_NATIVE_BELT_FITS] = true;
  return { ok: true, wrapped: livingNewEdenNativeBeltFits };
}

function createSiteFitStep(deps) {
  const d = deps || {};
  for (const name of SITE_DEPS) if (typeof d[name] !== "function") return { ok: false, reason: `DEP_${name}` };
  if (!Number.isSafeInteger(d.maxTrackedWaves) || d.maxTrackedWaves <= 0) {
    return { ok: false, reason: "MAX_WAVES_INVALID" };
  }
  const waves = new Map();

  function waveOf(key) {
    const known = waves.get(key);
    if (known) {
      waves.delete(key);
      waves.set(key, known);
      return known;
    }
    if (waves.size >= d.maxTrackedWaves) waves.delete(waves.keys().next().value);
    const wave = { seen: 0, replaced: 0, spentMs: 0, overBudget: false };
    waves.set(key, wave);
    return wave;
  }

  const clockMs = typeof d.clockMs === "function" ? d.clockMs : defaultClockMs;

  function fitWave(wave, data, env) {
    const budgetMs = Number.isFinite(env.pilots.groupBudgetMs) && env.pilots.groupBudgetMs > 0
      ? env.pilots.groupBudgetMs : null;
    if (budgetMs === null) return fitDefinitions(data.definitions, env);
    if (wave.overBudget) return null;
    const leftMs = budgetMs - wave.spentMs;
    if (leftMs <= 0) {
      wave.overBudget = true;
      env.pilots.note("budget");
      return null;
    }
    const startMs = clockMs();
    const fitted = fitDefinitions(data.definitions, { ...env, budgetMs: leftMs, clockMs });
    wave.spentMs += clockMs() - startMs;
    if (fitted.overBudget) wave.overBudget = true;
    return fitted;
  }

  function fitSite(context, selectionResult, options, kind, guardTypeIds) {
    try {
      const pilots = readPilots(d.getPilots);
      if (!pilots || pilots.sites !== true) return null;
      const data = isObj(selectionResult) && isObj(selectionResult.data) ? selectionResult.data : null;
      if (!data || !Array.isArray(data.definitions) || data.definitions.length === 0) return null;
      const meta = isObj(options) && isObj(options.entityScopeMetadata) ? options.entityScopeMetadata : {};
      const systemId = positiveInt(context && context.systemID);
      const band = bandOf(d.resolveSecurityProfile, systemId);
      if (!nonEmptyString(meta.dungeonEncounterKey) || band === null) return null;
      const wave = waveOf(meta.dungeonEncounterKey);
      const offset = wave.seen;
      wave.seen += data.definitions.length;
      if (isGuardedSpawn(options)) {
        pilots.note("guarded");
        return null;
      }
      if (wave.replaced >= pilots.maxPerGroup) return null;
      const fitted = fitWave(wave, data, { pilots, band, offset, systemId,
        limit: pilots.maxPerGroup - wave.replaced, seedPrefix: `${SITE_SEED_PREFIX}:${meta.dungeonEncounterKey}`,
        buildNpcDefinition: d.buildNpcDefinition, resolveBounty: d.resolveNpcBounty,
        resolveFactionId: d.resolveFactionId, clockMs, guardTypeIds });
      if (!fitted) return null;
      wave.replaced += fitted.replaced;
      if (fitted.replaced === 0) return null;
      if (nonEmptyString(kind)) for (let i = 0; i < fitted.replaced; i += 1) pilots.note(`sites.${kind}`);
      return { selection: { ...selectionResult, data: { ...data, definitions: fitted.definitions } },
        pilots: fitted.pilots.map(sitePilotOf) };
    } catch (_err) {
      return null;
    }
  }

  return { ok: true, fitSite };
}

function siteWavesLine(state, siteKinds, incursions) {
  if (state === "off") return "realFits: site waves off - realFits.native.sites is 0, site waves keep the EveJS hulls";
  const kinds = Array.isArray(siteKinds) && siteKinds.length > 0 ? siteKinds.join(", ") : "none";
  return `realFits: site waves ${state} - fits in ${kinds} (incursions ${incursions === true ? "on" : "off"})`;
}

module.exports = { WRAPPED_NATIVE_BELT_FITS, fitDefinitions, isGuardedSpawn, wrapBeltSpawnForFits,
  createSiteFitStep, siteWavesLine };
