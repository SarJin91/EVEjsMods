"use strict";

const { buildFitRows } = require("./profiles");
const { fitKeyOfLoadout, createSkillMaps } = require("./skills");
const { withinTolerance } = require("./reference");
const { rollFitDrops, parseMetaPermille } = require("./loot");
const { createFitSelector, parseBands } = require("./doctrine");
const { pilotIdentity } = require("./identity");
const { deriveSeed } = require("../util/rng");

const PERMILLE = 1000;
const MAX_SAMPLES = 5;
const CHANNEL = "realFits";
const CHASE_TIER_BY_SIZE = Object.freeze({ 1: "small", 2: "medium", 3: "large" });
const AMBIENT_BANDS = Object.freeze(["highsec", "lowsec", "nullsec"]);
const AMBIENT_SHARE_STREAM = "realFitsAmbient";
const NATIVE_BANDS = Object.freeze(["highsec", "lowsec", "nullsec", "wormhole"]);
const NATIVE_SHARE_STREAM = "realFitsNative";
const NATIVE_OUTCOMES = Object.freeze(["selected", "kept"]);
const AMBIENT_OUTCOMES = Object.freeze(["selected", "rejected"]);
const COUNTER_NAMES = Object.freeze(["buildFailed", "profileRefMissing", "skills.applied", "skills.unresolved",
  "skills.missingType", "skills.referenceRejected", "dps.ok", "dps.mismatch", "dps.skipped", "dps.errors",
  "live.selected", "live.fallback", "live.errors", "ambient.selected", "ambient.fallback", "ambient.skipped",
  "ambient.errors", "ambient.rejected", "native.selected", "native.kept", "native.skipped",
  "rows", "rowsSkipped", "rowsSkippedNoRef", "rowsSkippedLowDps"]);
const GAUGES = Object.freeze(COUNTER_NAMES.slice(-4));
const COUNTERS = Object.freeze(COUNTER_NAMES.slice(0, -4));

const isObj = (v) => Boolean(v) && typeof v === "object";
const round2 = (v) => Math.round(v * 100) / 100;

function messageOf(err) {
  return String((err && err.message) || err).slice(0, 160);
}

function flagsOf(cfg) {
  const on = isObj(cfg) && cfg.enabled === true;
  const profiles = on && isObj(cfg.profiles) && cfg.profiles.enabled === true;
  const skills = profiles && isObj(cfg.skills) && cfg.skills.enabled === true;
  const loot = on && isObj(cfg.loot) && cfg.loot.enabled === true;
  const live = profiles && isObj(cfg.live) && cfg.live.enabled === true;
  const identity = live && isObj(cfg.identity) && cfg.identity.enabled === true;
  const ambient = profiles && isObj(cfg.ambient) && cfg.ambient.enabled === true;
  const ambientIdentity = ambient && isObj(cfg.identity) && cfg.identity.enabled === true;
  const native = profiles && isObj(cfg.native) && cfg.native.enabled === true;
  const nativeSites = native && cfg.native.sites === true;
  const nativeIdentity = native && isObj(cfg.identity) && cfg.identity.enabled === true;
  return { profiles, skills, loot, live, identity, ambient, ambientIdentity, native, nativeSites, nativeIdentity };
}

function ambientSharesOf(raw, bands = AMBIENT_BANDS) {
  const out = {};
  for (const band of bands) {
    const v = isObj(raw) ? raw[band] : undefined;
    out[band] = Number.isSafeInteger(v) && v >= 0 && v <= PERMILLE ? v : 0;
  }
  return out;
}

function parseFactions(value) {
  return String(value || "").split(",").map((p) => Number(p.trim()))
    .filter((n) => Number.isSafeInteger(n) && n > 0);
}

function defaultLoadCatalog() {
  return require("./catalog").createFitCatalog();
}

function defaultLoadReference(catalog) {
  return require("./reference").createFitReference({ catalog });
}

function defaultDoctrines() {
  return require("./data/doctrines");
}

function refIdsOf(doctrines) {
  const behaviors = new Set();
  const loot = new Set();
  for (const size of Object.values(doctrines.BY_SIZE)) {
    behaviors.add(size.behaviorProfileId);
    loot.add(size.lootTableId);
  }
  for (const id of Object.values(doctrines.BEHAVIOR_BY_GROUP)) behaviors.add(id);
  return { behaviors: [...behaviors].sort(), loot: [...loot].sort() };
}

/**
 * @param {{config:object, logger?:object, getTelemetry?:()=>object|null, loadCatalog?:Function,
 *   loadReference?:Function, doctrines?:object}} deps
 */
function createRealFits(deps) {
  const cfg = deps && deps.config;
  const flags = flagsOf(cfg);
  const logger = deps && deps.logger && typeof deps.logger.log === "function" ? deps.logger : null;
  const getTelemetry = deps && typeof deps.getTelemetry === "function" ? deps.getTelemetry : () => null;
  const loadCatalog = deps && typeof deps.loadCatalog === "function" ? deps.loadCatalog : defaultLoadCatalog;
  const loadReference = deps && typeof deps.loadReference === "function" ? deps.loadReference : defaultLoadReference;
  const counters = Object.fromEntries([...COUNTERS, ...GAUGES].map((name) => [name, 0]));
  let doctrines = deps && deps.doctrines ? deps.doctrines : null;
  let data = null;
  let lastBuilt = null;
  let skillMaps = null;
  let pilots = null;
  let checkLogs = 0;
  let selector = null;
  let selectorRefused = false;
  const lootTotals = { wrecks: 0, modules: 0, cargoUnits: 0, capped: 0, missingTypes: 0 };

  function log(line) {
    if (!logger) return;
    try {
      logger.log(`realFits ${line}`);
    } catch (_err) {
    }
  }

  function bump(name) {
    counters[name] += 1;
    const telemetry = getTelemetry();
    if (!telemetry || typeof telemetry.count !== "function") return;
    try {
      telemetry.count(`realFits.${name}`, 1);
    } catch (_err) {
    }
  }

  function doctrinesOf() {
    if (doctrines === null) doctrines = defaultDoctrines();
    return doctrines;
  }

  function loadData() {
    if (data !== null) return data;
    const cat = loadCatalog();
    if (!cat || cat.ok !== true) {
      data = { ok: false, reason: (cat && cat.reason) || "CATALOG_UNAVAILABLE", detail: cat && cat.detail };
      return data;
    }
    let reference = null;
    if (flags.skills) {
      const ref = loadReference(cat.catalog);
      if (ref && ref.ok === true) reference = ref.reference;
      else {
        bump("skills.referenceRejected");
        log(`skills off - fit reference rejected (${(ref && ref.reason) || "UNKNOWN"})`);
      }
    }
    data = { ok: true, catalog: cat.catalog, reference };
    return data;
  }

  function buildRows() {
    const d = loadData();
    if (!d.ok) return { ok: false, reason: d.reason, detail: d.detail };
    const p = cfg.profiles;
    const built = buildFitRows({
      catalog: d.catalog, doctrines: doctrinesOf(), factions: parseFactions(p.factions),
      maxFitsPerGroup: p.maxFitsPerGroup, maxRows: p.maxRows, maxChargesPerModule: p.maxChargesPerModule,
      reference: d.reference, minDpsPermille: d.reference ? p.minDpsPermille : 0,
    });
    if (built.ok) {
      counters.rows = built.rows.npcProfiles.length + built.rows.npcLoadouts.length;
      counters.rowsSkipped = built.skipped;
      counters.rowsSkippedNoRef = built.skippedNoRef;
      counters.rowsSkippedLowDps = built.skippedLowDps;
    }
    return built;
  }

  function noteBuild(outcome, detail) {
    if (outcome !== "built") {
      bump("buildFailed");
      log(`profiles: build failed (${(detail && detail.reason) || "UNKNOWN"}) - vendor NPC tables only`);
      return;
    }
    const built = lastBuilt;
    if (!built) return;
    const samples = built.samples.slice(0, MAX_SAMPLES);
    log(`profiles: ${built.rows.npcProfiles.length} profile(s), ${built.rows.npcLoadouts.length} loadout(s) `
      + `(skipped ${built.skipped}, no reference ${built.skippedNoRef}, low dps ${built.skippedLowDps}); `
      + `samples: ${samples.length > 0 ? samples.join(", ") : "none"}`);
  }

  function build() {
    const built = buildRows();
    lastBuilt = built && built.ok ? built : null;
    return built;
  }

  function checkRefs(seam) {
    const ids = refIdsOf(doctrinesOf());
    const behaviors = seam.checkBehaviorProfiles(ids.behaviors);
    const loot = seam.checkLootTables(ids.loot);
    if (!behaviors || behaviors.ok !== true || !loot || loot.ok !== true) {
      log(`profiles: reference check failed (${(behaviors && behaviors.reason) || (loot && loot.reason) || "UNKNOWN"})`);
      return { ok: false, reason: "CHECK_FAILED" };
    }
    const missing = [...behaviors.missing, ...loot.missing];
    for (let i = 0; i < missing.length; i += 1) bump("profileRefMissing");
    if (missing.length > 0) log(`profiles: missing behaviour or loot table ids: ${missing.join(", ")}`);
    return { ok: true, missing };
  }

  function resolveSkillMap(seam, spec) {
    const rec = seam.entityLoadout(spec.itemID);
    if (!rec || rec.ok !== true) {
      bump("skills.unresolved");
      return null;
    }
    const key = fitKeyOfLoadout(rec.loadoutId);
    if (!key.ok) return null;
    const r = skillMaps.mapFor(key.fitKey);
    if (!r.ok) {
      bump(r.reason === "SKILL_TYPE_MISSING" ? "skills.missingType" : "skills.unresolved");
      return null;
    }
    bump("skills.applied");
    return r.skillMap;
  }

  function verify(seam, entity, spec) {
    const s = cfg.skills;
    const entityId = Number(isObj(entity) && entity.itemID !== undefined ? entity.itemID : spec && spec.itemID);
    if (!Number.isSafeInteger(entityId) || entityId % PERMILLE >= s.verifyPermille) {
      return { ok: false, reason: "NOT_SAMPLED" };
    }
    const rec = seam.entityLoadout(spec.itemID);
    const key = rec && rec.ok === true ? fitKeyOfLoadout(rec.loadoutId) : { ok: false };
    const ref = key.ok && data && data.reference ? data.reference.get(key.fitKey) : null;
    if (!ref) {
      bump("dps.skipped");
      return { ok: false, reason: "NO_REFERENCE" };
    }
    let measured;
    try {
      measured = seam.measureWeapons(entity);
    } catch (err) {
      bump("dps.errors");
      log(`dps check fitKey=${key.fitKey} failed - ${messageOf(err)}`);
      return { ok: false, reason: "MEASURE_THREW" };
    }
    if (!measured || measured.ok !== true) {
      bump("dps.skipped");
      return { ok: false, reason: (measured && measured.reason) || "NO_SNAPSHOT" };
    }
    const dps = withinTolerance(measured.dps, ref.dps.total, s.tolerancePermille);
    const alpha = withinTolerance(measured.alpha, ref.alpha, s.tolerancePermille);
    const ok = dps.ok && alpha.ok;
    bump(ok ? "dps.ok" : "dps.mismatch");
    if (checkLogs < s.maxCheckLogs) {
      checkLogs += 1;
      log(`dps check ${ok ? "ok" : "mismatch"} fitKey=${key.fitKey} ref=${round2(ref.dps.total)} `
        + `measured=${round2(measured.dps)} ratio=${dps.ratioPermille}‰ alphaRef=${round2(ref.alpha)} `
        + `alphaMeasured=${round2(measured.alpha)}`);
    }
    return { ok: true, match: ok, dpsPermille: dps.ratioPermille, alphaPermille: alpha.ratioPermille };
  }

  function startPilots(seamResult) {
    if (!flags.profiles) return { ok: false, reason: "disabled_by_config" };
    const seam = seamResult && seamResult.ok === true ? seamResult.seam : null;
    if (!seam) {
      log(`profiles: post-start checks skipped - ${(seamResult && seamResult.reason) || "SEAM_UNAVAILABLE"}`);
      return { ok: false, reason: "SEAM_UNAVAILABLE" };
    }
    try {
      checkRefs(seam);
    } catch (err) {
      log(`profiles: reference check failed - ${messageOf(err)}`);
    }
    if (!flags.skills) return { ok: true, skills: "disabled" };
    const d = loadData();
    if (!d.ok || !d.reference) return { ok: true, skills: "no_reference" };
    skillMaps = createSkillMaps({ reference: d.reference, buildRecord: (typeId) => seam.skillRecord(typeId) });
    const wrapped = seam.wrapSpawn({
      resolveSkillMap: (spec) => resolveSkillMap(seam, spec),
      onSpawned: (entity, spec) => verify(seam, entity, spec),
    });
    if (!wrapped.ok) {
      log(`skills: spawn not wrapped - ${wrapped.reason}`);
      return { ok: true, skills: "refused", reason: wrapped.reason };
    }
    pilots = wrapped;
    log("skills: all-V pilots on for lne_fit loadouts");
    return { ok: true, skills: "wrapped" };
  }

  function lootSetup() {
    if (!flags.loot) return { ok: false, reason: "disabled_by_config" };
    const l = cfg.loot;
    const metaPermille = parseMetaPermille(l.metaPermille);
    if (metaPermille === null) return { ok: false, reason: "META_PERMILLE_INVALID" };
    const catalogOf = () => {
      const d = loadData();
      return d.ok ? d.catalog : null;
    };
    return {
      ok: true,
      fitOf: (fitKey) => {
        const catalog = catalogOf();
        return catalog ? catalog.get(fitKey) : null;
      },
      metaOf: (typeId) => {
        const catalog = catalogOf();
        return catalog ? catalog.metaOf(typeId) : 0;
      },
      roll: rollFitDrops,
      params: Object.freeze({
        modulePermille: l.modulePermille, cargoPermille: l.cargoPermille, metaPermille: Object.freeze(metaPermille),
        maxItemsPerWreck: l.maxItemsPerWreck, maxUnitsPerStack: l.maxUnitsPerStack,
      }),
    };
  }

  function countLoot(telemetry, outcome) {
    if (!telemetry || typeof telemetry.count !== "function") return;
    try {
      telemetry.count("realFits.loot.wrecks", 1);
      if (outcome.modules > 0) telemetry.count("realFits.loot.modules", outcome.modules);
      if (outcome.cargoUnits > 0) telemetry.count("realFits.loot.cargoUnits", outcome.cargoUnits);
      if (outcome.capped > 0) telemetry.count("realFits.loot.capped", outcome.capped);
    } catch (_err) {
    }
  }

  function noteLoot(outcome) {
    if (!isObj(outcome)) return;
    const n = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);
    const clean = { modules: n(outcome.modules), cargoUnits: n(outcome.cargoUnits), capped: n(outcome.capped),
      missingTypes: n(outcome.missingTypes) };
    lootTotals.wrecks += 1;
    for (const key of Object.keys(clean)) lootTotals[key] += clean[key];
    countLoot(getTelemetry(), clean);
    const every = flags.loot ? cfg.loot.summaryEvery : 0;
    if (Number.isSafeInteger(every) && every > 0 && lootTotals.wrecks % every === 0) {
      log(`loot: ${lootTotals.wrecks} wreck(s), ${lootTotals.modules} module(s), ${lootTotals.cargoUnits} cargo `
        + `unit(s), capped ${lootTotals.capped}, unknown types ${lootTotals.missingTypes}`);
    }
  }

  function selectorOf() {
    if (selector !== null || selectorRefused) return selector;
    const d = loadData();
    if (!d.ok || !lastBuilt) return null;
    const parsed = parseBands(cfg.band);
    if (!parsed.ok) {
      selectorRefused = true;
      log(`live: band settings rejected (${parsed.detail}) - spawns keep the old profiles`);
      return null;
    }
    selector = createFitSelector({ index: lastBuilt.index, catalog: d.catalog, doctrines: doctrinesOf(),
      bands: parsed.bands, reference: d.reference });
    return selector;
  }

  function selectLive(select, worldSeed, q) {
    try {
      const r = select({ ...q, worldSeed });
      bump(r && r.ok === true ? "live.selected" : "live.fallback");
      return r && r.ok === true ? r.profileId : null;
    } catch (_err) {
      bump("live.errors");
      return null;
    }
  }

  function pilotFor(worldSeed, corporationForRole, p, identityOn = flags.identity) {
    if (!isObj(p) || typeof p.profileId !== "string" || !Number.isSafeInteger(p.factionId)) return null;
    const prefix = `${doctrinesOf().PROFILE_PREFIX}${p.factionId}_`;
    if (!p.profileId.startsWith(prefix) || !data || !data.ok) return null;
    const fit = data.catalog.get(p.profileId.slice(prefix.length));
    if (!fit) return null;
    const chaseTier = fit.prop > 0 && Object.prototype.hasOwnProperty.call(CHASE_TIER_BY_SIZE, fit.sizeClass)
      ? CHASE_TIER_BY_SIZE[fit.sizeClass] : null;
    const who = identityOn ? pilotIdentity({ factionId: p.factionId, seedKey: p.seedKey, worldSeed,
      fleetCorporationId: p.fleetCorporationId, corporationForRole }) : { slimName: null, ownerId: null };
    return { pilot: { slimName: who.slimName, chaseTier }, ownerId: who.ownerId };
  }

  /**
   * @param {{worldSeed:number, corporationForRole?:Function}} env
   * @returns {{select(q:object):string|null, pilotFor(p:object):{pilot:object, ownerId:number|null}|null}|null}
   */
  function livePilots(env) {
    if (!flags.live || !isObj(env) || !Number.isInteger(env.worldSeed)) return null;
    const select = selectorOf();
    if (select === null) return null;
    const { worldSeed } = env;
    const corporationForRole = typeof env.corporationForRole === "function" ? env.corporationForRole : null;
    return {
      select: (q) => selectLive(select, worldSeed, q),
      pilotFor: (p) => {
        try {
          return pilotFor(worldSeed, corporationForRole, p);
        } catch (_err) {
          bump("live.errors");
          return null;
        }
      },
    };
  }

  function pickAmbient(select, shares, worldSeed, corporationForRole, q) {
    if (!isObj(q) || typeof q.seedKey !== "string" || q.seedKey === ""
      || !Object.prototype.hasOwnProperty.call(shares, q.band) || shares[q.band] <= 0) return null;
    if (deriveSeed(worldSeed, AMBIENT_SHARE_STREAM, q.seedKey) % PERMILLE >= shares[q.band]) {
      bump("ambient.skipped");
      return null;
    }
    const r = select({ factionId: q.factionId, hullGroup: q.hullGroup, typeId: null, band: q.band,
      seedKey: q.seedKey, worldSeed });
    if (!r || r.ok !== true) {
      bump("ambient.fallback");
      return null;
    }
    const who = pilotFor(worldSeed, corporationForRole, { profileId: r.profileId, factionId: q.factionId,
      seedKey: q.seedKey, fleetCorporationId: null }, flags.ambientIdentity);
    return { profileId: r.profileId, slimName: who ? who.pilot.slimName : null, ownerId: who ? who.ownerId : null,
      note: noteAmbient };
  }

  function noteAmbient(outcome) {
    if (AMBIENT_OUTCOMES.includes(outcome)) bump(`ambient.${outcome}`);
  }

  /**
   * @param {{worldSeed:number, corporationForRole?:Function}} env
   * @returns {{pick(q:{factionId:number, hullGroup:string, band:string, seedKey:string}):
   *   {profileId:string, slimName:string|null, ownerId:number|null,
   *   note(outcome:"selected"|"rejected"):void}|null}|null}
   */
  function ambientPilots(env) {
    if (!flags.ambient || !isObj(env) || !Number.isInteger(env.worldSeed)) return null;
    const select = selectorOf();
    if (select === null) return null;
    const { worldSeed } = env;
    const corporationForRole = typeof env.corporationForRole === "function" ? env.corporationForRole : null;
    const shares = ambientSharesOf(cfg.ambient.sharePermille);
    return {
      pick: (q) => {
        try {
          return pickAmbient(select, shares, worldSeed, corporationForRole, q);
        } catch (_err) {
          bump("ambient.errors");
          return null;
        }
      },
    };
  }

  function pickNative(select, shares, worldSeed, corporationForRole, q) {
    if (!isObj(q) || typeof q.seedKey !== "string" || q.seedKey === ""
      || !Object.prototype.hasOwnProperty.call(shares, q.band) || shares[q.band] <= 0) return null;
    if (deriveSeed(worldSeed, NATIVE_SHARE_STREAM, q.seedKey) % PERMILLE >= shares[q.band]) {
      bump("native.skipped");
      return null;
    }
    const r = typeof q.hullGroup === "string" && Number.isSafeInteger(q.factionId) && q.factionId > 0
      ? select({ factionId: q.factionId, hullGroup: q.hullGroup, typeId: null, band: q.band, seedKey: q.seedKey,
        worldSeed }) : null;
    if (!r || r.ok !== true) {
      bump("native.kept");
      return null;
    }
    const who = pilotFor(worldSeed, corporationForRole, { profileId: r.profileId, factionId: q.factionId,
      seedKey: q.seedKey, fleetCorporationId: null }, flags.nativeIdentity);
    return { profileId: r.profileId, slimName: who ? who.pilot.slimName : null, ownerId: who ? who.ownerId : null };
  }

  /**
   * @param {{worldSeed:number, corporationForRole?:Function}} env
   * @returns {{maxPerGroup:number, sites:boolean, pick(q:{factionId:number|null, hullGroup:string|null, band:string,
   *   seedKey:string}):{profileId:string, slimName:string|null, ownerId:number|null}|null,
   *   note(outcome:"selected"|"kept"):void}|null}
   */
  function nativePilots(env) {
    if (!flags.native || !isObj(env) || !Number.isInteger(env.worldSeed)) return null;
    const select = selectorOf();
    if (select === null) return null;
    const { worldSeed } = env;
    const corporationForRole = typeof env.corporationForRole === "function" ? env.corporationForRole : null;
    const shares = ambientSharesOf(cfg.native.replacePermille, NATIVE_BANDS);
    const max = cfg.native.maxPerGroup;
    return {
      maxPerGroup: Number.isSafeInteger(max) && max > 0 ? max : 0,
      sites: flags.nativeSites,
      pick: (q) => {
        try {
          return pickNative(select, shares, worldSeed, corporationForRole, q);
        } catch (_err) {
          bump("native.kept");
          return null;
        }
      },
      note: (outcome) => {
        if (NATIVE_OUTCOMES.includes(outcome)) bump(`native.${outcome}`);
      },
    };
  }

  function publish() {
    const telemetry = getTelemetry();
    if (!telemetry || typeof telemetry.gauge !== "function") return;
    try {
      for (const name of GAUGES) telemetry.gauge(`realFits.${name}`, counters[name]);
    } catch (_err) {
    }
  }

  function stop() {
    if (pilots) pilots.unwrap();
    pilots = null;
  }

  return {
    flags: Object.freeze({ ...flags }),
    build,
    noteBuild,
    startPilots,
    resolveSkillMap: (seam, spec) => resolveSkillMap(seam, spec),
    verify: (seam, entity, spec) => verify(seam, entity, spec),
    lootSetup,
    noteLoot,
    livePilots,
    ambientPilots,
    nativePilots,
    publish,
    stop,
    stats: () => ({ ...counters, pilots: pilots ? pilots.stats() : null, loot: { ...lootTotals } }),
  };
}

module.exports = { CHANNEL, COUNTERS, GAUGES, createRealFits, parseFactions, refIdsOf };
