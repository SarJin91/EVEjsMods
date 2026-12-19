"use strict";

const { DeadlineQueue } = require("../../scheduler/deadlineQueue");
const { createRng, deriveSeed } = require("../../util/rng");
const { MEMORY_ESTIMATE, BANDS, ARCHETYPE, STATE } = require("../schema");
const { CORP_STATE, CORP_NAME_ID_OFFSET, NAME_ARCHETYPE_OF_FOCUS, CORP_REC_BYTES, EXTRA_ENTRY_BYTES,
  SIZE_TIER_NAMES, OPS_STATE, OPS_STATE_NAMES, OPS_CLASS, isOpsOpen, GOAL, GOAL_NAMES,
  ECON_HULL_CLASSES } = require("./schema");
const rules = require("./rules");
const { createCorpEconomy, economyFieldsOf } = require("./economy");
const faction = require("./faction");
const { hullClassOf, rookieOf, ledgerHullOf } = require("../data/hullPools");
const lossCover = require("./lossCover");
const { createRegionPrices } = require("./regionPrices");
const walletRules = require("../wallet");
const { ACTOR, ALL_HULLS, DAY_MS, MAX_ISK } = require("../../lossReplacement/schema");
const { buildRegionAdjacency, regionsWithin } = require("../../graph/regionAdjacency");
const { distancesFrom } = require("../../graph/jumpReach");
const { taxOf } = require("../alliances/rules");
const { ESCROW_HULL_CLASSES } = require("../alliances/schema");
const { NEWS_EVENT } = require("../newsFeed");

const OPS_EVENT_COUNTER = Object.freeze({ DEPLOYED: "corps.ops.deployed", CLAIMED: "corps.ops.claimed",
  CLAIM_LOST: "corps.ops.claimLost", WITHDRAWN: "corps.ops.withdrawn" });
const NULLSEC = "nullsec";

const TARGET_BYTES = 8;
const OUTBOX_ENTRY_BYTES = 64;
const EMPTY_REACH = new Int32Array(0);

const keyOf = (corpId) => `c:${corpId}`;
const intOf = (v) => (Number.isSafeInteger(v) ? v : 0);
const nameKeyOf = (name) => String(name).trim().toLowerCase();
const lossFieldsOf = (row) => {
  const r = row && typeof row === "object" ? row : {};
  return { insUntil: Math.max(0, intOf(r.insUntil)), insPremiums: Math.max(0, intOf(r.insPremiums)),
    insPayouts: Math.max(0, intOf(r.insPayouts)), brokeReviews: Math.max(0, intOf(r.brokeReviews)),
    endReason: Math.max(0, intOf(r.endReason)) };
};
const validName = (g) => g && typeof g.name === "string" && g.name.length >= 1 && g.name.length <= 50
  && typeof g.ticker === "string" && g.ticker.length >= 2 && g.ticker.length <= 5;

function createCorpsService(deps) {
  const C = deps.S.corps;
  const worldSeed = deps.worldSeed;
  const pilots = deps.pilots;
  const standings = deps.standings;
  const bump = typeof deps.bump === "function" ? deps.bump : () => {};
  const metric = typeof deps.metric === "function" ? deps.metric : () => {};
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => 0;
  const activity = deps.activity && typeof deps.activity.isActive === "function"
    && typeof deps.activity.isEligible === "function" ? deps.activity : null;
  const compactAt = activity && Number.isSafeInteger(activity.compactAt) && activity.compactAt > 0
    ? activity.compactAt : Infinity;
  const orgNames = deps.orgNames && typeof deps.orgNames.reserve === "function"
    && typeof deps.orgNames.release === "function" ? deps.orgNames : null;
  const orgNameTaken = typeof deps.orgNameTaken === "function" ? deps.orgNameTaken : null;
  const allianceProjection = deps.allianceProjection === true;

  const queue = new DeadlineQueue();
  const corps = new Map();
  const members = new Map();
  const nameKeys = new Set();
  const dirty = new Set();
  const recruitCursor = new Map();
  let dissolvedQueue = [];
  let byHomeRegion = new Map();
  let regionBytes = 0;
  let foundCursor = 1;
  let nextFoundingAt = 0;
  let maxIdSeen = 0;
  let persistedTop = 0;
  let open = 0;
  let totalMembers = 0;
  let loaded = false;
  let lastStep = Object.freeze({ founded: 0, reviewed: 0, foundScans: 0, maxReviewScans: 0, ms: 0 });
  const extraByRegion = new Map();
  let extraCount = 0;
  let compactions = 0;
  const tiersOn = C.sizeTiers && C.sizeTiers.enabled === true;
  const reachCursor = new Map();
  let reach = new Map();
  let reachSet = new Map();
  let reachBytes = 0;
  let reachReason = null;
  let pool = null;
  const homeOn = C.home && C.home.enabled === true;
  const opsOn = C.ops && C.ops.enabled === true;
  const deployCodes = opsOn ? new Set(C.ops.deployArchetypes.map((name) => ARCHETYPE[name])) : null;
  const crowd = new Map();
  const opsTarget = new Map();
  const presenceOf = new Map();
  const cands = new Map();
  let candsBytes = 0;
  let nearBorder = null;
  let holding = 0;
  let opsReason = null;
  const fightOn = opsOn && C.ops.fight && C.ops.fight.enabled === true;
  const podMember = fightOn && typeof deps.podMember === "function" ? deps.podMember : null;
  const reportKill = fightOn && typeof deps.reportKill === "function" ? deps.reportKill : null;
  const outbox = [];
  let lastRefusal = null;
  const factionOn = C.economy && C.economy.enabled === true && C.smallFaction && C.smallFaction.enabled === true;
  const buyerOn = factionOn && deps.mineralBuyer === true;
  const SF = !factionOn ? null : buyerOn ? Object.freeze({ ...C.smallFaction, mineralBuyer: true }) : C.smallFaction;
  const onHullPurchase = typeof deps.onHullPurchase === "function" ? deps.onHullPurchase : null;
  const notePurchase = onHullPurchase === null ? null : (rec, k, units, unitIsk) => {
    try {
      onHullPurchase({ corpId: rec.corpId, regionId: rec.regionId, homeId: rec.homeId, k, units, unitIsk });
    } catch (_err) {
      metric("count", "population.corps.econ.purchaseNoteFailed", 1);
    }
  };
  const econ = C.economy && C.economy.enabled === true
    ? createCorpEconomy({ E: C.economy, bump, getTable: deps.getTable, reshipNow: factionOn,
      ...(notePurchase !== null ? { onPurchase: notePurchase } : {}),
      ...(deps.survival ? { survival: deps.survival } : {}) }) : null;
  const regionPrices = econ !== null && deps.prices && typeof deps.prices.getPrices === "function"
    ? createRegionPrices({ hullIskCost: C.economy.hullIskCost, faction: SF, getPrices: deps.prices.getPrices,
      maxCachedRegions: deps.prices.maxCachedRegions, onFallback: () => metric("count", "prices.fallback", 1) })
    : null;
  const hullCostsOf = (regionId) => (regionPrices === null ? C.economy.hullIskCost
    : regionPrices.hullCostsOf(regionId));
  const settleCostsOf = (rec) => (regionPrices === null || factionOn || !econ.hasReships(rec.corpId) ? undefined
    : regionPrices.hullCostsOf(rec.regionId));
  const shipOf = typeof pilots.shipOf === "function" ? pilots.shipOf : () => 0;
  const classCounts = factionOn ? new Int32Array(ECON_HULL_CLASSES) : null;
  const allianceHook = typeof deps.alliance === "function" ? deps.alliance : () => null;
  const onDissolved = typeof deps.onDissolved === "function" ? deps.onDissolved : () => {};
  const onEnded = typeof deps.onEnded === "function" ? deps.onEnded : null;
  const onEvent = typeof deps.onEvent === "function" ? deps.onEvent : null;
  const hullDeltaMin = onEvent !== null && factionOn && Number.isSafeInteger(C.newsHullDeltaMin)
    && C.newsHullDeltaMin >= 1 ? C.newsHullDeltaMin : 0;
  const hullBase = new Map();
  const LC = factionOn && deps.lossCover && typeof deps.lossCover === "object" ? deps.lossCover : null;
  const insOn = LC !== null && LC.insuranceEnabled === true;
  const rookieOn = LC !== null && LC.noFreeHulls === true;
  const bankOn = LC !== null && LC.bankruptcyEnabled === true;
  const coverPool = insOn ? lossCover.createPoolState(LC.insurance) : null;
  const coverBlocked = LC !== null && typeof LC.insuranceBlocked === "function" ? LC.insuranceBlocked : () => false;
  let poolDetached = false;
  const noteLedgerRow = LC !== null && typeof deps.noteLedger === "function" ? deps.noteLedger : null;
  const coverCounts = LC !== null ? { premiums: 0, payouts: 0, payoutUnpaid: 0, rookie: 0, reequipped: 0, bankrupt: 0 }
    : null;

  function ledger(regionId, hull, now, fields) {
    if (noteLedgerRow === null || !Number.isSafeInteger(now) || now < 0) return;
    try {
      noteLedgerRow({ day: Math.floor(now / DAY_MS), actor: ACTOR.POPULATION, regionId: Math.max(0, intOf(regionId)),
        hull, ...fields });
    } catch (_err) {
    }
  }

  function pendingOf(rec) {
    if (!rec.insPending) rec.insPending = lossCover.emptyPending();
    return rec.insPending;
  }

  function homeFactionOf(rec) {
    try {
      const g = graphOf();
      const sys = g && typeof g.getSystem === "function" ? g.getSystem(rec.homeId) : null;
      return sys && Number.isSafeInteger(sys.factionId) ? sys.factionId : 0;
    } catch (_err) {
      return 0;
    }
  }

  function emit(e) {
    try {
      onEvent(e);
    } catch (_err) {
    }
  }

  function noteHulls(rec, now) {
    let total = 0;
    for (const n of rec.hulls) total += n;
    const base = hullBase.get(rec.corpId);
    hullBase.set(rec.corpId, total);
    if (base === undefined || Math.abs(total - base) < hullDeltaMin) return;
    emit({ key: `pch:${rec.corpId}:${rec.seq}`, kind: total > base ? NEWS_EVENT.HULLS_UP : NEWS_EVENT.HULLS_DOWN,
      at: now, a: rec.name, n: Math.abs(total - base), m: total });
  }

  function payTax(rec, earned) {
    if (!(rec.allianceId > 0) || !(earned > 0)) return;
    const hook = allianceHook();
    if (!hook || typeof hook.credit !== "function") return;
    const tax = taxOf(earned, rec.isk, hook.taxPermille);
    if (!(tax > 0) || hook.credit(rec.allianceId, rec.corpId, tax) !== true) return;
    rec.isk -= tax;
    rec.iskToAlliance += tax;
    bump("alliances.econ.tax", tax);
  }

  function regionOf(homeId) {
    const table = deps.getTable();
    const i = table && table.indexOf ? table.indexOf.get(homeId) : undefined;
    return i !== undefined ? table.regionId[i] : 0;
  }

  function touch(rec) {
    if (dirty.has(rec.corpId)) return;
    rec.version += 1;
    dirty.add(rec.corpId);
  }

  function schedule(rec) {
    queue.schedule(keyOf(rec.corpId), rec.nextAt, rec.corpId);
  }

  function corplessPermille() {
    const size = pilots.size();
    return size > 0 ? Math.floor(((size - totalMembers) * 1000) / size) : 0;
  }

  function lowestOf(set) {
    let min = 0;
    for (const id of set) if (min === 0 || id < min) min = id;
    return min;
  }

  function countActive(set) {
    let n = 0;
    for (const id of set) if (activity.isActive(id)) n += 1;
    return n;
  }

  function load(rows, now) {
    corps.clear();
    members.clear();
    nameKeys.clear();
    dirty.clear();
    recruitCursor.clear();
    reachCursor.clear();
    hullBase.clear();
    queue.clear();
    dissolvedQueue = [];
    open = 0;
    totalMembers = 0;
    maxIdSeen = 0;
    extraByRegion.clear();
    extraCount = 0;
    if (econ) econ.clear();
    if (coverPool !== null) coverPool.reset();
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row || !Number.isSafeInteger(row.corpId) || row.corpId <= 0 || corps.has(row.corpId)) continue;
      const rec = { ...row, opsSystemId: intOf(row.opsSystemId), opsState: intOf(row.opsState),
        opsSince: intOf(row.opsSince), opsProgress: intOf(row.opsProgress), ...economyFieldsOf(row),
        allianceId: Math.max(0, intOf(row.allianceId)), iskToAlliance: Math.max(0, intOf(row.iskToAlliance)),
        goal: faction.goalOf(row.goal), goalSince: Math.max(0, intOf(row.goalSince)), ...lossFieldsOf(row) };
      corps.set(rec.corpId, rec);
      nameKeys.add(nameKeyOf(rec.name));
      if (rec.corpId > maxIdSeen) maxIdSeen = rec.corpId;
      if (rec.state === CORP_STATE.ACTIVE) {
        members.set(rec.corpId, new Set());
        open += 1;
      } else {
        dissolvedQueue.push(rec);
      }
    }
    persistedTop = maxIdSeen;
    dissolvedQueue.sort((a, b) => a.endedAt - b.endedAt || a.corpId - b.corpId);
    const lists = new Map();
    let orphans = 0;
    for (let id = 1; id <= pilots.capacity; id += 1) {
      if (!pilots.has(id)) continue;
      const region = regionOf(pilots.homeOf(id));
      const list = lists.get(region);
      if (list) list.push(id);
      else lists.set(region, [id]);
      const corpId = pilots.corpOf(id);
      if (corpId === 0) continue;
      const set = members.get(corpId);
      if (set) {
        set.add(id);
        totalMembers += 1;
      } else {
        pilots.setCorp(id, 0);
        orphans += 1;
      }
    }
    byHomeRegion = new Map();
    regionBytes = 0;
    for (const [region, list] of lists) {
      const arr = Int32Array.from(list);
      byHomeRegion.set(region, arr);
      regionBytes += arr.byteLength + MEMORY_ESTIMATE.MAP_ENTRY_BYTES;
    }
    for (const [corpId, set] of members) {
      const rec = corps.get(corpId);
      let changed = rec.members !== set.size;
      rec.members = set.size;
      if (!set.has(rec.ceoPilotId)) {
        rec.ceoPilotId = lowestOf(set);
        changed = true;
      }
      if (set.size === 0) rec.nextAt = now;
      if (changed) touch(rec);
      schedule(rec);
    }
    if (orphans > 0) bump("corps.orphanMembers", orphans);
    if (tiersOn) {
      for (const corpId of members.keys()) corps.get(corpId).sizeTarget = sizeTargetOf(corpId);
      buildReach();
      buildPool();
    }
    if (opsOn) loadOps();
    nextFoundingAt = now;
    foundCursor = 1;
    loaded = true;
    return { ok: true, orphans };
  }

  function sizeTargetOf(corpId) {
    return rules.pickSizeTarget(createRng(deriveSeed(worldSeed, "pcorp-size", corpId)), C).target;
  }

  function graphOf() {
    if (typeof deps.getGraph !== "function") return null;
    try {
      return deps.getGraph();
    } catch (_err) {
      return null;
    }
  }

  function buildReach() {
    reach = new Map();
    reachSet = new Map();
    reachBytes = 0;
    reachReason = null;
    const hops = C.sizeTiers.recruitRegionHops;
    if (!(hops > 0)) return;
    const adj = buildRegionAdjacency(graphOf());
    if (!adj.ok) {
      reachReason = adj.reason;
      return;
    }
    const regions = new Set(byHomeRegion.keys());
    const table = deps.getTable();
    if (table && table.regionId) for (const r of table.regionId) regions.add(r);
    regions.delete(0);
    const K = MEMORY_ESTIMATE;
    for (const region of regions) {
      const ring = regionsWithin(adj.neighbors, region, hops);
      reach.set(region, ring.subarray(1));
      reachSet.set(region, new Set(ring));
      reachBytes += ring.byteLength + 2 * K.MAP_ENTRY_BYTES + ring.length * K.SET_ENTRY_BYTES;
    }
  }

  function homeLen(region) {
    const list = byHomeRegion.get(region);
    return list ? list.length : 0;
  }

  function spread(values) {
    const sorted = values.slice().sort((a, b) => a - b);
    const n = sorted.length;
    return n === 0 ? { min: 0, p50: 0, max: 0 } : { min: sorted[0], p50: sorted[(n - 1) >> 1], max: sorted[n - 1] };
  }

  function buildPool() {
    const table = deps.getTable();
    const counts = new Map();
    const size = table && table.regionId && table.band ? table.regionId.length : 0;
    for (let i = 0; i < size; i += 1) {
      const region = table.regionId[i];
      if (region === 0) continue;
      let c = counts.get(region);
      if (!c) {
        c = new Array(BANDS.length).fill(0);
        counts.set(region, c);
      }
      c[table.band[i]] += 1;
    }
    const per = BANDS.map(() => ({ home: [], reach: [] }));
    for (const [region, c] of counts) {
      let b = 0;
      for (let k = 1; k < c.length; k += 1) if (c[k] > c[b]) b = k;
      const home = homeLen(region);
      let total = home;
      for (const r of reach.get(region) || EMPTY_REACH) total += homeLen(r);
      per[b].home.push(home);
      per[b].reach.push(total);
    }
    pool = Object.freeze(Object.fromEntries(BANDS.map((name, b) => {
      const h = spread(per[b].home);
      const r = spread(per[b].reach);
      return [name, Object.freeze({ regions: per[b].home.length, homeMin: h.min, homeP50: h.p50, homeMax: h.max,
        reachMin: r.min, reachP50: r.p50, reachMax: r.max })];
    })));
  }

  function homeAllowed(systemId) {
    const table = deps.getTable();
    return rules.homeBandAllowed(table && table.bandOf ? table.bandOf(systemId) : null, C);
  }

  function isAllowedStationSystem(systemId) {
    const table = deps.getTable();
    const i = table && table.indexOf ? table.indexOf.get(systemId) : undefined;
    return i !== undefined && table.stations[i] > 0 && homeAllowed(systemId);
  }

  function findFounder(stats) {
    const cap = pilots.capacity;
    if (cap <= 0) return 0;
    let skipped = 0;
    let skippedBand = 0;
    let founder = 0;
    for (let i = 0; i < C.scanPerReview; i += 1) {
      const id = foundCursor;
      foundCursor = foundCursor >= cap ? 1 : foundCursor + 1;
      stats.foundScans += 1;
      if (!(pilots.has(id) && pilots.corpOf(id) === 0 && pilots.homeOf(id) > 0)) continue;
      if (homeOn && !homeAllowed(pilots.homeOf(id))) {
        skippedBand += 1;
        continue;
      }
      if (activity && !activity.isEligible(id)) {
        skipped += 1;
        continue;
      }
      founder = id;
      break;
    }
    if (skipped > 0) bump("corps.skippedInactive", skipped);
    if (skippedBand > 0) bump("corps.home.founderSkipped", skippedBand);
    return founder;
  }

  function externalFree(g) {
    if (orgNameTaken === null) return true;
    let r = null;
    try {
      r = orgNameTaken({ kind: "corporation", name: g.name, ticker: g.ticker });
    } catch (_err) {
      r = null;
    }
    if (!r || r.ok !== true) {
      bump("corps.nameExternalUnchecked");
      return true;
    }
    if (r.taken !== true) return true;
    bump("corps.nameExternalTaken");
    return false;
  }

  function pickName(corpId, focus) {
    for (let attempt = 0; attempt < C.maxNameAttempts; attempt += 1) {
      let g = null;
      try {
        g = deps.generateName({ worldSeed, corpId: CORP_NAME_ID_OFFSET + corpId,
          archetype: NAME_ARCHETYPE_OF_FOCUS[focus], attempt });
      } catch (_err) {
        g = null;
      }
      if (validName(g) && !nameKeys.has(nameKeyOf(g.name)) && externalFree(g)
        && (orgNames === null || orgNames.reserve(g.name, corpId) === true)) return g;
    }
    return null;
  }

  function found(now, stats) {
    const founder = findFounder(stats);
    if (founder === 0) return false;
    const corpId = maxIdSeen + 1;
    maxIdSeen = corpId;
    const focus = rules.focusOf(pilots.archetypeOf(founder));
    const g = pickName(corpId, focus);
    if (!g) {
      bump("corps.nameRefused");
      return false;
    }
    const rng = createRng(deriveSeed(worldSeed, "pcorp-found", corpId));
    const homeId = pilots.homeOf(founder);
    const profile = standings.profileOfPilot(founder);
    const rec = { corpId, name: g.name, ticker: g.ticker, focus, state: CORP_STATE.ACTIVE, homeId,
      regionId: regionOf(homeId), profile: Number.isSafeInteger(profile) && profile >= 0 ? profile : 0,
      ceoPilotId: founder, members: 1, seq: 0, foundedAt: now,
      nextAt: now + 1 + Math.floor(rng.nextFloat() * C.reviewMs),
      lowSince: 1 < C.membersMin ? now : 0, endedAt: 0, version: 0, opsSystemId: 0, opsState: OPS_STATE.NONE,
      opsSince: 0, opsProgress: 0, ...economyFieldsOf(null), allianceId: 0, iskToAlliance: 0, goal: GOAL.GROW,
      goalSince: factionOn ? now : 0, ...lossFieldsOf(null) };
    if (tiersOn) rec.sizeTarget = sizeTargetOf(corpId);
    corps.set(corpId, rec);
    nameKeys.add(nameKeyOf(rec.name));
    members.set(corpId, new Set([founder]));
    pilots.setCorp(founder, corpId);
    totalMembers += 1;
    open += 1;
    touch(rec);
    schedule(rec);
    bump("corps.founded");
    return true;
  }

  function leave(set, id) {
    set.delete(id);
    pilots.setCorp(id, 0);
    totalMembers -= 1;
  }

  function dissolve(rec, set, now) {
    for (const id of set) pilots.setCorp(id, 0);
    totalMembers -= set.size;
    members.delete(rec.corpId);
    recruitCursor.delete(rec.corpId);
    reachCursor.delete(rec.corpId);
    queue.remove(keyOf(rec.corpId));
    if (econ) econ.drop(rec.corpId);
    hullBase.delete(rec.corpId);
    clearOps(rec);
    if (rec.allianceId > 0) {
      onDissolved(rec.corpId, rec.allianceId);
      rec.allianceId = 0;
    }
    rec.state = CORP_STATE.DISSOLVED;
    rec.members = 0;
    rec.endedAt = now;
    open -= 1;
    dissolvedQueue.push(rec);
    if (onEnded !== null) onEnded(rec.corpId);
    bump("corps.dissolved");
  }

  const SKIP = 0;
  const INACTIVE = 1;
  const JOINED = 2;

  function consider(rec, set, rng, leavers, id, inRegion) {
    const corpId = pilots.corpOf(id);
    if (corpId !== 0 || (leavers && leavers.has(id))) return SKIP;
    if (activity && (!activity.isEligible(id) || !inRegion(regionOf(pilots.homeOf(id))))) return INACTIVE;
    const distance = standings.distance(standings.profileOfPilot(id), rec.profile);
    if (!(distance <= C.joinMaxDistance)) return SKIP;
    if (!rules.accepts(rec, { archetype: pilots.archetypeOf(id), corpId }, distance, rng.nextFloat(), C)) return SKIP;
    set.add(id);
    pilots.setCorp(id, rec.corpId);
    totalMembers += 1;
    return JOINED;
  }

  function reachSegments(region) {
    const regions = reach.get(region);
    if (!regions || regions.length === 0) return null;
    const segs = [];
    let len = 0;
    for (const r of regions) {
      const base = byHomeRegion.get(r);
      const extra = activity ? extraByRegion.get(r) : undefined;
      const baseLen = base ? base.length : 0;
      const n = baseLen + (extra ? extra.length : 0);
      if (n === 0) continue;
      segs.push({ start: len, base, baseLen, extra });
      len += n;
    }
    return len > 0 ? { segs, len } : null;
  }

  function idAt(far, pos) {
    let s = far.segs[0];
    for (let i = 1; i < far.segs.length && far.segs[i].start <= pos; i += 1) s = far.segs[i];
    const at = pos - s.start;
    return at < s.baseLen ? s.base[at] : s.extra[at - s.baseLen];
  }

  function countClasses(set) {
    classCounts.fill(0);
    for (const id of set) {
      const cls = hullClassOf(shipOf(id));
      if (cls >= 1 && cls <= ECON_HULL_CLASSES) classCounts[cls - 1] += 1;
    }
    return classCounts;
  }

  function runFaction(rec, set, now) {
    const hook = rec.allianceId > 0 ? allianceHook() : null;
    const atWar = hook !== null && typeof hook.atWar === "function" && hook.atWar(rec.allianceId) === true;
    const goal = faction.nextGoal(rec.goal, rec.isk, rec.hulls, set.size, SF, atWar);
    if (goal !== rec.goal) {
      rec.goal = goal;
      rec.goalSince = now;
      bump(`corps.goal.to${GOAL_NAMES[goal - 1]}`);
    }
    const ml = hook !== null && typeof hook.mineralLevyTerms === "function" && typeof hook.levyMinerals === "function"
      ? hook.mineralLevyTerms(rec.allianceId) : null;
    const l = faction.convert(rec, rec.goal, countClasses(set),
      regionPrices === null ? SF : regionPrices.factionOf(rec.regionId), ml);
    if (l.mineralsLevied > 0) {
      if (hook.levyMinerals(rec.allianceId, rec.corpId, l.mineralsLevied) === true) {
        bump("corps.econ.mineralsLevied", l.mineralsLevied);
      } else {
        rec.minerals += l.mineralsLevied;
      }
    }
    bump("corps.econ.refineOre", l.oreRefined);
    bump("corps.econ.refineMinerals", l.mineralsRefined);
    bump("corps.econ.refineLoss", l.refineLoss);
    bump("corps.econ.built", l.built);
    bump("corps.econ.buildMinerals", l.mineralsBuilt);
    bump("corps.econ.oreSold", l.oreSold);
    bump("corps.econ.mineralsSold", l.mineralsSold);
    bump("corps.econ.sale", l.saleIsk);
    bump("corps.econ.marketTax", l.marketTax);
    if (hook !== null) payLevy(rec, set.size, hook);
  }

  function payLevy(rec, size, hook) {
    if (typeof hook.levyTerms !== "function" || typeof hook.levy !== "function") return;
    const terms = hook.levyTerms(rec.allianceId);
    const take = faction.levyOf(rec.hulls, size, rec.goal, terms, SF, ESCROW_HULL_CLASSES);
    if (take === null || hook.levy(rec.allianceId, rec.corpId, take) !== true) return;
    for (let k = 0; k < ESCROW_HULL_CLASSES; k += 1) rec.hulls[k] -= take[k];
  }

  function applyPick(rec, r) {
    if (r.source === "STOCK" || r.source === "DOWNGRADE_STOCK") {
      rec.hulls[r.k] -= 1;
      bump("corps.econ.reshipHull");
    } else if (r.paid > 0) {
      rec.isk -= r.paid;
      rec.iskSpent += r.paid;
      bump("corps.econ.reshipIsk", r.paid);
      if (notePurchase !== null) notePurchase(rec, r.k, 1, r.paid);
    } else if (r.source === "UNPAID") {
      bump("corps.econ.reshipUnpaid");
    }
    if (r.source === "DOWNGRADE_STOCK" || r.source === "DOWNGRADE_ISK") bump("corps.econ.reshipDowngrade");
  }

  function lostCostOf(typeId) {
    const cls = hullClassOf(typeId);
    return cls >= 1 && cls <= ECON_HULL_CLASSES ? C.economy.hullIskCost[cls - 1] : 0;
  }

  function pickFields(r, rookie) {
    const downgrade = r.source === "DOWNGRADE_STOCK" || r.source === "DOWNGRADE_ISK";
    if (r.source === "UNPAID") return rookie ? { rookie: 1 } : { unpaid: 1 };
    return { ...(downgrade ? { downgraded: 1 } : { replaced: 1 }),
      ...(r.source === "STOCK" || r.source === "DOWNGRADE_STOCK" ? { fromStock: 1 } : {}),
      ...(r.paid > 0 ? { spentIsk: r.paid } : {}) };
  }

  function payOnLoss(rec, now, lostTypeId) {
    if (!(intOf(rec.insUntil) >= now)) return null;
    const due = lossCover.payoutDue(lostCostOf(lostTypeId), LC.insurance.payoutPermille);
    if (!(due > 0)) return null;
    if (coverBlocked()) {
      metric("count", "lossReplacement.blockedPayouts", 1);
      return null;
    }
    const r = coverPool.pay(pendingOf(rec), due, Math.max(0, MAX_ISK - rec.isk));
    if (r.paid > 0) {
      rec.isk += r.paid;
      rec.iskEarned += r.paid;
      rec.insPayouts = Math.min(MAX_ISK, intOf(rec.insPayouts) + r.paid);
      coverCounts.payouts += r.paid;
      metric("count", "lossReplacement.population.payouts", r.paid);
    }
    if (r.unpaid > 0) {
      coverCounts.payoutUnpaid += r.unpaid;
      metric("count", "lossReplacement.population.payoutUnpaid", r.unpaid);
    }
    return r;
  }

  function reshipHull(pilotId, wantedTypeId, pool, now, lostTypeId) {
    if (!factionOn) return wantedTypeId;
    const corpId = pilots.corpOf(pilotId);
    const rec = corpId > 0 && members.has(corpId) ? corps.get(corpId) : null;
    if (!rec) {
      if (LC !== null) {
        ledger(regionOf(pilots.homeOf(pilotId)), ledgerHullOf(lostTypeId), now,
          { lost: 1, lostIsk: lostCostOf(lostTypeId), replaced: 1 });
      }
      return wantedTypeId;
    }
    const payout = insOn && !poolDetached ? payOnLoss(rec, now, lostTypeId) : null;
    const r = faction.pickReshipHull(rec, wantedTypeId, pool, hullCostsOf(rec.regionId));
    const lost = LC !== null ? { lost: 1, lostIsk: lostCostOf(lostTypeId),
      ...(payout !== null && payout.paid > 0 ? { payouts: payout.paid } : {}) } : null;
    if (r.source === "NONE") {
      if (payout !== null) touch(rec);
      if (lost !== null) ledger(rec.regionId, ledgerHullOf(lostTypeId), now, { ...lost, replaced: 1 });
      return wantedTypeId;
    }
    applyPick(rec, r);
    let typeId = r.typeId;
    if (r.source === "UNPAID") {
      if (bankOn) rec.periodUnpaid = intOf(rec.periodUnpaid) + 1;
      if (rookieOn) {
        typeId = rookieOf(homeFactionOf(rec));
        bump("corps.econ.reshipRookie");
        coverCounts.rookie += 1;
        metric("count", "lossReplacement.population.rookie", 1);
      }
    }
    touch(rec);
    if (lost !== null) ledger(rec.regionId, ledgerHullOf(lostTypeId), now, { ...lost, ...pickFields(r, rookieOn) });
    return typeId;
  }

  function reequipHull(pilotId, wantedTypeId, pool, now) {
    if (!rookieOn) return 0;
    const corpId = pilots.corpOf(pilotId);
    const rec = corpId > 0 && members.has(corpId) ? corps.get(corpId) : null;
    const r = rec ? faction.pickReshipHull(rec, wantedTypeId, pool, hullCostsOf(rec.regionId))
      : { typeId: wantedTypeId, source: "FREE", k: -1, paid: 0 };
    if (r.source === "NONE" || r.source === "UNPAID") return 0;
    if (rec) {
      applyPick(rec, r);
      touch(rec);
    }
    bump("corps.econ.reequipped");
    coverCounts.reequipped += 1;
    metric("count", "lossReplacement.population.reequipped", 1);
    ledger(rec ? rec.regionId : regionOf(pilots.homeOf(pilotId)), ledgerHullOf(r.typeId), now, pickFields(r, false));
    return r.typeId;
  }

  function memberCorpOf(pilotId) {
    const corpId = pilots.corpOf(pilotId);
    return corpId > 0 && members.has(corpId) ? corps.get(corpId) || null : null;
  }

  function taxPermilleOf(pilotId) {
    return econ !== null && memberCorpOf(pilotId) !== null ? C.economy.corpTaxPermille : 0;
  }

  function walletPick(rec, wantedTypeId, pool, walletIsk, pilotId) {
    const costs = regionPrices === null ? C.economy.hullIskCost
      : hullCostsOf(rec ? rec.regionId : regionOf(pilots.homeOf(pilotId)));
    return walletRules.walletReship({ wallet: walletIsk, wantedTypeId, pool, hullIskCost: costs,
      corpPick: rec ? () => faction.pickReshipHull(rec, wantedTypeId, pool, costs) : null });
  }

  function walletFields(w) {
    return { ...(w.source === walletRules.SOURCE.WALLET ? { replaced: 1 } : { downgraded: 1 }),
      ...(w.walletPaid > 0 ? { spentIsk: w.walletPaid } : {}) };
  }

  function toRookie(rec, pilotId) {
    if (rec && bankOn) rec.periodUnpaid = intOf(rec.periodUnpaid) + 1;
    bump("corps.econ.reshipRookie");
    coverCounts.rookie += 1;
    metric("count", "lossReplacement.population.rookie", 1);
    return rookieOf(homeFactionOf(rec || { homeId: pilots.homeOf(pilotId) }));
  }

  function reshipHullWallet(pilotId, wantedTypeId, pool, now, lostTypeId, walletIsk) {
    const SRC = walletRules.SOURCE;
    if (!rookieOn) return { typeId: wantedTypeId, walletPaid: 0, source: SRC.NONE };
    const rec = memberCorpOf(pilotId);
    const payout = rec && insOn && !poolDetached ? payOnLoss(rec, now, lostTypeId) : null;
    const w = walletPick(rec, wantedTypeId, pool, walletIsk, pilotId);
    let typeId = w.typeId;
    let fields;
    if (w.source === SRC.NONE) {
      fields = { replaced: 1 };
    } else if (w.source === SRC.CORP) {
      applyPick(rec, w.corp);
      fields = pickFields(w.corp, true);
    } else if (w.source === SRC.ROOKIE) {
      if (rec) applyPick(rec, w.corp);
      typeId = toRookie(rec, pilotId);
      fields = { rookie: 1 };
    } else {
      fields = walletFields(w);
    }
    if (rec && (payout !== null || w.source === SRC.CORP || w.source === SRC.ROOKIE)) touch(rec);
    ledger(rec ? rec.regionId : regionOf(pilots.homeOf(pilotId)), ledgerHullOf(lostTypeId), now,
      { lost: 1, lostIsk: lostCostOf(lostTypeId), ...(payout !== null && payout.paid > 0 ? { payouts: payout.paid } : {}),
        ...fields });
    return { typeId, walletPaid: w.walletPaid, source: w.source };
  }

  function reequipHullWallet(pilotId, wantedTypeId, pool, now, walletIsk) {
    const SRC = walletRules.SOURCE;
    if (!rookieOn) return { typeId: 0, walletPaid: 0, source: SRC.NONE };
    const rec = memberCorpOf(pilotId);
    const w = walletPick(rec, wantedTypeId, pool, walletIsk, pilotId);
    if (w.source === SRC.NONE || w.source === SRC.ROOKIE) return { typeId: 0, walletPaid: 0, source: w.source };
    let fields;
    if (w.source === SRC.CORP) {
      applyPick(rec, w.corp);
      touch(rec);
      fields = pickFields(w.corp, false);
    } else {
      fields = walletFields(w);
    }
    bump("corps.econ.reequipped");
    coverCounts.reequipped += 1;
    metric("count", "lossReplacement.population.reequipped", 1);
    ledger(rec ? rec.regionId : regionOf(pilots.homeOf(pilotId)), ledgerHullOf(w.typeId), now, fields);
    return { typeId: w.typeId, walletPaid: w.walletPaid, source: w.source };
  }

  function chargePremium(rec, set, now) {
    if (coverBlocked()) return;
    const premium = lossCover.premiumDue(countClasses(set), C.economy.hullIskCost, LC.popPremiumPermillePerDay,
      C.reviewMs);
    if (!(premium > 0) || rec.isk < premium) return;
    rec.isk -= premium;
    rec.iskSpent += premium;
    rec.insPremiums = Math.min(MAX_ISK, intOf(rec.insPremiums) + premium);
    coverPool.charge(pendingOf(rec), premium);
    rec.insUntil = now + C.reviewMs + LC.insuranceGraceMs;
    coverCounts.premiums += premium;
    metric("count", "lossReplacement.population.premiums", premium);
    ledger(rec.regionId, ALL_HULLS, now, { premiums: premium });
  }

  function goBankrupt(rec, set, now, upkeepUnpaid) {
    const periodUnpaid = intOf(rec.periodUnpaid) + (upkeepUnpaid > 0 ? 1 : 0);
    rec.periodUnpaid = 0;
    const s = lossCover.bankruptcyStep(rec, periodUnpaid, LC);
    rec.brokeReviews = s.brokeReviews;
    if (!s.bankrupt) return false;
    dissolve(rec, set, now);
    rec.endReason = lossCover.END_REASON.BANKRUPT;
    bump("corps.dissolvedBankrupt");
    coverCounts.bankrupt += 1;
    metric("count", "lossReplacement.population.bankrupt", 1);
    ledger(rec.regionId, ALL_HULLS, now, { bankrupt: 1 });
    if (onEvent !== null && LC.bankruptNews === true) {
      emit({ key: `pcb:${rec.corpId}`, kind: NEWS_EVENT.CORP_BANKRUPT, at: now, a: rec.name });
    }
    return true;
  }

  function goalCounts() {
    const out = Object.fromEntries(GOAL_NAMES.map((n) => [n, 0]));
    for (const rec of activeRecs()) out[GOAL_NAMES[rec.goal - 1]] += 1;
    return out;
  }

  function recruit(rec, set, rng, stats, leavers) {
    const base = rules.recruitQuota(rec.sizeTarget || 0, set.size, C);
    const quota = factionOn && rec.goal === GOAL.GROW ? Math.floor((base * SF.growRecruitPermille) / 1000) : base;
    const cap = rules.membersCapOf(C);
    if (tiersOn && quota <= 0) {
      bump("corps.atTarget");
      return;
    }
    const list = byHomeRegion.get(rec.regionId);
    const extra = activity ? extraByRegion.get(rec.regionId) : undefined;
    const baseLen = list ? list.length : 0;
    const len = baseLen + (extra ? extra.length : 0);
    if (!tiersOn && (len === 0 || quota <= 0)) return;
    let scans = 0;
    let accepted = 0;
    let skipped = 0;
    let reached = 0;
    if (len > 0) {
      let cursor = recruitCursor.get(rec.corpId) || 0;
      if (cursor >= len) cursor = 0;
      const scanMax = Math.min(C.scanPerReview, len);
      const inHome = (region) => region === rec.regionId;
      while (scans < scanMax && accepted < quota && set.size < cap && corplessPermille() > C.corplessPermille) {
        const id = cursor < baseLen ? list[cursor] : extra[cursor - baseLen];
        cursor = cursor + 1 >= len ? 0 : cursor + 1;
        scans += 1;
        const r = consider(rec, set, rng, leavers, id, inHome);
        if (r === INACTIVE) skipped += 1;
        else if (r === JOINED) accepted += 1;
      }
      recruitCursor.set(rec.corpId, cursor);
    }
    const far = tiersOn && scans >= len ? reachSegments(rec.regionId) : null;
    if (far && accepted < quota && set.size < cap && scans < C.scanPerReview) {
      let cursor = reachCursor.get(rec.corpId) || 0;
      if (cursor >= far.len) cursor = 0;
      const scanMax = Math.min(C.scanPerReview - scans, far.len);
      const within = reachSet.get(rec.regionId);
      const inReach = (region) => within.has(region);
      let farScans = 0;
      while (farScans < scanMax && accepted < quota && set.size < cap && corplessPermille() > C.corplessPermille) {
        const id = idAt(far, cursor);
        cursor = cursor + 1 >= far.len ? 0 : cursor + 1;
        farScans += 1;
        const r = consider(rec, set, rng, leavers, id, inReach);
        if (r === INACTIVE) skipped += 1;
        else if (r === JOINED) {
          accepted += 1;
          reached += 1;
        }
      }
      reachCursor.set(rec.corpId, cursor);
      scans += farScans;
    }
    if (scans > stats.maxReviewScans) stats.maxReviewScans = scans;
    if (accepted > 0) bump("corps.joined", accepted);
    if (reached > 0) bump("corps.joinedReach", reached);
    if (skipped > 0) bump("corps.skippedInactive", skipped);
  }

  function relocate(rec, stats) {
    if (homeAllowed(rec.homeId) || stats.relocations >= C.home.relocationsPerPass) return;
    stats.relocations += 1;
    const r = rules.pickRelocation(graphOf(), rec.homeId, isAllowedStationSystem, C);
    if (!r) {
      bump("corps.home.relocateNone");
      return;
    }
    rec.homeId = r.systemId;
    rec.regionId = regionOf(r.systemId);
    recruitCursor.delete(rec.corpId);
    reachCursor.delete(rec.corpId);
    bump("corps.home.relocated");
  }

  function contextOf() {
    if (typeof deps.getContext !== "function") return null;
    let cx = null;
    try {
      cx = deps.getContext();
    } catch (_err) {
      cx = null;
    }
    return cx && typeof cx.opsClassOf === "function" ? cx : null;
  }

  function buildBorder() {
    nearBorder = null;
    const table = deps.getTable();
    if (!table || !table.systemIds || !table.band || typeof table.bandOf !== "function") return "NO_TABLE";
    const sources = [];
    for (let i = 0; i < table.systemIds.length; i += 1) {
      if (BANDS[table.band[i]] !== NULLSEC) sources.push(table.systemIds[i]);
    }
    const r = distancesFrom(graphOf(), sources, { maxJumps: C.ops.minBorderJumps, maxSystems: table.systemIds.length,
      accept: (id) => table.bandOf(id) === NULLSEC });
    if (!r.ok) return r.reason;
    if (r.truncated) return "BORDER_TRUNCATED";
    nearBorder = new Set(r.dist.keys());
    return null;
  }

  function openOps(rec) {
    crowd.set(rec.opsSystemId, (crowd.get(rec.opsSystemId) || 0) + 1);
    opsTarget.set(rec.corpId, rec.opsSystemId);
  }

  function closeOps(rec) {
    const n = (crowd.get(rec.opsSystemId) || 0) - 1;
    if (n > 0) crowd.set(rec.opsSystemId, n);
    else crowd.delete(rec.opsSystemId);
    opsTarget.delete(rec.corpId);
    presenceOf.delete(rec.corpId);
  }

  function loadOps() {
    crowd.clear();
    opsTarget.clear();
    presenceOf.clear();
    cands.clear();
    candsBytes = 0;
    holding = 0;
    opsReason = buildBorder();
    for (const corpId of members.keys()) {
      const rec = corps.get(corpId);
      if (!isOpsOpen(rec.opsState) || !(rec.opsSystemId > 0)) continue;
      openOps(rec);
      if (rec.opsState === OPS_STATE.HOLDING) holding += 1;
    }
  }

  function clearOps(rec) {
    if (opsOn && opsTarget.has(rec.corpId)) {
      if (rec.opsState === OPS_STATE.HOLDING) holding -= 1;
      closeOps(rec);
    }
    rec.opsSystemId = 0;
    rec.opsState = OPS_STATE.NONE;
    rec.opsSince = 0;
    rec.opsProgress = 0;
  }

  function setOps(rec, next) {
    const wasOpen = opsTarget.has(rec.corpId);
    const nowOpen = isOpsOpen(next.state) && rec.opsSystemId > 0;
    if (rec.opsState === OPS_STATE.HOLDING && wasOpen) holding -= 1;
    if (wasOpen && !nowOpen) closeOps(rec);
    rec.opsState = next.state;
    rec.opsProgress = next.progress;
    rec.opsSince = next.since;
    if (next.state === OPS_STATE.NONE) rec.opsSystemId = 0;
    if (!wasOpen && nowOpen) openOps(rec);
    if (rec.opsState === OPS_STATE.HOLDING && nowOpen) holding += 1;
  }

  function candidatesOf(homeId, stats) {
    const hit = cands.get(homeId);
    if (hit) return { list: hit, deferred: false };
    if (nearBorder === null) return { list: null, deferred: false, reason: opsReason || "NO_BORDER" };
    if (stats.picks >= C.ops.picksPerPass) return { list: null, deferred: true };
    stats.picks += 1;
    const table = deps.getTable();
    const r = distancesFrom(graphOf(), [homeId], { maxJumps: C.ops.maxJumps, maxSystems: C.ops.scanMaxSystems,
      accept: (id) => table.bandOf(id) === NULLSEC && !nearBorder.has(id) });
    if (!r.ok) return { list: null, deferred: false, reason: r.reason };
    const pairs = [...r.dist.entries()].sort((a, b) => a[1] - b[1] || a[0] - b[0]).slice(0, C.ops.candidatesMax);
    const list = new Int32Array(pairs.length * 2);
    for (let k = 0; k < pairs.length; k += 1) {
      list[2 * k] = pairs[k][0];
      list[2 * k + 1] = pairs[k][1];
    }
    if (cands.size >= C.ops.cacheMax) {
      cands.clear();
      candsBytes = 0;
    }
    cands.set(homeId, list);
    candsBytes += list.byteLength + MEMORY_ESTIMATE.MAP_ENTRY_BYTES;
    return { list, deferred: false };
  }

  function areaOf(systemId) {
    if (C.ops.presenceJumps < 1) return new Set([systemId]);
    const graph = graphOf();
    const near = graph && typeof graph.getNeighbors === "function" ? graph.getNeighbors(systemId) || [] : [];
    return new Set([systemId, ...near]);
  }

  function countPresence(set, area) {
    let n = 0;
    for (const id of set) if (area.has(pilots.systemOf(id)) && pilots.stateOf(id) !== STATE.POD) n += 1;
    return n;
  }

  function presentActive(set, area) {
    const out = [];
    for (const id of set) if (area.has(pilots.systemOf(id)) && pilots.stateOf(id) === STATE.ACTIVE) out.push(id);
    return out;
  }

  function skirmish(rec, set, cx, area, presence, now, dueAt) {
    const faction = cx.pirateFactionOf(rec.opsSystemId);
    if (!(faction > 0)) return;
    const threat = typeof cx.pirateThreatOf === "function" ? cx.pirateThreatOf(rec.opsSystemId) : 1;
    const rng = createRng(deriveSeed(worldSeed, "pcorp-ops", rec.corpId, rec.seq));
    const { kills, losses } = rules.resolveOpsSkirmish(presence, threat, rng, C);
    bump("corps.ops.fight.skirmishes");
    for (let k = 0; k < kills; k += 1) {
      if (outbox.length >= C.ops.fight.outboxMax) {
        bump("corps.ops.fight.outboxFull");
        continue;
      }
      outbox.push(rules.opsKillOf(rec.corpId, rec.opsSystemId, faction, dueAt, rec.seq, k, C));
      bump("corps.ops.fight.kills");
    }
    if (losses <= 0) return;
    bump("corps.ops.fight.losses", losses);
    for (const id of rules.pickCasualties(presentActive(set, area), losses, rng)) {
      let podded = false;
      try {
        podded = podMember !== null && podMember(id, now) === true;
      } catch (_err) {
        podded = false;
      }
      bump(podded ? "corps.ops.fight.podded" : "corps.ops.fight.podSkipped");
    }
  }

  function drainOps(now) {
    let sent = 0;
    while (sent < C.ops.fight.reportsPerPass && outbox.length > 0) {
      const kill = outbox.shift();
      sent += 1;
      let r = null;
      try {
        r = reportKill !== null ? reportKill(kill, now) : null;
      } catch (_err) {
        r = null;
      }
      if (!r || r.ok !== true) {
        lastRefusal = (r && r.reason) || "REPORT_FAILED";
        bump("corps.ops.fight.killsUnreported");
      } else if (r.outcome === "APPLIED") {
        bump("corps.ops.fight.killsApplied");
      } else if (r.outcome === "DUPLICATE") {
        bump("corps.ops.fight.killsDuplicate");
      } else if (r.outcome === "RATE_LIMITED") {
        bump("corps.ops.fight.killsRateLimited");
      } else {
        lastRefusal = typeof r.outcome === "string" ? r.outcome : "UNKNOWN";
        bump("corps.ops.fight.killsIgnored");
      }
    }
    metric("gauge", "population.corps.ops.outbox", outbox.length);
    return sent;
  }

  function opsReview(rec, set, now, stats, dueAt) {
    const cx = contextOf();
    if (!cx) {
      bump("corps.ops.noContext");
      opsReason = "NO_CONTEXT";
      return;
    }
    if (rec.opsState === OPS_STATE.NONE) {
      if (set.size < C.ops.minMembers) return;
      const c = candidatesOf(rec.homeId, stats);
      if (c.deferred) {
        bump("corps.ops.deferred");
        return;
      }
      const pick = rules.pickOpsTarget(c.list, (id) => cx.opsClassOf(id, rec.profile), (id) => crowd.get(id) || 0, C);
      if (!pick) {
        bump("corps.ops.noTarget");
        opsReason = c.reason || "NO_TARGET";
        return;
      }
      rec.opsSystemId = pick.systemId;
      setOps(rec, { state: OPS_STATE.STAGING, progress: 0, since: now });
      bump("corps.ops.picked");
      return;
    }
    const cls = rec.opsSystemId > 0 ? cx.opsClassOf(rec.opsSystemId, rec.profile) : 0;
    const area = isOpsOpen(rec.opsState) && rec.opsSystemId > 0 ? areaOf(rec.opsSystemId) : null;
    const presence = area ? countPresence(set, area) : 0;
    const next = rules.nextOpsState({ state: rec.opsState, progress: rec.opsProgress, since: rec.opsSince },
      { cls, presence, now }, C);
    const sys = rec.opsSystemId;
    const holdSince = rec.opsSince;
    setOps(rec, next);
    if (opsTarget.has(rec.corpId)) presenceOf.set(rec.corpId, presence);
    if (next.event && OPS_EVENT_COUNTER[next.event]) bump(OPS_EVENT_COUNTER[next.event]);
    if (onEvent !== null && sys > 0 && (next.event === "CLAIMED" || next.event === "CLAIM_LOST")) {
      const won = next.event === "CLAIMED";
      emit({ key: `${won ? "pcw" : "pcl"}:${rec.corpId}:${sys}:${won ? rec.opsSince : holdSince}`,
        kind: won ? NEWS_EVENT.CLAIM_WON : NEWS_EVENT.CLAIM_LOST, at: now, systemId: sys, a: rec.name });
    }
    if (next.reason) opsReason = next.reason;
    if (fightOn && area && cls === OPS_CLASS.PIRATE
      && (rec.opsState === OPS_STATE.DEPLOYED || rec.opsState === OPS_STATE.HOLDING)) {
      skirmish(rec, set, cx, area, presence, now, dueAt);
    }
  }

  function opsDestOf(p, rng) {
    if (!opsOn || !p) return 0;
    const corpId = pilots.corpOf(p.pilotId);
    const target = corpId > 0 ? opsTarget.get(corpId) : undefined;
    if (!target || !deployCodes.has(p.archetype)) return 0;
    if (!(rng.nextFloat() * 1000 < C.ops.deployPermille)) return 0;
    if (target !== p.systemId) bump("corps.ops.attracted");
    return target;
  }

  function opsTargetOf(pilotId) {
    if (!opsOn) return 0;
    const corpId = pilots.corpOf(pilotId);
    return corpId > 0 ? opsTarget.get(corpId) || 0 : 0;
  }

  function opsStatus() {
    const states = Object.fromEntries(OPS_STATE_NAMES.map((n) => [n, 0]));
    for (const corpId of members.keys()) states[OPS_STATE_NAMES[corps.get(corpId).opsState] || "NONE"] += 1;
    let presenceSum = 0;
    for (const n of presenceOf.values()) presenceSum += n;
    return Object.freeze({ states: Object.freeze(states), presenceSum, nearBorder: nearBorder ? nearBorder.size : 0,
      cache: cands.size, lastReason: opsReason,
      ...(fightOn ? { fight: Object.freeze({ outbox: outbox.length, lastRefusal }) } : {}) });
  }

  function review(corpId, now, stats, dueAt) {
    const rec = corps.get(corpId);
    const set = members.get(corpId);
    if (!rec || rec.state !== CORP_STATE.ACTIVE || !set) return;
    rec.seq += 1;
    if (econ) {
      const before = rec.iskEarned;
      econ.settle(rec, settleCostsOf(rec));
      if (factionOn) runFaction(rec, set, now);
      payTax(rec, rec.iskEarned - before);
      const upkeepUnpaid = econ.upkeep(rec, set.size,
        factionOn && rec.goal === GOAL.WAR ? SF.warUpkeepPermille : 1000);
      if (insOn && !poolDetached) chargePremium(rec, set, now);
      if (bankOn && goBankrupt(rec, set, now, upkeepUnpaid)) {
        touch(rec);
        return;
      }
    }
    const rng = createRng(deriveSeed(worldSeed, "pcorp", corpId, rec.seq));
    const k = rules.leaveCount(set.size, rng, C);
    let leavers = null;
    if (k > 0) {
      leavers = new Set();
      const arr = [...set].sort((a, b) => a - b);
      for (let i = 0; i < k && arr.length > 0; i += 1) {
        const j = rng.nextInt(0, arr.length - 1);
        const id = arr[j];
        arr[j] = arr[arr.length - 1];
        arr.pop();
        leave(set, id);
        leavers.add(id);
      }
      bump("corps.left", k);
    }
    if (homeOn) relocate(rec, stats);
    recruit(rec, set, rng, stats, leavers);
    if (!set.has(rec.ceoPilotId)) rec.ceoPilotId = lowestOf(set);
    const d = activity ? rules.shouldDissolveActive(rec, set.size, countActive(set), now, C)
      : rules.shouldDissolve(rec, set.size, now, C);
    if (d.dissolve) {
      dissolve(rec, set, now);
      if (d.inactive === true) bump("corps.dissolvedInactive");
    } else {
      rec.members = set.size;
      rec.lowSince = d.lowSince;
      rec.nextAt = now + C.reviewMs;
      schedule(rec);
      if (opsOn) opsReview(rec, set, now, stats, Number.isSafeInteger(dueAt) ? dueAt : now);
      if (hullDeltaMin > 0) noteHulls(rec, now);
    }
    touch(rec);
  }

  function foundingDue(now) {
    return C.foundPerPass > 0 && open < C.targetCorps && now >= nextFoundingAt;
  }

  function pending(now) {
    if (!loaded) return false;
    const head = queue.peek();
    return foundingDue(now) || Boolean(head && head.dueAtMs <= now);
  }

  function step(now) {
    if (!loaded) return { ok: true, work: 0, founded: 0, reviewed: 0 };
    const t0 = nowMs();
    const stats = { founded: 0, reviewed: 0, foundScans: 0, maxReviewScans: 0 };
    if (homeOn) stats.relocations = 0;
    if (opsOn) stats.picks = 0;
    let work = 0;
    if (foundingDue(now)) {
      for (let i = 0; i < C.foundPerPass && open < C.targetCorps; i += 1) {
        work += 1;
        if (!found(now, stats)) break;
        stats.founded += 1;
      }
      nextFoundingAt = now + C.foundingIntervalMs;
    }
    while (stats.reviewed < C.maxCorpsPerPass) {
      const head = queue.peek();
      if (!head || head.dueAtMs > now) break;
      queue.remove(head.key);
      review(head.payload, now, stats, head.dueAtMs);
      stats.reviewed += 1;
      work += 1;
    }
    const ms = Math.max(0, nowMs() - t0);
    lastStep = Object.freeze({ ...stats, ms });
    metric("observe", "population.corpsStepMs", ms);
    metric("gauge", "population.corps.open", open);
    metric("gauge", "population.corps.members", totalMembers);
    metric("gauge", "population.corps.corplessPermille", corplessPermille());
    if (econ && stats.reviewed > 0) {
      const t = econ.totalsOf(activeRecs());
      metric("gauge", "population.corps.isk", t.isk);
      metric("gauge", "population.corps.ore", t.oreHs + t.oreLs + t.oreNs);
      metric("gauge", "population.corps.minerals", t.minerals);
      metric("gauge", "population.corps.hulls", t.hulls);
      if (factionOn) {
        for (const [name, n] of Object.entries(goalCounts())) metric("gauge", `population.corps.goal.${name}`, n);
      }
      if (coverPool !== null) metric("gauge", "lossReplacement.population.poolCommitted", coverPool.status().committed);
    }
    if (opsOn) {
      metric("gauge", "population.corps.ops.active", opsTarget.size);
      metric("gauge", "population.corps.ops.claims", holding);
      if (fightOn) metric("gauge", "population.corps.ops.outbox", outbox.length);
    }
    return { ok: true, work, founded: stats.founded, reviewed: stats.reviewed };
  }

  function takeDirty(limit) {
    const out = [];
    for (const corpId of dirty) {
      if (out.length >= limit) break;
      dirty.delete(corpId);
      const rec = corps.get(corpId);
      if (!rec) continue;
      const set = members.get(corpId);
      const row = { ...rec, members: set ? set.size : 0, hulls: rec.hulls.slice() };
      if (rec.insPending) row.insPending = Object.freeze({ ...rec.insPending });
      out.push(Object.freeze(row));
    }
    return out;
  }

  function mineralOffersOf(rows) {
    if (!buyerOn || !Array.isArray(rows)) return [];
    const out = [];
    for (const row of rows) {
      if (!row || row.state !== CORP_STATE.ACTIVE || row.goal !== GOAL.STOCKPILE || !(row.minerals > 0)) continue;
      const factionId = homeFactionOf(row);
      if (!(factionId > 0)) continue;
      const F = regionPrices === null ? SF : regionPrices.factionOf(row.regionId);
      out.push({ corpId: row.corpId, regionId: row.regionId, homeSystemId: row.homeId, factionId,
        minerals: row.minerals, unitIsk: F.mineralSellIsk, iskRoom: Math.max(0, MAX_ISK - row.isk) });
    }
    return out;
  }

  function mineralsBought(patches) {
    if (!buyerOn || !(patches instanceof Map)) return;
    for (const [corpId, p] of patches) {
      const rec = corps.get(corpId);
      if (!rec) continue;
      const q = Math.min(rec.minerals, -p.mineralsDelta);
      rec.minerals -= q;
      rec.isk = Math.min(MAX_ISK, rec.isk + p.iskDelta);
      rec.iskEarned += p.iskDelta;
      metric("count", "population.corps.econ.mineralsBought", q);
      metric("count", "population.corps.econ.mineralBuyIsk", p.iskDelta);
    }
  }

  function poolDeltaOf(rows) {
    if (coverPool === null || poolDetached || !Array.isArray(rows)) return null;
    const d = coverPool.deltaOf(rows);
    return lossCover.isZero(d) ? null : d;
  }

  function detachPool() {
    if (coverPool === null || poolDetached) return false;
    poolDetached = true;
    for (const rec of corps.values()) {
      const p = rec.insPending;
      if (!p) continue;
      delete rec.insPending;
      rec.isk = Math.min(MAX_ISK, rec.isk + p.premiums);
      rec.iskSpent = Math.max(0, rec.iskSpent - p.premiums);
      rec.insPremiums = Math.max(0, intOf(rec.insPremiums) - p.premiums);
      const back = Math.min(rec.isk, p.payouts);
      rec.isk -= back;
      rec.iskEarned = Math.max(0, rec.iskEarned - back);
      rec.insPayouts = Math.max(0, intOf(rec.insPayouts) - p.payouts);
      touch(rec);
    }
    coverPool.reset();
    return true;
  }

  function setPoolCommitted(balance) {
    if (coverPool !== null) coverPool.setCommitted(balance);
  }

  function settlePending(rows, poolBalance) {
    if (coverPool === null) return;
    for (const row of rows) {
      const snap = row && row.insPending;
      if (!snap) continue;
      coverPool.settle(snap);
      const rec = corps.get(row.corpId);
      const live = rec && rec.insPending;
      if (!live) continue;
      for (const k of lossCover.PENDING_KEYS) live[k] = Math.max(0, live[k] - snap[k]);
      if (lossCover.isZero(live)) delete rec.insPending;
    }
    if (Number.isSafeInteger(poolBalance)) coverPool.setCommitted(poolBalance);
  }

  function* activeRecs() {
    for (const corpId of members.keys()) yield corps.get(corpId);
  }

  function noteEvent(p, next, jumped, hops = 1) {
    if (!econ || !p || !next) return;
    const corpId = pilots.corpOf(p.pilotId);
    if (corpId > 0 && members.has(corpId)) econ.note(corpId, p, next, jumped === true, hops);
  }

  function settleAll() {
    if (!econ) return 0;
    let n = 0;
    for (const corpId of econ.pendingIds()) {
      const rec = corps.get(corpId);
      if (!rec || rec.state !== CORP_STATE.ACTIVE) {
        econ.drop(corpId);
        continue;
      }
      if (econ.settle(rec, settleCostsOf(rec))) {
        touch(rec);
        n += 1;
      }
    }
    return n;
  }

  function economyStatus() {
    const t = econ.totalsOf(activeRecs());
    return Object.freeze({ ...t, pendingCorps: econ.pending(),
      ...(factionOn ? { goals: Object.freeze(goalCounts()) } : {}) });
  }

  function markDirty(corpId) {
    if (corps.has(corpId)) dirty.add(corpId);
  }

  function expiredIds(beforeAt, limit) {
    const out = [];
    for (const rec of dissolvedQueue) {
      if (out.length >= limit || rec.endedAt >= beforeAt) break;
      if (rec.corpId === persistedTop) continue;
      if (!dirty.has(rec.corpId)) out.push(rec.corpId);
    }
    return out;
  }

  function written(rows, poolBalance) {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (row && Number.isSafeInteger(row.corpId) && row.corpId > persistedTop) persistedTop = row.corpId;
    }
    settlePending(rows, poolBalance);
  }

  function forget(corpIds) {
    if (!Array.isArray(corpIds) || corpIds.length === 0) return;
    const gone = new Set(corpIds);
    for (const id of gone) {
      const rec = corps.get(id);
      if (!rec || rec.state !== CORP_STATE.DISSOLVED) continue;
      corps.delete(id);
      hullBase.delete(id);
      nameKeys.delete(nameKeyOf(rec.name));
      if (orgNames !== null) orgNames.release(id);
    }
    dissolvedQueue = dissolvedQueue.filter((rec) => !gone.has(rec.corpId));
  }

  function removeMember(pilotId) {
    const corpId = pilots.corpOf(pilotId);
    const set = corpId > 0 ? members.get(corpId) : null;
    const rec = corpId > 0 ? corps.get(corpId) : null;
    if (!set || !rec || rec.state !== CORP_STATE.ACTIVE || !set.has(pilotId)) return { removed: false };
    leave(set, pilotId);
    rec.members = set.size;
    if (!set.has(rec.ceoPilotId)) rec.ceoPilotId = lowestOf(set);
    touch(rec);
    bump("corps.left");
    return { removed: true };
  }

  function compactRegion(region) {
    const base = byHomeRegion.get(region);
    const extra = extraByRegion.get(region) || [];
    const seen = new Set();
    const out = [];
    const keep = (id) => {
      if (seen.has(id)) return;
      seen.add(id);
      if (pilots.has(id) && regionOf(pilots.homeOf(id)) === region) out.push(id);
    };
    if (base) for (const id of base) keep(id);
    for (const id of extra) keep(id);
    if (base) regionBytes -= base.byteLength + MEMORY_ESTIMATE.MAP_ENTRY_BYTES;
    const arr = Int32Array.from(out);
    byHomeRegion.set(region, arr);
    regionBytes += arr.byteLength + MEMORY_ESTIMATE.MAP_ENTRY_BYTES;
    extraCount -= extra.length;
    extraByRegion.delete(region);
    compactions += 1;
  }

  function noteHomeChange(pilotId) {
    if (!activity || !loaded || !pilots.has(pilotId)) return { noted: false, compacted: false };
    const homeId = pilots.homeOf(pilotId);
    if (!(homeId > 0)) return { noted: false, compacted: false };
    const region = regionOf(homeId);
    let list = extraByRegion.get(region);
    if (!list) {
      list = [];
      extraByRegion.set(region, list);
    }
    list.push(pilotId);
    extraCount += 1;
    if (list.length <= compactAt) return { noted: true, compacted: false };
    compactRegion(region);
    return { noted: true, compacted: true };
  }

  function profileOf(pilotId) {
    const corpId = pilots.corpOf(pilotId);
    if (!(corpId > 0)) return -1;
    const rec = corps.get(corpId);
    return rec && rec.state === CORP_STATE.ACTIVE ? rec.profile : -1;
  }

  function corp(corpId) {
    const rec = corps.get(corpId);
    if (!rec) return null;
    const set = members.get(corpId);
    return Object.freeze({ ...rec, members: set ? set.size : 0, hulls: Object.freeze(rec.hulls.slice()) });
  }

  function listForAffiliation(afterCorpId, limit) {
    const ids = [];
    for (const id of corps.keys()) if (id > afterCorpId) ids.push(id);
    ids.sort((a, b) => a - b);
    const page = ids.slice(0, limit);
    const rows = page.map((id) => affiliationRowOf(corps.get(id)));
    return { rows, nextAfter: page.length > 0 ? page[page.length - 1] : afterCorpId, done: ids.length <= limit };
  }

  function affiliationRowOf(rec) {
    const active = rec.state === CORP_STATE.ACTIVE;
    return Object.freeze({ corpId: rec.corpId, name: rec.name,
      ticker: typeof rec.ticker === "string" ? rec.ticker : null, state: active ? "ACTIVE" : "DISSOLVED", homeSystemId: rec.homeId,
      regionId: rec.regionId, ...(allianceProjection ? { allianceId: active ? rec.allianceId : 0 } : {}) });
  }

  function affiliationRows() {
    return [...corps.keys()].sort((a, b) => a - b).map((id) => affiliationRowOf(corps.get(id)));
  }

  function allianceOf(corpId) {
    const rec = members.has(corpId) ? corps.get(corpId) : null;
    return rec && rec.state === CORP_STATE.ACTIVE ? rec.allianceId : 0;
  }

  function setAlliance(corpId, allianceId) {
    const rec = members.has(corpId) ? corps.get(corpId) : null;
    if (!rec || rec.state !== CORP_STATE.ACTIVE) return { ok: false, reason: "NOT_ACTIVE" };
    const next = Number.isSafeInteger(allianceId) && allianceId > 0 ? allianceId : 0;
    if (next > 0 && rec.allianceId > 0) return { ok: false, reason: "HAS_ALLIANCE" };
    if (rec.allianceId !== next) {
      rec.allianceId = next;
      touch(rec);
    }
    return { ok: true, reason: null };
  }

  function scanOpen(cursor, limit, visit) {
    const n = Math.min(Number.isSafeInteger(limit) ? limit : 0, members.size);
    if (n <= 0) return { next: cursor, scanned: 0 };
    const view = { corpId: 0, members: 0, profile: 0, regionId: 0, homeId: 0, allianceId: 0 };
    let scanned = 0;
    let next = 0;
    const emit = (corpId) => {
      const rec = corps.get(corpId);
      view.corpId = corpId;
      view.members = members.get(corpId).size;
      view.profile = rec.profile;
      view.regionId = rec.regionId;
      view.homeId = rec.homeId;
      view.allianceId = rec.allianceId;
      visit(view);
      scanned += 1;
    };
    for (const corpId of members.keys()) {
      if (corpId < cursor) continue;
      if (scanned >= n) {
        next = corpId;
        break;
      }
      emit(corpId);
    }
    if (next === 0) {
      for (const corpId of members.keys()) {
        if (scanned >= n || corpId >= cursor) {
          next = corpId;
          break;
        }
        emit(corpId);
      }
    }
    return { next, scanned };
  }

  function panelRowOf(rec, size) {
    const hulls = econ ? rec.hulls.reduce((s, n) => s + n, 0) : null;
    return Object.freeze({ corpId: rec.corpId, name: rec.name, ticker: typeof rec.ticker === "string" ? rec.ticker : null,
      members: size, sizeTarget: tiersOn ? rec.sizeTarget || 0 : null, allianceId: rec.allianceId,
      goal: factionOn ? GOAL_NAMES[rec.goal - 1] || null : null, goalSince: factionOn ? rec.goalSince : null,
      isk: econ ? rec.isk : null, iskEarned: econ ? rec.iskEarned : null, iskSpent: econ ? rec.iskSpent : null,
      iskToAlliance: econ ? rec.iskToAlliance : null,
      ore: econ ? Object.freeze([rec.oreHs, rec.oreLs, rec.oreNs]) : null, minerals: econ ? rec.minerals : null,
      hulls, hullsByClass: econ ? Object.freeze(rec.hulls.slice()) : null,
      opsState: opsOn ? OPS_STATE_NAMES[rec.opsState] || "NONE" : null, opsSystemId: opsOn ? rec.opsSystemId : null,
      opsSince: opsOn ? rec.opsSince : null });
  }

  function panelRows(topN) {
    const n = Number.isSafeInteger(topN) && topN > 0 ? topN : 0;
    if (n === 0) return Object.freeze([]);
    const ids = [...members.keys()];
    ids.sort((a, b) => members.get(b).size - members.get(a).size || a - b);
    return Object.freeze(ids.slice(0, n).map((id) => panelRowOf(corps.get(id), members.get(id).size)));
  }

  function membersOf(corpId) {
    const set = members.get(corpId);
    return set ? Object.freeze([...set].sort((a, b) => a - b)) : Object.freeze([]);
  }

  function sizeTiersStatus() {
    const max = C.sizeTiers.tierMax;
    const tiers = SIZE_TIER_NAMES.map((name, k) => ({ name, max: max[k], open: 0, members: 0, atTarget: 0 }));
    let targetSum = 0;
    for (const [corpId, set] of members) {
      const target = corps.get(corpId).sizeTarget || 0;
      const t = tiers[rules.tierOfTarget(target, C)];
      targetSum += target;
      t.open += 1;
      t.members += set.size;
      if (set.size >= target) t.atTarget += 1;
    }
    return Object.freeze({ hops: C.sizeTiers.recruitRegionHops, cap: rules.membersCapOf(C), targetSum,
      ...(reachReason ? { reachReason } : {}), tiers: Object.freeze(tiers.map((t) => Object.freeze(t))), pool });
  }

  function homeStatus() {
    let nonHomeBandCorps = 0;
    for (const corpId of members.keys()) if (!homeAllowed(corps.get(corpId).homeId)) nonHomeBandCorps += 1;
    return Object.freeze({ secClasses: C.home.secClasses, relocateMaxJumps: C.home.relocateMaxJumps,
      nonHomeBandCorps });
  }

  function getStatus() {
    return Object.freeze({ enabled: true, loaded, open, members: totalMembers, corplessPermille: corplessPermille(),
      dissolvedKept: dissolvedQueue.length, dirty: dirty.size, maxIdSeen, queue: queue.size, lastStep,
      ...(activity ? { activity: Object.freeze({ extraEntries: extraCount, compactions }) } : {}),
      ...(tiersOn ? { sizeTiers: sizeTiersStatus() } : {}),
      ...(homeOn ? { home: homeStatus() } : {}),
      ...(opsOn ? { ops: opsStatus() } : {}),
      ...(econ ? { economy: economyStatus() } : {}),
      ...(LC !== null ? { lossCover: lossCoverStatus() } : {}) });
  }

  function lossCoverStatus() {
    return Object.freeze({ insurance: insOn, noFreeHulls: rookieOn, bankruptcy: bankOn, ...coverCounts,
      ...(coverPool !== null ? { pool: coverPool.status() } : {}), ...(poolDetached ? { poolDetached: true } : {}) });
  }

  function approxBytes() {
    const K = MEMORY_ESTIMATE;
    return corps.size * (K.MAP_ENTRY_BYTES + CORP_REC_BYTES) + totalMembers * K.SET_ENTRY_BYTES
      + members.size * K.MAP_ENTRY_BYTES + nameKeys.size * K.NAME_ENTRY_BYTES + queue.size * K.QUEUE_ENTRY_BYTES
      + recruitCursor.size * K.MAP_ENTRY_BYTES + regionBytes
      + extraCount * EXTRA_ENTRY_BYTES + extraByRegion.size * K.MAP_ENTRY_BYTES
      + (tiersOn ? reachBytes + reachCursor.size * K.MAP_ENTRY_BYTES + open * TARGET_BYTES : 0)
      + (opsOn ? candsBytes + (nearBorder ? nearBorder.size * K.SET_ENTRY_BYTES : 0)
        + (crowd.size + opsTarget.size + presenceOf.size) * K.MAP_ENTRY_BYTES : 0)
      + outbox.length * OUTBOX_ENTRY_BYTES + hullBase.size * K.MAP_ENTRY_BYTES
      + (econ ? econ.approxBytes() : 0);
  }

  return Object.freeze({ load, step, pending, takeDirty, markDirty, written, expiredIds, forget, profileOf, corp,
    membersOf, listForAffiliation, affiliationRowOf, affiliationRows, getStatus, approxBytes, removeMember, noteHomeChange,
    opsDestOf, opsTargetOf, drainOps, noteEvent, settleAll, allianceOf, setAlliance, scanOpen, reshipHull, panelRows,
    reequipHull, poolDeltaOf, mineralOffersOf, mineralsBought, setPoolCommitted, detachPool, reshipHullWallet, reequipHullWallet, taxPermilleOf,
    lossCoverOn: () => LC !== null,
    insuranceOn: () => insOn,
    noFreeHullsOn: () => rookieOn,
    opsStatus: () => (opsOn ? opsStatus() : null),
    economyStatus: () => (econ ? economyStatus() : null),
    isDirty: (corpId) => dirty.has(corpId),
    opsPending: () => fightOn && outbox.length > 0,
    dirtyCount: () => dirty.size,
    persistedTop: () => persistedTop,
    size: () => corps.size });
}

module.exports = { createCorpsService };
