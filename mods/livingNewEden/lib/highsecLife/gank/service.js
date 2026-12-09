"use strict";

const { performance } = require("node:perf_hooks");
const { createRng, deriveSeed } = require("../../util/rng");
const { GANK_METRICS, GANK_COUNTER_NAMES, GANK_POD_REFUSALS } = require("../schema");
const { HAULER_CARGO } = require("../data/haulerCargo");
const { ROLL, bucketOf, planGank, hullsOf } = require("./plan");
const { GANKER, VICTIM_HULL_GROUPS, VICTIM_CLASSES } = require("./data");
const { buildValueTable, valueTypeIdsOf, pickVictim } = require("./victims");
const { OUTCOME, resolveGank } = require("./resolve");
const { GANG_STATE, pickGang, gangAfterGank, gangNameOf } = require("./gangs");
const { createGankRepository } = require("./repository");
const { createGankLive } = require("./live");

const WORK_CLASS = "OPERATIONAL";
const HOME_BAND = "highsec";
const RETRY_STAGE = "tx";
const MS_DECIMALS = 10;
const MAX_DETAIL = 160;
const PERMILLE = 1000;
const HAULER_ROLE = "HAULER";
const POPULATION_RUNNING = "running";
const MAX_SEC_MILLI = 1000;
const EVENT_MODE_VIRTUAL = "VIRTUAL";
const V1_FIELD_PREFIX = "wf:hg:";
const V2_FIELD_PREFIX = "wf:hg2:";
const v2Key = (systemId, bucket) => `hsgank2:${systemId}:${bucket}`;
const v1FieldId = (systemId, bucket) => `${V1_FIELD_PREFIX}${systemId}:${bucket}`;

function messageOf(err) {
  return String((err && err.message) || err).slice(0, MAX_DETAIL);
}

function createGank(deps) {
  const G = deps && deps.settings;
  if (!G || typeof G !== "object" || !Array.isArray(G.systemIds)) {
    return { ok: false, reason: "MISSING_DEPS", detail: "settings" };
  }
  for (const k of ["describeSystem", "empireFactionOf", "getWrecks", "onRumour"]) {
    if (typeof deps[k] !== "function") return { ok: false, reason: "MISSING_DEPS", detail: k };
  }
  const worldSeed = Number.isSafeInteger(deps.worldSeed) ? deps.worldSeed : 0;
  const curve = Array.isArray(deps.hourCurvePermille) ? deps.hourCurvePermille : null;
  const getHourOf = typeof deps.getHourOf === "function" ? deps.getHourOf : null;
  let passHourOf = null;
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => performance.now();
  const telemetry = deps.telemetry || null;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : null;

  const counters = Object.fromEntries(GANK_COUNTER_NAMES.map((name) => [name, 0]));
  const handled = new Map();
  const logged = new Set();
  let loggedBucket = null;
  let stopped = false;
  let lastPass = null;
  const getHubs = typeof deps.getHubs === "function" ? deps.getHubs : null;
  const routeOn = G.routeBonusEnabled === true;
  let passFlow = new Map();
  let routeRoutes = null;
  let routeSystemIds = G.systemIds;

  function log(line) {
    if (!logger) return;
    try {
      logger.log(`highsecLife: gank ${line}`);
    } catch (_err) {
    }
  }

  function metric(kind, name, value) {
    if (!telemetry || typeof telemetry[kind] !== "function") return;
    try {
      telemetry[kind](name, value);
    } catch (_err) {
    }
  }

  function bump(name) {
    if (Object.prototype.hasOwnProperty.call(counters, name)) counters[name] += 1;
  }

  function soft(fn, arg) {
    try {
      return fn(arg) || null;
    } catch (_err) {
      return null;
    }
  }

  function governorAdmits() {
    try {
      const g = typeof deps.getGovernor === "function" ? deps.getGovernor() : null;
      return !g || typeof g.admits !== "function" || g.admits(WORK_CLASS) !== false;
    } catch (_err) {
      return true;
    }
  }

  function failOnce(systemId, bucket, detail) {
    bump("failed");
    if (loggedBucket !== bucket) {
      logged.clear();
      loggedBucket = bucket;
    }
    if (logged.has(systemId)) return;
    logged.add(systemId);
    log(`field in ${systemId} (bucket ${bucket}) failed - ${String(detail || "NO_RESULT").slice(0, MAX_DETAIL)}`);
  }

  function rumour(event) {
    try {
      if (deps.onRumour(event) === true) bump("rumoursAdded");
    } catch (_err) {
    }
  }

  function hubsOf() {
    try {
      return getHubs ? getHubs() : null;
    } catch (_err) {
      return null;
    }
  }

  function routeFlowOf(systemId) {
    if (!routeOn) return 0;
    const known = passFlow.get(systemId);
    if (known !== undefined) return known;
    let flow = 0;
    try {
      const hubs = hubsOf();
      const r = hubs && typeof hubs.systemFlowIsk === "function" ? hubs.systemFlowIsk(systemId) : null;
      flow = r && r.ok === true && Number.isFinite(r.flowIsk) && r.flowIsk > 0 ? r.flowIsk : 0;
    } catch (_err) {
      flow = 0;
    }
    passFlow.set(systemId, flow);
    return flow;
  }

  function routePermille(bonusPermille, systemId) {
    const flow = routeFlowOf(systemId);
    if (!(flow > 0) || !(bonusPermille > 0)) return 0;
    return Math.floor((bonusPermille * Math.min(flow, G.routeFlowRefIsk)) / G.routeFlowRefIsk);
  }

  function routeBonusOn(systemId) {
    return routePermille(G.routeGankBonusPermille, systemId) > 0
      || routePermille(G.routeValueBonusPermille, systemId) > 0;
  }

  function routeValueOf(systemId, valueIsk) {
    const bonus = routePermille(G.routeValueBonusPermille, systemId);
    if (bonus === 0) return valueIsk;
    const v = Math.floor((valueIsk * (PERMILLE + bonus)) / PERMILLE);
    return Number.isSafeInteger(v) ? v : valueIsk;
  }

  function passSystemIds() {
    if (!routeOn || !(G.routeSystemsMax > 0)) return G.systemIds;
    let listed = null;
    try {
      const hubs = hubsOf();
      listed = hubs && typeof hubs.listRoutes === "function" ? hubs.listRoutes() : null;
    } catch (_err) {
      listed = null;
    }
    if (!listed || listed.ok !== true || !Array.isArray(listed.routes)) return G.systemIds;
    if (listed.routes === routeRoutes) return routeSystemIds;
    const flow = new Map();
    for (const r of listed.routes) {
      if (!r || !(r.flowIsk > 0) || !Array.isArray(r.systems)) continue;
      for (const id of new Set(r.systems)) flow.set(id, (flow.get(id) || 0) + r.flowIsk);
    }
    const base = new Set(G.systemIds);
    const extra = [...flow].filter(([id]) => {
      if (base.has(id)) return false;
      const desc = soft(deps.describeSystem, id);
      return Boolean(desc && desc.secClass === HOME_BAND);
    }).sort((a, b) => (b[1] - a[1]) || (a[0] - b[0])).slice(0, G.routeSystemsMax).map(([id]) => id);
    routeRoutes = listed.routes;
    routeSystemIds = Object.freeze([...G.systemIds, ...extra]);
    return routeSystemIds;
  }

  function createV2() {
    for (const k of ["getPopulation", "getStore", "systemSecMilliOf"]) {
      if (typeof deps[k] !== "function") return { ok: false, reason: "MISSING_DEPS", detail: k };
    }
    const repo = createGankRepository();
    const civ = deps.civilianHulls || null;
    const profileIdOf = civ && typeof civ.civilianProfileId === "function" ? civ.civilianProfileId : null;
    const haulers = civ && Array.isArray(civ.CIVILIAN_HULLS)
      ? civ.CIVILIAN_HULLS.filter((h) => h && Array.isArray(h.roles) && h.roles.includes(HAULER_ROLE)) : [];
    const cargoRows = Array.isArray(deps.cargoRows) ? deps.cargoRows : HAULER_CARGO;
    const hullClasses = Object.freeze(Object.keys(VICTIM_CLASSES));
    const W = Object.freeze({ valueUnitIsk: G.valueUnitIsk, escortFactorPermille: G.escortFactorPermille,
      standingFactorPermille: G.standingFactorPermille, goodStandingMin: G.goodStandingMin });
    const ehpOf = Object.freeze({ INDUSTRIAL: G.victimEhpIndustrial, DST: G.victimEhpDst,
      FREIGHTER: G.victimEhpFreighter });
    let valueTable = null;
    let valueTriedPass = -1;

    const rngOf = (stream, systemId, bucket) => createRng(deriveSeed(worldSeed >>> 0, stream, systemId, bucket));

    function valueTableFor(pass) {
      if (valueTable) return valueTable;
      if (valueTriedPass === pass) return null;
      valueTriedPass = pass;
      let facts = null;
      try {
        const ids = valueTypeIdsOf(haulers, cargoRows, profileIdOf);
        const r = typeof deps.readItemTypeFacts === "function" && ids.length > 0 ? deps.readItemTypeFacts(ids) : null;
        facts = r && r.ok === true && r.facts ? r.facts : null;
      } catch (_err) {
        facts = null;
      }
      if (!facts) {
        bump("valueFallback");
        return null;
      }
      valueTable = buildValueTable(facts, haulers, cargoRows, profileIdOf).table;
      return valueTable;
    }

    function observed(systemId) {
      try {
        const p = typeof deps.getPresence === "function" ? deps.getPresence() : null;
        return Boolean(p && typeof p.isObserved === "function" && p.isObserved(systemId) === true);
      } catch (_err) {
        return false;
      }
    }

    function concordDelay(systemId) {
      try {
        const r = typeof deps.concordResponseDelayMs === "function" ? deps.concordResponseDelayMs(systemId) : null;
        if (r && r.ok === true && Number.isSafeInteger(r.ms) && r.ms > 0) return r.ms;
      } catch (_err) {
      }
      bump("concordFallback");
      return G.concordDelayFallbackMs;
    }

    function readGangs(store, systemId) {
      try {
        const r = store.transaction("highsecLife.gankRead", (tx) => {
          const listed = repo.listActiveIn(tx, systemId, G.maxGangsPerSystem);
          if (!listed.ok) return listed;
          const counted = repo.countActive(tx);
          if (!counted.ok) return counted;
          return { ok: true, gangs: listed.gangs, count: counted.count };
        });
        if (!r || r.ok !== true) return { ok: false, reason: (r && r.reason) || "TX_FAILED" };
        return r.value && r.value.ok === true ? r.value : { ok: false, reason: (r.value && r.value.reason) || "READ" };
      } catch (err) {
        return { ok: false, reason: `THREW: ${messageOf(err)}` };
      }
    }

    function effectFor(s) {
      return (tx, field) => {
        let gangId;
        let prior;
        let created = false;
        if (s.pick.kind === "NEW") {
          const counted = repo.countActive(tx);
          if (!counted.ok) return counted;
          if (counted.count >= G.maxGangs) return { ok: false, reason: "NO_GANG_SLOT" };
          const next = repo.nextGangIdInTx(tx);
          if (!next.ok) return next;
          gangId = next.gangId;
          prior = { gang_id: gangId, sec_milli: G.startSecMilli, sec_at: s.now, standing_milli: 0, ganks: 0, kills: 0,
            state: GANG_STATE.ACTIVE };
          created = true;
        } else {
          prior = s.pick.gang;
          gangId = prior.gang_id;
        }
        const after = gangAfterGank(prior, s.killed, s.now, G);
        const written = created
          ? repo.insertGangInTx(tx, { gang_id: gangId, name: gangNameOf(worldSeed, gangId), base_system_id: s.systemId,
            empire_faction_id: s.factionId, ...after, created_at: s.now, updated_at: s.now })
          : repo.updateGangInTx(tx, gangId, prior.version, { ...after, updated_at: s.now });
        if (!written.ok) return written;
        const c = s.victim;
        const ev = repo.insertEventInTx(tx, { gank_key: s.key, system_id: s.systemId, bucket: s.bucket, at: s.at,
          gang_id: gangId, victim_pilot_id: c.pilotId,
          victim_identity_key: Number.isSafeInteger(c.identityKey) && c.identityKey >= 0 ? c.identityKey : 0,
          victim_type_id: c.shipTypeId, victim_class: c.hullClass,
          escorts: Number.isSafeInteger(c.escorts) && c.escorts >= 0 ? c.escorts : 0, gankers: s.gankers,
          value_isk: s.valueIsk, damage: s.resolved.damage, effective_ehp: s.resolved.effectiveEhp,
          outcome: s.resolved.outcome, mode: EVENT_MODE_VIRTUAL, field_id: field.fieldId });
        if (!ev.ok) return ev;
        const pruned = repo.pruneInTx(tx, s.now - G.eventRetentionMs, G.pruneMaxRows);
        if (!pruned.ok) return pruned;
        return { ok: true, gangId, gangCreated: created, gangRetired: after.state === GANG_STATE.RETIRED };
      };
    }

    function settlePod(population, victim, systemId, now) {
      let r = null;
      try {
        r = typeof population.killVirtual === "function"
          ? population.killVirtual(victim.pilotId, systemId, victim.seq, now) : null;
      } catch (err) {
        bump("failed");
        log(`pod of ${victim.pilotId} failed - ${messageOf(err)}`);
        return;
      }
      if (r && r.ok === true) {
        bump("podApplied");
        return;
      }
      if (r && GANK_POD_REFUSALS.includes(r.reason)) {
        bump(`podRefused.${r.reason}`);
        return;
      }
      bump("failed");
      log(`pod of ${victim.pilotId} refused - ${String((r && r.reason) || "NO_RESULT").slice(0, MAX_DETAIL)}`);
    }

    function populationReady(x) {
      const { systemId, bucket, wrecks } = x;
      if (!wrecks || typeof wrecks.placeGankFieldWith !== "function") {
        bump("refused.WRECKS");
        handled.set(systemId, bucket);
        return null;
      }
      const population = soft(deps.getPopulation);
      const popStatus = population && typeof population.getStatus === "function"
        ? soft(() => population.getStatus()) : null;
      if (!popStatus || popStatus.state !== POPULATION_RUNNING || typeof population.gankCandidatesIn !== "function") {
        bump("noPopulation");
        handled.set(systemId, bucket);
        return null;
      }
      return population;
    }

    function step(x) {
      const population = populationReady(x);
      if (population === null) return "next";
      if (live !== null && observed(x.systemId)) {
        const offered = live.offer({ systemId: x.systemId, bucket: x.bucket, at: x.plan.at, factionId: x.factionId,
          plan: x.plan, now: x.now });
        if (offered === "PENDING" || offered === "TAKEN") {
          if (offered === "PENDING") bump("livePending");
          handled.set(x.systemId, x.bucket);
          return "next";
        }
        if (offered === "CAP") bump("liveCapVirtual");
      }
      return settleVirtual(x, population);
    }

    function settleVirtual(x, known) {
      const population = known || populationReady(x);
      if (population === null) return "next";
      const { systemId, bucket, now, budget, plan, factionId, wrecks } = x;
      if (observed(systemId)) bump("observedVirtual");
      const table = valueTableFor(counters.passes);
      let candidates = [];
      try {
        const list = population.gankCandidatesIn(systemId, { factionId, limit: G.maxCandidates, hullClasses });
        candidates = Array.isArray(list) ? list.filter((c) => c && hullClasses.includes(c.hullClass)) : [];
      } catch (_err) {
        candidates = [];
      }
      const picked = pickVictim(candidates, table, W, rngOf("hs-gank2-victim", systemId, bucket));
      if (!picked.ok) {
        bump("noVictim");
        handled.set(systemId, bucket);
        return "next";
      }
      if (budget.attempts >= G.maxPerPass) return "stop";
      budget.attempts += 1;
      const store = soft(deps.getStore);
      if (!store || typeof store.transaction !== "function") {
        failOnce(systemId, bucket, "NO_STORE");
        return "retry";
      }
      const read = readGangs(store, systemId);
      if (!read.ok) {
        failOnce(systemId, bucket, read.reason);
        return "retry";
      }
      const sec = soft(deps.systemSecMilliOf, systemId);
      const systemSecMilli = Number.isSafeInteger(sec) ? sec : MAX_SEC_MILLI;
      const pick = pickGang(read.gangs, read.count, systemSecMilli, now, G, rngOf("hs-gank2-gang", systemId, bucket));
      if (pick.kind === "NONE") {
        bump("noGang");
        handled.set(systemId, bucket);
        return "next";
      }
      const victim = picked.victim;
      const crewRng = rngOf("hs-gank2-crew", systemId, bucket);
      const gankers = Math.max(1, victim.hullClass === "FREIGHTER"
        ? crewRng.nextInt(G.gankersFreighterMin, G.gankersFreighterMax)
        : crewRng.nextInt(G.gankersHaulerMin, G.gankersHaulerMax));
      const resolved = resolveGank({ gankers, gankerDps: G.gankerDps, concordDelayMs: concordDelay(systemId),
        victimEhp: ehpOf[victim.hullClass],
        escorts: Number.isSafeInteger(victim.escorts) && victim.escorts >= 0 ? victim.escorts : 0,
        maxEscortsCounted: G.maxEscortsCounted, escortEhpPermille: G.escortEhpPermille,
        varMinPermille: G.damageVarMinPermille, varMaxPermille: G.damageVarMaxPermille },
      deriveSeed(worldSeed >>> 0, "hs-gank2-resolve", systemId, bucket));
      if (!resolved.ok) {
        failOnce(systemId, bucket, `${resolved.reason}:${resolved.detail}`);
        handled.set(systemId, bucket);
        return "next";
      }
      const killed = resolved.outcome === OUTCOME.KILLED;
      const key = v2Key(systemId, bucket);
      const spec = { systemId, bucket, at: plan.at, now, factionId, key, pick, victim, gankers, killed, resolved,
        valueIsk: routeValueOf(systemId,
          Number.isSafeInteger(picked.valueIsk) && picked.valueIsk >= 0 ? picked.valueIsk : 0) };
      let r;
      try {
        r = wrecks.placeGankFieldWith({ key, payload: { systemId, bucket, at: plan.at, v: 2 }, systemId, bucket,
          at: plan.at, factionId, fieldIdPrefix: V2_FIELD_PREFIX, blockFieldId: v1FieldId(systemId, bucket),
          victim: killed ? { hullGroup: VICTIM_CLASSES[victim.hullClass], typeId: victim.shipTypeId } : null,
          gankers: { hullGroup: GANKER.hullGroup, typeId: GANKER.typeId, count: gankers }, ttlMs: G.fieldTtlMs },
        effectFor(spec));
      } catch (err) {
        failOnce(systemId, bucket, `THREW: ${messageOf(err)}`);
        return "retry";
      }
      if (!r || r.ok !== true) {
        if (r && r.reason === "BUCKET_TAKEN") {
          bump("bucketTaken");
          handled.set(systemId, bucket);
          return "next";
        }
        failOnce(systemId, bucket, r && `${r.reason}${r.stage ? `@${r.stage}` : ""}`);
        if (r && r.stage === RETRY_STAGE) return "retry";
        handled.set(systemId, bucket);
        return "next";
      }
      handled.set(systemId, bucket);
      if (r.duplicate === true) {
        bump("duplicate");
        return "next";
      }
      bump("created");
      if (routeBonusOn(systemId)) bump("routeBonusApplied");
      budget.created += 1;
      metric("count", GANK_METRICS.fields, 1);
      const value = r.value || {};
      if (value.gangCreated === true) {
        bump("gangCreated");
        if (live !== null) live.markGangsDirty();
      }
      if (value.gangRetired === true) bump("gangRetired");
      if (killed) {
        bump("victimKilled");
        metric("count", GANK_METRICS.kills, 1);
        settlePod(population, victim, systemId, now);
      } else {
        bump("victimSurvived");
      }
      const gangName = pick.kind === "NEW"
        ? (Number.isSafeInteger(value.gangId) ? gangNameOf(worldSeed, value.gangId) : null) : pick.gang.name;
      rumour({ systemId, bucket, at: plan.at, shipsLost: gankers + (killed ? 1 : 0), mode: EVENT_MODE_VIRTUAL,
        gangName, victimTypeId: victim.shipTypeId });
      return "next";
    }

    let live = null;
    if (G.liveEnabled === true) {
      const made = createGankLive({ deps, settings: G, worldSeed, repo, bump, metric, log, nowMs,
        core: { settleVirtual, readGangs, valueTableFor: () => valueTableFor(counters.passes), rngOf, observed,
          concordDelay, W, ehpOf, hullClasses, v2Key, v1FieldId, fieldIdPrefix: V2_FIELD_PREFIX,
          killsMetric: GANK_METRICS.kills } });
      if (made.ok) live = made.live;
      else {
        liveError = `${made.reason}${made.detail ? `:${made.detail}` : ""}`;
        log(`live off - ${liveError}`);
      }
    }

    return { ok: true, step, live };
  }

  let liveError = null;
  const v2Made = G.v2Enabled === true ? createV2() : null;
  if (v2Made && !v2Made.ok) return v2Made;
  const v2 = v2Made ? v2Made : null;
  const live = v2 && v2.live ? v2.live : null;

  function step(systemId, bucket, now, budget) {
    if (handled.get(systemId) === bucket) return "next";
    const desc = soft(deps.describeSystem, systemId);
    if (!desc || desc.secClass !== HOME_BAND) {
      bump("notHighsec");
      handled.set(systemId, bucket);
      return "next";
    }
    const plan = planGank(systemId, bucket, worldSeed, curve, G, passHourOf,
      routePermille(G.routeGankBonusPermille, systemId));
    if (plan.roll === ROLL.QUIET) {
      bump("quiet");
      handled.set(systemId, bucket);
      return "next";
    }
    if (now < plan.at) return "next";
    if (plan.at + G.fieldTtlMs <= now) {
      bump("tooLate");
      handled.set(systemId, bucket);
      return "next";
    }
    if (budget.created >= G.maxPerPass) return "stop";
    if (!governorAdmits()) {
      bump("deferred.GOVERNOR");
      return "stop";
    }
    const faction = soft(deps.empireFactionOf, systemId);
    if (!faction || faction.ok !== true || !Number.isSafeInteger(faction.factionId) || faction.factionId <= 0) {
      bump("noFaction");
      handled.set(systemId, bucket);
      return "next";
    }
    const wrecks = soft(deps.getWrecks);
    if (v2) return v2.step({ systemId, bucket, now, budget, plan, factionId: faction.factionId, wrecks });
    if (!wrecks || typeof wrecks.placeGankField !== "function") {
      bump("refused.WRECKS");
      handled.set(systemId, bucket);
      return "next";
    }
    const hulls = hullsOf(faction.factionId);
    const shipsLost = 1 + plan.gankers;
    let r;
    try {
      r = wrecks.placeGankField({ systemId, bucket, at: plan.at, factionId: faction.factionId,
        victim: { hullGroup: VICTIM_HULL_GROUPS[plan.victimKind], typeId: hulls[plan.victimKind] },
        gankers: { hullGroup: GANKER.hullGroup, typeId: GANKER.typeId, count: plan.gankers }, ttlMs: G.fieldTtlMs });
    } catch (err) {
      failOnce(systemId, bucket, `THREW: ${messageOf(err)}`);
      return "next";
    }
    if (!r || r.ok !== true) {
      failOnce(systemId, bucket, r && `${r.reason}${r.stage ? `@${r.stage}` : ""}`);
      if (!(r && r.stage === RETRY_STAGE)) handled.set(systemId, bucket);
      return "next";
    }
    handled.set(systemId, bucket);
    if (r.duplicate === true) {
      bump("duplicate");
    } else {
      bump("created");
      if (routeBonusOn(systemId)) bump("routeBonusApplied");
      budget.created += 1;
      metric("count", GANK_METRICS.fields, 1);
    }
    rumour({ systemId, bucket, at: plan.at, shipsLost });
    return "next";
  }

  function runPass(now) {
    if (stopped) return { ok: false, reason: "STOPPED" };
    const t0 = nowMs();
    const budget = { created: 0, attempts: 0 };
    bump("passes");
    try {
      const bucket = bucketOf(now, G.bucketMs);
      passHourOf = getHourOf ? soft(getHourOf) : null;
      if (routeOn) passFlow = new Map();
      for (const systemId of passSystemIds()) {
        if (step(systemId, bucket, now, budget) === "stop") break;
      }
      lastPass = { at: now, bucket, created: budget.created };
    } catch (err) {
      bump("failed");
      log(`pass failed - ${messageOf(err)}`);
    }
    metric("observe", GANK_METRICS.passMs, Math.round((nowMs() - t0) * MS_DECIMALS) / MS_DECIMALS);
    return { ok: true, created: budget.created };
  }

  function runLivePass(now) {
    if (stopped || live === null) return { ok: false, reason: "STOPPED" };
    return live.runPass(now);
  }

  return { ok: true, gank: Object.freeze({
    runPass,
    getStatus: () => Object.freeze({ systems: G.systemIds.length, handled: handled.size, lastPass,
      ...(live !== null ? { live: live.status() } : {}), ...(liveError !== null ? { liveError } : {}),
      counters: Object.freeze({ ...counters }) }),
    stop: () => {
      stopped = true;
      if (live !== null) live.stop();
    },
    ...(live !== null ? { runLivePass, isGankShip: (id) => live.isGankShip(id) } : {}),
  }) };
}

module.exports = { createGank, v2Key, V2_FIELD_PREFIX, V1_FIELD_PREFIX };
