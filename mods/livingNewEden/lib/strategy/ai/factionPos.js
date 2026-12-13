"use strict";

const { deterministicUnit } = require("../../util/rng");
const { towerGuardOf } = require("./guardPosts");

const ACTIVE = "ACTIVE";
const READY = "ready";
const AUSTERITY = "AUSTERITY";
const NULLSEC = "nullsec";
const BUSY_STATES = Object.freeze(["CONTESTED", "INVASION"]);
const ANCHOR_READ_OK = Object.freeze(["ok", "skipped"]);
const ESCORT_ROLE = "escort";
const BATTLESHIP = "battleship";
const PCT = 100;
const escortHullNote = "NO_ESCORT";
const escortCapitalNote = "NO_ESCORT_CAPITAL";

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
const isVec = (p) => p !== null && typeof p === "object" && [p.x, p.y, p.z].every(Number.isFinite);

function balanceOf(snapshot) {
  const t = snapshot.treasury;
  if (!t || t.mode !== READY || t.accountMode === AUSTERITY) return null;
  const b = Number(t.balanceIsk);
  return Number.isFinite(b) ? b : null;
}

function anchorFor(system, P, isHostile, own) {
  const taken = new Set((system.taken || []).map((a) => `${a.anchorKind}:${a.anchorId}`));
  const hostileTo = new Set((system.neighbours || []).filter((n) => n && isHostile(n.controllerFactionId))
    .map((n) => n.systemId));
  const fits = {
    moon: () => true,
    gate: (a) => isId(a.toSystemId) && hostileTo.has(a.toSystemId),
    station: (a) => typeof a.lneStationId === "string" && own.has(a.lneStationId),
  };
  for (const kind of P.anchorKinds) {
    const list = (system.anchors || []).filter((a) => a && a.kind === kind && isId(a.anchorId) && isVec(a.position)
      && !taken.has(`${kind}:${a.anchorId}`) && fits[kind](a)).sort((a, b) => a.anchorId - b.anchorId);
    if (list.length > 0) return list[0];
  }
  return null;
}

function positionOf(anchor, forceFieldRadiusMeters, gap) {
  const p = anchor.position;
  const len = Math.hypot(p.x, p.y, p.z);
  const dir = len > 0 ? { x: p.x / len, y: p.y / len, z: p.z / len } : { x: 1, y: 0, z: 0 };
  const dist = Math.max(0, Number(anchor.radius) || 0) + forceFieldRadiusMeters + gap;
  return { x: p.x + dir.x * dist, y: p.y + dir.y * dist, z: p.z + dir.z * dist };
}

function escortNote(snapshot, P, ledger, nullsec, elite, balance) {
  const stations = snapshot.production && Array.isArray(snapshot.production.stations)
    ? snapshot.production.stations : [];
  const checked = Boolean(ledger) && typeof ledger.needs === "function" && ledger.needs(ESCORT_ROLE);
  if (checked) {
    const need = { ...P.escortTemplate };
    if (elite) need[BATTLESHIP] = (need[BATTLESHIP] || 0) + count(P.escortEliteBattleships);
    const ready = stations.some((s) => Object.keys(need).every((g) => ledger.available(s.stationId, g) >= need[g]));
    if (!ready) return escortHullNote;
  }
  if (!nullsec || P.escortNullCapitals.length === 0) return null;
  const inStock = (g) => checked && stations.some((s) => ledger.available(s.stationId, g) >= 1);
  const missing = checked ? P.escortNullCapitals.filter((g) => !inStock(g)).length : 0;
  if (missing === 0) return null;
  const needIsk = count(P.reserveIsk) + count(P.buildCostIsk) + missing * count(P.escortCapitalCostIsk);
  return balance !== null && balance >= needIsk ? null : escortCapitalNote;
}

function planTowers(snapshot, params, opts) {
  const done = (note) => ({ intents: [], notes: note ? [note] : [] });
  const P = params && params.factionPos;
  const sn = snapshot && snapshot.factionPos;
  if (!P) return done(null);
  if (!sn || sn.mode !== READY) return done("FPOS_OFF");
  if (!snapshot.faction || snapshot.faction.status !== ACTIVE) return done(null);
  if (!(P.maxBuildsPerReview > 0)) return done(null);
  if (opts && count(opts.otherBuilds) > 0) return done("FPOS_YIELD");
  if (!sn.tower || !isId(sn.tower.towerTypeId)) return done("FPOS_NO_TYPE");
  const balance = balanceOf(snapshot);
  if (balance === null || balance < count(P.reserveIsk) + count(P.buildCostIsk)) return done("FPOS_BROKE");
  if (count(sn.faction) >= P.maxPerFaction) return done("FPOS_CAP");
  if (count(sn.world) >= P.maxWorld) return done("FPOS_GLOBAL_CAP");
  const isHostile = typeof snapshot.isHostile === "function" ? snapshot.isHostile : () => false;
  const own = new Set(Array.isArray(sn.ownStationIds) ? sn.ownStationIds : []);
  const at = count(sn.at);
  const candidates = [];
  let unread = false;
  for (const s of Array.isArray(sn.systems) ? sn.systems : []) {
    if (!s || !isId(s.systemId) || BUSY_STATES.includes(s.occupationState)) continue;
    if (!P.allowedBands.includes(s.secClass)) continue;
    if (Number.isSafeInteger(s.cooldownUntil) && s.cooldownUntil > at) continue;
    if (count(s.live) >= P.maxPerSystem) continue;
    if (s.anchorsRead !== undefined && !ANCHOR_READ_OK.includes(s.anchorsRead)) unread = true;
    const anchor = anchorFor(s, P, isHostile, own);
    if (anchor !== null) candidates.push({ system: s, anchor });
  }
  if (candidates.length === 0) return done(unread ? "FPOS_ANCHORS_UNREAD" : "FPOS_NO_SITE");
  candidates.sort((a, b) => count(a.system.live) - count(b.system.live) || a.system.systemId - b.system.systemId);
  let firstNote = null;
  for (const c of candidates) {
    const nullsec = c.system.secClass === NULLSEC;
    const elite = nullsec && Boolean(sn.eliteTower) && isId(sn.eliteTower.towerTypeId)
      && deterministicUnit(snapshot.seed, "fpos", c.system.systemId) * PCT < count(P.elitePct);
    const note = escortNote(snapshot, P, opts && opts.ledger, nullsec, elite, balance);
    if (note !== null) {
      if (firstNote === null) firstNote = note;
      continue;
    }
    const guard = towerGuardOf(snapshot, params, opts && opts.ledger, nullsec, elite);
    if (guard !== null && balance < count(P.reserveIsk) + count(P.buildCostIsk) + guard.prepaidIsk) {
      if (firstNote === null) firstNote = escortCapitalNote;
      continue;
    }
    const tower = elite ? sn.eliteTower : sn.tower;
    return { intents: [{ type: "TOWER_BUILD", slot: 0, systemId: c.system.systemId, anchorKind: c.anchor.kind,
      anchorRef: { anchorId: c.anchor.anchorId }, towerTypeId: tower.towerTypeId, size: P.towerSize, elite,
      position: positionOf(c.anchor, Number(tower.forceFieldRadiusMeters) || 0, count(P.anchorGapMeters)),
      ...(guard === null ? {} : { guard }) }],
    notes: ["FPOS_PLAN"] };
  }
  return done(firstNote);
}

module.exports = { planTowers, positionOf, BUSY_STATES };
