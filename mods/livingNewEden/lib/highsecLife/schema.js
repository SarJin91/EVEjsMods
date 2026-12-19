"use strict";

const { followMetersOf } = require("../util/miningBeamPlan");

const CIVILIAN_POOL_ID = 1;

const CIVILIAN_POOL_KEY = "civ";

const CIVILIAN_METRICS = Object.freeze({
  wanted: "highsecLife.civiliansWanted",
  assigned: "highsecLife.civiliansAssigned",
  shortfall: "highsecLife.civiliansShortfall",
});

const CHATTER_METRICS = Object.freeze({
  lines: "highsecLife.chatterLines",
  rumours: "highsecLife.chatterRumours",
  rateLimited: "highsecLife.chatterRateLimited",
  sendFailed: "highsecLife.chatterSendFailed",
  passMs: "highsecLife.chatterPassMs",
  aiLines: "highsecLife.chatterAiLines",
  rumourGankNamed: "highsecLife.rumourGankNamed",
});

const CHATTER_COUNTER_NAMES = Object.freeze(["lines", "rumours", "rateLimited", "deferred", "sendNoSocket",
  "sendNotOccupant", "sendOther", "warRumoursAdded", "battleRumoursAdded", "rumoursRejected", "errors", "aiLines"]);

const RESIDENT_CHATTER_METRICS = Object.freeze({
  lines: "highsecLife.chatterResidentLines",
  hourLimited: "highsecLife.chatterResidentHourLimited",
  fcRumours: "highsecLife.chatterFcRumours",
});

const RESIDENT_CHATTER_COUNTER_NAMES = Object.freeze(["lines", "hourLimited", "rateLimited", "noSpeaker", "noLine",
  "speakersFailed", "sendNoSocket", "sendNotOccupant", "sendOther", "newsReads", "newsFailed", "fcRumoursAdded",
  "aiLines"]);

const TRAFFIC_METRICS = Object.freeze({
  live: "highsecLife.trafficLive",
  spawned: "highsecLife.trafficSpawned",
  despawned: "highsecLife.trafficDespawned",
  passMs: "highsecLife.trafficPassMs",
  pilotShips: "highsecLife.trafficPilotShips",
  pilotDuplicates: "highsecLife.trafficPilotDuplicates",
  maxPerSystem: "highsecLife.trafficMaxPerSystem",
  aggroMs: "highsecLife.trafficAggroMs",
  miningFleets: "highsecLife.trafficMiningFleets",
  fleetLines: "highsecLife.trafficFleetLines",
  cargoFilled: "highsecLife.trafficCargoFilled",
});

const FLEET_COUNTER_NAMES = Object.freeze(["checks", "rolledOut", "systemFull", "globalFull", "noRoute", "noRoom",
  "noHull", "spawned", "ships", "aborted", "rockReads", "rockSwaps", "noRock", "rockMissed", "boostOrbits",
  "boostRefused", "boostReleased", "beamFx", "beamBudgetCut", "ended", "failed", "bandFallback",
  "corpPicked", "corpShort", "corpNoOrg", "corpTrimmed", "corpLegacy", "corpUnknown",
  "corpOriginPopulation", "corpOriginFree", "corpOriginCivilian", "corpOriginOther", "groupAdopted", "groupShort",
  "groupFull", "grudgeChecks", "yieldRecords", "yieldDuplicate", "yieldNoSink", "yieldRefused", "yieldEmpty",
  "yieldUnknownHull", "yieldDropped", "yieldM3", "anomalyRolls", "anomalyFleets", "anomalyNone", "anomalyOwned",
  "anomalyMission", "anomalyBare", "anomalyTaken", "anomalyPlayerNear", "anomalyEmpty", "wreckOreFills",
  "wreckOreM3", "wreckOreBudgetEmpty", "wreckOreBudgetCut", "wreckOreRefused", "wreckOreSkipped", "wreckOreNoBand",
  "wreckOreUnloads", "wreckOreCleared", "wreckOreClearFailed", "rhythmCut", "rhythmFallback"]);

const FLEET_ORG_ORIGINS = Object.freeze(["civilian", "free"]);

const FLEET_OWNER_ORIGINS = Object.freeze(["population", "free", "civilian", "capsuleer", "faction"]);

function parseFleetOwnerOrigins(value) {
  if (typeof value !== "string" || !/^[a-z]+(,[a-z]+)*$/.test(value)) return null;
  const list = value.split(",");
  if (new Set(list).size !== list.length || !list.every((o) => FLEET_OWNER_ORIGINS.includes(o))) return null;
  return Object.freeze(list);
}

const ESCORT_COUNTER_NAMES = Object.freeze(["spawned", "reads", "hits", "locks", "ratsSeen", "concordSkipped",
  "fleeOrders", "ordered", "refusedBusy", "refusedConcord", "refusedGone", "refusedOther", "released",
  "releaseFailed", "holdExpired", "maxEngage", "targetGone", "escortGone", "retarget", "covers", "coverRefused",
  "escortsLeft", "failed", "grudgeSeen"]);

const HOP_COUNTER_NAMES = Object.freeze(["hops", "hopWarps", "hopWarpFailed", "hopLeftBehind", "hopNoBelt",
  "hopDeferred", "hopReadFailed", "retreats", "retreatNoSpot", "regrouped", "regroupTimeout"]);

const HAULER_COUNTER_NAMES = Object.freeze(["planned", "noStation", "undocks", "skippedNoRoom", "skippedBudget",
  "spawnFailed", "docked", "lost", "follows", "late", "released", "noCrew", "crewSwapped"]);

const FLEET_VOICE_COUNTER_NAMES = Object.freeze(["greetSeen", "lines", "aiLines", "greetPlayerCooldown",
  "greetSystemCooldown", "eventCooldown", "rateLimited", "noAudience", "noSpeaker", "noLine", "nameFailed",
  "sendNotOccupant", "sendNoSocket", "sendOther", "failed"]);

const AGGRO_COUNTER_NAMES = Object.freeze(["passes", "systemsRead", "hostileSeen", "friendlySkipped", "armed",
  "attackersOrdered", "disarmed", "noStandings", "failed",
  "liveBattleSkipped", "attackersReleased", "attackersKept", "releaseFailed", "engagedSkipped"]);

const RAT_AGGRO_COUNTER_NAMES = Object.freeze(["orders", "ratsOrdered", "quotaSkipped", "borrowedSkipped",
  "engagedReleased"]);

const TRAFFIC_COUNTER_NAMES = Object.freeze(["passes", "spawned", "arrived", "expired", "stuck", "left", "gone",
  "orphans", "noRoute", "noProfile", "warpFailed", "failed.spawn", "failed.despawn", "failed.read",
  "deferred.GOVERNOR", "deferred.GLOBAL_FULL",
  "undocked", "docked", "gateIdle", "named", "noName",
  "miners", "failed.names",
  "pilotSpawned", "pilotCapRefused", "pilotHullFallback", "pilotNoGate", "pilotBackoff", "pilotKilled",
  "pilotNoLiveProfile", "pilotHullsUnverified", "pilotHullLookRejected",
  "groupMemberSpawned", "groupMembersCapped", "groupMemberNoProfile", "groupMembersReclaimed", "groupMembersDropped",
  "jumpInFx", "jumpOutFx", "jumpFxFailed", "alignWarps", "alignFellBack", "alignTimeouts",
  "visibleWarpFx", "visibleWarpFxCut",
  "miningBeamRefresh", "miningBeamFx", "miningBeamBudgetCut", "miningBeamNoRock", "failed.beams",
  "miningBeamApproachOrders", "miningBeamApproaching", "miningBeamApproachBusy", "miningBeamApproachRefused",
  "miningBeamApproachReleased",
  "fleeTriggered", "fleeWarps", "fleeRetry", "fleeNoTarget", "fleeAlarmed", "fleeAlarmBudgetCut", "fleeAlarmVictims",
  "gateArrivalEvents", "gateDepartureEvents", "gateEventFailed", "gateEventBudgetCut",
  "gateArrivalPoses", "gateArrivalRotations", "gateArrivalPoseFailed", "gateArrivalNoHeading",
  "ratters", "ratterCapped", "ratterBelts", "ratterOrbits", "ratterOrbitRefused", "patrolReleased",
  "explorers", "explorerCapped", "explorerScans", "explorerSites", "explorerNoSite", "explorerSiteGone",
  "explorerNpcBlocked", "explorerReadBudget", "explorerNoSafeSpot", "failed.sites",
  "presentRegistry", "presentLegacy", "presentFailed",
  "crewPopUnavailable", "pilotCrewed", "groupFleets", "groupFleetKind", "groupFleetNoOrg", "groupFleetFallback",
  "groupFleetFull", "groupFleetOtherOrg", "groupFleetNoSlot", "groupFleetDemoted",
  "ownerApplied", "ownerUnbound", "ownerCharacter", "ownerNoCorporation", "ownerUnverified", "ownerSpawnRefused",
  "ownerCacheCleared", "corpApplied",
  "cargoFilled", "cargoUnits", "cargoIsk", "cargoRefused", "cargoNoProfile", "cargoBudgetEmpty", "cargoBudgetCut",
  "cargoZeroUnits", "cargoSeamMissing", "cargoFreighterFilled", "cargoFreighterBudgetEmpty", "gankHolds",
  "routeCargo", "routeCargoSkipped",
  "tradeRunHaulers", "tradeRunHaulerCapped", "tradeRunCargo", "tradeRunHaulerLost", "tradeRunHaulerLostLate",
  "tradeRunHaulerLossFailed"]);

const TRAFFIC_STATE = Object.freeze({ OFF: "off", RUNNING: "running", STOPPED: "stopped" });

const GANK_METRICS = Object.freeze({
  fields: "highsecLife.gankFields",
  passMs: "highsecLife.gankPassMs",
  kills: "highsecLife.gankKills",
});

const GANK_POD_REFUSALS = Object.freeze(["NOT_RUNNING", "NO_PILOT", "NOT_IN_SYSTEM", "POD", "LIVE_OWNED",
  "GROUP_MEMBER", "STALE"]);

const GANK_LIVE_METRICS = Object.freeze({
  passMs: "highsecLife.gankLivePassMs",
  active: "highsecLife.gankLiveActive",
});
const GANK_LIVE_SPAWN_REFUSALS = Object.freeze(["HOLD", "SPAWN_FAILED", "SCENE_NOT_LOADED", "SCENE_NPC_BUDGET",
  "GANKER_IDENTITY", "PUBLISH_PARTIAL", "SEAM_UNAVAILABLE", "ARM", "OTHER"]);
const GANK_LIVE_CLAIM_REFUSALS = Object.freeze(["PLAYER_COOLDOWN", "GANG_CHANGED", "BUCKET_TAKEN", "OTHER"]);
const GANK_LIVE_ABORTS = Object.freeze(["SCENE_UNLOADED", "VICTIM_LEFT", "OTHER"]);
const GANK_LIVE_OUTCOMES = Object.freeze(["VICTIM_KILLED", "VICTIM_SURVIVED", "VICTIM_ESCAPED"]);
const GANK_LIVE_COUNTER_NAMES = Object.freeze(["livePasses", "livePending", "liveCapVirtual", "liveFallbackVirtual",
  ...GANK_LIVE_SPAWN_REFUSALS.map((r) => `liveSpawnRefused.${r}`), "liveDuplicate",
  ...GANK_LIVE_CLAIM_REFUSALS.map((r) => `liveClaimRefused.${r}`), "liveClaimRetry", "liveOpened",
  "liveConcordSpawned", "liveConcordRefused", ...GANK_LIVE_OUTCOMES.map((o) => `liveSettled.${o}`), "liveSettleRetry",
  ...GANK_LIVE_ABORTS.map((r) => `liveAborted.${r}`), "liveRecovered", "livePlayerTargets", "liveNewGangVirtual",
  "liveNoGangCorp", "liveGangSlotAssigned", "liveGangSlotFull", "liveGangCorpEnsured", "liveGangCorpRefused",
  "liveFailed", "liveRecoverSkipped", "liveEnsureSkipped"]);

const GANK_COUNTER_NAMES = Object.freeze(["passes", "created", "duplicate", "quiet", "tooLate", "notHighsec",
  "noFaction", "failed", "refused.WRECKS", "deferred.GOVERNOR", "rumoursAdded", "noPopulation", "noVictim", "noGang",
  "observedVirtual", "valueFallback", "concordFallback", "gangCreated", "gangRetired", "victimKilled",
  "victimSurvived", "bucketTaken", "podApplied", "routeBonusApplied",
  ...GANK_POD_REFUSALS.map((r) => `podRefused.${r}`),
  ...GANK_LIVE_COUNTER_NAMES]);

const GANK_STATE = Object.freeze({ OFF: "off", RUNNING: "running", STOPPED: "stopped" });

const CONCORD_METRICS = Object.freeze({
  triggered: "highsecLife.concordTriggered",
});

const CONCORD_COUNTER_NAMES = Object.freeze(["evaluated", "escalated", "safetyBlocked", "triggered",
  "triggerFailed", "notPlayerAttacker", "penaltyApplied", "penaltyFailed", "penaltyKeysEvicted", "errors"]);

const CONCORD_STATE = Object.freeze({ OFF: "off", RUNNING: "running", STOPPED: "stopped" });

const CIVILIAN_OWNER_KIND = "civilian";

const TARGET_REASON = Object.freeze({
  HUB: "HUB",
  NEAR_HUB: "NEAR_HUB",
  STATIONS: "STATIONS",
  BASE: "BASE",
  BAND_OFF: "BAND_OFF",
  NOT_NORMAL_LOCAL: "NOT_NORMAL_LOCAL",
});

const STATE = Object.freeze({ STARTING: "starting", RUNNING: "running", STOPPED: "stopped" });

const COUNTER_NAMES = Object.freeze(["identitiesEnsured", "identitiesLinked", "identitiesRefused",
  "identitiesFailed", "bootFailed",
  "membersRefused", "stationsReadFailed"]);

const BANDS = Object.freeze(["highsec", "lowsec", "nullsec"]);
const HOURS_PER_DAY = 24;
const MAX_NEAR_HUB_STEPS = 8;
const MAX_HUB_IDS = 16;
const MAX_PERMILLE = 1000;
const MAX_CURVE_PERMILLE = 2000;

const EMPIRE_RACE_FACTION_IDS = Object.freeze([500001, 500002, 500003, 500004]);
const SECURITY_RATING_MIN = 0;
const SECURITY_RATING_MAX = 2;

function splitList(value) {
  if (typeof value !== "string") return null;
  const parts = value.split(",").map((p) => p.trim());
  return parts.length > 0 && parts.every((p) => p !== "") ? parts : null;
}

function intList(value, minLength, maxLength, min, max) {
  const parts = splitList(value);
  if (!parts || parts.length < minLength || parts.length > maxLength) return null;
  const out = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (!Number.isSafeInteger(n) || n < min || n > max) return null;
    out.push(n);
  }
  return Object.freeze(out);
}

function parseBands(value) {
  const parts = splitList(value);
  if (!parts || parts.some((p) => !BANDS.includes(p)) || new Set(parts).size !== parts.length) return null;
  return Object.freeze(parts);
}

function parseNearHubPilots(value) {
  return intList(value, 1, MAX_NEAR_HUB_STEPS, 0, MAX_PERMILLE);
}

function parseHourCurve(value) {
  return intList(value, HOURS_PER_DAY, HOURS_PER_DAY, 0, MAX_CURVE_PERMILLE);
}

function parseHubSystemIds(value) {
  const ids = intList(value, 1, MAX_HUB_IDS, 1, Number.MAX_SAFE_INTEGER);
  return ids && new Set(ids).size === ids.length ? ids : null;
}

const CHATTER_INTS = Object.freeze(["tickMs", "minIntervalMs", "minIntervalFloorMs", "intervalRefCivilians",
  "jitterPermille", "maxLinesPerMinute", "minCivilians", "rumourPermille", "rumourMaxJumps", "rumourMaxAgeMs",
  "rumourRingSize", "rumourMinBattleLosses", "recentLinesPerSystem", "maxLineChars"]);
const CHATTER_POSITIVE = Object.freeze(["tickMs", "minIntervalMs", "minIntervalFloorMs", "intervalRefCivilians",
  "minCivilians", "rumourMaxAgeMs", "rumourRingSize", "maxLineChars"]);

function chatterSettingsOf(config) {
  const C = config && config.highsecLife && config.highsecLife.chatter;
  if (!C || typeof C !== "object") return { ok: false, reason: "INVALID_SETTINGS", detail: "chatter" };
  for (const k of CHATTER_INTS) {
    if (!Number.isSafeInteger(C[k]) || C[k] < 0) return { ok: false, reason: "INVALID_SETTINGS", detail: `chatter.${k}` };
  }
  for (const k of CHATTER_POSITIVE) {
    if (C[k] <= 0) return { ok: false, reason: "INVALID_SETTINGS", detail: `chatter.${k}` };
  }
  for (const k of ["enabled", "hubRumoursAnyDistance"]) {
    if (typeof C[k] !== "boolean") return { ok: false, reason: "INVALID_SETTINGS", detail: `chatter.${k}` };
  }
  const settings = { enabled: C.enabled, hubRumoursAnyDistance: C.hubRumoursAnyDistance };
  for (const k of CHATTER_INTS) settings[k] = C[k];
  settings.jitterPermille = Math.min(C.jitterPermille, MAX_PERMILLE);
  settings.rumourPermille = Math.min(C.rumourPermille, MAX_PERMILLE);
  return { ok: true, settings: Object.freeze(settings) };
}

const FREE_CHATTER_INTS = Object.freeze(["maxLinesPerSystemPerHour", "minResidents", "newsPollMs", "newsReadLimit",
  "rumourMinYieldIsk", "rumourMinCrewLost"]);
const FREE_CHATTER_POSITIVE = Object.freeze(["minResidents", "newsPollMs", "newsReadLimit", "rumourMinCrewLost"]);

function freeChatterSettingsOf(config) {
  const F = config && config.freeCorps && config.freeCorps.chatter;
  if (!F || typeof F !== "object") return { ok: false, reason: "INVALID_SETTINGS", detail: "freeCorps.chatter" };
  if (F.enabled !== true) return { ok: false, reason: "INVALID_SETTINGS", detail: "freeCorps.chatter.enabled" };
  for (const k of FREE_CHATTER_INTS) {
    if (!Number.isSafeInteger(F[k]) || F[k] < 0) {
      return { ok: false, reason: "INVALID_SETTINGS", detail: `freeCorps.chatter.${k}` };
    }
  }
  for (const k of FREE_CHATTER_POSITIVE) {
    if (F[k] <= 0) return { ok: false, reason: "INVALID_SETTINGS", detail: `freeCorps.chatter.${k}` };
  }
  const settings = { enabled: true };
  for (const k of FREE_CHATTER_INTS) settings[k] = F[k];
  return { ok: true, settings: Object.freeze(settings) };
}

const TRAFFIC_INTS = Object.freeze(["pollMs", "spawnIntervalMs", "maxLifetimeMs", "maxShipsPerSystem", "maxShipsGlobal",
  "civiliansPerShip", "pairCivilians", "minCivilians", "maxSystemsPerPass", "departDelayMs", "spawnOffsetMeters",
  "landingOffsetMeters", "arrivalMeters", "dockDelayMs", "exitGraceMs", "stationTargetPermille", "maxWarpAttempts",
  "undockPermille", "undockRunMeters", "gateIdlePermille", "gateIdleMinMs", "gateIdleMaxMs",
  "minerPermille", "minerStayMinMs", "minerStayMaxMs", "minerAsteroidMeters", "gateJumpInDurationMs",
  "gateJumpOutDespawnMs", "alignTimeoutMs", "miningBeamViewMeters", "miningBeamRockMeters", "miningBeamRefreshMs",
  "miningBeamMaxFxPerPass", "fleeWindowMs", "fleeRetryMs", "fleeMinMeters", "gateControllerEventMaxPerPass",
  "miningBeamStartMeters", "miningBeamApproachMeters", "miningBeamRetryMs",
  "ratterPermille", "ratterMaxPerSystem", "ratterBeltsMin", "ratterBeltsMax", "ratterDwellMinMs", "ratterDwellMaxMs",
  "ratterLandingMeters", "ratterOrbitMeters", "ratterOrbitSpeedPermille", "ratterLegMs",
  "explorerPermille", "explorerMaxPerSystem", "explorerMaxSites", "explorerScanMs", "explorerSiteDwellMs",
  "explorerSiteOffsetMeters", "explorerNpcClearMeters", "explorerSafeSpotOffsetMeters", "explorerSafeSpotMinMeters",
  "explorerSafeSpotTries", "explorerSiteReadsPerPass", "explorerLegMs", "fleeAlarmMeters", "fleeAlarmMaxPerPass",
  "visibleWarpMaxFxPerPass", "gateArrivalTurnMinDeg", "gateArrivalTurnMaxDeg", "registryMaxCandidates",
  "ownerCacheMax", "cargoMaxM3PerShip", "cargoMaxIskPerShip", "cargoMaxIskPerSystemWindow", "cargoMaxIskPerWindow",
  "cargoWindowMs"]);
const TRAFFIC_POSITIVE = Object.freeze(["pollMs", "spawnIntervalMs", "maxLifetimeMs", "civiliansPerShip",
  "maxSystemsPerPass", "arrivalMeters", "maxWarpAttempts", "gateJumpInDurationMs", "gateJumpOutDespawnMs",
  "alignTimeoutMs", "miningBeamViewMeters", "miningBeamRockMeters", "miningBeamRefreshMs", "fleeWindowMs",
  "fleeRetryMs", "miningBeamStartMeters", "miningBeamApproachMeters", "miningBeamRetryMs",
  "ratterBeltsMin", "ratterBeltsMax", "ratterDwellMinMs", "ratterOrbitMeters", "ratterOrbitSpeedPermille",
  "ratterLegMs", "explorerMaxSites", "explorerScanMs", "explorerSiteDwellMs", "explorerNpcClearMeters",
  "explorerSafeSpotTries", "explorerLegMs", "fleeAlarmMeters", "registryMaxCandidates", "ownerCacheMax",
  "cargoWindowMs"]);
const TRAFFIC_BOOLEANS = Object.freeze(["undockEnabled", "dockToPointEnabled", "gateIdleEnabled", "namesEnabled",
  "minerEnabled", "gateJumpFxEnabled", "alignBeforeWarpEnabled", "miningBeamsEnabled", "fleeEnabled",
  "gateControllerEventsEnabled", "miningBeamApproachEnabled", "ratterEnabled", "explorerEnabled", "fleeAlarmEnabled",
  "visibleWarpEnabled", "gateArrivalPoseEnabled", "registryFleetCorp", "registryPresent", "ownerFromRegistry",
  "corpFromRegistry", "cargoEnabled"]);

const NO_ACTIVITY_INTENTS = Object.freeze([]);
const EXPLORER_FAMILIES = Object.freeze(["data", "relic"]);

function parseExplorerFamilies(value) {
  const parts = splitList(value);
  if (!parts || parts.some((p) => !EXPLORER_FAMILIES.includes(p)) || new Set(parts).size !== parts.length) return null;
  return Object.freeze(parts);
}

function trafficActivityIntentsOf(config) {
  const H = config && typeof config === "object" ? config.highsecLife : null;
  const T = H && typeof H === "object" ? H.traffic : null;
  if (!T || typeof T !== "object" || H.enabled !== true || T.enabled !== true || H.civilianHullsEnabled !== true) {
    return NO_ACTIVITY_INTENTS;
  }
  const out = [];
  if (T.ratterEnabled === true) out.push("RAT");
  if (T.explorerEnabled === true) out.push("EXPLORE");
  return out.length > 0 ? Object.freeze(out) : NO_ACTIVITY_INTENTS;
}

const FREIGHTER_CARGO_KEYS = Object.freeze({
  cargoMaxM3PerFreighter: [60000, 1, 440000],
  cargoMaxIskPerFreighter: [300000000, 1, 5000000000],
  cargoMaxIskFreightersPerWindow: [1000000000, 1, 50000000000],
});

const ROUTE_FLOW_REF_ISK = Object.freeze([2000000000, 1, 1000000000000]);
const TRAFFIC_ROUTE_KEYS = Object.freeze({
  routeCargoPermille: [600, 0, 1000],
  routeFillBonusPermille: [200, 0, 1000],
});
const GANK_ROUTE_KEYS = Object.freeze({
  routeGankBonusPermille: [500, 0, 5000],
  routeValueBonusPermille: [300, 0, 5000],
  routeSystemsMax: [0, 0, MAX_HUB_IDS],
});

function routeSettingsOf(H, X, section, flag, keys) {
  const on = X[flag];
  if (on !== undefined && typeof on !== "boolean") {
    return { ok: false, reason: "INVALID_SETTINGS", detail: `${section}.${flag}` };
  }
  const settings = { [flag]: on === true };
  if (on !== true) return { ok: true, settings };
  const rows = Object.entries(keys).map(([k, range]) => [k, X[k], range, `${section}.${k}`]);
  rows.push(["routeFlowRefIsk", H.routeFlowRefIsk, ROUTE_FLOW_REF_ISK, "highsecLife.routeFlowRefIsk"]);
  for (const [k, raw, [def, min, max], detail] of rows) {
    const v = raw === undefined ? def : raw;
    if (!Number.isSafeInteger(v) || v < min || v > max) return { ok: false, reason: "INVALID_SETTINGS", detail };
    settings[k] = v;
  }
  return { ok: true, settings };
}

function trafficSettingsOf(config) {
  const T = config && config.highsecLife && config.highsecLife.traffic;
  if (!T || typeof T !== "object") return { ok: false, reason: "INVALID_SETTINGS", detail: "traffic" };
  if (typeof T.enabled !== "boolean") return { ok: false, reason: "INVALID_SETTINGS", detail: "traffic.enabled" };
  for (const k of TRAFFIC_INTS) {
    if (!Number.isSafeInteger(T[k]) || T[k] < 0) return { ok: false, reason: "INVALID_SETTINGS", detail: `traffic.${k}` };
  }
  for (const k of TRAFFIC_POSITIVE) {
    if (T[k] <= 0) return { ok: false, reason: "INVALID_SETTINGS", detail: `traffic.${k}` };
  }
  const bands = parseBands(T.bands);
  if (!bands) return { ok: false, reason: "INVALID_SETTINGS", detail: "traffic.bands" };
  const explorerFamilies = parseExplorerFamilies(T.explorerFamilies);
  if (!explorerFamilies) return { ok: false, reason: "INVALID_SETTINGS", detail: "traffic.explorerFamilies" };
  for (const k of TRAFFIC_BOOLEANS) {
    if (typeof T[k] !== "boolean") return { ok: false, reason: "INVALID_SETTINGS", detail: `traffic.${k}` };
  }
  if (T.gateIdleMinMs > T.gateIdleMaxMs) {
    return { ok: false, reason: "INVALID_SETTINGS", detail: "traffic.gateIdleMinMs>gateIdleMaxMs" };
  }
  if (T.minerStayMinMs > T.minerStayMaxMs) {
    return { ok: false, reason: "INVALID_SETTINGS", detail: "traffic.minerStayMinMs>minerStayMaxMs" };
  }
  if (T.ratterBeltsMin > T.ratterBeltsMax) {
    return { ok: false, reason: "INVALID_SETTINGS", detail: "traffic.ratterBeltsMin>ratterBeltsMax" };
  }
  if (T.ratterDwellMinMs > T.ratterDwellMaxMs) {
    return { ok: false, reason: "INVALID_SETTINGS", detail: "traffic.ratterDwellMinMs>ratterDwellMaxMs" };
  }
  if (T.gateArrivalTurnMinDeg > T.gateArrivalTurnMaxDeg) {
    return { ok: false, reason: "INVALID_SETTINGS", detail: "traffic.gateArrivalTurnMinDeg>gateArrivalTurnMaxDeg" };
  }
  const hulls = config.highsecLife.civilianHullsEnabled;
  if (hulls !== undefined && typeof hulls !== "boolean") {
    return { ok: false, reason: "INVALID_SETTINGS", detail: "highsecLife.civilianHullsEnabled" };
  }
  const settings = { enabled: T.enabled, bands, explorerFamilies };
  for (const k of TRAFFIC_INTS) settings[k] = T[k];
  for (const k of TRAFFIC_BOOLEANS) settings[k] = T[k];
  settings.civilianHullsEnabled = hulls === true;
  settings.stationTargetPermille = Math.min(T.stationTargetPermille, MAX_PERMILLE);
  settings.undockPermille = Math.min(T.undockPermille, MAX_PERMILLE);
  settings.gateIdlePermille = Math.min(T.gateIdlePermille, MAX_PERMILLE);
  settings.minerPermille = Math.min(T.minerPermille, MAX_PERMILLE);
  settings.ratterPermille = Math.min(T.ratterPermille, MAX_PERMILLE);
  settings.ratterOrbitSpeedPermille = Math.min(T.ratterOrbitSpeedPermille, MAX_PERMILLE);
  settings.explorerPermille = Math.min(T.explorerPermille, MAX_PERMILLE);
  settings.miningBeamApproachMeters = followMetersOf(T.miningBeamApproachMeters, T.miningBeamStartMeters);
  if (T.cargoFreightersEnabled !== undefined) {
    if (typeof T.cargoFreightersEnabled !== "boolean") {
      return { ok: false, reason: "INVALID_SETTINGS", detail: "traffic.cargoFreightersEnabled" };
    }
    settings.cargoFreightersEnabled = T.cargoFreightersEnabled;
    for (const [k, [def, min, max]] of Object.entries(FREIGHTER_CARGO_KEYS)) {
      const v = T[k] === undefined ? def : T[k];
      if (!Number.isSafeInteger(v) || v < min || v > max) {
        return { ok: false, reason: "INVALID_SETTINGS", detail: `traffic.${k}` };
      }
      settings[k] = v;
    }
  }
  const route = routeSettingsOf(config.highsecLife, T, "traffic", "routeCargoEnabled", TRAFFIC_ROUTE_KEYS);
  if (!route.ok) return route;
  Object.assign(settings, route.settings);
  return { ok: true, settings: Object.freeze(settings) };
}

const GRUDGE_TIERS = Object.freeze(["WARY", "HOSTILE", "VENDETTA"]);
const FLEET_HULL_KEYS_RE = /^[a-z0-9_]+(,[a-z0-9_]+)*$/;
const NO_BOOST_HULL = "none";
const FLEET_BOOST_ROLES = Object.freeze(["FLEET_BOOST", "MINER"]);
const FLEET_BARGE_ROLE = "MINER";
const FLEET_INTS = Object.freeze(["checkIntervalMs", "spawnPermille", "maxPerSystem", "maxGlobal", "maxSpawnsPerPass",
  "bargesMin", "bargesMax", "stayMinMs", "stayMaxMs", "rockRangeMeters", "rockSwapMinMs", "rockSwapMaxMs",
  "rockPickNearest", "maxRocksRead", "landingSpreadMeters", "spawnSpacingMeters", "boostOrbitMeters",
  "boostOrbitSpeedPermille", "boostRepositionMs"]);
const FLEET_POSITIVE = Object.freeze(["checkIntervalMs", "bargesMin", "bargesMax", "stayMinMs", "stayMaxMs",
  "rockRangeMeters", "rockSwapMinMs", "rockSwapMaxMs", "rockPickNearest", "maxRocksRead", "boostOrbitMeters",
  "boostOrbitSpeedPermille", "boostRepositionMs"]);
const FLEET_RANGES = Object.freeze([["bargesMin", "bargesMax"], ["stayMinMs", "stayMaxMs"],
  ["rockSwapMinMs", "rockSwapMaxMs"]]);

function parseFleetHullKeys(value) {
  if (typeof value !== "string" || !FLEET_HULL_KEYS_RE.test(value)) return null;
  const keys = value.split(",");
  return new Set(keys).size === keys.length ? Object.freeze(keys) : null;
}

const MAX_ANOMALY_FAMILIES = 16;

function parseFleetAnomalyFamilies(value) {
  const keys = parseFleetHullKeys(value);
  return keys && keys.length <= MAX_ANOMALY_FAMILIES ? keys : null;
}

function anomalySettingsOf(F) {
  const families = parseFleetAnomalyFamilies(F.anomalyFamilies);
  if (!families) return { ok: false, detail: "anomalyFamilies" };
  for (const k of ["anomalyMinRocks", "anomalyMaxSites"]) {
    if (!Number.isSafeInteger(F[k]) || F[k] <= 0) return { ok: false, detail: k };
  }
  if (!Number.isSafeInteger(F.anomalyPlayerClearMeters) || F.anomalyPlayerClearMeters < 0) {
    return { ok: false, detail: "anomalyPlayerClearMeters" };
  }
  return { ok: true, settings: Object.freeze({ permille: Math.min(F.anomalyPermille, MAX_PERMILLE), families,
    minRocks: F.anomalyMinRocks, maxSites: F.anomalyMaxSites, playerClearMeters: F.anomalyPlayerClearMeters }) };
}

function fleetHullOk(hulls, key, roles) {
  if (!Array.isArray(hulls)) return true;
  const h = hulls.find((x) => x && x.key === key);
  return Boolean(h) && Array.isArray(h.roles) && h.roles.some((r) => roles.includes(r));
}

function miningFleetSettingsOf(config, hulls) {
  const T = config && config.highsecLife && config.highsecLife.traffic;
  const F = T && typeof T === "object" ? T.miningFleet : null;
  const bad = (detail) => ({ ok: false, reason: "INVALID_SETTINGS", detail: `traffic.miningFleet.${detail}` });
  if (!F || typeof F !== "object") return { ok: false, reason: "INVALID_SETTINGS", detail: "traffic.miningFleet" };
  if (typeof F.enabled !== "boolean") return bad("enabled");
  for (const k of FLEET_INTS) if (!Number.isSafeInteger(F[k]) || F[k] < 0) return bad(k);
  for (const k of FLEET_POSITIVE) if (F[k] <= 0) return bad(k);
  for (const [lo, hi] of FLEET_RANGES) if (F[lo] > F[hi]) return bad(`${lo}>${hi}`);
  const bargeHulls = parseFleetHullKeys(F.bargeHulls);
  if (!bargeHulls) return bad("bargeHulls");
  for (const key of bargeHulls) if (!fleetHullOk(hulls, key, [FLEET_BARGE_ROLE])) return bad(`bargeHulls:${key}`);
  const boostRaw = F.boostHull === undefined || F.boostHull === "" ? NO_BOOST_HULL : F.boostHull;
  if (typeof boostRaw !== "string" || !/^[a-z0-9_]+$/.test(boostRaw)) return bad("boostHull");
  const boostHull = boostRaw === NO_BOOST_HULL ? null : boostRaw;
  if (boostHull !== null && !fleetHullOk(hulls, boostHull, FLEET_BOOST_ROLES)) return bad(`boostHull:${boostHull}`);
  const settings = { enabled: F.enabled, bargeHulls, boostHull };
  for (const k of FLEET_INTS) settings[k] = F[k];
  settings.spawnPermille = Math.min(F.spawnPermille, MAX_PERMILLE);
  settings.rhythm = F.rhythmEnabled === true;
  settings.boostOrbitSpeedPermille = Math.min(F.boostOrbitSpeedPermille, MAX_PERMILLE);
  settings.escort = null;
  if (F.escortEnabled === true) {
    const e = escortSettingsOf(F, hulls);
    if (e.ok) settings.escort = e.settings;
    else settings.escortInvalid = e.detail;
  }
  settings.hop = null;
  if (F.beltHopEnabled === true) {
    const h = hopSettingsOf(F);
    if (h.ok) settings.hop = h.settings;
    else settings.hopInvalid = h.detail;
  }
  settings.hauler = null;
  if (F.haulerEnabled === true) {
    const h = haulerSettingsOf(F, hulls);
    if (h.ok) settings.hauler = h.settings;
    else settings.haulerInvalid = h.detail;
  }
  settings.bandHulls = null;
  if (F.bandHullsEnabled === true) {
    const b = bandHullsOf(F, hulls);
    if (b.ok) settings.bandHulls = b.table;
    else settings.bandHullsInvalid = b.detail;
  }
  settings.owners = null;
  if (F.ownersEnabled === true) {
    const origins = parseFleetOwnerOrigins(F.ownerOrigins);
    if (origins) settings.owners = Object.freeze({ origins });
    else settings.ownersInvalid = "ownerOrigins";
  }
  settings.grudge = null;
  if (F.grudgeEnabled === true && settings.escort) {
    if (!GRUDGE_TIERS.includes(F.grudgeMinTier)) settings.grudgeInvalid = "grudgeMinTier";
    else if (!Number.isSafeInteger(F.grudgeMeters) || F.grudgeMeters <= 0) settings.grudgeInvalid = "grudgeMeters";
    else settings.grudge = Object.freeze({ minTier: F.grudgeMinTier, meters: F.grudgeMeters });
  }
  settings.yield = null;
  if (F.yieldEnabled === true) {
    if (Number.isSafeInteger(F.yieldMaxStepMs) && F.yieldMaxStepMs > 0) {
      settings.yield = Object.freeze({ maxStepMs: F.yieldMaxStepMs });
    } else {
      settings.yieldInvalid = "yieldMaxStepMs";
    }
  }
  settings.wreckOre = null;
  if (F.wreckOreEnabled === true) {
    const w = wreckOreSettingsOf(F);
    if (w.ok) settings.wreckOre = w.settings;
    else settings.wreckOreInvalid = w.detail;
  }
  settings.anomaly = null;
  if (Number.isSafeInteger(F.anomalyPermille) && F.anomalyPermille > 0) {
    const a = anomalySettingsOf(F);
    if (a.ok) settings.anomaly = a.settings;
    else settings.anomalyInvalid = a.detail;
  }
  return { ok: true, settings: Object.freeze(settings) };
}

const WRECK_ORE_MINS = Object.freeze([["wreckOreMaxM3", 1], ["wreckOrePermille", 0],
  ["wreckOreMaxM3PerSystemHour", 0], ["wreckOreMaxM3PerHour", 0], ["wreckOreSyncStepM3", 1], ["yieldMaxStepMs", 1]]);

function wreckOreSettingsOf(F) {
  for (const [k, min] of WRECK_ORE_MINS) {
    if (!Number.isSafeInteger(F[k]) || F[k] < min) return { ok: false, detail: k };
  }
  return { ok: true, settings: Object.freeze({ maxM3: F.wreckOreMaxM3,
    permille: Math.min(F.wreckOrePermille, MAX_PERMILLE), maxM3PerSystemHour: F.wreckOreMaxM3PerSystemHour,
    maxM3PerHour: F.wreckOreMaxM3PerHour, syncStepM3: F.wreckOreSyncStepM3, maxStepMs: F.yieldMaxStepMs }) };
}

const FLEET_BAND_SUFFIX = Object.freeze({ highsec: "Highsec", lowsec: "Lowsec", nullsec: "Nullsec" });

function bandHullsOf(F, hulls) {
  const bad = (detail) => ({ ok: false, reason: "INVALID_SETTINGS", detail });
  if (!F || typeof F !== "object") return bad("miningFleet");
  const table = {};
  for (const band of BANDS) {
    const bargeKey = `bargeHulls${FLEET_BAND_SUFFIX[band]}`;
    const boostKey = `boostHulls${FLEET_BAND_SUFFIX[band]}`;
    const bargeHulls = parseFleetHullKeys(F[bargeKey]);
    if (!bargeHulls) return bad(bargeKey);
    for (const key of bargeHulls) if (!fleetHullOk(hulls, key, [FLEET_BARGE_ROLE])) return bad(`${bargeKey}:${key}`);
    const boostHulls = F[boostKey] === NO_BOOST_HULL ? Object.freeze([]) : parseFleetHullKeys(F[boostKey]);
    if (!boostHulls) return bad(boostKey);
    for (const key of boostHulls) if (!fleetHullOk(hulls, key, FLEET_BOOST_ROLES)) return bad(`${boostKey}:${key}`);
    table[band] = Object.freeze({ bargeHulls, boostHulls });
  }
  return { ok: true, table: Object.freeze(table) };
}

const HOP_INTS = Object.freeze(["beltStayMinMs", "beltStayMaxMs", "maxBeltsPerSortie", "hopGraceMs", "regroupQuietMs",
  "regroupMaxMs"]);
const MIN_BELTS_PER_SORTIE = 2;
const FLEET_HAULER_ROLE = "HAULER";
const HAULER_INTS = Object.freeze(["haulerCycleMs", "haulerDockMs"]);

function hopSettingsOf(F) {
  const bad = (detail) => ({ ok: false, reason: "INVALID_SETTINGS", detail });
  if (!F || typeof F !== "object") return bad("miningFleet");
  for (const k of HOP_INTS) if (!Number.isSafeInteger(F[k]) || F[k] <= 0) return bad(k);
  if (F.beltStayMinMs > F.beltStayMaxMs) return bad("beltStayMinMs>beltStayMaxMs");
  if (F.maxBeltsPerSortie < MIN_BELTS_PER_SORTIE) return bad("maxBeltsPerSortie");
  if (typeof F.regroupEnabled !== "boolean") return bad("regroupEnabled");
  const settings = { regroupEnabled: F.regroupEnabled };
  for (const k of HOP_INTS) settings[k] = F[k];
  return { ok: true, settings: Object.freeze(settings) };
}

function haulerSettingsOf(F, hulls) {
  const bad = (detail) => ({ ok: false, reason: "INVALID_SETTINGS", detail });
  if (!F || typeof F !== "object") return bad("miningFleet");
  for (const k of HAULER_INTS) if (!Number.isSafeInteger(F[k]) || F[k] <= 0) return bad(k);
  const keys = parseFleetHullKeys(F.haulerHulls);
  if (!keys) return bad("haulerHulls");
  for (const key of keys) if (!fleetHullOk(hulls, key, [FLEET_HAULER_ROLE])) return bad(`haulerHulls:${key}`);
  const settings = { hulls: keys };
  for (const k of HAULER_INTS) settings[k] = F[k];
  return { ok: true, settings: Object.freeze(settings) };
}

const FLEET_RAT_KINDS = Object.freeze(["asteroidBeltRat", "gateRats", "lneMiningWave"]);
const FLEET_ESCORT_ROLE = "FLEET_ESCORT";
const ESCORT_INTS = Object.freeze(["escortMin", "escortMax", "escortOrbitMeters", "escortOrbitSpeedPermille",
  "escortAttackOrbitMeters", "escortCoverTargets", "escortHoldMs", "escortMaxEngageMs", "escortRatMeters",
  "escortMaxThreatsRead"]);
const ESCORT_POSITIVE = Object.freeze(["escortMin", "escortMax", "escortOrbitMeters", "escortOrbitSpeedPermille",
  "escortAttackOrbitMeters", "escortCoverTargets", "escortHoldMs", "escortMaxEngageMs", "escortMaxThreatsRead"]);
const MAX_ESCORT_THREATS = 64;

function parseFleetRatKinds(value) {
  if (typeof value !== "string" || value === "") return null;
  const kinds = value.split(",");
  if (!kinds.every((k) => FLEET_RAT_KINDS.includes(k)) || new Set(kinds).size !== kinds.length) return null;
  return Object.freeze(kinds);
}

function escortSettingsOf(F, hulls) {
  const bad = (detail) => ({ ok: false, reason: "INVALID_SETTINGS", detail });
  if (!F || typeof F !== "object") return bad("miningFleet");
  for (const k of ESCORT_INTS) if (!Number.isSafeInteger(F[k]) || F[k] < 0) return bad(k);
  for (const k of ESCORT_POSITIVE) if (F[k] <= 0) return bad(k);
  if (F.escortMin > F.escortMax) return bad("escortMin>escortMax");
  if (F.escortMaxThreatsRead > MAX_ESCORT_THREATS) return bad("escortMaxThreatsRead");
  if (typeof F.escortLockCounts !== "boolean") return bad("escortLockCounts");
  if (F.escortNpcDefense !== undefined && typeof F.escortNpcDefense !== "boolean") return bad("escortNpcDefense");
  const escortHulls = parseFleetHullKeys(F.escortHulls);
  if (!escortHulls) return bad("escortHulls");
  for (const key of escortHulls) {
    if (!fleetHullOk(hulls, key, [FLEET_ESCORT_ROLE])) return bad(`escortHulls:${key}`);
  }
  const escortRatKinds = parseFleetRatKinds(F.escortRatKinds);
  if (!escortRatKinds) return bad("escortRatKinds");
  const settings = { escortHulls, escortRatKinds, escortLockCounts: F.escortLockCounts,
    escortNpcDefense: F.escortNpcDefense === true };
  for (const k of ESCORT_INTS) settings[k] = F[k];
  settings.escortOrbitSpeedPermille = Math.min(F.escortOrbitSpeedPermille, MAX_PERMILLE);
  return { ok: true, settings: Object.freeze(settings) };
}

const FLEET_VOICE_INTS = Object.freeze(["greetMeters", "greetCooldownPerPlayerMs", "greetCooldownPerSystemMs",
  "eventCooldownMs", "maxLinesPerMinute", "maxLineChars"]);
const FLEET_VOICE_POSITIVE = Object.freeze(["greetMeters", "maxLineChars"]);

function miningFleetVoiceSettingsOf(config) {
  const T = config && config.highsecLife && config.highsecLife.traffic;
  const F = T && typeof T === "object" ? T.miningFleet : null;
  const bad = (detail) => ({ ok: false, reason: "INVALID_SETTINGS", detail: `traffic.miningFleet.${detail}` });
  if (!F || typeof F !== "object") return { ok: false, reason: "INVALID_SETTINGS", detail: "traffic.miningFleet" };
  if (typeof F.localGreetEnabled !== "boolean") return bad("localGreetEnabled");
  for (const k of FLEET_VOICE_INTS) if (!Number.isSafeInteger(F[k]) || F[k] < 0) return bad(k);
  for (const k of FLEET_VOICE_POSITIVE) if (F[k] <= 0) return bad(k);
  const settings = { localGreetEnabled: F.localGreetEnabled };
  for (const k of FLEET_VOICE_INTS) settings[k] = F[k];
  return { ok: true, settings: Object.freeze(settings) };
}

function parseGankSystemIds(value) {
  const ids = intList(value, 1, MAX_HUB_IDS, 1, Number.MAX_SAFE_INTEGER);
  return ids && new Set(ids).size === ids.length ? Object.freeze([...ids].sort((a, b) => a - b)) : null;
}

const GANK_INTS = Object.freeze(["pollMs", "bucketMs", "chancePermille", "freighterPermille", "gankersFreighterMin",
  "gankersFreighterMax", "gankersHaulerMin", "gankersHaulerMax", "fieldTtlMs", "maxPerPass"]);
const GANK_POSITIVE = Object.freeze(["pollMs", "bucketMs", "fieldTtlMs", "maxPerPass"]);
const GANK_RANGES = Object.freeze([["gankersFreighterMin", "gankersFreighterMax"],
  ["gankersHaulerMin", "gankersHaulerMax"]]);

function gankSettingsOf(config) {
  const G = config && config.highsecLife && config.highsecLife.gank;
  if (!G || typeof G !== "object") return { ok: false, reason: "INVALID_SETTINGS", detail: "gank" };
  if (typeof G.enabled !== "boolean") return { ok: false, reason: "INVALID_SETTINGS", detail: "gank.enabled" };
  const systemIds = parseGankSystemIds(G.systemIds);
  if (!systemIds) return { ok: false, reason: "INVALID_SETTINGS", detail: "gank.systemIds" };
  for (const k of GANK_INTS) {
    if (!Number.isSafeInteger(G[k]) || G[k] < 0) return { ok: false, reason: "INVALID_SETTINGS", detail: `gank.${k}` };
  }
  for (const k of GANK_POSITIVE) {
    if (G[k] <= 0) return { ok: false, reason: "INVALID_SETTINGS", detail: `gank.${k}` };
  }
  for (const [lo, hi] of GANK_RANGES) {
    if (G[lo] > G[hi]) return { ok: false, reason: "INVALID_SETTINGS", detail: `gank.${lo}>${hi}` };
  }
  if (G.v2Enabled !== undefined && typeof G.v2Enabled !== "boolean") {
    return { ok: false, reason: "INVALID_SETTINGS", detail: "gank.v2Enabled" };
  }
  const settings = { enabled: G.enabled, systemIds };
  for (const k of GANK_INTS) settings[k] = G[k];
  settings.chancePermille = Math.min(G.chancePermille, MAX_PERMILLE);
  settings.freighterPermille = Math.min(G.freighterPermille, MAX_PERMILLE);
  settings.v2Enabled = G.v2Enabled === true;
  if (settings.v2Enabled) {
    const v2 = gankV2SettingsOf(G);
    if (!v2.ok) return v2;
    Object.assign(settings, v2.settings);
  }
  if (G.liveEnabled !== undefined) {
    if (typeof G.liveEnabled !== "boolean") {
      return { ok: false, reason: "INVALID_SETTINGS", detail: "gank.liveEnabled" };
    }
    settings.liveEnabled = G.liveEnabled;
    if (settings.liveEnabled) {
      const live = gankLiveSettingsOf(G);
      if (!live.ok) return live;
      Object.assign(settings, live.settings);
    }
  }
  const route = routeSettingsOf(config.highsecLife, G, "gank", "routeBonusEnabled", GANK_ROUTE_KEYS);
  if (!route.ok) return route;
  Object.assign(settings, route.settings);
  return { ok: true, settings: Object.freeze(settings) };
}

const GANK_LIVE_KEYS = Object.freeze({
  livePollMs: [2000, 500, 10000],
  liveWaitMs: [60000, 0, 600000],
  liveMaxMs: [180000, 30000, 900000],
  maxLiveGanksPerSystem: [1, 1, 4],
  maxLiveGanksGlobal: [4, 1, 32],
  maxLiveGankers: [8, 1, 20],
  liveCandidates: [16, 1, 64],
  gankerSpawnDistanceMeters: [15000, 2000, 100000],
  concordExtraMs: [0, 0, 60000],
  concordKillMs: [60000, 10000, 300000],
  leaveMs: [30000, 5000, 120000],
  recoverMaxRows: [32, 1, 256],
  livePlayerPermille: [250, 0, 1000],
  livePlayerCooldownMs: [3600000, 600000, 86400000],
  gankerCorpSlots: [16, 1, 64],
  gankerCorpEnsurePerPass: [1, 1, 4],
  gankerCorpEnsureStaleMs: [600000, 60000, 86400000],
  liveRecoverIntervalMs: [60000, 0, 3600000],
  gankerCorpEnsureIntervalMs: [60000, 0, 3600000],
});
const GANK_LIVE_DEFAULT_GROUP_IDS = "28,380,513,902";
const GANKER_OWNER_MODES = Object.freeze(["npcOwner", "corp"]);
const GANK_LIVE_DEFAULT_OWNER_MODE = "npcOwner";

function parseGroupIds(value) {
  const parts = splitList(value);
  if (!parts || parts.length === 0) return null;
  const ids = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : NaN));
  if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) return null;
  return Object.freeze([...new Set(ids)].sort((a, b) => a - b));
}

function gankLiveSettingsOf(G) {
  const out = {};
  for (const [k, [def, min, max]] of Object.entries(GANK_LIVE_KEYS)) {
    const v = G[k] === undefined ? def : G[k];
    if (!Number.isSafeInteger(v) || v < min || v > max) {
      return { ok: false, reason: "INVALID_SETTINGS", detail: `gank.${k}` };
    }
    out[k] = v;
  }
  const targets = G.liveTargetPlayers === undefined ? false : G.liveTargetPlayers;
  if (typeof targets !== "boolean") return { ok: false, reason: "INVALID_SETTINGS", detail: "gank.liveTargetPlayers" };
  out.liveTargetPlayers = targets;
  const groups = parseGroupIds(G.livePlayerGroupIds === undefined ? GANK_LIVE_DEFAULT_GROUP_IDS
    : G.livePlayerGroupIds);
  if (!groups) return { ok: false, reason: "INVALID_SETTINGS", detail: "gank.livePlayerGroupIds" };
  out.livePlayerGroupIds = groups;
  const mode = G.gankerOwnerMode === undefined ? GANK_LIVE_DEFAULT_OWNER_MODE : G.gankerOwnerMode;
  if (!GANKER_OWNER_MODES.includes(mode)) {
    return { ok: false, reason: "INVALID_SETTINGS", detail: "gank.gankerOwnerMode" };
  }
  out.gankerOwnerMode = mode;
  return { ok: true, settings: out };
}

const GANK_V2_KEYS = Object.freeze({
  maxCandidates: [64, 1, 512],
  maxGangs: [8, 1, 64],
  maxGangsPerSystem: [2, 1, 16],
  startSecMilli: [0, -10000, 5000],
  secLossMilliPerGank: [1500, 0, 10000],
  secRegenMilliPerDay: [300, 0, 10000],
  secRegenCapMilli: [0, -10000, 5000],
  outlawSecMilli: [-5000, -10000, 5000],
  minSecMilliForOutlaws: [600, 100, 1000],
  retireSecMilli: [-9500, -10000, 5000],
  standingLossMilliPerGank: [200, 0, 10000],
  valueUnitIsk: [1000000, 1, 1000000000],
  escortFactorPermille: [300, 0, 1000],
  standingFactorPermille: [500, 0, 1000],
  goodStandingMin: [30, -100, 100],
  gankerDps: [450, 1, 10000],
  victimEhpIndustrial: [12000, 1, 10000000],
  victimEhpDst: [45000, 1, 10000000],
  victimEhpFreighter: [90000, 1, 10000000],
  escortEhpPermille: [250, 0, 5000],
  maxEscortsCounted: [4, 0, 16],
  damageVarMinPermille: [850, 1, 1000],
  damageVarMaxPermille: [1150, 1000, 3000],
  concordDelayFallbackMs: [19000, 1000, 120000],
  eventRetentionMs: [604800000, 86400000, 7776000000],
  pruneMaxRows: [16, 1, 256],
});

const GANK_V2_DEFAULTS = Object.freeze(Object.fromEntries(Object.entries(GANK_V2_KEYS).map(([k, [d]]) => [k, d])));

function gankV2SettingsOf(G) {
  const out = {};
  for (const [k, [def, min, max]] of Object.entries(GANK_V2_KEYS)) {
    const v = G[k] === undefined ? def : G[k];
    if (!Number.isSafeInteger(v) || v < min || v > max) {
      return { ok: false, reason: "INVALID_SETTINGS", detail: `gank.${k}` };
    }
    out[k] = v;
  }
  if (out.damageVarMinPermille > out.damageVarMaxPermille) {
    return { ok: false, reason: "INVALID_SETTINGS", detail: "gank.damageVarMinPermille>damageVarMaxPermille" };
  }
  if (out.retireSecMilli >= out.outlawSecMilli) {
    return { ok: false, reason: "INVALID_SETTINGS", detail: "gank.retireSecMilli>=outlawSecMilli" };
  }
  return { ok: true, settings: out };
}

function settingsOf(config) {
  const H = config && config.highsecLife;
  if (!H || typeof H !== "object") return { ok: false, reason: "INVALID_SETTINGS", detail: "highsecLife" };
  const bands = parseBands(H.bands);
  if (!bands) return { ok: false, reason: "INVALID_SETTINGS", detail: "bands" };
  const nearHubPilots = parseNearHubPilots(H.nearHubPilots);
  if (!nearHubPilots) return { ok: false, reason: "INVALID_SETTINGS", detail: "nearHubPilots" };
  const hourCurvePermille = parseHourCurve(H.hourCurvePermille);
  if (!hourCurvePermille) return { ok: false, reason: "INVALID_SETTINGS", detail: "hourCurvePermille" };
  const hubSystemIds = parseHubSystemIds(H.hubSystemIds);
  if (!hubSystemIds) return { ok: false, reason: "INVALID_SETTINGS", detail: "hubSystemIds" };
  const ints = ["basePilots", "perStationPilots", "maxStationBonus", "hubPilots", "primeHubPilots", "maxHubJumps",
    "jitterPermille", "maxCiviliansPerSystem", "bucketMs", "churnPermille", "civilianCorps",
    "civilianMembersPerCorp"];
  for (const k of ints) {
    if (!Number.isSafeInteger(H[k]) || H[k] < 0) return { ok: false, reason: "INVALID_SETTINGS", detail: k };
  }
  if (H.bucketMs <= 0) return { ok: false, reason: "INVALID_SETTINGS", detail: "bucketMs" };
  const lp = config.localPilots;
  const localCap = lp && Number.isSafeInteger(lp.maxPilotsPerSystem) && lp.maxPilotsPerSystem >= 0
    ? lp.maxPilotsPerSystem : H.maxCiviliansPerSystem;
  const chatter = chatterSettingsOf(config);
  return { ok: true, settings: Object.freeze({
    chatter: chatter.ok ? chatter.settings : null,
    basePilots: H.basePilots,
    perStationPilots: H.perStationPilots,
    maxStationBonus: H.maxStationBonus,
    hubPilots: H.hubPilots,
    primeHubPilots: H.primeHubPilots,
    nearHubPilots,
    maxHubJumps: H.maxHubJumps,
    jitterPermille: Math.min(H.jitterPermille, MAX_PERMILLE),
    hourCurvePermille,
    maxCiviliansPerSystem: Math.min(H.maxCiviliansPerSystem, localCap),
    hubSystemIds,
    bucketMs: H.bucketMs,
    churnPermille: Math.min(H.churnPermille, MAX_PERMILLE),
    bands,
    civilianCorps: H.civilianCorps,
    civilianMembersPerCorp: H.civilianMembersPerCorp,
  }) };
}

module.exports = {
  CIVILIAN_POOL_ID,
  CIVILIAN_POOL_KEY,
  CIVILIAN_METRICS,
  CHATTER_METRICS,
  CHATTER_COUNTER_NAMES,
  RESIDENT_CHATTER_METRICS,
  RESIDENT_CHATTER_COUNTER_NAMES,
  TRAFFIC_METRICS,
  TRAFFIC_COUNTER_NAMES,
  FLEET_COUNTER_NAMES,
  FLEET_ORG_ORIGINS,
  FLEET_OWNER_ORIGINS,
  ESCORT_COUNTER_NAMES,
  FLEET_RAT_KINDS,
  FLEET_VOICE_COUNTER_NAMES,
  HOP_COUNTER_NAMES,
  HAULER_COUNTER_NAMES,
  AGGRO_COUNTER_NAMES,
  RAT_AGGRO_COUNTER_NAMES,
  TRAFFIC_STATE,
  GANK_METRICS,
  GANK_COUNTER_NAMES,
  GANK_POD_REFUSALS,
  GANK_V2_KEYS,
  GANK_V2_DEFAULTS,
  GANK_LIVE_KEYS,
  GANK_LIVE_METRICS,
  GANK_LIVE_SPAWN_REFUSALS,
  GANK_LIVE_CLAIM_REFUSALS,
  GANK_LIVE_ABORTS,
  GANK_LIVE_OUTCOMES,
  GANK_LIVE_COUNTER_NAMES,
  GANKER_OWNER_MODES,
  FREIGHTER_CARGO_KEYS,
  GANK_STATE,
  CONCORD_METRICS,
  CONCORD_COUNTER_NAMES,
  CONCORD_STATE,
  CIVILIAN_OWNER_KIND,
  TARGET_REASON,
  STATE,
  COUNTER_NAMES,
  BANDS,
  HOURS_PER_DAY,
  EMPIRE_RACE_FACTION_IDS,
  SECURITY_RATING_MIN,
  SECURITY_RATING_MAX,
  parseBands,
  parseNearHubPilots,
  parseHourCurve,
  parseHubSystemIds,
  parseGankSystemIds,
  parseGankPlayerGroupIds: parseGroupIds,
  parseExplorerFamilies,
  parseFleetHullKeys,
  parseFleetAnomalyFamilies,
  parseFleetOwnerOrigins,
  parseFleetRatKinds,
  escortSettingsOf,
  miningFleetSettingsOf,
  miningFleetVoiceSettingsOf,
  settingsOf,
  chatterSettingsOf,
  freeChatterSettingsOf,
  trafficSettingsOf,
  trafficActivityIntentsOf,
  gankSettingsOf,
};
