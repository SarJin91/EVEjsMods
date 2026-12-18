"use strict";

const { createPoller } = require("../presence/poller");
const { parseKinds, MAX_DETAIL_LENGTH } = require("./schema");

const OWNER_PREFIX = "navyWatch:";
const MAX_LOGGED = 1000;
const SEAM_UNAVAILABLE = "NPC_HOSTILITY_SEAM_UNAVAILABLE";
const POSITIVE_INT_KEYS = Object.freeze(["pollMs", "rangeMeters", "clusterMeters", "maxSystemsPerPass",
  "maxWatchersPerSystem", "maxScansPerPass"]);
const METRICS = Object.freeze({
  systems: "npcHostility.navyWatch.systems",
  watchers: "npcHostility.navyWatch.watchers",
  engaged: "npcHostility.navyWatch.engaged",
  skipped: "npcHostility.navyWatch.skipped",
  failed: "npcHostility.navyWatch.failed",
  passMs: "npcHostility.navyWatch.passMs",
});

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL_LENGTH);
const distanceOf = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const isPoint = (p) => Boolean(p) && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);

function parseIds(value) {
  if (typeof value !== "string") return { ok: false };
  const parts = value.split(",").map((part) => part.trim()).filter((part) => part !== "");
  const ids = parts.map(Number);
  if (ids.length === 0 || !ids.every(isId) || new Set(ids).size !== ids.length) return { ok: false };
  return { ok: true, ids };
}

function navyWatchSettingsOf(config) {
  const h = config && config.npcHostility;
  const n = h && h.navyWatch;
  if (!n || typeof n !== "object") return { ok: false, detail: "npcHostility.navyWatch section missing" };
  for (const key of ["enabled", "siteContentTargets"]) {
    if (typeof n[key] !== "boolean") return { ok: false, detail: `navyWatch.${key} is not a boolean` };
  }
  for (const key of POSITIVE_INT_KEYS) {
    if (!isId(n[key])) return { ok: false, detail: `navyWatch.${key} is not a positive integer` };
  }
  if (!isId(h.maxScanEntities)) return { ok: false, detail: "maxScanEntities is not a positive integer" };
  const factions = parseIds(n.factionIds);
  if (!factions.ok) return { ok: false, detail: "navyWatch.factionIds is not a faction id list" };
  const kinds = parseKinds(n.skipKinds);
  if (!kinds.ok) return { ok: false, detail: "navyWatch.skipKinds is not a kind list" };
  return { ok: true, settings: Object.freeze({ enabled: n.enabled, siteContentTargets: n.siteContentTargets,
    ...Object.fromEntries(POSITIVE_INT_KEYS.map((key) => [key, n[key]])), maxScanEntities: h.maxScanEntities,
    factionIds: Object.freeze(factions.ids), skipKinds: Object.freeze(kinds.kinds) }) };
}

function createNavyWatch(deps) {
  const cfg = deps.config;
  const getNpcHostility = deps.getNpcHostility;
  const presence = deps.presence;
  const scene = deps.scene;
  const factionOfCandidate = deps.factionOfCandidate;
  const pirates = deps.pirateFactionIds;
  const pirateIds = Object.freeze([...pirates].filter(isId).sort((a, b) => a - b));
  const telemetry = deps.telemetry || null;
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const watchFactions = new Set(cfg.factionIds);
  const known = new Map();
  const logged = new Set();
  let cursor = 0;
  let stopped = false;
  let passes = 0;
  let last = null;

  function metric(kind, name, value) {
    if (!telemetry || typeof telemetry[kind] !== "function") return;
    try {
      telemetry[kind](name, value);
    } catch (_err) {
    }
  }

  function factionOf(c) {
    try {
      const id = factionOfCandidate(c);
      return isId(id) ? id : 0;
    } catch (_err) {
      return 0;
    }
  }

  function hostilityOf() {
    try {
      const h = getNpcHostility();
      return h && typeof h.scan === "function" && typeof h.sync === "function"
        && typeof h.releaseOwner === "function" && typeof h.ownerOf === "function" ? h : null;
    } catch (_err) {
      return null;
    }
  }

  function pickSystems(all) {
    if (all.length <= cfg.maxSystemsPerPass) {
      cursor = 0;
      return all;
    }
    const start = cursor % all.length;
    cursor = start + cfg.maxSystemsPerPass;
    const picked = [];
    for (let i = 0; i < cfg.maxSystemsPerPass; i += 1) picked.push(all[(start + i) % all.length]);
    return picked.sort((a, b) => a - b);
  }

  function releaseGone(hostility, observed) {
    for (const systemId of [...known.keys()]) {
      if (observed.has(systemId)) continue;
      const res = hostility.releaseOwner(OWNER_PREFIX + systemId);
      if (res && res.ok === true) known.delete(systemId);
    }
  }

  function watchersOf(hostility, ships, ownerKey, tally) {
    const watchers = [];
    for (const ship of [...ships].sort((a, b) => a.entityId - b.entityId)) {
      if (watchers.length >= cfg.maxWatchersPerSystem) break;
      if (!ship || !isId(ship.entityId) || !isPoint(ship.position)) continue;
      const factionId = factionOf(ship) || (isId(ship.navyFactionId) ? ship.navyFactionId : 0);
      if (!watchFactions.has(factionId)) continue;
      const owner = hostility.ownerOf(ship.entityId);
      const own = owner === ownerKey;
      if ((owner !== null && owner !== undefined && !own) || ship.foreignOrder !== false
        || ship.playerTarget !== false || (ship.lneSide !== false && !own)) {
        tally.skipped += 1;
        continue;
      }
      watchers.push({ entityId: ship.entityId, position: ship.position, factionId, liveKind: ship.liveKind,
        profileId: ship.profileId });
    }
    return watchers;
  }

  function clustersOf(watchers) {
    const clusters = [];
    const placed = new Set();
    for (const w of watchers) {
      if (placed.has(w.entityId)) continue;
      const members = watchers.filter((o) => !placed.has(o.entityId) && o.factionId === w.factionId
        && distanceOf(w.position, o.position) <= cfg.clusterMeters);
      for (const m of members) placed.add(m.entityId);
      clusters.push({ factionId: w.factionId, center: w.position, probeEntityId: w.entityId, members });
    }
    return clusters;
  }

  function targetsOf(hostility, systemId, cluster, excludeIds, tally) {
    const read = hostility.scan({ systemId, selfFactionId: cluster.factionId, center: cluster.center,
      rangeMeters: cfg.rangeMeters, probeEntityId: cluster.probeEntityId, excludeIds,
      skipSiteContent: !cfg.siteContentTargets, targetFactionIds: pirateIds });
    if (!read || read.ok !== true || !Array.isArray(read.hostiles)) {
      tally.failed += 1;
      return null;
    }
    const memberIds = new Set(cluster.members.map((m) => m.entityId));
    return read.hostiles.filter((c) => c && isId(c.entityId)
      && (pirates.has(factionOf(c)) || memberIds.has(c.attackingId)))
      .sort((a, b) => a.distanceMeters - b.distanceMeters || a.entityId - b.entityId);
  }

  function assign(cluster, targets, previous, out) {
    if (targets === null) {
      for (const m of cluster.members) out.set(m.entityId, previous.get(m.entityId) || 0);
      return;
    }
    const ids = new Set(targets.map((t) => t.entityId));
    const taken = new Set();
    const free = [];
    for (const m of cluster.members) {
      const kept = previous.get(m.entityId);
      if (kept && ids.has(kept)) {
        out.set(m.entityId, kept);
        taken.add(kept);
      } else {
        free.push(m);
      }
    }
    const order = [...targets.filter((t) => !taken.has(t.entityId)), ...targets.filter((t) => taken.has(t.entityId))];
    free.forEach((m, i) => out.set(m.entityId, order.length === 0 ? 0 : order[i % order.length].entityId));
  }

  function logEngaged(systemId, watchers, sync, assigned) {
    const byId = new Map(watchers.map((w) => [w.entityId, w]));
    for (const id of Array.isArray(sync.engaged) ? sync.engaged : []) {
      const w = byId.get(id);
      if (!w || logged.has(id)) continue;
      if (logged.size >= MAX_LOGGED) logged.clear();
      logged.add(id);
      log(`npcHostility: navy watch ${id} in ${systemId} kind=${w.liveKind || "none"} `
        + `profile=${w.profileId || "none"} faction=${w.factionId} -> engaged ${assigned.get(id)}`);
    }
  }

  function watchSystem(hostility, systemId, tally, budget) {
    const read = scene.readArmedNpcs(systemId, { maxScanEntities: cfg.maxScanEntities, excludeKinds: cfg.skipKinds,
      skipSiteContent: true });
    if (!read || read.ok !== true || !Array.isArray(read.ships)) {
      tally.failed += 1;
      return;
    }
    tally.systems += 1;
    const ownerKey = OWNER_PREFIX + systemId;
    const watchers = watchersOf(hostility, read.ships, ownerKey, tally);
    const previous = known.get(systemId);
    if (watchers.length === 0 && !previous) return;
    tally.watchers += watchers.length;
    const excludeIds = watchers.map((w) => w.entityId);
    const assigned = new Map();
    for (const cluster of clustersOf(watchers)) {
      let targets = null;
      if (budget.scans > 0) {
        budget.scans -= 1;
        targets = targetsOf(hostility, systemId, cluster, excludeIds, tally);
      }
      assign(cluster, targets, previous || new Map(), assigned);
    }
    const attackers = excludeIds.map((entityId) => ({ entityId, targetId: assigned.get(entityId) || 0 }));
    const factions = new Set(watchers.map((w) => w.factionId));
    const sync = hostility.sync({ ownerKey, systemId, attackers, replaceOrders: false, strictOrders: true,
      factionId: factions.size === 1 ? [...factions][0] : 0 });
    if (!sync || sync.ok !== true) {
      tally.failed += 1;
      return;
    }
    const refused = new Set((Array.isArray(sync.refused) ? sync.refused : []).map((r) => r && r.entityId));
    const next = new Map();
    for (const a of attackers) if (a.targetId > 0 && !refused.has(a.entityId)) next.set(a.entityId, a.targetId);
    tally.engaged += next.size;
    if (watchers.length === 0) known.delete(systemId);
    else known.set(systemId, next);
    logEngaged(systemId, watchers, sync, assigned);
  }

  function runPass() {
    if (stopped) return { ok: false, reason: "stopped" };
    const t0 = now();
    const hostility = hostilityOf();
    if (hostility === null) return { ok: false, reason: "NPC_HOSTILITY_UNAVAILABLE" };
    let observed;
    try {
      observed = presence.observedSystems();
    } catch (err) {
      return { ok: false, reason: "PRESENCE_FAILED", detail: messageOf(err) };
    }
    const all = [...new Set((Array.isArray(observed) ? observed : []).map(Number).filter(isId))]
      .sort((a, b) => a - b);
    const tally = { systems: 0, watchers: 0, engaged: 0, skipped: 0, failed: 0 };
    try {
      releaseGone(hostility, new Set(all));
    } catch (_err) {
      tally.failed += 1;
    }
    const budget = { scans: cfg.maxScansPerPass };
    for (const systemId of pickSystems(all)) {
      try {
        watchSystem(hostility, systemId, tally, budget);
      } catch (_err) {
        tally.failed += 1;
      }
    }
    metric("count", METRICS.systems, tally.systems);
    metric("count", METRICS.watchers, tally.watchers);
    metric("count", METRICS.engaged, tally.engaged);
    metric("count", METRICS.skipped, tally.skipped);
    metric("count", METRICS.failed, tally.failed);
    metric("observe", METRICS.passMs, Math.max(0, now() - t0));
    passes += 1;
    last = Object.freeze({ ...tally });
    return { ok: true, systems: tally.systems, watchers: tally.watchers, engaged: tally.engaged };
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    const hostility = hostilityOf();
    for (const systemId of known.keys()) {
      try {
        if (hostility) hostility.releaseOwner(OWNER_PREFIX + systemId);
      } catch (_err) {
      }
    }
    known.clear();
    logged.clear();
  }

  function status() {
    return Object.freeze({ state: stopped ? "stopped" : "running", passes, systems: known.size, last });
  }

  return Object.freeze({ runPass, stop, status });
}

function startNavyWatch(deps) {
  const { config, logger } = deps || {};
  const log = logger && typeof logger.log === "function" ? (line) => logger.log(line) : () => {};
  const off = (why, reason, detail) => {
    log(`npcHostility: navy watch off (${why})`);
    return { ok: false, reason, ...(detail ? { detail } : {}) };
  };
  try {
    const h = config && config.npcHostility;
    if (!h || h.enabled !== true) return off("npcHostility.enabled=false", "disabled_by_config");
    if (!h.navyWatch || h.navyWatch.enabled !== true) {
      return off("npcHostility.navyWatch.enabled=false", "disabled_by_config");
    }
    const parsed = navyWatchSettingsOf(config);
    if (!parsed.ok) return off(parsed.detail, "INVALID_SETTINGS", parsed.detail);
    const scene = deps.scene;
    if (!scene || typeof scene.readArmedNpcs !== "function") {
      return off("scene has no readArmedNpcs", SEAM_UNAVAILABLE, "readArmedNpcs");
    }
    const hostility = typeof deps.getNpcHostility === "function" ? deps.getNpcHostility() : null;
    const hostilityState = hostility && typeof hostility.getStatus === "function"
      ? hostility.getStatus().state : "missing";
    if (hostilityState !== "ready") {
      return off(`npcHostility ${hostilityState}`, "NPC_HOSTILITY_UNAVAILABLE", hostilityState);
    }
    const settings = parsed.settings;
    const watch = createNavyWatch({ config: settings, getNpcHostility: deps.getNpcHostility,
      presence: deps.presence, scene, factionOfCandidate: deps.factionOfCandidate,
      pirateFactionIds: deps.pirateFactionIds, telemetry: deps.telemetry || null, log, now: deps.now });
    const poller = createPoller({ runPass: watch.runPass, intervalMs: settings.pollMs,
      now: typeof deps.now === "function" ? deps.now : () => Date.now(), setTimer: deps.setTimer,
      label: "npcHostility.navyWatch", onError: (err) => log(`npcHostility: navy watch pass failed - ${messageOf(err)}`) });
    poller.start();
    log(`npcHostility: navy watch running (factions=${settings.factionIds.join(",")} range=${settings.rangeMeters})`);
    return { ok: true, navyWatch: Object.freeze({
      runPass: watch.runPass,
      status: watch.status,
      stop() {
        poller.stop();
        watch.stop();
      },
    }) };
  } catch (err) {
    return off("start failed", "NAVY_WATCH_START_FAILED", messageOf(err));
  }
}

function createUnavailableNavyWatch(reason) {
  const why = String(reason || "NAVY_WATCH_UNAVAILABLE");
  const refusal = Object.freeze({ ok: false, reason: why });
  const status = Object.freeze({ state: why === "disabled_by_config" ? "disabled_by_config" : "unavailable",
    reason: why });
  return Object.freeze({ runPass: () => refusal, status: () => status, stop() {} });
}

module.exports = { createNavyWatch, startNavyWatch, createUnavailableNavyWatch, navyWatchSettingsOf,
  NAVY_WATCH_METRICS: METRICS, NAVY_WATCH_OWNER_PREFIX: OWNER_PREFIX };
