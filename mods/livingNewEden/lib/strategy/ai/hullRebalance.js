"use strict";

const { bfs } = require("./bfs");
const { stationCandidates } = require("./mobilize");
const { hullTargets } = require("./production");
const { hullsOf, paidOf } = require("./hulls");
const { hasJumpFreighter, jfReachOf, fit, capacityOfFleet } = require("./logistics");

const ACTIVE = "ACTIVE";
const IDLE = "IDLE";
const READY = "ready";
const LOGISTICS_ROLE = "logistics";
const REPLENISH_KIND = "replenish";
const HULL_PREFIX = "hull/group:";
const HULLS_REBALANCE_PURPOSE = "HULLS_REBALANCE";
const CONVOY_DISPATCH = "CONVOY_DISPATCH";
const MOBILIZE = "MOBILIZE";
const HULL_REBALANCE_DEFAULTS = Object.freeze({ maxPerReview: 1, maxDemands: 4, maxSourceJumps: 30,
  keepPermille: 500 });

/**
 * @typedef {Object} HullDemand
 * @property {"garrison"|"operation"|"replenish"} kind
 * @property {number} systemId   target system (post / operation target / fleet system)
 * @property {Object<string, number>} groups  paid hull groups -> count needed for one full set
 * @property {number} maxJumps   assembly range used by the planner that failed
 */

const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const positive = (n) => Number.isSafeInteger(n) && n > 0;

const isMissingNote = (note) => typeof note === "string" && note.startsWith("NO_HULLS:");
const isScatteredNote = (note) => note === "NO_HULLS_SCATTERED" || (typeof note === "string"
  && note.startsWith("NO_HULLS_SCATTERED:"));

function demandGroupsOf(template, production) {
  const groups = {};
  if (!Array.isArray(template)) return groups;
  for (const h of hullsOf(paidOf(template, production && production.freeHullGroups))) {
    groups[h.itemKey.slice("group:".length)] = h.count;
  }
  return groups;
}

function addHullDemand(list, params, d) {
  if (!Array.isArray(list) || !d || !Number.isSafeInteger(d.systemId) || Object.keys(d.groups).length === 0) return;
  const same = list.find((x) => x.kind === d.kind && x.systemId === d.systemId);
  if (same) {
    for (const g of Object.keys(d.groups)) same.groups[g] = Math.max(same.groups[g] || 0, d.groups[g]);
    same.maxJumps = Math.max(same.maxJumps, d.maxJumps);
    return;
  }
  const H = { ...HULL_REBALANCE_DEFAULTS, ...(params && params.hullRebalance) };
  if (list.length >= H.maxDemands) return;
  list.push({ kind: d.kind, systemId: d.systemId, groups: { ...d.groups }, maxJumps: d.maxJumps });
}

function hullVolumeOf(group, V) {
  const v = V && V.hulls ? V.hulls[group] : undefined;
  return positive(v) ? v : null;
}

function ledgerAfterPlanned(ledger, planned) {
  if (!ledger || typeof ledger.fork !== "function") return ledger;
  const out = ledger.fork();
  for (const i of Array.isArray(planned) ? planned : []) {
    if (!i) continue;
    if (i.type === CONVOY_DISPATCH && Array.isArray(i.items)) {
      const hulls = i.items.filter((it) => it && it.itemKind === "hull" && positive(it.quantity))
        .map((it) => ({ itemKey: it.itemKey, count: it.quantity }));
      if (hulls.length > 0) out.take(i.sourceStationId, hulls);
    } else if (i.type === MOBILIZE && i.stationId !== null && i.stationId !== undefined && Array.isArray(i.hulls)
      && i.hulls.length > 0) {
      out.take(i.stationId, i.hulls);
    }
  }
  return out;
}

function planHullRebalance(a) {
  const empty = { intents: [], notes: [] };
  const { snapshot, params, ledger } = a || {};
  const raw = params && params.hullRebalance;
  if (!raw || typeof raw !== "object" || !snapshot) return empty;
  const H = { ...HULL_REBALANCE_DEFAULTS, ...raw };
  const demands = Array.isArray(a.demands) ? a.demands : [];
  if (demands.length === 0) return empty;
  const P = params.logistics;
  const PP = params.production;
  const pr = snapshot.production;
  const lg = snapshot.logistics;
  if (!P || !P.volumes || !PP || !Array.isArray(PP.hullGroups)) return empty;
  if (!pr || pr.mode !== READY || pr.truncated === true || !Array.isArray(pr.stations)) return empty;
  if (!lg || lg.mode !== READY || lg.truncated === true) return empty;
  if (snapshot.fleetsTruncated === true || !snapshot.faction || snapshot.faction.status !== ACTIVE) return empty;
  if (snapshot.doctrine && snapshot.doctrine.hullsRequired === false) return empty;
  if (!ledger || typeof ledger.available !== "function" || typeof ledger.take !== "function") return empty;
  if (typeof snapshot.neighbors !== "function") return empty;

  const notes = new Set();
  const intents = [];
  const done = () => ({ intents, notes: [...notes].sort() });
  const open = Array.isArray(lg.open) ? lg.open : [];
  const dispatched = Number.isSafeInteger(a.dispatched) && a.dispatched > 0 ? a.dispatched : 0;
  let room = Math.min(H.maxPerReview, P.maxOpenConvoysPerFaction - open.length - dispatched);
  if (!(room > 0)) {
    notes.add("REBALANCE_CONVOY_LIMIT");
    return done();
  }
  const used = a.used instanceof Set ? a.used : new Set();
  const optsOf = (maxJumps) => ({ maxJumps, maxSystems: params.maxBfsSystems });

  const targets = new Map();
  for (const d of demands.slice(0, H.maxDemands)) {
    if (!d || !Number.isSafeInteger(d.systemId) || !d.groups || typeof d.groups !== "object") continue;
    const dist = bfs([d.systemId], snapshot.neighbors, optsOf(Number.isSafeInteger(d.maxJumps) ? d.maxJumps : 0));
    const local = d.kind === REPLENISH_KIND ? (snapshot.stations || []).filter((x) => x.systemId === d.systemId)
      .sort((x, y) => byId(x.stationId, y.stationId)) : [];
    const dest = [...local, ...stationCandidates(snapshot, dist, d.systemId)][0];
    if (!dest) {
      notes.add("REBALANCE_NO_DEST");
      continue;
    }
    const t = targets.get(dest.stationId) || { station: dest, need: {} };
    for (const g of Object.keys(d.groups)) {
      if (positive(d.groups[g])) t.need[g] = Math.max(t.need[g] || 0, d.groups[g]);
    }
    targets.set(dest.stationId, t);
  }
  if (targets.size === 0) return done();

  const reserved = new Map();
  for (const r of Array.isArray(a.reserved) ? a.reserved : []) {
    if (!r || !positive(r.count)) continue;
    const k = `${r.stationId}|${r.hullGroup}`;
    reserved.set(k, (reserved.get(k) || 0) + r.count);
  }
  const reservedAt = (s, g) => reserved.get(`${s}|${g}`) || 0;
  const planned = new Map();
  for (const i of Array.isArray(a.planned) ? a.planned : []) {
    if (!i || i.type !== CONVOY_DISPATCH || !Array.isArray(i.items)) continue;
    for (const it of i.items) {
      if (!it || it.itemKind !== "hull" || !positive(it.quantity)) continue;
      const k = `${i.destStationId}|${String(it.itemKey).slice("group:".length)}`;
      planned.set(k, (planned.get(k) || 0) + it.quantity);
    }
  }
  const incoming = (s, g) => open.reduce((n, c) => n + (c && c.destStationId === s && c.items
    && positive(c.items[`${HULL_PREFIX}${g}`]) ? c.items[`${HULL_PREFIX}${g}`] : 0), planned.get(`${s}|${g}`) || 0);
  const chosen = new Set(Array.isArray(a.chosen) ? a.chosen : []);
  const desired = hullTargets(snapshot.doctrine, PP);
  const keep = (s, g) => (chosen.has(s) ? Math.floor((desired[g] || 0) * H.keepPermille / 1000) : 0);
  const give = (s, g) => Math.max(0, ledger.available(s, g) - reservedAt(s, g) - keep(s, g));
  const banned = new Set(targets.keys());
  for (const c of open) if (c && c.purpose === HULLS_REBALANCE_PURPOSE) banned.add(c.destStationId);

  const V = P.volumes;
  const busy = new Set(Array.isArray(lg.busyFleetIds) ? lg.busyFleetIds : []);
  const carriers = (x) => (lg.carriers && positive(lg.carriers[x.fleetId]) ? lg.carriers[x.fleetId] : 0);
  const reachOf = (x) => (hasJumpFreighter(x) ? jfReachOf(P) : P.maxConvoyJumps);
  let slot = 0;
  let fleetSearches = 0;

  for (const { station: dest, need: wanted } of targets.values()) {
    const need = {};
    let inTransit = false;
    for (const g of PP.hullGroups) {
      if (!positive(wanted[g])) continue;
      const short = wanted[g] - Math.max(0, ledger.available(dest.stationId, g) - reservedAt(dest.stationId, g));
      if (short <= 0) continue;
      const left = short - incoming(dest.stationId, g);
      if (left <= 0) inTransit = true;
      else need[g] = left;
    }
    const groups = Object.keys(need);
    if (groups.length === 0) {
      if (inTransit) notes.add("REBALANCE_IN_TRANSIT");
      continue;
    }
    if (room <= 0) {
      notes.add("REBALANCE_LIMIT");
      break;
    }

    const near = bfs([dest.systemId], snapshot.neighbors, optsOf(H.maxSourceJumps));
    let pick = null;
    for (const s of pr.stations) {
      if (!s || banned.has(s.stationId) || !near.has(s.systemId)) continue;
      const score = groups.reduce((n, g) => n + Math.min(need[g], give(s.stationId, g)), 0);
      if (score <= 0) continue;
      const jumps = near.get(s.systemId);
      if (pick === null || score > pick.score || (score === pick.score && (jumps < pick.jumps
        || (jumps === pick.jumps && byId(s.stationId, pick.station.stationId) < 0)))) {
        pick = { station: s, score, jumps };
      }
    }
    if (pick === null) {
      notes.add("REBALANCE_NO_SOURCE");
      continue;
    }
    const src = pick.station;
    if (fleetSearches >= H.maxPerReview) {
      notes.add("REBALANCE_LIMIT");
      break;
    }
    fleetSearches += 1;

    const free = (snapshot.fleets || []).filter((x) => x.fleetRole === LOGISTICS_ROLE && x.state === IDLE
      && x.refitPending !== true && !busy.has(x.fleetId) && !used.has(x.fleetId) && carriers(x) > 0);
    const maxJumps = free.some(hasJumpFreighter) ? jfReachOf(P) : P.maxConvoyJumps;
    const around = free.length > 0 ? bfs([src.systemId], snapshot.neighbors, optsOf(maxJumps)) : new Map();
    const fleet = free.filter((x) => around.has(x.systemId) && around.get(x.systemId) <= reachOf(x))
      .sort((x, y) => around.get(x.systemId) - around.get(y.systemId) || byId(x.fleetId, y.fleetId))[0];
    if (!fleet) {
      notes.add("REBALANCE_NO_CARRIER");
      break;
    }

    const items = groups.map((g) => ({ itemKind: "hull", itemKey: `group:${g}`,
      quantity: Math.min(need[g], give(src.stationId, g)) })).filter((it) => it.quantity > 0);
    const wantedVolume = groups.reduce((n, g) => n + need[g] * (hullVolumeOf(g, V) || 0), 0);
    const cargo = fit(items, capacityOfFleet(fleet.composition, P, V, () => carriers(fleet)), V, P.maxCargoItems);
    if (cargo.items.length === 0 || cargo.volume < Math.min(P.minLoadVolume, wantedVolume)) {
      notes.add("REBALANCE_SMALL_LOAD");
      continue;
    }
    intents.push({ type: CONVOY_DISPATCH, slot: slot++, fleetId: fleet.fleetId, expectedVersion: fleet.version,
      purpose: HULLS_REBALANCE_PURPOSE, sourceStationId: src.stationId, destStationId: dest.stationId,
      items: cargo.items });
    ledger.take(src.stationId, cargo.items.map((it) => ({ itemKey: it.itemKey, count: it.quantity })));
    used.add(fleet.fleetId);
    notes.add("HULLS_REBALANCE");
    room -= 1;
  }
  return done();
}

module.exports = { planHullRebalance, ledgerAfterPlanned, HULLS_REBALANCE_PURPOSE, HULL_REBALANCE_DEFAULTS,
  addHullDemand, demandGroupsOf, isMissingNote, isScatteredNote };
