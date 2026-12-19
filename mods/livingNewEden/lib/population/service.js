"use strict";

const { performance } = require("node:perf_hooks");
const { DeadlineQueue } = require("../scheduler/deadlineQueue");
const { createRng, deriveSeed } = require("../util/rng");
const { createSlowOpLog } = require("../telemetry/slowOps");
const S_ = require("./schema");
const repo = require("./repository");
const rules = require("./rules");
const { buildSystemTable } = require("./context");
const { createHubSource } = require("./hubSource");
const { createPilotStore } = require("./store");
const { createNearLayer, displayNameOf, pilotNameOf } = require("./near");
const { createLiveOwnership, activityIntentCodes } = require("./live");
const { createWorldContext } = require("./worldContext");
const { buildStandingTables, createStandings } = require("./standings");
const { createCorpsService } = require("./corps/service");
const corpsRepo = require("./corps/repository");
const { OPS_STATE } = require("./corps/schema");
const { createAlliancesService } = require("./alliances/service");
const alliancesRepo = require("./alliances/repository");
const { FACTION_ITEM_ROWS, ESCROW_HULL_CLASSES, ALLIANCE_STATE, escrowHullsText, parseEscrowHulls } =
  require("./alliances/schema");
const { createAbortSentinel } = require("../persistence/store");
const { createGroupsService } = require("./groups/service");
const { HULL_CLASS_NAMES, HULL_CLASS, ROUTE_RESTRICTED_CLASSES, hullClassOf, isLiveHull, isRouteRestricted,
  isRookieHull } = require("./data/hullPools");
const poolRepository = require("../lossReplacement/poolRepository");
const { POOL_NAME } = require("./corps/lossCover");
const walletRules = require("./wallet");
const { EARN, earningOf } = require("./earnings");
const { CAREER, CAREER_NAMES, identityKey } = require("./lifecycle/schema");
const lifeRules = require("./lifecycle/rules");
const { createLifecycle } = require("./lifecycle/service");
const { createNewsFeed } = require("./newsFeed");
const { createPopulationIdentities } = require("./identities/service");
const { identitySettingsOf } = require("./identities/schema");
const { classToHullGroup } = require("../economy/prices/catalog");
const { MAX_ROWS_PER_BUY } = require("../economy/market/mineralBuys");

const { STATE, INTENT, ARCHETYPE, BANDS, PREWARM_MASK, TIER } = S_;
const UINT32_RANGE = 4294967296;
const LIST_DEFAULT_LIMIT = 200;
const COUNTER_NAMES = S_.COUNTER_NAMES;
const EMPTY_LIST = Object.freeze([]);
const REGISTRY_PILOT_MAX_ROWS = 3;
const ESCROW_RETURNED = "RETURNED";
const FACTION_ABORT = createAbortSentinel("population.flush.factionWriter");
const POOL_ABORT = createAbortSentinel("population.flush.pool");
const MARKET_ABORT = createAbortSentinel("population.flush.marketWriter");
const MARKET_MIN_ROWS = 8;
const MARKET_PAYERS = Object.freeze(["corp", "pilot"]);
const FLUSH_STAGES = Object.freeze([["population.flush.stageMs.pool", "pool"],
  ["population.flush.stageMs.market", "market"], ["population.flush.stageMs.corps", "corps"],
  ["population.flush.stageMs.alliances", "alliances"], ["population.flush.stageMs.pilots", "pilots"],
  ["population.flush.stageMs.meta", "meta"], ["population.flush.stageMs.registry", "registry"]]);
const ROW_COST_WEIGHT = 0.5;

const LOCAL_STATES_ALL = "all";

const messageOf = (err) => String((err && err.message) || err);

function localFilterOf(localStates, isOwned) {
  if (localStates === LOCAL_STATES_ALL) return null;
  return (id, state) => state === STATE.DOCKED || isOwned(id) === true;
}

function dockedGuestsOf(spec) {
  const { pilots, systemId, localIds, stations, stationId, limit } = spec;
  const isOwned = typeof spec.isOwned === "function" ? spec.isOwned : () => false;
  if (!Array.isArray(localIds) || !Array.isArray(stations) || stations.length === 0
    || !Number.isSafeInteger(limit) || limit <= 0) return EMPTY_LIST;
  const out = [];
  for (const id of localIds) {
    if (out.length >= limit) break;
    if (stations[id % stations.length] !== stationId) continue;
    if (pilots.stateOf(id) !== STATE.DOCKED || pilots.systemOf(id) !== systemId || isOwned(id) === true) continue;
    out.push(id);
  }
  return out;
}

const keyOf = (id) => `p:${id}`;
const roundMs = (ms) => Math.round(ms * 100) / 100;

function safeCall(fn, fallback = null) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

const defaultYield = () => new Promise((resolve) => setImmediate(resolve));

const HELD = Object.freeze({ mode: "HELD", budgetMs: 0 });

function passBudgetOf(a) {
  if (a.admitted) return { mode: "FULL", budgetMs: a.maxPassMs };
  if (a.trickleMsPerSec > 0) {
    const budgetMs = Math.min(a.trickleMaxPassMs, (a.trickleMsPerSec * Math.max(0, a.sinceLastPassMs)) / 1000);
    if (budgetMs > 0) return { mode: "TRICKLE", budgetMs };
  }
  return HELD;
}

function createNearScan({ pilots, near, size, skip }) {
  const buf = new Int32Array(size);
  let scanned = 0;
  let due = 0;
  let at = 0;
  let skipFirst = 0;
  let seen = 0;
  let liveCursor = 0;
  let nearCursor = 0;

  function collect(systemId) {
    if (scanned >= size) return;
    for (const id of pilots.idsIn(systemId)) {
      if (scanned >= size) return;
      seen += 1;
      if (seen <= skipFirst) continue;
      scanned += 1;
      if (skip(id) || pilots.dueOf(id) > at) continue;
      buf[due] = id;
      due += 1;
    }
  }

  function scanTier(tier, cursor) {
    skipFirst = cursor;
    seen = 0;
    const before = scanned;
    near.forEachNearSystem(collect, tier);
    return scanned >= size ? cursor + (scanned - before) : 0;
  }

  function collectDue(now) {
    scanned = 0;
    due = 0;
    at = now;
    liveCursor = scanTier(TIER.LIVE, liveCursor);
    nearCursor = scanTier(TIER.NEAR, nearCursor);
    return due;
  }

  return Object.freeze({ collectDue, idAt: (i) => buf[i] });
}

function createPopulationService(deps) {
  const store = deps.store;
  const worldSeed = deps.worldSeed;
  const S = deps.settings;
  const clock = deps.clock;
  const telemetry = deps.telemetry || null;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => performance.now();
  const yieldTurn = typeof deps.yieldTurn === "function" ? deps.yieldTurn : defaultYield;
  const maxRows = store.limits && Number.isSafeInteger(store.limits.maxRowsPerTransaction)
    ? store.limits.maxRowsPerTransaction : S.flushRowsPerSlice + 1;
  const corpsWanted = S.corps && S.corps.enabled === true;
  const corpsOn = corpsWanted && S.standings && S.standings.enabled === true && typeof deps.generateName === "function";
  const alliancesWanted = S.alliances && S.alliances.enabled === true;
  const alliancesOn = corpsOn && alliancesWanted;
  const AF = alliancesOn && deps.allianceFactions && deps.allianceFactions.enabled === true
    ? deps.allianceFactions : null;
  const factionItems = AF !== null ? Math.max(1, Number.isSafeInteger(AF.sweepsPerFlush) ? AF.sweepsPerFlush : 0) : 0;
  const factionReserve = factionItems * FACTION_ITEM_ROWS;
  const factionFlow = AF !== null && AF.sweepsPerFlush > 0 ? Object.freeze({ sweepPermille: AF.sweepPermille,
    hullLevyPermille: AF.hullLevyPermille, levyKeepPerClass: AF.levyKeepPerClass,
    mineralLevyPermille: Number.isSafeInteger(AF.mineralLevyPermille) ? AF.mineralLevyPermille : 0 }) : null;
  const econOn = corpsOn && S.corps.economy && S.corps.economy.enabled === true;
  const factionOn = econOn && S.corps.smallFaction && S.corps.smallFaction.enabled === true;
  const lossCover = factionOn && deps.lossCover && typeof deps.lossCover === "object" ? deps.lossCover : null;
  const coverInsOn = lossCover !== null && lossCover.insuranceEnabled === true;
  const rookieOn = lossCover !== null && lossCover.noFreeHulls === true;
  const walletCfg = rookieOn && lossCover.wallet && typeof lossCover.wallet === "object" ? lossCover.wallet : null;
  const walletOn = walletCfg !== null;
  const walletStats = walletOn ? { sum: 0, broke: 0, income: 0 } : null;
  const brokeFloor = walletOn ? walletRules.brokeFloorOf(S.corps.economy.hullIskCost) : 0;
  const MK = econOn && deps.market && deps.market.populationSales && deps.market.populationSales.enabled === true
    ? deps.market : null;
  const MB = factionOn && MK !== null && MK.mineralBuys && MK.mineralBuys.enabled === true ? MK.mineralBuys : null;
  const marketReserve = MK !== null ? Math.max(MARKET_MIN_ROWS, Math.min(Math.floor(maxRows / 4),
    MK.maxSellersPerFlush * 3 + MK.maxSalesPerFlush + (MB !== null ? MB.maxBuysPerFlush * MAX_ROWS_PER_BUY : 0)))
    : 0;
  const txReserve = factionReserve + (coverInsOn ? 1 : 0) + marketReserve;
  const allianceCap = alliancesOn
    ? Math.max(1, Math.min(S.alliances.flushRowsPerSlice, Math.floor((maxRows - 2 - factionReserve) / 5))) : 0;
  const corpsCap = corpsOn ? Math.max(1, Math.min(S.corps.flushRowsPerSlice,
    Math.floor((maxRows - 2 - 3 * allianceCap - txReserve) / 2))) : 0;
  const flushCap = Math.max(1, Math.min(S.flushRowsPerSlice,
    maxRows - 1 - 2 * corpsCap - 3 * allianceCap - txReserve));
  const txBudgetMs = Number.isFinite(S.flushTxBudgetMs) && S.flushTxBudgetMs > 0 ? S.flushTxBudgetMs : 0;
  const flushRowsMin = Math.max(1, Math.min(flushCap, Number.isSafeInteger(S.flushRowsMin) ? S.flushRowsMin : 1));
  const seedCap = Math.max(1, Math.min(S.seedRowsPerSlice, maxRows - 1));
  const slowLog = createSlowOpLog({ slowOpMs: deps.slowOpMs, perMin: deps.slowOpLogPerMin, nowMs, logger });

  const pilots = createPilotStore(S.size);
  const queue = new DeadlineQueue();
  const counters = Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]));
  let state = "starting";
  let lastError = null;
  let stopped = false;
  let graph = null;
  let table = null;
  let loaded = 0;
  let metaSeededAt = 0;
  let retirePending = false;
  let lastFlushAt = 0;
  let flushCycle = false;
  let failLogAt = -Infinity;
  let routesLeft = 0;
  let routeMsLeft = 0;
  let routeStarved = false;
  let routeSearched = false;
  let routeExempt = false;
  let headLagMs = 0;
  let lastPass =Object.freeze({ events: 0, ms: 0, lagMs: 0, mode: null });
  let lastPassAt = null;
  let lagWarned = false;
  let lastFlush = Object.freeze({ rows: 0, ms: 0, at: 0 });
  let rowCostMs = null;
  let eventsTotal = 0;
  let runningAt = null;
  let memoryProbe = null;
  const registryOn = S.registryWrite === true;
  const allianceProjection = registryOn && alliancesOn;
  let writer = null;
  let writerDetail = "NOT_ATTACHED";
  let writerRefused = 0;
  const sales = [];
  let marketWriter = null;
  let walletBuy = null;
  let resolveReady;
  const ready = new Promise((resolve) => {
    resolveReady = resolve;
  });

  function metric(kind, name, value) {
    if (!telemetry || typeof telemetry[kind] !== "function") return;
    safeCall(() => telemetry[kind](name, value));
  }

  function bump(name, n = 1) {
    if (!(n > 0) || !Object.prototype.hasOwnProperty.call(counters, name)) return;
    counters[name] += n;
    metric("count", `population.${name}`, n);
  }

  function admits(workClass) {
    const governor = typeof deps.getGovernor === "function" ? safeCall(deps.getGovernor) : null;
    if (!governor || typeof governor.admits !== "function") return true;
    return safeCall(() => governor.admits(workClass) !== false, true);
  }

  const identityOf = (id) => identityKey(id, pilots.genOf(id));
  const activityIntents = S.near.enabled === true && S.live.trafficEnabled === true
    ? activityIntentCodes(deps.activityIntents) : EMPTY_LIST;
  const near = S.near.enabled === true ? createNearLayer({ S, worldSeed, pilots, bump, identityOf,
    ...(typeof deps.presentationOf === "function" ? { presentationOf: deps.presentationOf } : {}),
    getPresence: typeof deps.getPresence === "function" ? deps.getPresence : () => null,
    getGraph: () => graph, getTable: () => table, departures: S.live.trafficEnabled === true,
    ...(activityIntents.length > 0 ? { activityIntents } : {}),
    ...(registryOn ? { registryNameOf: (key) => (writer !== null ? writer.pilotName(key) : null) } : {}) }) : null;
  const activeLife = S.activeLife && S.activeLife.enabled === true;
  const standingsOn = S.standings && S.standings.enabled === true;
  let standingTables = null;
  let standings = null;
  let standingsReason = null;
  let censusCache = null;
  const worldCtx = S.context.enabled === true && deps.contextSources && typeof deps.contextSources === "object"
    ? createWorldContext({ S, getTable: () => table, sources: deps.contextSources, bump, nowMs,
      metric: (kind, name, value) => metric(kind, name, value),
      ...(standingsOn ? { standing: { getTables: () => standingTables } } : {}) }) : null;
  const ctxView = worldCtx ? worldCtx.view() : null;
  const standingOpts = standingsOn && ctxView ? Object.freeze({
    profileOf: (pilotId) => (standings ? standings.profileOf(pilotId) : -1),
    dangerForProfile: ctxView.dangerForProfile, weightForProfile: ctxView.weightForProfile,
    hostileOnRoute: ctxView.hostileOnRoute }) : null;
  const opsHooks = corpsOn && S.corps.ops && S.corps.ops.enabled === true && standingOpts !== null;
  const warOn = alliancesOn && standingOpts !== null;
  const hubSource = S.hubs && S.hubs.fromRegistry === true && typeof deps.getHubs === "function"
    ? createHubSource({ settings: S.hubs, getHubs: deps.getHubs, clock, setTimer: deps.setTimer, logger,
      metric: (kind, name, value) => metric(kind, name, value) }) : null;
  const rollOpts = near || worldCtx || activeLife || hubSource ? Object.freeze({
    ...(near ? { attract: near.attract } : {}), ...(hubSource ? { hubWeights: hubSource.weights } : {}),
    ...(worldCtx ? { context: ctxView } : {}),
    ...(worldCtx || activeLife ? { note: (name) => bump(name) } : {}),
    ...(standingOpts ? { standing: standingOpts } : {}),
    ...(opsHooks ? { opsDestOf: (p, rng) => (corpsActive ? corps.opsDestOf(p, rng) : 0),
      opsTargetOf: (id) => (corpsActive ? corps.opsTargetOf(id) : 0) } : {}),
    ...(warOn ? { warOf: (id) => (alliancesActive ? alliances.warSystemsOf(corps.allianceOf(pilots.corpOf(id)))
      : null) } : {}) }) : undefined;
  const hullsOn = S.hulls && S.hulls.enabled === true;
  const ROUTE_OPTS = Object.freeze({ maxJumps: S.maxTripJumps });
  const ROUTE_OPTS_RESTRICTED = hullsOn && S.hulls.avoidSecClasses.length > 0
    ? Object.freeze({ maxJumps: S.maxTripJumps, avoidSecClasses: S.hulls.avoidSecClasses }) : null;
  const restricted = (id) => {
    const p = pilots.get(id);
    return p !== null && isRouteRestricted(p.shipTypeId);
  };
  const hullCounts = hullsOn ? new Int32Array(HULL_CLASS_NAMES.length + 1) : null;
  const groups = S.groups && S.groups.enabled === true ? createGroupsService({ S, worldSeed, pilots, queue, keyOf, bump,
    profileOf: (id) => (standings ? standings.profileOf(id) : -1),
    isOwned: (id) => live !== null && live.isOwned(id),
    ...(ROUTE_OPTS_RESTRICTED ? { isRestricted: restricted } : {}) }) : null;
  const groupLive = groups !== null && S.groups.liveSpawnEnabled === true;
  const live = near && S.live.trafficEnabled === true ? createLiveOwnership({ S, pilots, queue, near, step, commit, bump,
    keyOf, maxOwned: Number.isSafeInteger(deps.liveMaxOwned) && deps.liveMaxOwned > 0 ? deps.liveMaxOwned : S.size,
    ...(activityIntents.length > 0 ? { activityIntents: new Set(activityIntents) } : {}),
    ...(groups ? { isGroupMember: (id) => groups.isMember(id) } : {}),
    ...(hullsOn ? { isLiveHull } : rookieOn ? { isLiveHull: (typeId) => !isRookieHull(typeId) } : {}),
    ...(groupLive ? { membersOf: (id) => groups.membersOf(id), kindOf: (id) => groups.kindOf(id),
      detachMember: (id, leaderId, now) => groups.detach(id, leaderId, now) } : {}) })
    : null;
  const isLiveOwned = (id) => live !== null && live.isOwned(id);
  const localFilter = localFilterOf(S.live.localStates, isLiveOwned);
  const localFilterIn = (systemId) => {
    if (localFilter === null || live === null) return localFilter;
    const waiting = safeCall(() => live.awaitingIn(systemId, clock.now() - S.live.maxEventAgeMs), null);
    if (waiting === null || waiting.size === 0) return localFilter;
    return (id, st) => localFilter(id, st) || waiting.has(id);
  };
  let corpsActive = false;
  let corpRows = null;
  let poolBalance = 0;
  let reequipLeft = 0;
  const lifecycle = S.lifecycle && S.lifecycle.enabled === true ? createLifecycle({ S, worldSeed, pilots, bump,
    isLeader: (id) => groups !== null && groups.isLeader(id),
    removeFromCorp: (id) => {
      if (corpsActive) corps.removeMember(id);
    } }) : null;
  const careerOn = lifecycle !== null && lifecycle.careerOn === true;
  const corpsActivityOn = corpsOn && lifecycle !== null && S.lifecycle.corpsActivityEnabled === true;
  const activity = corpsActivityOn ? Object.freeze({
    isActive: (id) => pilots.stateOf(id) !== STATE.AWAY,
    isEligible: (id) => pilots.stateOf(id) !== STATE.AWAY && !(careerOn && pilots.careerOf(id) === CAREER.ROOKIE),
    compactAt: S.lifecycle.corpsRegionCompactAt }) : null;
  const fightOn = opsHooks && S.corps.ops.fight && S.corps.ops.fight.enabled === true;
  const podMember = (id, now) => {
    if (pilots.stateOf(id) !== STATE.ACTIVE) return false;
    const p = pilots.get(id);
    return p !== null && killVirtual(id, p.systemId, p.seq, now).ok === true;
  };
  const reportKill = (kill) => {
    const lib = typeof deps.getLiberation === "function" ? safeCall(deps.getLiberation) : null;
    if (!lib || typeof lib.onNpcKill !== "function") return { ok: false, reason: "LIBERATION_UNAVAILABLE" };
    return safeCall(() => lib.onNpcKill(kill), { ok: false, reason: "LIBERATION_THREW" });
  };
  const newsFeed = corpsOn && deps.newsFeed === true ? createNewsFeed({ max: S.corps.newsFeedMax,
    onDrop: () => bump("corps.newsDropped") }) : null;
  const onNewsEvent = newsFeed !== null ? (e) => newsFeed.push(e) : null;
  const orgNameTaken = corpsOn && typeof deps.orgNameTaken === "function" ? (spec) => {
    const r = safeCall(() => deps.orgNameTaken(spec), { ok: false, reason: "INDEX_FAILED", detail: "threw" });
    if (r && r.ok === true && Number.isFinite(r.indexMs)) metric("observe", "population.orgNameIndexMs", r.indexMs);
    if (r && r.ok === true && r.charactersUnchecked === true) bump("corps.nameCharactersUnchecked");
    return r;
  } : null;
  const noteLedger = (row) => {
    if (typeof deps.getLossReplacement !== "function") return;
    const lr = safeCall(deps.getLossReplacement);
    const r = lr && typeof lr.noteLedger === "function" ? safeCall(() => lr.noteLedger(row)) : null;
    if (!r || r.ok !== true) bump("corps.econ.ledgerDropped");
  };
  const identitySettings = corpsOn ? identitySettingsOf(S.corps) : null;
  const identityOn = identitySettings !== null && identitySettings.enabled === true;
  const allianceIdentityOn = identityOn && alliancesOn && Boolean(S.alliances.identity)
    && S.alliances.identity.enabled === true;
  let identities = null;
  const corps = corpsOn ? createCorpsService({ S, worldSeed, pilots, getTable: () => table, getGraph: () => graph,
    standings: { profileOfPilot: (id) => (standings ? standings.profileOfPilot(id) : 0),
      distance: (a, b) => (standings ? standings.distance(a, b) : Infinity) },
    generateName: deps.generateName, bump, metric: (kind, name, value) => metric(kind, name, value), nowMs,
    getContext: () => ctxView,
    ...(fightOn ? { podMember, reportKill } : {}),
    ...(activity ? { activity } : {}),
    ...(alliancesOn ? { alliance: () => (alliancesActive ? allianceHook : null),
      onDissolved: (corpId, allianceId) => {
        if (alliancesActive) alliances.corpGone(corpId, allianceId);
      } } : {}),
    ...(registryOn ? { orgNames: { reserve: reserveCorpName, release: releaseCorpName } } : {}),
    ...(orgNameTaken !== null ? { orgNameTaken } : {}),
    ...(allianceProjection ? { allianceProjection } : {}),
    ...(identityOn ? { onEnded: (corpId) => {
      if (identities !== null) identities.onCorpEnded(corpId);
    } } : {}),
    ...(onNewsEvent !== null ? { onEvent: onNewsEvent } : {}),
    ...(lossCover !== null ? { lossCover, noteLedger } : {}),
    ...(MK !== null ? { onHullPurchase: (e) => noteHullPurchase({ payer: "corp", payerId: e.corpId,
      regionId: e.regionId, systemId: e.homeId, className: HULL_CLASS_NAMES[e.k], units: e.units,
      unitIsk: e.unitIsk }) } : {}),
    ...(MB !== null ? { mineralBuyer: true } : {}),
    ...(econOn && deps.prices && typeof deps.prices.getPrices === "function" ? { prices: deps.prices } : {}),
    ...(econOn && typeof deps.getSurvival === "function" ? { survival: safeCall(deps.getSurvival) } : {}) })
    : null;
  const alliances = alliancesOn ? createAlliancesService({ S, worldSeed, corps, getGraph: () => graph,
    standings: { distance: (a, b) => (standings ? standings.distance(a, b) : Infinity) },
    bump, metric: (kind, name, value) => metric(kind, name, value), nowMs, goalsOn: factionOn,
    ...(factionFlow !== null ? { factionFlow, factionFlowActive: () => activeFactionWriter() !== null } : {}),
    ...(onNewsEvent !== null ? { onEvent: onNewsEvent } : {}),
    ...(orgNameTaken !== null ? { orgNameTaken } : {}),
    ...(allianceProjection ? { orgNames: { reserve: reserveAllianceName, release: releaseAllianceName } } : {}) })
    : null;
  const allianceHook = alliancesOn ? Object.freeze({ taxPermille: S.alliances.taxPermille,
    credit: (allianceId, corpId, amount) => alliances.credit(allianceId, corpId, amount),
    atWar: (allianceId) => alliances.atWar(allianceId),
    levyTerms: (allianceId) => alliances.levyTerms(allianceId),
    levy: (allianceId, corpId, take) => alliances.levy(allianceId, corpId, take),
    mineralLevyTerms: (allianceId) => alliances.mineralLevyTerms(allianceId),
    levyMinerals: (allianceId, corpId, qty) => alliances.levyMinerals(allianceId, corpId, qty) }) : null;
  let factionWriter = null;
  let alliancesActive = false;
  let allianceRows = null;
  if (identityOn) {
    const made = createPopulationIdentities({ store, settings: identitySettings, corps,
      getVirtualCorps: deps.getVirtualCorps, bloodlinesOf: deps.bloodlinesOf, standingFactions: deps.standingFactions,
      listStations: deps.listStations, getGraph: () => graph, orgNameTaken: orgNameTaken || undefined,
      noteOrgNameTaken: deps.noteOrgNameTaken, ownerCharacterBudget: deps.ownerCharacterBudget, bump,
      ...(allianceIdentityOn ? { allianceIdentity: true, getAlliances: () => (alliancesActive ? alliances : null),
        onAllianceChanged: (allianceId) => {
          if (alliancesActive && allianceProjection) alliances.markDirtyIds([allianceId]);
        } } : {}),
      metric: (kind, name, value) => metric(kind, name, value), logger });
    if (made.ok) identities = made;
    else logger.log(`population: identities off - ${made.reason}`);
  }
  const identityRows = identities !== null ? identitySettings.maxIdentities * identitySettings.characters : 0;

  function fail(reason, detail) {
    state = "failed";
    lastError = detail ? `${reason}: ${detail}` : reason;
    logger.log(`population: failed - ${lastError}`);
  }

  function stationCount(systemId) {
    const r = safeCall(() => deps.listStations(systemId));
    if (r && r.ok === true && Array.isArray(r.stations)) return r.stations.length;
    bump("stationsReadFailed");
    return 0;
  }

  const lastLocal = new Map();
  const stationIdsBySystem = new Map();
  const systemOfStation = new Map();

  function stationIdsIn(systemId) {
    const cached = stationIdsBySystem.get(systemId);
    if (cached !== undefined) return cached;
    const r = safeCall(() => deps.listStations(systemId));
    if (!r || r.ok !== true || !Array.isArray(r.stations)) return EMPTY_LIST;
    const ids = Object.freeze(r.stations.map((s) => Number(s && s.stationId))
      .filter((id) => Number.isSafeInteger(id) && id > 0).sort((a, b) => a - b));
    stationIdsBySystem.set(systemId, ids);
    for (const id of ids) systemOfStation.set(id, systemId);
    return ids;
  }

  function dockedGuestsAt(stationId, limit) {
    if (state !== "running" || stopped || !Number.isSafeInteger(stationId) || stationId <= 0) return EMPTY_LIST;
    if (!systemOfStation.has(stationId)) {
      for (const sys of lastLocal.keys()) {
        if (stationIdsBySystem.has(sys)) continue;
        stationIdsIn(sys);
        if (systemOfStation.has(stationId)) break;
      }
    }
    const systemId = systemOfStation.get(stationId);
    if (systemId === undefined) return EMPTY_LIST;
    return Object.freeze(dockedGuestsOf({ pilots, systemId, localIds: lastLocal.get(systemId),
      stations: stationIdsIn(systemId), stationId, limit, isOwned: isLiveOwned }));
  }

  function normalized(row) {
    const known = S_.nameOf(S_.ARCHETYPE_NAMES, row.archetype) !== null && S_.nameOf(S_.INTENT_NAMES, row.intent) !== null
      && S_.nameOf(S_.STATE_NAMES, row.state) !== null && (row.state !== STATE.TRAVEL || row.destId > 0)
      && (row.state !== STATE.AWAY || (lifecycle !== null && row.systemId === 0));
    if (known) return row;
    bump("loadNormalized");
    return { ...row, archetype: S_.nameOf(S_.ARCHETYPE_NAMES, row.archetype) !== null ? row.archetype : ARCHETYPE.TRADER,
      systemId: row.homeId, prevId: 0, destId: 0, intent: INTENT.DOCK, state: STATE.DOCKED };
  }

  function place(row) {
    if (!pilots.put(row)) return false;
    queue.schedule(keyOf(row.pilotId), row.dueAt, row.pilotId);
    return true;
  }

  function load(now) {
    const r = store.transaction("population.load", (tx) => ({ rows: repo.loadAll(tx), meta: repo.readMeta(tx),
      maxId: repo.maxPilotId(tx), ...(corps ? { corps: corpsRepo.loadAllCorps(tx) } : {}),
      ...(alliances ? { alliances: alliancesRepo.loadAllInTx(tx) } : {}),
      ...(corps && coverInsOn ? { pool: poolRepository.readPoolInTx(tx, POOL_NAME) } : {}) }));
    if (!r || r.ok !== true) return { ok: false, reason: (r && r.reason) || "no result" };
    if (corps && coverInsOn) {
      const p = r.value.pool;
      if (!p || p.ok !== true) return { ok: false, reason: (p && p.reason) || "POOL_READ_FAILED" };
      poolBalance = p.pool !== null ? p.pool.balance : 0;
    }
    if (corps) corpRows = r.value.corps;
    if (alliances) allianceRows = r.value.alliances;
    for (const raw of r.value.rows) {
      if (raw.pilotId > S.size) {
        bump("retired");
        retirePending = true;
        continue;
      }
      const row = normalized(raw);
      if (row.flags & PREWARM_MASK) row.flags &= ~PREWARM_MASK;
      if (row.dueAt < now) {
        const u = deriveSeed(worldSeed, "pop-boot", row.pilotId, row.seq) / UINT32_RANGE;
        row.dueAt = now + Math.floor(u * S.bootSpreadMs);
      }
      if (place(row)) loaded += 1;
    }
    return { ok: true, meta: r.value.meta, maxId: r.value.maxId };
  }

  async function seed(meta, maxId) {
    let from = maxId + 1;
    const flushedAt = meta ? meta.flushedAt : clock.now();
    if (from > S.size) {
      const now = clock.now();
      const w = store.transaction("population.seed", (tx) => repo.writeMetaInTx(tx, { rulesVersion: S_.RULES_VERSION,
        size: S.size, seededAt: now, flushedAt }));
      if (!w || w.ok !== true) return { ok: false, reason: (w && w.reason) || "no result" };
      metaSeededAt = now;
      return { ok: true };
    }
    state = "seeding";
    while (from <= S.size) {
      if (stopped) return { ok: false, reason: "STOPPED" };
      const now = clock.now();
      const to = Math.min(S.size, from + seedCap - 1);
      const rows = [];
      for (let id = from; id <= to; id += 1) {
        const made = rules.seedPilot(id, worldSeed, table, S, now);
        if (!made.ok) return { ok: false, reason: made.reason };
        rows.push(made.row);
      }
      const last = to === S.size;
      const w = store.transaction("population.seed", (tx) => {
        store.labelTx("population_seed");
        const n = repo.insertSliceInTx(tx, rows);
        const meta = last
          ? repo.writeMetaInTx(tx, { rulesVersion: S_.RULES_VERSION, size: S.size, seededAt: now, flushedAt }) : 0;
        return { inserted: n, meta };
      });
      if (!w || w.ok !== true) return { ok: false, reason: (w && w.reason) || "no result" };
      for (const row of rows) place(row);
      bump("seeded", rows.length);
      if (last) metaSeededAt = now;
      from = to + 1;
      if (!last) await yieldTurn("seed");
    }
    return { ok: true };
  }

  function buildStandings() {
    try {
      const factions = Array.isArray(deps.standingFactions) ? deps.standingFactions : [];
      standingTables = buildStandingTables({ worldSeed, factions, table, S });
      standings = createStandings({ tables: standingTables, worldSeed, size: S.size, homeOf: (id) => pilots.homeOf(id),
        identityOf,
        indexOf: (systemId) => table.indexOf.get(systemId), has: (id) => pilots.has(id), nowMs,
        ...(corps ? { override: (id) => corps.profileOf(id) } : {}) });
      if (standingTables.F === 0) standingsReason = "NO_FACTIONS";
    } catch (err) {
      standingTables = null;
      standings = null;
      standingsReason = `BUILD_FAILED: ${messageOf(err)}`;
      logger.log(`population: standings not built - ${messageOf(err)}`);
    }
  }

  async function boot() {
    await bootSteps();
    return state;
  }

  async function bootSteps() {
    try {
      const facade = safeCall(deps.getGraph);
      const g = facade && typeof facade.whenReady === "function" ? await facade.whenReady() : null;
      if (stopped) return;
      if (!g || g.ok !== true || !g.graph || typeof g.graph.findRoute !== "function") {
        fail("GRAPH_UNAVAILABLE");
        return;
      }
      graph = g.graph;
      const ids = [];
      for (const band of BANDS) for (const id of graph.getSystemsBySecClass(band) || []) ids.push(id);
      const counts = new Map();
      for (let i = 0; i < ids.length; i += 1) {
        counts.set(ids[i], stationCount(ids[i]));
        if ((i + 1) % S.contextSystemsPerSlice === 0 && i + 1 < ids.length) {
          await yieldTurn("context");
          if (stopped) return;
        }
      }
      if (counters.stationsReadFailed > 0) {
        logger.log(`population: stations read failed in ${counters.stationsReadFailed} systems (counted as 0)`);
      }
      const registryHubs = hubSource ? await hubSource.resolve() : null;
      if (stopped) return;
      table = registryHubs ? buildSystemTable({ graph, stationCountOf: (id) => counts.get(id) || 0, S,
        hubIds: registryHubs.hubIds, hubJumpsOf: registryHubs.jumpsOf })
        : buildSystemTable({ graph, stationCountOf: (id) => counts.get(id) || 0,
          hubDistance: deps.buildHubDistance(graph, S.hubSystemIds, S.maxHubJumps), S });
      if (registryHubs) hubSource.refresh(clock.now(), table.hubIds);
      if (lifecycle) lifecycle.boot(table);
      if (standingsOn) buildStandings();
      const now = clock.now();
      lastFlushAt = now;
      const l = load(now);
      if (!l.ok) {
        fail("LOAD_FAILED", l.reason);
        return;
      }
      metaSeededAt = l.meta ? l.meta.seededAt : 0;
      if (!l.meta || l.meta.seededAt === 0 || l.meta.size < S.size || l.maxId < Math.min(S.size, l.meta.size)) {
        const s = await seed(l.meta, Math.min(l.maxId, S.size));
        if (stopped) return;
        if (!s.ok) {
          fail("SEED_FAILED", s.reason);
          return;
        }
      } else if (l.meta.size > S.size) retirePending = true;
      if (corps && standings) {
        corps.load(corpRows, clock.now());
        if (coverInsOn) corps.setPoolCommitted(poolBalance);
        corpsActive = true;
        if (alliances && allianceRows) {
          alliances.load(allianceRows.alliances, allianceRows.relations, clock.now());
          alliancesActive = true;
        }
      }
      corpRows = null;
      allianceRows = null;
      if (registryOn) attachWriter();
      const restored = groups ? groups.restore(clock.now()) : null;
      if (hullCounts) recountHulls();
      if (walletOn) recountWallets();
      if (careerOn) lifecycle.recountCareers(S.size);
      state = "running";
      runningAt = S.gateWarmupMs > 0 ? nowMs() : null;
      registerMemoryProbe();
      logger.log(`population: running size=${S.size} loaded=${loaded} seeded=${counters.seeded} systems=${table.size}`
        + ` retired=${counters.retired} normalized=${counters.loadNormalized}`
        + (restored ? ` groups=${restored.groups} orphaned=${restored.orphaned}` : ""));
    } catch (err) {
      fail("BOOT_THREW", messageOf(err));
    } finally {
      resolveReady(state);
    }
  }

  function recountHulls() {
    hullCounts.fill(0);
    for (let id = 1; id <= S.size; id += 1) {
      const p = pilots.get(id);
      if (p) hullCounts[hullClassOf(p.shipTypeId)] += 1;
    }
  }

  function recountWallets() {
    walletStats.sum = 0;
    walletStats.broke = 0;
    for (let id = 1; id <= S.size; id += 1) {
      const p = pilots.get(id);
      if (!p) continue;
      walletStats.sum += p.isk;
      if (walletRules.isBroke(p.isk, p.shipTypeId, brokeFloor)) walletStats.broke += 1;
    }
  }

  function walletsStatus() {
    const n = pilots.size();
    return Object.freeze({ sum: walletStats.sum, avg: n > 0 ? Math.floor(walletStats.sum / n) : 0,
      broke: walletStats.broke, income: walletStats.income });
  }

  function hullsStatus() {
    const byClass = { UNKNOWN: hullCounts[0] };
    for (let i = 0; i < HULL_CLASS_NAMES.length; i += 1) byClass[HULL_CLASS_NAMES[i]] = hullCounts[i + 1];
    return Object.freeze({ enabled: true, byClass: Object.freeze(byClass),
      routeRestricted: ROUTE_RESTRICTED_CLASSES.reduce((sum, n) => sum + byClass[n], 0),
      avoidSecClasses: S.hulls.avoidSecClasses });
  }

  function inWarmup() {
    return S.gateWarmupMs > 0 && runningAt !== null && nowMs() - runningAt < S.gateWarmupMs;
  }

  function tableBytes() {
    if (!table) return 0;
    return table.systemIds.byteLength + table.band.byteLength + table.stations.byteLength + table.regionId.byteLength
      + table.hubJumps.byteLength + table.homeWeight.byteLength + table.indexOf.size * S_.MEMORY_ESTIMATE.MAP_ENTRY_BYTES;
  }

  function approxBytes() {
    const K = S_.MEMORY_ESTIMATE;
    return pilots.approxBytes() + queue.size * K.QUEUE_ENTRY_BYTES + tableBytes()
      + (near ? near.approxBytes() : 0) + (live ? live.size() * K.MAP_ENTRY_BYTES * 2 : 0)
      + (worldCtx ? worldCtx.approxBytes() : 0) + (standings ? standings.approxBytes() : 0)
      + (corps ? corps.approxBytes() : 0) + (groups ? groups.approxBytes() : 0)
      + (alliances ? alliances.approxBytes() : 0) + (newsFeed ? newsFeed.approxBytes() : 0);
  }

  function registerMemoryProbe() {
    if (!telemetry || typeof telemetry.registerMemoryProbe !== "function" || memoryProbe) return;
    try {
      const r = telemetry.registerMemoryProbe("population.memory", () => ({ entries: pilots.size() + queue.size
        + (corps ? corps.size() : 0) + (alliances ? alliances.size() : 0), approxBytes: approxBytes() }));
      if (r && r.ok === true && typeof r.unregister === "function") memoryProbe = r;
      else logger.log(`population: memory probe not registered - ${(r && r.reason) || "no result"}`);
    } catch (err) {
      logger.log(`population: memory probe not registered - ${messageOf(err)}`);
    }
  }

  function findRouteBudgeted(from, to, restrictedHull) {
    const msBudget = S.maxRouteMsPerPass > 0;
    if (!routeExempt && (msBudget ? routeMsLeft <= 0 : routesLeft <= 0)) return { ok: false, reason: "ROUTE_BUDGET" };
    routeSearched = true;
    if (!msBudget) routesLeft -= 1;
    const t = nowMs();
    const useRestricted = restrictedHull === true && ROUTE_OPTS_RESTRICTED !== null;
    if (useRestricted) bump("hulls.restrictedRoutes");
    const opts = useRestricted ? ROUTE_OPTS_RESTRICTED : ROUTE_OPTS;
    const r = safeCall(() => graph.findRoute(from, to, opts));
    const tookMs = Math.max(0, nowMs() - t);
    if (msBudget) routeMsLeft -= tookMs;
    metric("observe", "population.routeMs", tookMs);
    return r && r.ok === true && r.route ? { ok: true, route: r.route } : { ok: false, reason: "NO_ROUTE" };
  }

  function commit(p, next, now, jumped, hops = 1) {
    const dueAt = Math.floor(next.dueAt);
    if (hullCounts && next.shipTypeId !== undefined && next.shipTypeId !== p.shipTypeId) {
      hullCounts[hullClassOf(p.shipTypeId)] -= 1;
      hullCounts[hullClassOf(next.shipTypeId)] += 1;
    }
    if (econOn && corpsActive) noteEconomy(p, next, jumped, hops);
    const isk = walletOn ? walletAfter(p, next, jumped) : undefined;
    const patch = careerOn ? lifecycle.patchOf(p, next, table, jumped === true) : null;
    const before = careerOn ? pilots.careerOf(p.pilotId) : 0;
    pilots.apply(p.pilotId, patch ? { ...next, ...patch, seq: p.seq + 1, sinceAt: now, dueAt, isk }
      : { ...next, seq: p.seq + 1, sinceAt: now, dueAt, isk });
    if (careerOn) lifecycle.countCareer(before, pilots.careerOf(p.pilotId));
    queue.schedule(keyOf(p.pilotId), dueAt, p.pilotId);
    if (walletBuy !== null) noteWalletBuy(p);
    if (near) near.afterCommit(p.pilotId, p.systemId, jumped === true, now, p.state, p.intent);
    if (groups && groups.isLeader(p.pilotId)) {
      if (next.state === STATE.POD) safeCall(() => groups.dissolve(p.pilotId, now, "POD"));
      else {
        safeCall(() => groups.follow(p.pilotId, next, now,
          (m, memberNext) => applyMember(m, memberNext, now, jumped, hops)));
      }
    }
  }

  function reshipFromCorp(p, next, now) {
    try {
      const typeId = corps.reshipHull(p.pilotId, next.shipTypeId, rules.respawnPoolOf(p, S, table), now, p.shipTypeId);
      if (Number.isSafeInteger(typeId) && typeId > 0) next.shipTypeId = typeId;
    } catch (_err) {
      bump("corps.econ.reshipFailed");
    }
  }

  function bandIdxOf(systemId) {
    const i = table && typeof table.bandOf === "function" ? BANDS.indexOf(table.bandOf(systemId)) : -1;
    return i >= 0 ? i : 0;
  }

  function walletAfter(p, next, jumped) {
    const base = next.isk !== undefined ? next.isk : p.isk;
    let isk = base;
    const kind = corpsActive ? earningOf(p, next, jumped === true) : EARN.NONE;
    if (kind === EARN.ACTIVITY || kind === EARN.TRADE) {
      const r = safeCall(() => walletRules.walletIncome({ kind, bandIdx: bandIdxOf(p.systemId),
        economy: S.corps.economy, taxPermille: corps.taxPermilleOf(p.pilotId), incomePermille: walletCfg.incomePermille,
        mine: p.intent === INTENT.MINE, mineIncomePermille: walletCfg.mineIncomePermille, isk: base, maxIsk: walletCfg.maxIsk }));
      if (r !== null) {
        isk = r.isk;
        if (r.income > 0) {
          walletStats.income += r.income;
          metric("count", "lossReplacement.population.walletIncome", r.income);
        }
        if (r.capped > 0) metric("count", "lossReplacement.population.walletCapped", r.capped);
      }
    }
    const ship = next.shipTypeId !== undefined ? next.shipTypeId : p.shipTypeId;
    walletStats.sum += isk - p.isk;
    walletStats.broke += (walletRules.isBroke(isk, ship, brokeFloor) ? 1 : 0)
      - (walletRules.isBroke(p.isk, p.shipTypeId, brokeFloor) ? 1 : 0);
    return isk;
  }

  function spendWallet(p, next, paid, typeId) {
    if (!(paid > 0)) return;
    next.isk = Math.max(0, p.isk - paid);
    metric("count", "lossReplacement.population.walletSpent", paid);
    if (MK !== null) {
      walletBuy = { pilotId: p.pilotId, typeId, isk: p.isk - next.isk,
        systemId: next.systemId !== undefined ? next.systemId : p.systemId };
    }
  }

  function noteWalletBuy(p) {
    const buy = walletBuy;
    walletBuy = null;
    if (buy === null || buy.pilotId !== p.pilotId || !(buy.isk > 0)) return;
    const cls = hullClassOf(buy.typeId);
    if (!(cls >= 1)) return;
    noteHullPurchase({ payer: "pilot", payerId: buy.pilotId, regionId: regionOfSystem(buy.systemId),
      systemId: buy.systemId, className: HULL_CLASS_NAMES[cls - 1], units: 1, unitIsk: buy.isk });
  }

  function regionOfSystem(systemId) {
    const i = table && table.indexOf ? table.indexOf.get(systemId) : undefined;
    return i !== undefined ? table.regionId[i] : -1;
  }

  function sellerOf(systemId) {
    const sys = graph && typeof graph.getSystem === "function" ? safeCall(() => graph.getSystem(systemId)) : null;
    return sys && Number.isSafeInteger(sys.factionId) && sys.factionId > 0 ? sys.factionId : 0;
  }

  function noteHullPurchase(spec) {
    if (MK === null || marketWriter === null) return { ok: false, reason: "MARKET_OFF" };
    const s = spec || {};
    const units = s.units === undefined ? 1 : s.units;
    const group = classToHullGroup(s.className);
    if (!MARKET_PAYERS.includes(s.payer) || !Number.isSafeInteger(s.payerId) || s.payerId <= 0
      || !Number.isSafeInteger(s.regionId) || s.regionId < 0 || !Number.isSafeInteger(s.systemId)
      || !Number.isSafeInteger(units) || units < 1 || !Number.isSafeInteger(s.unitIsk) || s.unitIsk < 1
      || group === null) {
      metric("count", "market.pop.invalid", 1);
      return { ok: false, reason: "INVALID_PURCHASE" };
    }
    if (sales.length >= MK.maxPendingSales) {
      metric("count", "market.pop.dropped", units);
      return { ok: false, reason: "QUEUE_FULL" };
    }
    sales.push(Object.freeze({ payer: s.payer, payerId: s.payerId, regionId: s.regionId,
      factionId: sellerOf(s.systemId), group, units, unitIsk: s.unitIsk }));
    return { ok: true };
  }

  function reshipFromWallet(p, next, now) {
    try {
      const r = corps.reshipHullWallet(p.pilotId, next.shipTypeId, rules.respawnPoolOf(p, S, table), now,
        p.shipTypeId, p.isk);
      if (Number.isSafeInteger(r.typeId) && r.typeId > 0) next.shipTypeId = r.typeId;
      spendWallet(p, next, r.walletPaid, r.typeId);
    } catch (_err) {
      bump("corps.econ.reshipFailed");
    }
  }

  function reequipRookie(p, next, rng, now) {
    let typeId = 0;
    if (reequipLeft > 0) {
      reequipLeft -= 1;
      try {
        const pool = rules.respawnPoolOf(p, S, table);
        const wanted = next.shipTypeId !== undefined && !isRookieHull(next.shipTypeId) ? next.shipTypeId
          : pool.length > 0 ? pool[rng.nextInt(0, pool.length - 1)] : 0;
        if (walletOn && wanted > 0) {
          const r = corps.reequipHullWallet(p.pilotId, wanted, pool, now, p.isk);
          typeId = r.typeId;
          if (Number.isSafeInteger(typeId) && typeId > 0) spendWallet(p, next, r.walletPaid, typeId);
        } else {
          typeId = wanted > 0 ? corps.reequipHull(p.pilotId, wanted, pool, now) : 0;
        }
      } catch (_err) {
        bump("corps.econ.reshipFailed");
        typeId = 0;
      }
    }
    if (Number.isSafeInteger(typeId) && typeId > 0) next.shipTypeId = typeId;
    else delete next.shipTypeId;
  }

  function noteEconomy(p, next, jumped, hops = 1) {
    try {
      corps.noteEvent(p, next, jumped === true, hops);
    } catch (_err) {
      bump("corps.econ.noteFailed");
    }
  }

  function killVirtual(pilotId, systemId, expectedSeq, now) {
    let r;
    try {
      r = killVirtualOnce(pilotId, systemId, expectedSeq, now);
    } catch (err) {
      bump("virtualKill.failed");
      throw err;
    }
    bump(r.ok === true ? "virtualKill.applied" : "virtualKill.refused");
    return r;
  }

  function killVirtualOnce(pilotId, systemId, expectedSeq, now) {
    if (state !== "running" || stopped) return { ok: false, reason: "NOT_RUNNING" };
    const id = Number(pilotId);
    const p = Number.isSafeInteger(id) && id > 0 ? pilots.get(id) : null;
    if (!p) return { ok: false, reason: "NO_PILOT" };
    if (p.state === STATE.POD) return { ok: false, reason: "POD" };
    if (live !== null && live.isOwned(id)) return { ok: false, reason: "LIVE_OWNED" };
    if (p.systemId !== systemId) return { ok: false, reason: "NOT_IN_SYSTEM" };
    if (groups !== null && groups.isMember(id)) return { ok: false, reason: "GROUP_MEMBER" };
    if (p.seq !== expectedSeq) return { ok: false, reason: "STALE" };
    pilots.setRoute(id, null);
    commit(p, rules.killed(p, S, now).next, now);
    return { ok: true, applied: true, state: "POD" };
  }

  function escortsOf(leaderId, systemId) {
    if (groups === null || !groups.isLeader(leaderId)) return 0;
    let n = 0;
    for (const m of groups.membersOf(leaderId) || EMPTY_LIST) {
      const mp = pilots.get(m);
      if (!mp || mp.systemId !== systemId || mp.state === STATE.POD) continue;
      const cls = hullClassOf(mp.shipTypeId);
      if (cls >= HULL_CLASS.FRIGATE && cls <= HULL_CLASS.BATTLESHIP) n += 1;
    }
    return n;
  }

  function gankCandidatesIn(systemId, opts) {
    if (state !== "running" || stopped) return EMPTY_LIST;
    const o = opts || {};
    const sys = Number(systemId);
    if (!Number.isSafeInteger(sys) || sys <= 0 || !Number.isSafeInteger(o.limit) || o.limit <= 0
      || !Array.isArray(o.hullClasses)) return EMPTY_LIST;
    const out = [];
    for (const id of pilots.localIdsIn(sys, o.limit)) {
      const p = pilots.get(id);
      if (!p || (p.state !== STATE.ACTIVE && p.state !== STATE.TRAVEL)) continue;
      if (live !== null && live.isOwned(id)) continue;
      if (groups !== null && groups.isMember(id)) continue;
      const hullClass = HULL_CLASS_NAMES[hullClassOf(p.shipTypeId) - 1];
      if (!o.hullClasses.includes(hullClass)) continue;
      const standing = standings !== null && Number.isSafeInteger(o.factionId)
        ? standings.standingOf(standings.profileOf(id), o.factionId) : 0;
      out.push(Object.freeze({ pilotId: id, seq: p.seq, identityKey: identityOf(id), shipTypeId: p.shipTypeId,
        hullClass, escorts: escortsOf(id, sys), standing: Number.isFinite(standing) ? standing : 0 }));
    }
    return Object.freeze(out);
  }

  function liveGankViewOf(pilotId, systemId, opts) {
    if (state !== "running" || stopped) return { ok: false, reason: "NOT_RUNNING" };
    const o = opts || {};
    const id = Number(pilotId);
    const p = Number.isSafeInteger(id) && id > 0 ? pilots.get(id) : null;
    if (!p || p.state === STATE.POD) return { ok: false, reason: "NO_PILOT" };
    if (live === null || !live.isOwned(id)) return { ok: false, reason: "NOT_LIVE" };
    if (p.systemId !== Number(systemId)) return { ok: false, reason: "NOT_IN_SYSTEM" };
    if (groups !== null && groups.isMember(id)) return { ok: false, reason: "GROUP_MEMBER" };
    const hullClass = HULL_CLASS_NAMES[hullClassOf(p.shipTypeId) - 1];
    if (!Array.isArray(o.hullClasses) || !o.hullClasses.includes(hullClass)) return { ok: false, reason: "WRONG_CLASS" };
    const standing = standings !== null && Number.isSafeInteger(o.factionId)
      ? standings.standingOf(standings.profileOf(id), o.factionId) : 0;
    return { ok: true, view: Object.freeze({ pilotId: id, seq: p.seq, identityKey: identityOf(id),
      shipTypeId: p.shipTypeId, hullClass, escorts: escortsOf(id, p.systemId),
      standing: Number.isFinite(standing) ? standing : 0 }) };
  }

  function applyMember(m, memberNext, now, jumped, hops = 1) {
    const dueAt = Math.floor(memberNext.dueAt);
    if (econOn && corpsActive) noteEconomy(m, memberNext, jumped, hops);
    const isk = walletOn ? walletAfter(m, memberNext, jumped) : undefined;
    const patch = careerOn ? lifecycle.patchOf(m, memberNext, table, jumped === true) : null;
    const before = careerOn ? pilots.careerOf(m.pilotId) : 0;
    pilots.apply(m.pilotId, patch ? { ...memberNext, ...patch, seq: m.seq + 1, sinceAt: now, dueAt, isk }
      : { ...memberNext, seq: m.seq + 1, sinceAt: now, dueAt, isk });
    if (careerOn) lifecycle.countCareer(before, pilots.careerOf(m.pilotId));
    if (near) near.afterCommit(m.pilotId, m.systemId, jumped === true, now, m.state, m.intent);
  }

  const holdsHead = S.routeBudgetHoldsHead === true && (S.maxRouteMsPerPass > 0 || S.maxRoutesPerPass > 0);
  const coalesceLagMs = S.catchUp.coalesceLagMs;

  function defer(id, now) {
    bump("deferred.ROUTE_BUDGET");
    if (holdsHead) {
      routeStarved = true;
      return;
    }
    const dueAt = now + S.passIntervalMs;
    pilots.setDue(id, dueAt);
    queue.schedule(keyOf(id), dueAt, id);
  }

  function noRoute(p, rng, now) {
    bump("noRoute");
    pilots.setRoute(p.pilotId, null);
    commit(p, rules.dwellInPlace(p, table, S, rng, now, rollOpts).next, now);
  }

  function step(id, now) {
    const p = pilots.get(id);
    if (!p) {
      queue.remove(keyOf(id));
      return;
    }
    let regrouped = false;
    if (groups) {
      if (groups.isMember(id)) {
        queue.remove(keyOf(id));
        return;
      }
      const g = safeCall(() => groups.checkLeaderEvent(p, now), "NONE");
      regrouped = g === "END" || g === "LIFETIME";
    }
    if (careerOn) lifecycle.ensureCareer(p, table);
    if (lifecycle && (p.state === STATE.AWAY || p.state === STATE.DOCKED)) {
      const l = safeCall(() => lifecycle.onDue(p, table, now));
      if (l) {
        pilots.setRoute(id, null);
        if (rookieOn && corpsActive && l.kind !== "REBORN" && isRookieHull(p.shipTypeId)
          && l.next.shipTypeId !== undefined && !isRookieHull(l.next.shipTypeId)) {
          delete l.next.shipTypeId;
        }
        commit(p, l.next, now);
        if (l.kind === "REBORN" || l.moved === true) {
          if (standings) standings.forget(id);
          if (corpsActivityOn && corpsActive) safeCall(() => corps.noteHomeChange(id));
        }
        return;
      }
      if (p.state === STATE.AWAY) {
        bump("lifecycle.wakeFailed");
        pilots.setRoute(id, null);
        commit(p, lifeRules.forcedReturn(p, S, now), now);
        return;
      }
    }
    const stale = now - p.dueAt > S.staleMs;
    const rng = createRng(deriveSeed(worldSeed, "pop", id, p.seq));
    if (stale) bump("fastForward");
    if (p.state === STATE.POD) {
      const next = rules.podRespawn(p, S, rng, now, table).next;
      if (factionOn && corpsActive) {
        if (walletOn) reshipFromWallet(p, next, now);
        else reshipFromCorp(p, next, now);
      }
      commit(p, next, now);
      return;
    }
    if (coalesceLagMs > 0 && stale && headLagMs > coalesceLagMs
      && (p.state === STATE.DOCKED || p.state === STATE.ACTIVE)
      && (near === null || near.tierCode(p.systemId) === TIER.FAR)) {
      bump("catchUp.coalesced");
      pilots.setRoute(id, null);
      commit(p, rules.dwellInPlace(p, table, S, rng, now, rollOpts).next, now);
      return;
    }
    // A held head must finish its whole decision, or a step that needs two searches never fits the budget.
    routeExempt = holdsHead && !routeSearched;
    const routeOf = ROUTE_OPTS_RESTRICTED && isRouteRestricted(p.shipTypeId)
      ? (f, t) => findRouteBudgeted(f, t, true) : findRouteBudgeted;
    if (p.state === STATE.TRAVEL) {
      if (!(p.destId > 0) || p.destId === p.systemId) {
        noRoute(p, rng, now);
        return;
      }
      let rs = pilots.route(id);
      if (stale) {
        const f = rules.fastForward(p, rs, now, S, table, rollOpts);
        if (f.arrived || !rs) pilots.setRoute(id, null);
        else rs.at = f.at;
        commit(p, f.next, now, true, f.hops);
        return;
      }
      if (!rs || rs.route[rs.at] !== p.systemId) {
        const opsT = opsHooks ? rollOpts.opsTargetOf(id) : 0;
        const toOps = opsT !== 0 && p.destId === opsT;
        const war = warOn && !toOps ? rollOpts.warOf(id) : null;
        if (war !== null && rules.warBlocks(war, p.destId, p.homeId)) {
          bump("alliances.war.routeRefused");
          noRoute(p, rng, now);
          return;
        }
        if (standingOpts && !toOps
          && standingOpts.weightForProfile(p.destId, standingOpts.profileOf(id), p.homeId, 0) === 0) {
          bump("standing.routeRefused");
          noRoute(p, rng, now);
          return;
        }
        const r = routeOf(p.systemId, p.destId);
        if (!r.ok && r.reason === "ROUTE_BUDGET") {
          defer(id, now);
          return;
        }
        if (!r.ok || r.route.length < 2) {
          noRoute(p, rng, now);
          return;
        }
        if (standingOpts && !toOps
          && !rules.routeAllowed(standingOpts, r.route, standingOpts.profileOf(id), p.homeId, rollOpts, war)) {
          noRoute(p, rng, now);
          return;
        }
        rs = { route: Int32Array.from(r.route), at: 0 };
        pilots.setRoute(id, rs);
      }
      const h = rules.hop(p, rs, now, S, rng, table, rollOpts);
      if (h.arrived) pilots.setRoute(id, null);
      else rs.at = h.at;
      commit(p, h.next, now, true);
      return;
    }
    const r = rules.rollIntent(p, table, S, rng, routeOf, now, rollOpts);
    if (!r.ok) {
      if (r.reason === "ROUTE_BUDGET") defer(id, now);
      else noRoute(p, rng, now);
      return;
    }
    if (groups && !regrouped && (r.next.state === STATE.TRAVEL || r.next.state === STATE.ACTIVE)) {
      safeCall(() => groups.tryForm(p, table.sys(p.systemId), r.next, now));
    }
    pilots.setRoute(id, r.route ? { route: Int32Array.from(r.route), at: 0 } : null);
    if (rookieOn && corpsActive && isRookieHull(p.shipTypeId)
      && (p.state === STATE.DOCKED || r.next.shipTypeId !== undefined)) {
      reequipRookie(p, r.next, rng, now);
    }
    commit(p, r.next, now);
  }

  function reserveCorpName(name, corpId) {
    const w = activeWriter();
    if (w === null) return true;
    const ok = safeCall(() => w.reserveCorpName(name, corpId), false) === true;
    if (!ok) bump("registry.nameRetry");
    return ok;
  }

  function releaseCorpName(corpId) {
    if (writer !== null) safeCall(() => writer.releaseCorpName(corpId));
  }

  function reserveAllianceName(name, allianceId) {
    const w = activeWriter();
    if (w === null) return true;
    const ok = safeCall(() => w.reserveAllianceName(name, allianceId), false) === true;
    if (!ok) bump("alliances.nameReserveRefused");
    return ok;
  }

  function releaseAllianceName(allianceId) {
    if (writer !== null) safeCall(() => writer.releaseAllianceName(allianceId));
  }

  function popRowOf(id) {
    const i = table.indexOf.get(pilots.homeOf(id));
    return { pilotId: id, identityKey: identityOf(id), corpId: corpsActive ? pilots.corpOf(id) : 0,
      homeRegionId: i !== undefined ? table.regionId[i] : 0 };
  }

  function attachWriter() {
    const allyRows = allianceProjection ? allianceCap : 0;
    if (maxRows - 1 - 2 * corpsCap - 3 * allianceCap - txReserve
      < corpsCap + allyRows + identityRows + REGISTRY_PILOT_MAX_ROWS) {
      writerDetail = "ROW_BUDGET";
      logger.log("population: registry writer off - persistence.maxRowsPerTransaction too small for the registry rows");
      return;
    }
    const aff = safeCall(deps.getAffiliation);
    const claimed = aff && typeof aff.populationWriter === "function" ? safeCall(() => aff.populationWriter()) : null;
    if (!claimed || claimed.ok !== true || !claimed.writer) {
      writerDetail = (claimed && claimed.reason) || "AFFILIATION_UNAVAILABLE";
      logger.log(`population: registry writer off - ${writerDetail}`);
      return;
    }
    const w = claimed.writer;
    const r = safeCall(() => w.reconcile({ forEachPilot: (cb) => {
      for (let id = 1; id <= pilots.capacity; id += 1) if (pilots.has(id)) cb(popRowOf(id));
    }, corps: corpsActive ? corps.affiliationRows().map(withIdentity) : EMPTY_LIST,
    ...(allianceProjection ? { alliances: alliancesActive ? alliances.affiliationRows().map(withAllianceIdentity)
      : EMPTY_LIST } : {}) }));
    if (!r || r.ok !== true) {
      writerDetail = (r && r.reason) || "RECONCILE_FAILED";
      logger.log(`population: registry writer off - ${writerDetail}`);
      return;
    }
    for (const id of r.dirtyPilots) pilots.markDirty(id);
    if (corpsActive) for (const corpId of r.dirtyCorps) corps.markDirty(corpId);
    if (alliancesActive && allianceProjection) alliances.markDirtyIds(r.dirtyAlliances);
    writer = w;
    writerDetail = null;
    if (identities !== null) identities.markAllPilots();
    writerRefused = safeCall(() => w.status().refused, 0);
    logger.log(`population: registry writer attached dirtyPilots=${r.dirtyPilots.length} `
      + `dirtyCorps=${r.dirtyCorps.length} retire=${r.retireQueued} close=${r.closeQueued} ms=${Math.round(r.ms)}`);
  }

  function detachWriter(reason) {
    const w = writer;
    if (w !== null) safeCall(() => w.release(reason));
    writer = null;
    writerDetail = reason;
    bump("registry.detached");
    logger.log(`population: registry writer detached - ${reason}, population writes stay local`);
  }

  function activeWriter() {
    if (writer === null) return null;
    if (safeCall(() => writer.active(), false) === true) return writer;
    detachWriter("REGISTRY_STOPPED");
    return null;
  }

  function registryNameFor(identityKey, isTaken) {
    const r = pilotNameOf(worldSeed, identityKey, isTaken, S.registryNameAttempts);
    if (r && r.attempt === 0) return r.name;
    bump("registry.nameRetry");
    return r ? r.name : displayNameOf(worldSeed, identityKey);
  }

  function withIdentity(row) {
    const v = identities !== null ? identities.identityOfCorp(row.corpId) : null;
    return v !== null && row.state === "ACTIVE" ? { ...row, evejsId: v.corporationId } : row;
  }

  function withAllianceIdentity(row) {
    const evejsId = identities !== null && row !== null ? identities.allianceIdentityOf(row.allianceId) : 0;
    return evejsId > 0 && row.state === "ACTIVE" ? { ...row, evejsId } : row;
  }

  function registryInput(w, ids, corpRowsOut, allyRowsOut, retire) {
    const budget = Math.max(0, maxRows - 1 - 2 * corpsCap - 3 * allianceCap - txReserve
      - (retire ? flushCap : 0));
    const corpRows = corpRowsOut.map((c) => withIdentity(corps.affiliationRowOf(c)));
    const identityPilots = identities !== null && !retire ? identities.takePilots(identityRows) : EMPTY_LIST;
    const allyRows = allianceProjection
      ? allyRowsOut.map((a) => withAllianceIdentity(alliances.affiliationRowOf(a.allianceId)))
        .filter((a) => a !== null) : null;
    const pilotRows = ids.map(popRowOf);
    const ally = { ...(allyRows !== null ? { alliances: allyRows } : {}),
      ...(identityPilots.length > 0 ? { identityPilots } : {}) };
    const fit = safeCall(() => w.costOf({ pilots: pilotRows, corps: corpRows, ...ally }, budget));
    const n = fit && Number.isSafeInteger(fit.pilotsFit) ? Math.max(0, Math.min(fit.pilotsFit, ids.length)) : -1;
    if (n < 0 || (n === 0 && ids.length > 0)) {
      if (identityPilots.length > 0) identities.putBackPilots(identityPilots);
      detachWriter(n < 0 ? "COST_FAILED" : "ROW_BUDGET");
      return null;
    }
    if (n === ids.length) return { ids, pilots: pilotRows, corps: corpRows, ...ally, budget, result: null };
    pilots.putBackDirty(ids.slice(n));
    bump("registry.trimmed", ids.length - n);
    return { ids: ids.slice(0, n), pilots: pilotRows.slice(0, n), corps: corpRows, ...ally, budget, result: null };
  }

  function writeRegistry(w, tx, reg, popRows) {
    try {
      return w.writeInTx(tx, { pilots: reg.pilots, corps: reg.corps,
        ...(reg.alliances !== undefined ? { alliances: reg.alliances } : {}),
        ...(reg.identityPilots !== undefined ? { identityPilots: reg.identityPilots } : {}), nameOf: registryNameFor,
        rowBudget: reg.budget - popRows });
    } catch (err) {
      if (tx.inTransaction !== true) throw err;
      return { ok: false, reason: "WRITER_THREW", detail: messageOf(err) };
    }
  }

  function noteRegistry(w, reg) {
    const result = reg.result;
    if (result && result.ok === true) {
      bump("registry.written", result.rows);
      if (Number.isSafeInteger(result.identityPilots)) bump("registry.identityPilots", result.identityPilots);
      if (Array.isArray(result.identityPilotsRefused)) identities.putBackPilots(result.identityPilotsRefused);
    } else {
      if (reg.identityPilots !== undefined) identities.putBackPilots(reg.identityPilots);
      bump("registry.refused");
      safeCall(() => w.markPending({ pilots: reg.pilots, corps: reg.corps,
        ...(reg.alliances !== undefined ? { alliances: reg.alliances } : {}) }));
    }
    if (allianceProjection && corpsActive) {
      const retry = safeCall(() => w.takeRefRetry(corpsCap), EMPTY_LIST);
      for (const corpId of Array.isArray(retry) ? retry : EMPTY_LIST) corps.markDirty(corpId);
      if (Array.isArray(retry)) bump("registry.allianceRefRetry", retry.length);
    }
    const refusedNow = safeCall(() => w.status().refused, writerRefused);
    bump("registry.refused", refusedNow - writerRefused);
    writerRefused = refusedNow;
  }

  function activeFactionWriter() {
    if (factionWriter === null) return null;
    const st = safeCall(() => factionWriter.status(), null);
    return st && st.active === true ? factionWriter : null;
  }

  function detachFactionWriter(reason) {
    factionWriter = null;
    logger.log(`population: alliance faction writer detached - ${reason}, escrow stays in alliance rows`);
  }

  function activeMarketWriter() {
    if (marketWriter === null) return null;
    const st = safeCall(() => marketWriter.status(), null);
    return st && st.active === true ? marketWriter : null;
  }

  function burnSales(reason) {
    if (sales.length === 0) return;
    let units = 0;
    for (const s of sales) units += s.units;
    metric("count", "market.pop.burned", units);
    logger.log(`population: ${sales.length} pending hull sales burned as import - ${reason}`);
    sales.length = 0;
  }

  function detachMarketWriter(reason) {
    const w = marketWriter;
    marketWriter = null;
    if (w !== null && typeof w.noteRefused === "function") safeCall(() => w.noteRefused());
    burnSales(reason);
    logger.log(`population: market sales writer detached - ${reason}`);
  }

  function marketBatch() {
    const out = [];
    for (const s of sales) {
      if (out.length >= MK.maxSalesPerFlush) break;
      const dirty = s.payer === "corp" ? corps.isDirty(s.payerId) : pilots.isDirty(s.payerId);
      if (!dirty) out.push(s);
    }
    return out;
  }

  function writeMarket(mw, tx, batch, now, holder, offers) {
    let r;
    try {
      r = offers.length > 0 ? mw.writeInTx(tx, batch, now, marketReserve, offers)
        : mw.writeInTx(tx, batch, now, marketReserve);
    } catch (err) {
      if (tx.inTransaction !== true) throw err;
      r = { ok: false, reason: "WRITER_THREW", detail: messageOf(err) };
    }
    if (!r || r.ok !== true) {
      holder.refusal = r || { ok: false, reason: "NO_RESULT" };
      throw MARKET_ABORT;
    }
    holder.result = r;
  }

  function marketCommitted(mw, batch, result) {
    const patches = result.patches instanceof Map ? result.patches : null;
    if (patches !== null && patches.size > 0) corps.mineralsBought(patches);
    if (result.applied > 0) {
      const done = new Set(batch.slice(0, result.applied));
      let j = 0;
      for (let i = 0; i < sales.length; i += 1) {
        if (done.has(sales[i])) continue;
        sales[j] = sales[i];
        j += 1;
      }
      sales.length = j;
    }
    safeCall(() => mw.committed(result.applied));
  }

  function patchedCorpRows(rows, result) {
    const patches = result && result.patches instanceof Map ? result.patches : null;
    if (patches === null || patches.size === 0) return rows;
    return rows.map((row) => {
      const p = patches.get(row.corpId);
      return p ? Object.freeze({ ...row, minerals: row.minerals + p.mineralsDelta, isk: row.isk + p.iskDelta,
        iskEarned: row.iskEarned + p.iskDelta }) : row;
    });
  }

  const marketDue = () => MK !== null && sales.length > 0 && activeMarketWriter() !== null;

  function factionInputOf(row) {
    return { allianceId: row.allianceId, state: row.state === ALLIANCE_STATE.ACTIVE ? "ACTIVE" : "DISSOLVED",
      isk: row.isk, factionId: row.factionId, factionGen: row.factionGen, escrowIsk: row.escrowIsk,
      escrowHulls: parseEscrowHulls(row.escrowHulls), escrowSeq: row.escrowSeq, refundGen: row.refundGen,
      escrowMinerals: row.escrowMinerals || 0 };
  }

  function settledRowOf(row, e) {
    const left = parseEscrowHulls(row.escrowHulls);
    for (let k = 0; k < ESCROW_HULL_CLASSES; k += 1) left[k] = Math.max(0, left[k] - e.hulls[k]);
    const isk = Math.min(row.escrowIsk, e.isk);
    const escrowIsk = row.escrowIsk - isk;
    const have = row.escrowMinerals || 0;
    const escrowMinerals = have - Math.min(have, Number.isSafeInteger(e.minerals) && e.minerals > 0 ? e.minerals : 0);
    const rest = escrowIsk > 0 || left.some((n) => n > 0) || escrowMinerals > 0;
    const returned = e.outcome === ESCROW_RETURNED;
    return Object.freeze({ ...row, isk: returned ? row.isk + isk : row.isk,
      iskSpent: returned ? row.iskSpent : row.iskSpent + isk, escrowIsk, escrowHulls: escrowHullsText(left),
      escrowMinerals, escrowSeq: rest ? row.escrowSeq + 1 : row.escrowSeq });
  }

  function writeFaction(fw, tx, batch, now, holder) {
    let r;
    try {
      r = fw.writeInTx(tx, { alliances: batch.alliances.map(factionInputOf), at: now, rowBudget: factionReserve });
    } catch (err) {
      if (tx.inTransaction !== true) throw err;
      r = { ok: false, reason: "WRITER_THREW", detail: messageOf(err) };
    }
    if (!r || r.ok !== true) {
      holder.refusal = r || { ok: false, reason: "NO_RESULT" };
      throw FACTION_ABORT;
    }
    holder.result = r;
    if (r.settled.length === 0) return batch.alliances;
    const byId = new Map(r.settled.map((e) => [e.allianceId, e]));
    return batch.alliances.map((row) => (byId.has(row.allianceId) ? settledRowOf(row, byId.get(row.allianceId)) : row));
  }

  function flushSlice(now) {
    const retire = retirePending;
    const w = registryOn ? activeWriter() : null;
    const corpsIn = corpsActive && !retire;
    const corpRowsOut = corpsIn ? corps.takeDirty(corpsCap) : EMPTY_LIST;
    const expired = corpsIn ? corps.expiredIds(now - S.corps.retentionMs, corpsCap) : EMPTY_LIST;
    const allyIn = alliancesActive && !retire;
    const fw = allyIn ? activeFactionWriter() : null;
    const faction = { result: null, refusal: null };
    const allyBatch = allyIn ? alliances.takeDirty(allianceCap, (corpId) => corps.isDirty(corpId),
      fw !== null ? factionItems : undefined) : null;
    const allyExpired = allyIn ? alliances.expiredIds(now - S.alliances.retentionMs, allianceCap) : EMPTY_LIST;
    let ids = retire ? [] : pilots.takeDirty(sliceCap());
    const reg = w !== null ? registryInput(w, ids, corpRowsOut, allyBatch !== null ? allyBatch.alliances : EMPTY_LIST,
      retire) : null;
    if (reg !== null) ids = reg.ids;
    const rows = ids.map((id) => pilots.get(id));
    const buyRows = MB !== null && corpRowsOut.length > 0;
    const mw = MK !== null && !retire && (sales.length > 0 || buyRows) ? activeMarketWriter() : null;
    const mBatch = mw !== null && sales.length > 0 ? marketBatch() : EMPTY_LIST;
    const offers = mw !== null && buyRows ? safeCall(() => corps.mineralOffersOf(corpRowsOut), EMPTY_LIST)
      : EMPTY_LIST;
    const market = { result: null, refusal: null };
    const poolDelta = coverInsOn && corpRowsOut.length > 0 ? corps.poolDeltaOf(corpRowsOut) : null;
    const pool = { balance: null, refusal: null };
    const stages = { pool: 0, market: 0, corps: 0, alliances: 0, pilots: 0, meta: 0, registry: 0 };
    const t = nowMs();
    const txFn = (tx) => {
      for (const k of Object.keys(stages)) stages[k] = 0;
      let mark = nowMs();
      const lap = (stage) => {
        const at = nowMs();
        stages[stage] += Math.max(0, at - mark);
        mark = at;
      };
      store.labelTx("population_flush");
      if (poolDelta !== null) {
        const p = poolRepository.applyPoolDeltaInTx(tx, POOL_NAME, poolDelta, now, null);
        if (!p || p.ok !== true) {
          pool.refusal = p || { ok: false, reason: "NO_RESULT" };
          throw POOL_ABORT;
        }
        pool.balance = p.balance;
      }
      lap("pool");
      const marketFirst = MB !== null && (mBatch.length > 0 || offers.length > 0);
      if (marketFirst) writeMarket(mw, tx, mBatch, now, market, offers);
      lap("market");
      if (corpRowsOut.length > 0) {
        corpsRepo.upsertCorpsInTx(tx, marketFirst ? patchedCorpRows(corpRowsOut, market.result) : corpRowsOut);
      }
      if (expired.length > 0) corpsRepo.deleteDissolvedBeforeInTx(tx, now - S.corps.retentionMs, expired);
      lap("corps");
      if (allyBatch !== null) {
        const allyRows = fw !== null && allyBatch.alliances.length > 0
          ? writeFaction(fw, tx, allyBatch, now, faction) : allyBatch.alliances;
        if (allyRows.length > 0) alliancesRepo.upsertAlliancesInTx(tx, allyRows);
        if (allyBatch.relations.length > 0) alliancesRepo.writeRelationsInTx(tx, allyBatch.relations);
      }
      if (allyExpired.length > 0) {
        alliancesRepo.deleteDissolvedBeforeInTx(tx, now - S.alliances.retentionMs, allyExpired);
      }
      lap("alliances");
      const deleted = retire ? repo.deleteAboveInTx(tx, S.size, flushCap) : 0;
      const written = rows.length > 0 ? repo.upsertSliceInTx(tx, rows) : 0;
      lap("pilots");
      const meta = repo.writeMetaInTx(tx, { rulesVersion: S_.RULES_VERSION, size: S.size, seededAt: metaSeededAt,
        flushedAt: now });
      lap("meta");
      if (reg !== null) reg.result = writeRegistry(w, tx, reg, rows.length);
      lap("registry");
      if (!marketFirst && mBatch.length > 0) writeMarket(mw, tx, mBatch, now, market, EMPTY_LIST);
      lap("market");
      return { deleted, written, meta };
    };
    const r = reg !== null ? w.withStage(() => store.transaction("population.flush", txFn))
      : store.transaction("population.flush", txFn);
    const ms = Math.max(0, nowMs() - t);
    if (!r || r.ok !== true) {
      for (const id of ids) pilots.markDirty(id);
      for (const c of corpRowsOut) corps.markDirty(c.corpId);
      if (allyBatch !== null) alliances.markDirty(allyBatch);
      if (reg !== null && reg.identityPilots !== undefined) identities.putBackPilots(reg.identityPilots);
      bump("flushFailed");
      if (pool.refusal !== null && r && r.error === POOL_ABORT) {
        bump("corps.econ.poolRefused");
        logger.log(`population: corp pool delta refused - ${pool.refusal.reason || "REFUSED"}`);
        if (pool.refusal.reason === "POOL_OVERFLOW" && safeCall(() => corps.detachPool(), false) === true) {
          bump("corps.econ.poolDetached");
          logger.log("population: corp insurance pool detached - totals overflow, insurance off until restart");
        }
      }
      if (faction.refusal !== null && r && r.error === FACTION_ABORT) {
        detachFactionWriter(`${faction.refusal.reason || "REFUSED"}${faction.refusal.detail
          ? ` ${faction.refusal.detail}` : ""}`);
      }
      const marketRefused = market.refusal !== null && Boolean(r) && r.error === MARKET_ABORT;
      if (marketRefused) {
        detachMarketWriter(`${market.refusal.reason || "REFUSED"}${market.refusal.detail
          ? ` ${market.refusal.detail}` : ""}`);
      }
      const regDetached = reg !== null && Boolean(r) && (r.reason === "TX_ROW_LIMIT" || r.reason === "STOPPED");
      if (regDetached) detachWriter(r.reason);
      const detached = regDetached || marketRefused;
      if (now - failLogAt >= S.flushIntervalMs) {
        failLogAt = now;
        logger.log(`population: flush failed - ${(r && r.reason) || "no result"} (rows stay dirty)`);
      }
      return { ok: false, rows: 0, detached };
    }
    if (reg !== null) noteRegistry(w, reg);
    if (retire && r.value.deleted < flushCap) retirePending = false;
    if (corpRowsOut.length > 0) corps.written(corpRowsOut, pool.balance);
    if (expired.length > 0) corps.forget(expired);
    if (allyBatch !== null) alliances.written(allyBatch);
    if (faction.result !== null) {
      alliances.escrowSettled(faction.result.settled);
      if (faction.result.deferred.length > 0) alliances.markDirtyIds(faction.result.deferred);
      safeCall(() => fw.committed(faction.result));
    }
    if (allyExpired.length > 0) alliances.forget(allyExpired);
    if (market.result !== null) marketCommitted(mw, mBatch, market.result);
    if (inWarmup()) metric("observe", "population.warmupFlushMs", ms);
    else metric("observe", "population.flushMs", ms);
    metric("count", "population.flushRows", r.value.written);
    for (const [name, stage] of FLUSH_STAGES) metric("observe", name, stages[stage]);
    if (slowLog.isSlow(ms)) {
      slowLog.log(`population: slow flush ${roundMs(ms)}ms rows=${rows.length} stages=`
        + FLUSH_STAGES.map(([, stage]) => `${stage}:${roundMs(stages[stage])}`).join(","));
    }
    noteRowCost(ms, rows.length);
    lastFlush = Object.freeze({ rows: r.value.written, ms, at: now });
    return { ok: true, rows: r.value.written, sales: market.result !== null ? market.result.applied : 0,
      stages: Object.freeze({ ...stages }) };
  }

  function sliceCap() {
    if (txBudgetMs === 0) return flushCap;
    if (rowCostMs === null) return flushRowsMin;
    if (rowCostMs <= 0) return flushCap;
    return Math.max(flushRowsMin, Math.min(flushCap, Math.floor(txBudgetMs / rowCostMs)));
  }

  function noteRowCost(ms, rowCount) {
    if (txBudgetMs === 0 || rowCount < flushRowsMin) return;
    const cost = ms / rowCount;
    rowCostMs = rowCostMs === null ? cost : rowCostMs + (cost - rowCostMs) * ROW_COST_WEIGHT;
  }

  function corpsFlushPending(now) {
    return (corpsActive && (corps.dirtyCount() > 0 || corps.expiredIds(now - S.corps.retentionMs, 1).length > 0))
      || (alliancesActive && (alliances.dirtyCount() > 0
        || alliances.expiredIds(now - S.alliances.retentionMs, 1).length > 0));
  }

  function flushStep(now) {
    const dirty = pilots.dirtyCount();
    if (dirty === 0 && !retirePending && !corpsFlushPending(now) && !marketDue()) {
      if (flushCycle) lastFlushAt = now;
      flushCycle = false;
      return;
    }
    if (!flushCycle && now - lastFlushAt < S.flushIntervalMs && dirty < flushCap && !retirePending) return;
    if (!admits("MAINTENANCE")) {
      if (now - lastFlushAt < S.flushMaxDeferMs) {
        bump("deferred.FLUSH_GOVERNOR");
        return;
      }
      bump("flushForced");
    }
    flushCycle = true;
    const r = flushSlice(now);
    if (r.ok && pilots.dirtyCount() === 0 && !retirePending && !corpsFlushPending(now)
      && (!marketDue() || r.sales === 0)) {
      flushCycle = false;
      lastFlushAt = now;
    }
  }

  function dockedPermille() {
    return Math.floor((pilots.stateCount(STATE.DOCKED) * 1000) / Math.max(1, pilots.size()));
  }

  const nearFirstOn = near !== null && S.nearFirst.enabled === true;
  const nearScan = nearFirstOn ? createNearScan({ pilots, near, size: S.nearFirst.maxScanPerPass,
    skip: (id) => (live !== null && live.isOwned(id)) || (groups !== null && groups.isMember(id)) }) : null;

  function nearFirstPass(now, t0, budgetMs) {
    const due = safeCall(() => nearScan.collectDue(now), 0);
    let events = 0;
    for (let i = 0; i < due; i += 1) {
      if (routeStarved || events >= S.maxEventsPerPass || nowMs() - t0 >= budgetMs) break;
      const id = nearScan.idAt(i);
      if (pilots.dueOf(id) > now || (live && live.isOwned(id)) || (groups && groups.isMember(id))) continue;
      step(id, now);
      events += 1;
    }
    bump("nearFirstEvents", events);
    return events;
  }

  function governorModeOf() {
    const governor = typeof deps.getGovernor === "function" ? safeCall(deps.getGovernor) : null;
    const policy = governor && typeof governor.getPolicy === "function" ? safeCall(() => governor.getPolicy()) : null;
    return policy && typeof policy.mode === "string" ? policy.mode : "none";
  }

  function runPass(now) {
    if (state !== "running" || stopped) return { ok: false, reason: stopped ? "stopped" : state };
    const t0 = nowMs();
    let events = 0;
    if (hubSource) safeCall(() => hubSource.refresh(now, table.hubIds));
    if (near) safeCall(() => near.refresh());
    if (groups) groups.beginPass();
    const budget = passBudgetOf({ admitted: admits("OPERATIONAL"), maxPassMs: S.maxPassMs,
      trickleMsPerSec: S.governorTrickleMsPerSec, trickleMaxPassMs: S.governorTrickleMaxPassMs,
      sinceLastPassMs: lastPassAt === null ? S.passIntervalMs : now - lastPassAt });
    let loopMs = 0;
    if (budget.mode === "HELD") {
      bump("deferred.GOVERNOR");
    } else {
      routesLeft = S.maxRoutesPerPass;
      routeMsLeft = S.maxRouteMsPerPass;
      routeStarved = false;
      routeSearched = false;
      const first = queue.peek();
      headLagMs = first && first.dueAtMs <= now ? now - first.dueAtMs : 0;
      if (rookieOn) reequipLeft = lossCover.reequipPerPass;
      if (nearFirstOn) events += nearFirstPass(now, t0, budget.budgetMs);
      while (!routeStarved && events < S.maxEventsPerPass && nowMs() - t0 < budget.budgetMs) {
        const head = queue.peek();
        if (!head || head.dueAtMs > now) break;
        step(head.payload, now);
        events += 1;
      }
      if (events > 0) loopMs = Math.max(0, nowMs() - t0);
      if (budget.mode === "TRICKLE") {
        bump("governorTrickle");
        bump("trickleEvents", events);
      }
    }
    eventsTotal += events;
    if (live) {
      safeCall(() => live.expire(now));
      metric("gauge", "population.liveOwned", live.size());
    }
    if (worldCtx && worldCtx.pending(now)) {
      if (admits("STRATEGIC")) safeCall(() => worldCtx.step(now));
      else bump("deferred.CONTEXT_GOVERNOR");
    }
    if (corpsActive && corps.pending(now)) {
      if (admits("STRATEGIC")) safeCall(() => corps.step(now));
      else bump("deferred.CORPS_GOVERNOR");
    }
    if (alliancesActive && alliances.pending(now)) {
      if (admits("STRATEGIC")) safeCall(() => alliances.step(now));
      else bump("deferred.ALLIANCES_GOVERNOR");
    }
    if (identities !== null && corpsActive) safeCall(() => identities.tick(now));
    if (corpsActive && fightOn && corps.opsPending()) {
      if (admits("STRATEGIC")) safeCall(() => corps.drainOps(now));
      else bump("deferred.CORPS_GOVERNOR");
    }
    if (near && admits("LIVE")) safeCall(() => near.prewarmPass(now));
    if (near) {
      const c = near.counts();
      metric("gauge", "population.near", c.near);
      metric("gauge", "population.live", c.live);
    }
    const head = queue.peek();
    const lagMs = head && head.dueAtMs <= now ? now - head.dueAtMs : 0;
    if (S.lagWarnMs > 0 && lagMs > S.lagWarnMs) {
      if (!lagWarned) {
        lagWarned = true;
        bump("lagWarn");
        logger.log(`population: queue lag ${Math.round(lagMs / 60000)} min above ${Math.round(S.lagWarnMs / 60000)} min`
          + ` (mode ${budget.mode}, governor ${governorModeOf()})`);
      }
    } else {
      lagWarned = false;
    }
    const ms = Math.max(0, nowMs() - t0);
    if (inWarmup()) metric("observe", "population.warmupPassMs", ms);
    else metric("observe", "population.passMs", ms);
    if (events > 0) {
      metric("count", "population.events", events);
      metric("gauge", "population.eventUs", Math.round((loopMs * 1000) / events));
    }
    metric("gauge", "population.lagMs", lagMs);
    metric("gauge", "population.queue", queue.size);
    metric("gauge", "population.pilots", pilots.size());
    metric("gauge", "population.dockedPermille", dockedPermille());
    if (groups) {
      metric("gauge", "population.groups", groups.size());
      metric("gauge", "population.groupMembers", groups.members());
    }
    if (lifecycle) metric("gauge", "population.away", pilots.stateCount(STATE.AWAY));
    if (walletOn) metric("gauge", "lossReplacement.population.walletSum", walletStats.sum);
    if (careerOn) {
      metric("gauge", "population.rookies", lifecycle.careerCount(1));
      metric("gauge", "population.veterans", lifecycle.careerCount(4));
    }
    if (slowLog.isSlow(ms)) slowLog.log(`population: slow pass ${Math.round(ms * 100) / 100}ms events=${events}`);
    flushStep(now);
    metric("gauge", "population.dirty", pilots.dirtyCount());
    lastPass = Object.freeze({ events, ms, lagMs, mode: budget.mode });
    lastPassAt = now;
    return { ok: true, events };
  }

  function stop() {
    if (stopped) return { ok: true, flushed: 0 };
    stopped = true;
    if (hubSource) hubSource.stop();
    if (live) live.clear();
    if (memoryProbe) {
      const probe = memoryProbe;
      memoryProbe = null;
      safeCall(() => probe.unregister());
    }
    let flushed = 0;
    try {
      if (state === "running") {
        const now = clock.now();
        if (econOn && corpsActive) safeCall(() => corps.settleAll());
        while (pilots.dirtyCount() > 0 || retirePending || corpsFlushPending(now) || marketDue()) {
          const r = flushSlice(now);
          if (!r.ok && r.detached === true) continue;
          if (!r.ok) break;
          flushed += r.rows;
          if (r.rows === 0 && r.sales === 0 && pilots.dirtyCount() === 0 && !retirePending
            && !corpsFlushPending(now)) break;
        }
      }
    } catch (err) {
      logger.log(`population: final flush threw - ${messageOf(err)}`);
    }
    const mw = marketWriter;
    if (mw !== null && typeof mw.stop === "function") safeCall(() => mw.stop());
    state = "stopped";
    return { ok: true, flushed };
  }

  function viewOf(p) {
    const warm = near ? near.viewOf(p.pilotId, p.flags) : null;
    return Object.freeze({ pilotId: p.pilotId, systemId: p.systemId, prevId: p.prevId, destId: p.destId,
      homeId: p.homeId, shipTypeId: p.shipTypeId, archetype: S_.nameOf(S_.ARCHETYPE_NAMES, p.archetype),
      intent: S_.nameOf(S_.INTENT_NAMES, p.intent), state: S_.nameOf(S_.STATE_NAMES, p.state), seq: p.seq,
      sinceAt: p.sinceAt, dueAt: p.dueAt, ...(warm ? { near: warm } : {}),
      ...(groups && p.groupId > 0 ? { groupId: p.groupId } : {}),
      ...(lifecycle ? { gen: p.gen, career: S_.nameOf(CAREER_NAMES, p.career) } : {}),
      ...(careerOn ? { xp: p.xp, wealth: p.wealth } : {}),
      ...(walletOn ? { isk: p.isk } : {}) });
  }

  function getStatus() {
    return Object.freeze({ state, ...(lastError ? { lastError } : {}), size: S.size, loaded, queue: queue.size,
      dirty: pilots.dirtyCount(),
      byState: Object.freeze(Object.fromEntries(S_.STATE_NAMES.map((n, i) => [n, pilots.stateCount(i + 1)])
        .filter(([n]) => lifecycle !== null || n !== "AWAY"))),
      lastPass, lastFlush, eventsTotal, counters: Object.freeze({ ...counters }),
      ...(near ? { near: near.status() } : {}), ...(live ? { liveOwned: live.size() } : {}),
      ...(worldCtx ? { context: worldCtx.status() } : {}), activeLife: activeLifeStatus(),
      standings: standingsStatus(), ...(corpsWanted ? { corps: corpsStatus() } : {}),
      ...(alliancesWanted ? { alliances: alliancesStatus() } : {}),
      ...(identities !== null ? { identities: identities.status() } : {}),
      ...(groups ? { groups: groups.getStatus() } : {}),
      ...(hullCounts ? { hulls: hullsStatus() } : {}),
      ...(walletOn ? { wallets: walletsStatus() } : {}),
      ...(lifecycle ? { lifecycle: lifecycle.status() } : {}),
      ...(registryOn ? { registry: registryStatus() } : {}),
      ...(hubSource ? { hubs: hubSource.status() } : {}) });
  }

  function registryStatus() {
    if (writer !== null) return Object.freeze({ attached: true, ...safeCall(() => writer.status(), {}) });
    return Object.freeze({ attached: false, reason: writerDetail });
  }

  function corpsStatus() {
    if (corpsActive) return corps.getStatus();
    const reason = !corpsOn ? (S.standings && S.standings.enabled === true ? "NO_NAME_GENERATOR" : "NO_STANDINGS")
      : state === "running" ? "NO_STANDING_TABLES" : "NOT_LOADED";
    return Object.freeze({ enabled: false, reason });
  }

  function alliancesStatus() {
    if (alliancesActive) return alliances.getStatus();
    return Object.freeze({ enabled: false, reason: !alliancesOn ? "NO_CORPS" : "NOT_LOADED" });
  }

  function standingsStatus() {
    return Object.freeze({ enabled: standingsOn === true, active: standings !== null && worldCtx !== null,
      profiles: standingTables ? standingTables.P : 0, factions: standingTables ? standingTables.F : 0,
      ...(standingsOn && standingsReason ? { reason: standingsReason }
        : standingsOn && standings && !worldCtx ? { reason: "NO_CONTEXT" } : {}) });
  }

  function standingCensus() {
    if (!standingsOn || !standings || state !== "running") return null;
    if (!censusCache) {
      censusCache = standings.census(S.size, S.standings.panelTopProfiles);
      metric("observe", "population.standingCensusMs", censusCache.ms);
    }
    return censusCache;
  }

  function activeLifeStatus() {
    const enabled = activeLife === true;
    const target = Number.isSafeInteger(S.activeLife && S.activeLife.targetDockedPermille)
      ? S.activeLife.targetDockedPermille : null;
    const docked = dockedPermille();
    return Object.freeze({ enabled, dockedPermille: docked, targetDockedPermille: target,
      dockedOverTarget: target !== null && docked > target });
  }

  function systemNameOf(systemId) {
    if (!(systemId > 0) || !graph || typeof graph.getSystem !== "function") return null;
    const sys = safeCall(() => graph.getSystem(systemId));
    return sys && typeof sys.name === "string" ? sys.name : null;
  }

  function corpsPanel(topN) {
    if (state !== "running" || stopped) return { ok: false, reason: "NOT_RUNNING" };
    if (!corpsActive) return { ok: false, reason: "CORPS_OFF" };
    const cap = S.corps.observer && Number.isSafeInteger(S.corps.observer.topN) ? S.corps.observer.topN : 1;
    const n = Math.min(Math.max(1, Number.isSafeInteger(topN) ? topN : 1), Math.max(1, cap));
    const st = corps.getStatus();
    const ops = corps.opsStatus();
    const allianceTicker = new Map();
    const tickerOf = (allianceId) => {
      if (!alliancesActive || !(allianceId > 0)) return null;
      if (!allianceTicker.has(allianceId)) {
        const row = alliances.affiliationRowOf(allianceId);
        allianceTicker.set(allianceId, row ? row.ticker : null);
      }
      return allianceTicker.get(allianceId);
    };
    const top = corps.panelRows(n).map((r) => Object.freeze({ ...r, allianceTicker: tickerOf(r.allianceId),
      opsSystemName: r.opsSystemId > 0 ? systemNameOf(r.opsSystemId) : null }));
    const claims = top.filter((r) => r.opsState === "HOLDING").map((r) => Object.freeze({ corpId: r.corpId,
      name: r.name, ticker: r.ticker, systemId: r.opsSystemId, systemName: r.opsSystemName, opsSince: r.opsSince }));
    let alliancesOut = null;
    if (alliancesActive) {
      const ast = alliances.getStatus();
      const rows = alliances.panelRows(n);
      alliancesOut = Object.freeze({ open: ast.open, naps: ast.naps, wars: ast.wars, isk: ast.isk,
        top: rows.alliances,
        relations: Object.freeze(rows.relations.map((r) => Object.freeze({ ...r, aTicker: tickerOf(r.a),
          bTicker: tickerOf(r.b) }))) });
    }
    const totals = corps.economyStatus();
    return { ok: true,
      corps: Object.freeze({ open: st.open, members: st.members, goals: totals && totals.goals ? totals.goals : null,
        ops: ops ? ops.states : null, top: Object.freeze(top) }),
      alliances: alliancesOut, claims: Object.freeze(claims), totals };
  }

  function slotIdentityOf(r) {
    const v = alliances.view(r.allianceId);
    const name = v && typeof v.name === "string" ? v.name : "";
    let evejsAllianceId = 0;
    let evejsCorporationId = 0;
    if (r.active && identities !== null) {
      evejsAllianceId = safeCall(() => identities.allianceIdentityOf(r.allianceId), 0) || 0;
      evejsCorporationId = safeCall(() => identities.allianceExecutorCorporationOf(r.allianceId), 0) || 0;
      if (!(evejsAllianceId > 0) || !(evejsCorporationId > 0)) {
        evejsAllianceId = 0;
        evejsCorporationId = 0;
      }
    }
    return { name, evejsAllianceId, evejsCorporationId };
  }

  function allianceFactionStats() {
    if (state !== "running" || stopped) return { ok: false, reason: "POPULATION_NOT_RUNNING" };
    if (!alliancesActive) return { ok: false, reason: "ALLIANCES_OFF" };
    const out = alliances.factionRows().map((r) => {
      const holding = [];
      for (const corpId of r.members) {
        const c = corps.corp(corpId);
        if (c && c.opsState === OPS_STATE.HOLDING && c.opsSystemId > 0) holding.push(c.opsSystemId);
      }
      const exec = r.executorCorpId > 0 ? corps.corp(r.executorCorpId) : null;
      return Object.freeze({ allianceId: r.allianceId, state: r.active ? "ACTIVE" : "DISSOLVED", pilots: r.pilots,
        corps: r.corps, isk: r.isk, foundedAt: r.foundedAt, factionId: r.factionId, factionGen: r.factionGen,
        factionOpen: r.factionOpen, refundGen: r.refundGen, executorRegionId: exec && exec.regionId > 0 ? exec.regionId : 0,
        holdingSystemIds: Object.freeze([...new Set(holding)].sort((a, b) => a - b)),
        ...(r.factionId !== 0 ? slotIdentityOf(r) : {}) });
    });
    return { ok: true, state: "running", alliances: Object.freeze(out) };
  }

  function setAllianceFaction(allianceId, factionId, gen, open) {
    if (state !== "running" || stopped) return { ok: false, reason: "POPULATION_NOT_RUNNING" };
    if (!alliancesActive) return { ok: false, reason: "ALLIANCES_OFF" };
    return alliances.setFaction(allianceId, factionId, gen, open);
  }

  function offerRefund(allianceId, gen, isk) {
    if (state !== "running" || stopped) return { ok: false, reason: "POPULATION_NOT_RUNNING" };
    if (!alliancesActive) return { ok: false, reason: "ALLIANCES_OFF" };
    return alliances.offerRefund(allianceId, gen, isk);
  }

  function setFactionWriter(w) {
    if (w === null) {
      factionWriter = null;
      return { ok: true, attached: false };
    }
    if (!alliancesOn || AF === null) return { ok: false, reason: "ALLIANCE_FACTIONS_OFF" };
    if (!w || typeof w.writeInTx !== "function" || typeof w.status !== "function"
      || typeof w.committed !== "function") {
      return { ok: false, reason: "INVALID_WRITER" };
    }
    factionWriter = w;
    return { ok: true, attached: true };
  }

  function setMarketWriter(w) {
    if (w === null) {
      if (marketWriter !== null) burnSales("DETACHED");
      marketWriter = null;
      return { ok: true, attached: false };
    }
    if (MK === null) return { ok: false, reason: "MARKET_OFF" };
    if (!w || typeof w.writeInTx !== "function" || typeof w.status !== "function"
      || typeof w.committed !== "function") {
      return { ok: false, reason: "INVALID_WRITER" };
    }
    marketWriter = w;
    return { ok: true, attached: true };
  }

  function topSystems(limit) {
    const all = [];
    pilots.forEachSystem((systemId, count) => {
      if (systemId !== 0) all.push([systemId, count]);
    });
    all.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    return all.slice(0, Math.max(0, limit)).map(([systemId, count]) => ({ systemId, count,
      archetypes: Array.from(pilots.archetypeCountsIn(systemId, new Int32Array(S_.ARCHETYPE_NAMES.length + 1))
        .subarray(1)),
      tier: near ? near.tierOf(systemId) : "FAR" }));
  }

  return Object.freeze({
    boot, runPass, stop, getStatus,
    whenReady: () => ready,
    isStopped: () => stopped,
    countIn: (systemId) => pilots.countIn(Number(systemId)),
    listIn(systemId, limit) {
      const n = Number.isSafeInteger(limit) && limit > 0 ? limit : LIST_DEFAULT_LIMIT;
      return Object.freeze(pilots.listIn(Number(systemId), n).map((id) => viewOf(pilots.get(id))));
    },
    localIdsIn(systemId, limit) {
      if (state !== "running" || stopped || !Number.isSafeInteger(limit) || limit <= 0) return EMPTY_LIST;
      const sys = Number(systemId);
      const ids = Object.freeze(pilots.localIdsIn(sys, limit, localFilterIn(sys)));
      if (ids.length === 0) lastLocal.delete(sys);
      else lastLocal.set(sys, ids);
      return ids;
    },
    dockedGuestsAt,
    localStateOf(pilotId) {
      if (state !== "running" || stopped || !Number.isSafeInteger(pilotId) || !pilots.has(pilotId)) return null;
      const name = S_.nameOf(S_.STATE_NAMES, pilots.stateOf(pilotId));
      return name === null ? null : Object.freeze({ state: name, owned: isLiveOwned(pilotId) });
    },
    pilot(pilotId) {
      const p = pilots.get(Number(pilotId));
      return p ? viewOf(p) : null;
    },
    identityKeyOf(pilotId) {
      if (state !== "running" || stopped || !Number.isSafeInteger(pilotId) || pilotId <= 0) return 0;
      return pilots.has(pilotId) ? identityOf(pilotId) : 0;
    },
    tierOf: (systemId) => (near ? near.tierOf(systemId) : "FAR"),
    arrivalsInto: (systemId, sinceMs, limit) => (near ? near.arrivalsInto(systemId, sinceMs, limit) : EMPTY_LIST),
    onTierChange: (cb) => (near ? near.onTierChange(cb) : { ok: false, reason: "NEAR_DISABLED" }),
    topSystems,
    corpsPanel: (topN) => safeCall(() => corpsPanel(topN), { ok: false, reason: "NOT_RUNNING" }),
    allianceFactionStats: () => safeCall(allianceFactionStats, { ok: false, reason: "POPULATION_NOT_RUNNING" }),
    bindFaction: (allianceId, factionId, gen, open) => safeCall(() => setAllianceFaction(allianceId, factionId, gen,
      open), { ok: false, reason: "POPULATION_NOT_RUNNING" }),
    offerRefund: (allianceId, gen, isk) => safeCall(() => offerRefund(allianceId, gen, isk),
      { ok: false, reason: "POPULATION_NOT_RUNNING" }),
    setFactionWriter: (w) => safeCall(() => setFactionWriter(w), { ok: false, reason: "POPULATION_NOT_RUNNING" }),
    setMarketWriter: (w) => safeCall(() => setMarketWriter(w), { ok: false, reason: "POPULATION_NOT_RUNNING" }),
    noteHullPurchase: (spec) => safeCall(() => noteHullPurchase(spec), { ok: false, reason: "POPULATION_NOT_RUNNING" }),
    pendingSales: () => sales.length,
    regionOfSystem: (systemId) => (Number.isSafeInteger(systemId) ? regionOfSystem(systemId) : -1),
    unbindFaction: (allianceId) => safeCall(() => setAllianceFaction(allianceId, 0, 0),
      { ok: false, reason: "POPULATION_NOT_RUNNING" }),
    corpsNewsAfter(afterSeq, limit) {
      if (newsFeed === null) return { ok: false, reason: "NEWS_FEED_OFF" };
      if (state !== "running" || stopped) return { ok: false, reason: "NOT_RUNNING" };
      return safeCall(() => ({ ok: true, ...newsFeed.listAfter(afterSeq, limit) }),
        { ok: false, reason: "NOT_RUNNING" });
    },
    standingCensus,
    standings: () => standings,
    corps: () => (corpsActive ? corps : null),
    identities: () => identities,
    identityCharacterIds: () => (identities !== null && state === "running" && !stopped
      ? identities.identityCharacterIds() : EMPTY_LIST),
    listAffiliations(afterPilotId, limit, needName) {
      if (state !== "running" || stopped) return { ok: false, reason: "NOT_RUNNING" };
      if (!Number.isSafeInteger(limit) || limit < 1) return { ok: false, reason: "INVALID_INPUT" };
      try {
        const after = Number.isSafeInteger(afterPilotId) && afterPilotId > 0 ? afterPilotId : 0;
        const rows = [];
        let id = after + 1;
        for (; id <= pilots.capacity && rows.length < limit; id += 1) {
          if (!pilots.has(id)) continue;
          const key = identityOf(id);
          const row = { pilotId: id, identityKey: key, corpId: pilots.corpOf(id), homeSystemId: pilots.homeOf(id) };
          if (typeof needName !== "function" || needName(key) !== false) row.name = displayNameOf(worldSeed, key);
          rows.push(Object.freeze(row));
        }
        return { ok: true, rows, nextAfter: id - 1, done: id > pilots.capacity };
      } catch (err) {
        return { ok: false, reason: "LIST_FAILED", detail: messageOf(err) };
      }
    },
    listAffiliationCorps(afterCorpId, limit) {
      if (state !== "running" || stopped) return { ok: false, reason: "NOT_RUNNING" };
      if (!Number.isSafeInteger(limit) || limit < 1) return { ok: false, reason: "INVALID_INPUT" };
      const after = Number.isSafeInteger(afterCorpId) && afterCorpId > 0 ? afterCorpId : 0;
      if (!corpsActive) return { ok: true, rows: [], nextAfter: after, done: true };
      try {
        return { ok: true, ...corps.listForAffiliation(after, limit) };
      } catch (err) {
        return { ok: false, reason: "LIST_FAILED", detail: messageOf(err) };
      }
    },
    liveCandidatesIn(systemId, sinceMs, limit, acceptHull) {
      if (!live || state !== "running" || stopped) return EMPTY_LIST;
      return safeCall(() => live.candidatesIn(systemId, sinceMs, limit, acceptHull), EMPTY_LIST);
    },
    liveGroupOf(leaderId, systemId, now) {
      if (state !== "running" || stopped) return { ok: false, reason: "NOT_RUNNING" };
      if (!live) return { ok: false, reason: "LIVE_DISABLED" };
      if (!groupLive) return { ok: false, reason: "OFF" };
      return safeCall(() => live.groupOf(leaderId, systemId, now), { ok: false, reason: "NOT_RUNNING" });
    },
    releaseGroupMember(memberId, leaderId, token, now) {
      if (!live || !groupLive || state !== "running" || stopped) return { ok: true, applied: false };
      return safeCall(() => live.releaseMember(memberId, leaderId, token, now), { ok: true, applied: false });
    },
    claimLive(pilotId, systemId, now) {
      if (state !== "running" || stopped) return { ok: false, reason: "NOT_RUNNING" };
      if (!live) return { ok: false, reason: "LIVE_DISABLED" };
      return safeCall(() => live.claim(pilotId, systemId, now), { ok: false, reason: "NOT_RUNNING" });
    },
    gankCandidatesIn(systemId, opts) {
      return safeCall(() => gankCandidatesIn(systemId, opts), EMPTY_LIST);
    },
    liveGankViewOf(pilotId, systemId, opts) {
      return safeCall(() => liveGankViewOf(pilotId, systemId, opts), { ok: false, reason: "NOT_RUNNING" });
    },
    killVirtual(pilotId, systemId, expectedSeq, now) {
      try {
        return killVirtual(pilotId, systemId, expectedSeq, now);
      } catch (err) {
        return { ok: false, reason: "ERROR", detail: messageOf(err) };
      }
    },
    releaseLive(pilotId, token, outcome, now) {
      if (!S_.LIVE_OUTCOMES.includes(outcome)) return { ok: false, reason: "BAD_OUTCOME" };
      if (!live || state !== "running" || stopped) return { ok: true, applied: false };
      return safeCall(() => live.release(pilotId, token, outcome, now), { ok: true, applied: false });
    },
  });
}

module.exports = { createPopulationService, passBudgetOf, createNearScan, localFilterOf, dockedGuestsOf };
