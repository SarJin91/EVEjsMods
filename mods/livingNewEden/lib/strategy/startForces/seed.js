"use strict";

const { createAbortSentinel } = require("../../persistence/store");
const { isAllianceSlot } = require("../../util/allianceSlots");
const { CAPITAL_HULL_GROUPS } = require("../../fleets/schema");
const { capitalClassesOf } = require("../data/factionHullClasses");
const { planStartForces } = require("./plan");

const KEY_PREFIX = "startForces:v1:";
const SEEDED_EVENT = "START_FORCES_SEEDED";
const PLAN_VERSION = 1;
const PASSIVE = "passive";
const ELIMINATED = "ELIMINATED";
const STATION_ONLINE = "ONLINE";
const CLOSED_REASONS = Object.freeze(["STORE_CLOSED", "STORE_SUSPENDED"]);
const FLEET_LIMIT = "FLEET_LIMIT";
const MAX_FAILED_DETAIL = 32;
const SEED_REFUSED = createAbortSentinel("startForces.seed.refused");

const factionKey = (factionId) => `${KEY_PREFIX}${factionId}`;
const fleetKey = (factionId, slot) => `${KEY_PREFIX}${factionId}:fleet:${slot}`;
const messageOf = (err) => String((err && err.message) || err).slice(0, 160);

function listOf(value) {
  const raw = Array.isArray(value) ? value : String(value || "").split(",");
  return raw.map((s) => String(s).trim()).filter((s) => s !== "" && s !== "none");
}

function zeroResult(state) {
  return { ok: true, state, factions: 0, seeded: 0, existing: 0, fleets: 0, ships: 0, capitals: 0, trimmed: 0,
    skipped: 0, failed: 0, failedDetail: [], perFaction: [] };
}

function capitalsOf(composition) {
  return composition.filter((e) => CAPITAL_HULL_GROUPS.includes(e.hullGroup)).reduce((n, e) => n + e.count, 0);
}

function safeNeighbors(graph) {
  return (id) => {
    try {
      const list = graph.getNeighbors(id);
      return Array.isArray(list) ? list : [];
    } catch (_err) {
      return [];
    }
  };
}

function planParams(settings, kind) {
  const byKind = settings.baseIncomeIskPerDayByKind || {};
  const base = Number.isSafeInteger(byKind[kind]) && byKind[kind] >= 0 ? byKind[kind] : 0;
  return { ...settings, baseIncomeIskPerDay: base };
}

/**
 * Seeds the starting fleets of a newly born world once per faction.
 * @returns {{ok:true, state:"done"|"not_fresh"|"too_old"|"off", factions:number, seeded:number, existing:number,
 *   fleets:number, ships:number, capitals:number, trimmed:number, failed:number, failedDetail:string[]}
 *   |{ok:false, reason:string, detail?:string}}
 */
function runStartForcesSeed(deps) {
  try {
    const { store, journal, fleets, strategy, stations, world, graph, worldSeed, worldBirth, clock,
      settings } = deps;
    if (!settings || settings.enabled !== true) return zeroResult("off");
    if (!worldBirth || worldBirth.ok !== true) return zeroResult("off");
    if (worldBirth.fresh !== true) return zeroResult("not_fresh");
    if (clock.now() - worldBirth.bornAt > settings.maxWorldAgeMs) return zeroResult("too_old");

    const registry = strategy.registry;
    const virtualCorpFor = typeof deps.virtualCorpFor === "function" ? deps.virtualCorpFor : () => null;
    const valueOf = typeof deps.valueOf === "function" ? deps.valueOf : () => null;
    const neighbors = safeNeighbors(graph);
    const kinds = listOf(settings.kinds);
    const factions = [...registry.listActiveFactions()]
      .filter((f) => kinds.includes(f.kind) && !isAllianceSlot(f.factionId) && f.activity !== PASSIVE)
      .sort((a, b) => a.factionId - b.factionId);

    const read = store.transaction("startForces.stations", (db) => stations.repository.listLiveStations(db));
    const live = read.ok ? read.value : read;
    if (!live || !live.ok) {
      const why = live || { reason: "STATIONS_READ_FAILED" };
      return { ok: false, reason: String(why.reason || "STATIONS_READ_FAILED"),
        ...(why.detail ? { detail: String(why.detail) } : {}) };
    }
    if (live.truncated === true) return { ok: false, reason: "STATIONS_TRUNCATED", detail: `read=${live.records.length}` };
    const stationsOf = (f) => live.records.filter((s) => s.ownerFactionId === f && s.state === STATION_ONLINE)
      .map((s) => ({ stationId: s.stationId, systemId: s.systemId }));

    const out = zeroResult("done");
    out.factions = factions.length;
    let budget = settings.maxFleetsTotal;

    for (const entry of factions) {
      const f = entry.factionId;
      const local = { existing: false, existingFleets: 0, fleets: 0, ships: 0, capitals: 0, trimmed: 0, skipped: 0 };
      let refusal = null;
      const refuse = (r) => {
        refusal = r;
        throw SEED_REFUSED;
      };
      const tx = store.transaction("startForces.seed", (db) => {
        const seen = journal.findByKey(db, factionKey(f));
        if (!seen.ok) refuse(seen);
        if (seen.found) {
          const done = seen.entry.payload ? seen.entry.payload.fleets : 0;
          local.existing = true;
          local.existingFleets = Number.isSafeInteger(done) && done > 0 ? done : 0;
          return true;
        }
        const got = strategy.repository.getFaction(db, f);
        if (!got || !got.ok) refuse(got || { reason: "FACTION_READ_FAILED" });
        const record = got.record;
        const hqSystemId = record ? (record.status === ELIMINATED ? null : record.homeSystemId) : entry.hqSystemId;
        const doctrineId = (record && record.doctrineId) || entry.doctrineId;
        const doctrine = registry.getDoctrine(doctrineId);
        const owned = stationsOf(f);
        const controllers = new Map();
        const controllerOf = (id) => {
          if (controllers.has(id)) return controllers.get(id);
          const r = world.repository.getSystem(db, id, { includeInfluence: false });
          const c = r && r.ok && r.system && Number.isSafeInteger(r.system.controllerFactionId)
            ? r.system.controllerFactionId : null;
          controllers.set(id, c);
          return c;
        };
        const plan = planStartForces({ factionId: f, kind: entry.kind, hqSystemId: hqSystemId === undefined
          ? null : hqSystemId, doctrine, stations: owned, neighbors, controllerOf,
        capitalClasses: capitalClassesOf(f), valueOf, worldSeed }, planParams(settings, entry.kind));
        if (!plan.ok) refuse(plan);
        const room = Math.max(0, budget);
        const planned = plan.fleets.slice(0, room);
        local.trimmed = plan.trimmed + (plan.fleets.length - planned.length);
        local.skipped = plan.skipped.length;
        let stoppedBy = null;
        for (let i = 0; i < planned.length; i += 1) {
          const p = planned[i];
          const corporationId = virtualCorpFor(f, p.role) ?? registry.corporationFor(f, p.role);
          const key = fleetKey(f, i);
          const created = fleets.repository.createFleet(db, { factionId: f, corporationId,
            currentSystemId: p.systemId, homeSystemId: p.systemId, fleetRole: p.role,
            doctrineId: doctrine ? doctrine.doctrineId : doctrineId, composition: p.composition }, key);
          if (!created.ok && created.reason === FLEET_LIMIT) {
            stoppedBy = FLEET_LIMIT;
            break;
          }
          if (!created.ok) refuse({ ...created, detail: `${key}${created.detail ? ` ${created.detail}` : ""}` });
          if (created.duplicate) refuse({ reason: "NESTED_KEY_REUSED", detail: key });
          local.fleets += 1;
          local.ships += p.composition.reduce((n, e) => n + e.count, 0);
          local.capitals += capitalsOf(p.composition);
        }
        const marked = journal.applyOnce(db, { key: factionKey(f), aggregate: { type: "world_faction", id: String(f) },
          eventType: SEEDED_EVENT, payload: { planVersion: PLAN_VERSION, fleets: local.fleets, ships: local.ships,
            capitals: local.capitals, trimmed: local.trimmed, stoppedBy } }, () => ({ ok: true }));
        if (!marked.ok) refuse(marked);
        if (marked.duplicate) refuse({ reason: "NESTED_KEY_REUSED", detail: factionKey(f) });
        return true;
      });
      if (tx.ok) {
        if (local.existing) {
          out.existing += 1;
          budget -= local.existingFleets;
          continue;
        }
        out.seeded += 1;
        budget -= local.fleets;
        out.fleets += local.fleets;
        out.ships += local.ships;
        out.capitals += local.capitals;
        out.trimmed += local.trimmed;
        out.skipped += local.skipped;
        out.perFaction.push({ factionId: f, fleets: local.fleets, ships: local.ships, capitals: local.capitals });
      } else {
        const why = tx.reason === "TX_ABORTED" && tx.error === SEED_REFUSED && refusal ? refusal : tx;
        if (CLOSED_REASONS.includes(why.reason)) return { ok: false, reason: why.reason };
        out.failed += 1;
        if (out.failedDetail.length < MAX_FAILED_DETAIL) {
          out.failedDetail.push(`${f}:${String(why.reason || "TX_FAILED")}${why.detail ? ` (${String(why.detail)})` : ""}`);
        }
      }
    }
    return out;
  } catch (err) {
    return { ok: false, reason: "SEED_THREW", detail: messageOf(err) };
  }
}

module.exports = { runStartForcesSeed, factionKey, fleetKey, KEY_PREFIX };
