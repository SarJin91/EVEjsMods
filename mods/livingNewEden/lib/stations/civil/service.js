"use strict";

const { performance } = require("node:perf_hooks");

const S = require("./schema");
const repo = require("./repository");
const { siteCandidates, pirateHomeSystems } = require("./sites");
const { planCivil, bootstrapRemaining, PLAN, BOOTSTRAP } = require("./planner");

const METRICS = Object.freeze({
  passMs: "civilStructures.passMs",
  planned: "civilStructures.planned",
  bootstrapped: "civilStructures.bootstrapped",
  onlined: "civilStructures.onlined",
  lostControl: "civilStructures.lostControl",
  BUDGET: "civilStructures.skipped.BUDGET",
  NO_SITE: "civilStructures.skipped.NO_SITE",
  FACTION_CAP: "civilStructures.skipped.FACTION_CAP",
  TOTAL_CAP: "civilStructures.skipped.TOTAL_CAP",
  SYSTEM_TAKEN: "civilStructures.skipped.SYSTEM_TAKEN",
  highsec: "civilStructures.live.highsec",
  lowsec: "civilStructures.live.lowsec",
  nullsec: "civilStructures.live.nullsec",
});
const COUNTER_NAMES = Object.freeze(["passes", "planned", "bootstrapped", "onlined", "lostControl", "noRoom", "noop",
  "failed", "pirateWorldReadFailed", ...S.SKIP_REASONS.map((r) => `skipped.${r}`)]);
const SERVICE_METHODS = Object.freeze(["getMode", "runPass", "readForUpkeepInTx", "bootstrapInTx", "getStatus",
  "stop", "isStopped"]);
const NO_ROOM = "NO_ROOM";

const messageOf = (err) => String((err && err.message) || err);

function safe(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function createCivilService(deps) {
  const { store, journal, registry, settings: P, worldSeed } = deps;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
  const telemetry = deps.telemetry || null;
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => performance.now();
  const pirateOn = Boolean(P.pirate && P.pirate.enabled === true);
  const params = Object.freeze({ bands: P.bands, targets: P.targets, maxPerSystem: P.maxPerSystem,
    maxAnchoringPerFaction: P.maxAnchoringPerFaction, maxTotal: P.maxTotal, rebuildCooldownMs: P.rebuildCooldownMs,
    largePermille: P.largePermille, bootstrapPermille: P.bootstrapPermille, minResourceUnits: P.minResourceUnits,
    planMs: P.planMs, worldSeed });
  const pirateParams = Object.freeze({ ...params, bands: Object.freeze([S.PIRATE_BAND]),
    targets: Object.freeze({ [S.PIRATE_BAND]: P.pirate ? P.pirate.perFaction : 0 }) });
  const paramsOf = (kind) => (kind === S.PIRATE_KIND ? pirateParams : params);
  const counters = Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]));
  const bootDone = new Set();
  const reachChecked = new Set();
  const noRoomLogged = new Set();
  const worldMissingLogged = new Map();
  let stopped = false;
  let cursor = 0;
  let lastPassAt = null;
  let live = Object.fromEntries(S.BANDS.map((b) => [b, 0]));
  let truncated = false;

  const metric = (fn) => {
    if (!telemetry) return;
    safe(() => fn(telemetry), null);
  };
  const bump = (name, n = 1) => {
    counters[name] += n;
  };
  const countSkip = (reason) => {
    if (!S.SKIP_REASONS.includes(reason)) return;
    bump(`skipped.${reason}`);
    metric((t) => t.count(METRICS[reason]));
  };

  const graphOf = () => safe(() => (typeof deps.getGraph === "function" ? deps.getGraph() : null), null);
  const corporationOf = (f) => safe(() => (typeof deps.corporationOf === "function" ? deps.corporationOf(f) : null),
    null);
  const worldRepositoryOf = () => safe(() => (typeof deps.getWorldRepository === "function"
    ? deps.getWorldRepository() : null), null);
  const entryOf = (f) => safe(() => registry.getFaction(f), null);
  const kindOf = (f) => {
    const e = entryOf(f);
    return e && typeof e.kind === "string" ? e.kind : null;
  };
  const homeRegionsOf = (f) => {
    const e = entryOf(f);
    return e && Array.isArray(e.homeRegionIds) ? e.homeRegionIds : [];
  };
  const territoryBySystem = () => Boolean(registry) && registry.territoryBySystem === true;

  function getMode() {
    if (stopped) return "stopped";
    return graphOf() ? "ready" : "off";
  }

  function unwrap(r) {
    if (r && r.ok === true) return r.value;
    return { ok: false, reason: (r && r.reason) || "TX_FAILED", ...(r && r.error ? { detail: messageOf(r.error) } : {}) };
  }

  const tx = (name, fn) => unwrap(store.transaction(name, fn));

  function mustInsert(db, rec) {
    const r = repo.insert(db, rec);
    if (!r.ok) throw new Error(`civil insert refused: ${r.reason} ${r.detail || ""}`);
    return r;
  }

  function candidatesOf(graph, factionId, kind, home) {
    const r = siteCandidates({ factionId, kind, bands: P.bands, graph, excludeSystemIds: P.excludeSystemIds,
      homeRegionIds: homeRegionsOf(factionId), homeRows: home, territoryBySystem: territoryBySystem() });
    return r.ok ? r.candidates : [];
  }

  function readHomeInTx(db, graph, factionId, liveSystems) {
    const worldRepo = worldRepositoryOf();
    if (!worldRepo || typeof worldRepo.getSystems !== "function") return { ok: false, reason: "WORLD_NOT_READY" };
    const homeSystems = pirateHomeSystems(graph, factionId, homeRegionsOf(factionId), territoryBySystem());
    const ids = [...new Set([...liveSystems, ...homeSystems])]
      .slice(0, P.pirate.maxHomeSystems);
    const r = worldRepo.getSystems(db, ids, { includeInfluence: false });
    if (!r || r.ok !== true) return { ok: false, reason: (r && r.reason) || "WORLD_READ_FAILED" };
    const rows = new Map();
    for (const s of r.systems) {
      rows.set(s.systemId, { controllerFactionId: s.controllerFactionId, occupationState: s.occupationState });
    }
    return { ok: true, rows, readIds: new Set(ids) };
  }

  function passView(rows, lostAt, homes) {
    const occupied = new Map();
    const factions = new Map();
    for (const r of rows) {
      occupied.set(r.systemId, (occupied.get(r.systemId) || 0) + 1);
      let f = factions.get(r.factionId);
      if (!f) {
        f = { counts: repo.emptyCounts(), lastCreatedAt: null };
        factions.set(r.factionId, f);
      }
      repo.addCount(f.counts, r.band, r.state, 1);
      if (f.lastCreatedAt === null || r.createdAt > f.lastCreatedAt) f.lastCreatedAt = r.createdAt;
    }
    return { occupied, factions, lostAt, homes: homes || new Map(), totalLive: rows.length };
  }

  function factionView(view, f) {
    return view.factions.get(f) || { counts: repo.emptyCounts(), lastCreatedAt: null };
  }

  function noteInserted(view, intent, now) {
    view.occupied.set(intent.systemId, (view.occupied.get(intent.systemId) || 0) + 1);
    let f = view.factions.get(intent.factionId);
    if (!f) {
      f = { counts: repo.emptyCounts(), lastCreatedAt: null };
      view.factions.set(intent.factionId, f);
    }
    repo.addCount(f.counts, intent.band, intent.onlineNow ? S.ONLINE : S.ANCHORING, 1);
    f.lastCreatedAt = now;
    view.totalLive += 1;
  }

  function readViewInTx(db, now, piratesOf) {
    const st = repo.readPassState(db, { limit: P.maxTotal + 1, lostSince: now - P.rebuildCooldownMs });
    if (!st.ok) return st;
    const pirates = typeof piratesOf === "function" ? piratesOf(st.live) : [];
    const homes = new Map();
    const homeFailures = new Map();
    const graph = pirates && pirates.length > 0 ? graphOf() : null;
    for (const f of graph ? pirates : []) {
      const liveSystems = st.live.filter((r) => r.factionId === f).map((r) => r.systemId);
      const h = readHomeInTx(db, graph, f, liveSystems);
      homes.set(f, h.ok ? h : null);
      if (!h.ok) homeFailures.set(f, h.reason || "WORLD_READ_FAILED");
    }
    return { ok: true, rows: st.live, view: passView(st.live, st.lostAt, homes), homeFailures };
  }

  function homeForInTx(db, factionId, kind, home, liveRows) {
    if (kind !== S.PIRATE_KIND) return { ok: true, rows: null };
    if (home) return home;
    const graph = graphOf();
    if (!graph) return { ok: false, reason: "GRAPH_NOT_READY" };
    return readHomeInTx(db, graph, factionId, liveRows.filter((r) => r.factionId === factionId)
      .map((r) => r.systemId));
  }

  function bootstrapInTx(db, factionId, now, limit, home) {
    const key = S.bootstrapKeyOf(factionId);
    const found = journal.findByKey(db, key);
    if (!found.ok) return found;
    if (found.found) return { ok: true, duplicate: true, done: true, inserted: 0, intents: [] };
    const graph = graphOf();
    if (!graph) return { ok: false, reason: "GRAPH_NOT_READY" };
    const corporationId = corporationOf(factionId);
    if (!Number.isSafeInteger(corporationId) || corporationId <= 0) return { ok: false, reason: "NO_CORPORATION" };
    const kind = kindOf(factionId);
    const read = readViewInTx(db, now, null);
    if (!read.ok) return read;
    const h = homeForInTx(db, factionId, kind, home, read.rows);
    if (!h.ok) return h;
    const kp = paramsOf(kind);
    const counts = repo.countFactionBands(db, factionId);
    if (!counts.ok) return counts;
    const seq = repo.maxSeq(db, factionId);
    if (!seq.ok) return seq;
    const remaining = bootstrapRemaining(counts.counts, kp);
    const max = Math.max(0, Math.min(Number.isSafeInteger(limit) ? limit : P.bootstrapMaxPerPass, remaining));
    const plan = planCivil({ factionId, kind, mode: BOOTSTRAP, counts: counts.counts,
      candidates: candidatesOf(graph, factionId, kind, h.rows), occupied: read.view.occupied,
      lostAt: read.view.lostAt, totalLive: read.view.totalLive, nextSeq: seq.seq + 1, now, maxIntents: max }, kp);
    const insertAll = () => {
      for (const it of plan.intents) {
        mustInsert(db, { factionId, seq: it.seq, corporationId, systemId: it.systemId, band: it.band, role: it.role,
          family: it.family, typeId: it.typeId, state: S.ONLINE, now });
      }
      return plan.intents.length;
    };
    const final = plan.intents.length >= remaining || plan.notes.includes(NO_ROOM)
      || (plan.skipped !== null && plan.skipped !== "TOTAL_CAP");
    if (!final) {
      insertAll();
      return { ok: true, duplicate: false, done: false, inserted: plan.intents.length, intents: plan.intents,
        skipped: plan.skipped };
    }
    const r = journal.applyOnce(db, { key, aggregate: { type: S.AGGREGATE, id: String(factionId) },
      eventType: S.EVENT_BOOTSTRAP, payload: { factionId, version: 1 } }, insertAll);
    if (!r.ok) return { ok: false, reason: r.reason, ...(r.error ? { detail: messageOf(r.error) } : {}) };
    return { ok: true, duplicate: r.duplicate === true, done: true, inserted: r.duplicate ? 0 : plan.intents.length,
      intents: r.duplicate ? [] : plan.intents, skipped: plan.skipped };
  }

  function insertPlannedInTx(db, intent, now, kind) {
    const corporationId = corporationOf(intent.factionId);
    if (!Number.isSafeInteger(corporationId) || corporationId <= 0) return { ok: false, reason: "NO_SITE" };
    const sys = repo.countLiveInSystem(db, intent.systemId);
    if (!sys.ok) return sys;
    if (sys.count >= P.maxPerSystem) return { ok: false, reason: "SYSTEM_TAKEN" };
    const lost = repo.lastDestroyedInSystem(db, intent.systemId);
    if (!lost.ok) return lost;
    if (lost.at !== null && lost.at + P.rebuildCooldownMs > now) return { ok: false, reason: "SYSTEM_TAKEN" };
    const counts = repo.countFactionBands(db, intent.factionId);
    if (!counts.ok) return counts;
    const c = counts.counts[intent.band] || { online: 0, anchoring: 0 };
    const anchoring = Object.keys(counts.counts).reduce((n, b) => n + counts.counts[b].anchoring, 0);
    if (c.online + c.anchoring >= (paramsOf(kind).targets[intent.band] || 0) || anchoring >= P.maxAnchoringPerFaction) {
      return { ok: false, reason: "FACTION_CAP" };
    }
    const total = repo.countLiveTotal(db);
    if (!total.ok) return total;
    if (total.count >= P.maxTotal) return { ok: false, reason: "TOTAL_CAP" };
    const seq = repo.maxSeq(db, intent.factionId);
    if (!seq.ok) return seq;
    const ins = mustInsert(db, { factionId: intent.factionId, seq: seq.seq + 1, corporationId,
      systemId: intent.systemId, band: intent.band, role: intent.role, family: intent.family, typeId: intent.typeId,
      state: S.ANCHORING, stateUntilAt: now + P.anchoringMs, now });
    return { ok: true, civilId: ins.civilId };
  }

  function planSnapshot(view, factionId, kind, candidates, nextSeq, now, budget) {
    const fv = factionView(view, factionId);
    return { factionId, kind, mode: PLAN, counts: fv.counts, candidates, occupied: view.occupied,
      lostAt: view.lostAt, totalLive: view.totalLive, nextSeq, now, maxIntents: 1, budget,
      lastCreatedAt: fv.lastCreatedAt };
  }

  function planInTx(db, factionId, kind, now, budget, view, candidates) {
    const seq = repo.maxSeq(db, factionId);
    if (!seq.ok) return seq;
    const plan = planCivil(planSnapshot(view, factionId, kind, candidates, seq.seq + 1, now, budget), paramsOf(kind));
    if (plan.intents.length === 0) return { ok: true, intent: null, skipped: plan.skipped, notes: plan.notes };
    const intent = plan.intents[0];
    const ins = insertPlannedInTx(db, intent, now, kind);
    if (!ins.ok) return { ok: true, intent: null, skipped: ins.reason, notes: plan.notes };
    return { ok: true, intent, civilId: ins.civilId, skipped: null, notes: plan.notes };
  }

  function budgetOf(factionId) {
    const r = safe(() => (typeof deps.getFaction === "function" ? deps.getFaction(factionId) : null), null);
    const rec = r && r.ok === true ? r.record : null;
    if (!rec) return { unpaid: 1, resourceUnits: 0 };
    return { unpaid: Number.isSafeInteger(rec.upkeepUnpaidPeriods) ? rec.upkeepUnpaidPeriods : 0,
      resourceUnits: rec.resourceUnits };
  }

  function eligibleFactions() {
    const list = safe(() => registry.listActiveFactions(), []) || [];
    return list.filter((e) => e && (e.kind === S.EMPIRE_KIND || (pirateOn && e.kind === S.PIRATE_KIND))
      && corporationOf(e.factionId) !== null)
      .map((e) => ({ factionId: e.factionId, kind: e.kind })).sort((a, b) => a.factionId - b.factionId);
  }

  function checkReach(graph, f, kind) {
    if (reachChecked.has(f)) return;
    reachChecked.add(f);
    const kp = paramsOf(kind);
    const room = kind === S.PIRATE_KIND
      ? { [S.PIRATE_BAND]: Math.min(pirateHomeSystems(graph, f, homeRegionsOf(f)).length, P.pirate.maxHomeSystems) }
      : Object.fromEntries(kp.bands.map((b) => [b, candidatesOf(graph, f, kind, null)
        .filter((c) => c.band === b).length]));
    for (const band of kp.bands) {
      const target = kp.targets[band] || 0;
      const sites = (room[band] || 0) * P.maxPerSystem;
      if (sites < target) {
        logger.log(`civilStructures: faction=${f} ${band} target ${target} above ${sites} possible sites`);
      }
    }
  }

  function noteNoRoom(f) {
    bump("noRoom");
    if (noRoomLogged.has(f)) return;
    noRoomLogged.add(f);
    logger.log(`civilStructures: faction=${f} has no free system left below its target`);
  }

  function losses(rows, homes, now) {
    if (!pirateOn) return { rows, lost: [] };
    const due = rows.filter((r) => {
      const h = homes.get(r.factionId);
      if (!h || !h.readIds.has(r.systemId) || kindOf(r.factionId) !== S.PIRATE_KIND) return false;
      const sys = h.rows.get(r.systemId);
      return !sys || sys.controllerFactionId !== r.factionId;
    }).sort((a, b) => (a.civilId < b.civilId ? -1 : 1)).slice(0, P.maxTransitionsPerPass);
    const lost = [];
    for (const r of due) {
      const res = tx("civil.lost", (db) => repo.transitionLost(db, r.civilId, r.version, S.LOST_CONTROL, now));
      if (res.ok && res.changed) {
        lost.push(r);
        bump("lostControl");
        metric((t) => t.count(METRICS.lostControl));
      } else if (res.ok) bump("noop");
      else {
        bump("failed");
        logger.log(`civilStructures: lost ${r.civilId} failed - ${res.reason}`);
      }
    }
    const gone = new Set(lost.map((r) => r.civilId));
    return { rows: rows.filter((r) => !gone.has(r.civilId)), lost };
  }

  function transitions(rows, now) {
    const due = rows.filter((r) => r.state === S.ANCHORING && r.stateUntilAt !== null && r.stateUntilAt <= now)
      .sort((a, b) => a.stateUntilAt - b.stateUntilAt || (a.civilId < b.civilId ? -1 : 1))
      .slice(0, P.maxTransitionsPerPass);
    const onlined = new Set();
    for (const r of due) {
      const res = tx("civil.online", (db) => repo.transitionOnline(db, r.civilId, r.version, now));
      if (res.ok && res.changed) {
        onlined.add(r.civilId);
        bump("onlined");
        metric((t) => t.count(METRICS.onlined));
      } else if (res.ok) bump("noop");
      else {
        bump("failed");
        logger.log(`civilStructures: online ${r.civilId} failed - ${res.reason}`);
      }
    }
    return rows.map((r) => (onlined.has(r.civilId) ? { ...r, state: S.ONLINE, stateUntilAt: null } : r));
  }

  function pirateOwners(factions, rows) {
    if (!pirateOn) return [];
    const ids = new Set(factions.filter((e) => e.kind === S.PIRATE_KIND).map((e) => e.factionId));
    for (const r of rows) if (!ids.has(r.factionId) && kindOf(r.factionId) === S.PIRATE_KIND) ids.add(r.factionId);
    return [...ids].sort((a, b) => a - b);
  }

  function runPass(now) {
    if (stopped) return { ok: false, reason: "STOPPED" };
    const graph = graphOf();
    if (!graph) return { ok: false, reason: "GRAPH_NOT_READY" };
    const t0 = nowMs();
    bump("passes");
    const out = { ok: true, planned: 0, bootstrapped: 0, onlined: 0, lost: 0, skipped: {} };
    const before = counters.onlined;
    const factions = eligibleFactions();
    const read = tx("civil.read", (db) => readViewInTx(db, now, (live) => pirateOwners(factions, live)));
    if (!read.ok) {
      bump("failed");
      logger.log(`civilStructures: pass read failed - ${read.reason}`);
      return { ok: false, reason: read.reason };
    }
    const homes = read.view.homes;
    const afterLoss = losses(read.rows, homes, now);
    out.lost = afterLoss.lost.length;
    const lostAt = new Map(read.view.lostAt);
    for (const r of afterLoss.lost) lostAt.set(r.systemId, now);
    const rows = transitions(afterLoss.rows, now);
    out.onlined = counters.onlined - before;
    const view = passView(rows, lostAt, homes);
    truncated = rows.length > P.maxTotal;
    const start = factions.length > 0 ? cursor % factions.length : 0;
    cursor = (cursor + 1) % Number.MAX_SAFE_INTEGER;
    let bootLeft = P.bootstrapMaxPerPass;
    const skip = (reason) => {
      if (!reason) return;
      out.skipped[reason] = (out.skipped[reason] || 0) + 1;
      countSkip(reason);
    };
    for (let i = 0; i < factions.length; i += 1) {
      const { factionId: f, kind } = factions[(start + i) % factions.length];
      const home = kind === S.PIRATE_KIND ? homes.get(f) : { rows: null };
      if (!home) {
        const reason = read.homeFailures.get(f) || "WORLD_NOT_READY";
        bump("pirateWorldReadFailed");
        if (worldMissingLogged.get(f) !== reason) {
          worldMissingLogged.set(f, reason);
          logger.log(`civilStructures: faction=${f} skipped - world rows unavailable (${reason})`);
        }
        continue;
      }
      worldMissingLogged.delete(f);
      checkReach(graph, f, kind);
      if (!bootDone.has(f)) {
        if (bootLeft <= 0) continue;
        const b = tx("civil.bootstrap", (db) => bootstrapInTx(db, f, now, bootLeft, kind === S.PIRATE_KIND
          ? home : undefined));
        if (!b.ok) {
          bump("failed");
          logger.log(`civilStructures: bootstrap ${f} failed - ${b.reason}${b.detail ? ` ${b.detail}` : ""}`);
          continue;
        }
        for (const it of b.intents) noteInserted(view, { ...it, onlineNow: true }, now);
        bootLeft -= b.inserted;
        out.bootstrapped += b.inserted;
        if (b.inserted > 0) {
          bump("bootstrapped", b.inserted);
          metric((t) => t.count(METRICS.bootstrapped, b.inserted));
        }
        if (b.done) {
          bootDone.add(f);
          if (!b.duplicate) logger.log(`civilStructures: bootstrap faction=${f} done`);
        }
        if (!b.duplicate) continue;
      }
      if (out.planned >= P.maxBuildsPerPass) continue;
      const budget = budgetOf(f);
      const candidates = candidatesOf(graph, f, kind, home.rows);
      const dry = planCivil(planSnapshot(view, f, kind, candidates, 1, now, budget), paramsOf(kind));
      if (dry.intents.length === 0) {
        skip(dry.skipped);
        if (dry.notes.includes(NO_ROOM)) noteNoRoom(f);
        continue;
      }
      const p = tx("civil.plan", (db) => planInTx(db, f, kind, now, budget, view, candidates));
      if (!p.ok) {
        bump("failed");
        logger.log(`civilStructures: plan ${f} failed - ${p.reason}${p.detail ? ` ${p.detail}` : ""}`);
        continue;
      }
      skip(p.skipped);
      if (!p.intent) continue;
      noteInserted(view, p.intent, now);
      out.planned += 1;
      bump("planned");
      metric((t) => t.count(METRICS.planned));
    }
    live = Object.fromEntries(S.BANDS.map((b) => [b, 0]));
    for (const fv of view.factions.values()) {
      for (const b of S.BANDS) live[b] += fv.counts[b].online + fv.counts[b].anchoring;
    }
    metric((t) => {
      t.gauge(METRICS.highsec, live.highsec);
      t.gauge(METRICS.lowsec, live.lowsec);
      t.gauge(METRICS.nullsec, live.nullsec);
      t.observe(METRICS.passMs, Math.max(0, nowMs() - t0));
    });
    lastPassAt = now;
    return out;
  }

  function readForUpkeepInTx(db, factionId) {
    if (getMode() !== "ready") return { ok: false, reason: "CIVIL_OFF" };
    return repo.countForUpkeep(db, factionId);
  }

  function getStatus() {
    return Object.freeze({ state: stopped ? "stopped" : "running", mode: getMode(), counters: { ...counters },
      live: { ...live }, truncated, lastPassAt, bootstrapped: bootDone.size });
  }

  function stop() {
    stopped = true;
  }

  return Object.freeze({ getMode, runPass, readForUpkeepInTx, bootstrapInTx, getStatus, stop,
    isStopped: () => stopped });
}

module.exports = { createCivilService, COUNTER_NAMES, METRICS, SERVICE_METHODS };
