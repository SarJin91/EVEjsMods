"use strict";

const { SCHEMA } = require("../../config");
const { deterministicUnit } = require("../util/rng");

const CONFIG_PREFIX = "customsOffices.contest.";
const JITTER_STREAM = "customsOffices.contest";

const PHASE = Object.freeze({ REINFORCED: "REINFORCED", VULNERABLE: "VULNERABLE", LOST: "LOST" });
const PHASES = Object.freeze(Object.values(PHASE));
const VERDICT = Object.freeze({ PASS: "PASS", HOLD: "HOLD", REINFORCE: "REINFORCE" });
const EVENT = Object.freeze({ REINFORCED: "REINFORCED", VULNERABLE: "VULNERABLE", REPAIRED: "REPAIRED",
  LOST: "LOST", RESET: "RESET", UNTRACKED: "UNTRACKED" });

const CONTEST_KEYS = Object.freeze(["enabled", "reinforceShield", "reinforceMinMs", "reinforceJitterMs", "repairMs",
  "flushMs", "maxTrackedOffices"]);

function rowOf(name) {
  const row = SCHEMA.find((r) => r.key === `${CONFIG_PREFIX}${name}`);
  if (!row) throw new Error(`config row ${CONFIG_PREFIX}${name} missing`);
  return row;
}

const rangeOf = (name) => Object.freeze([rowOf(name).min, rowOf(name).max]);

const CONTEST_DEFAULTS = Object.freeze(Object.fromEntries(CONTEST_KEYS.map((name) => [name, rowOf(name).default])));

const CONTEST_RANGES = Object.freeze(Object.fromEntries(CONTEST_KEYS
  .filter((name) => name !== "enabled").map((name) => [name, rangeOf(name)])));

function boolOr(value, fallback) {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return fallback;
}

function numOr(value, fallback, [lo, hi], integer) {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, integer ? Math.trunc(n) : n));
}

function normalizeContestConfig(raw) {
  const src = raw && typeof raw === "object" && raw.contest && typeof raw.contest === "object" ? raw.contest : {};
  const D = CONTEST_DEFAULTS;
  const R = CONTEST_RANGES;
  return Object.freeze({
    enabled: boolOr(src.enabled, D.enabled),
    reinforceShield: numOr(src.reinforceShield, D.reinforceShield, R.reinforceShield, false),
    reinforceMinMs: numOr(src.reinforceMinMs, D.reinforceMinMs, R.reinforceMinMs, true),
    reinforceJitterMs: numOr(src.reinforceJitterMs, D.reinforceJitterMs, R.reinforceJitterMs, true),
    repairMs: numOr(src.repairMs, D.repairMs, R.repairMs, true),
    flushMs: numOr(src.flushMs, D.flushMs, R.flushMs, true),
    maxTrackedOffices: numOr(src.maxTrackedOffices, D.maxTrackedOffices, R.maxTrackedOffices, true),
  });
}

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isUnit = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;

function isCondition(c) {
  return !!c && typeof c === "object" && isUnit(c.shieldCharge) && isUnit(c.armorDamage) && isUnit(c.damage);
}

function isOffice(o) {
  return !!o && isId(o.officeId) && isId(o.planetId) && isId(o.systemId);
}

function isOwner(o) {
  return !!o && isId(o.corporationId) && isId(o.factionId);
}

function exitAtOf(officeId, cycle, startedAt, cfg) {
  const jitter = Math.floor(deterministicUnit(JITTER_STREAM, officeId, cycle) * (cfg.reinforceJitterMs + 1));
  return startedAt + cfg.reinforceMinMs + Math.min(jitter, cfg.reinforceJitterMs);
}

function toVulnerable(state) {
  return Object.freeze({ ...state, phase: PHASE.VULNERABLE, phaseStartedAt: state.phaseEndsAt, phaseEndsAt: null,
    heldCondition: null, version: state.version + 1 });
}

function reinforced(office, owner, before, now, cfg, floorVersion) {
  const cycle = 1;
  return Object.freeze({
    officeId: office.officeId,
    planetId: office.planetId,
    systemId: office.systemId,
    ownerCorporationId: owner.corporationId,
    ownerFactionId: owner.factionId,
    phase: PHASE.REINFORCED,
    phaseStartedAt: now,
    phaseEndsAt: exitAtOf(office.officeId, cycle, now, cfg),
    lastDamageAt: now,
    heldCondition: Object.freeze({ shieldCharge: cfg.reinforceShield, armorDamage: before.armorDamage,
      damage: before.damage }),
    cycle,
    version: floorVersion + 1,
  });
}

function onHit(input) {
  const { state, office, owner, before, after, now, cfg, tracked } = input || {};
  if (!isOffice(office) || !isOwner(owner) || !isCondition(before) || !isCondition(after) || !isTime(now) || !cfg) {
    return { ok: false, reason: "CONTEST_INVALID_INPUT" };
  }
  const events = [];
  let cur = state || null;
  const floorVersion = cur ? cur.version : 0;
  if (cur && (cur.phase === PHASE.LOST || cur.ownerCorporationId !== owner.corporationId)) {
    events.push(EVENT.RESET);
    cur = null;
  }
  if (!cur) {
    if (after.shieldCharge > cfg.reinforceShield) return { ok: true, next: null, verdict: VERDICT.PASS, events };
    if (Number.isSafeInteger(tracked) && tracked >= cfg.maxTrackedOffices) {
      events.push(EVENT.UNTRACKED);
      return { ok: true, next: null, verdict: VERDICT.PASS, events };
    }
    events.push(EVENT.REINFORCED);
    return { ok: true, next: reinforced(office, owner, before, now, cfg, floorVersion), verdict: VERDICT.REINFORCE,
      events };
  }
  if (cur.phase === PHASE.REINFORCED) {
    if (now < cur.phaseEndsAt) return { ok: true, next: cur, verdict: VERDICT.HOLD, events };
    cur = toVulnerable(cur);
    events.push(EVENT.VULNERABLE);
  }
  const next = Object.freeze({ ...cur, lastDamageAt: now, version: cur.version + 1 });
  return { ok: true, next, verdict: VERDICT.PASS, events };
}

function onDestroyed(input) {
  const { state, office, owner, now } = input || {};
  if (!isOffice(office) || !isOwner(owner) || !isTime(now)) return { ok: false, reason: "CONTEST_INVALID_INPUT" };
  if (state && state.phase === PHASE.LOST) return { ok: true, next: state, events: [] };
  const next = Object.freeze({
    officeId: office.officeId,
    planetId: office.planetId,
    systemId: office.systemId,
    ownerCorporationId: owner.corporationId,
    ownerFactionId: owner.factionId,
    phase: PHASE.LOST,
    phaseStartedAt: now,
    phaseEndsAt: null,
    lastDamageAt: state ? state.lastDamageAt : null,
    heldCondition: null,
    cycle: state ? state.cycle : 1,
    version: (state ? state.version : 0) + 1,
  });
  return { ok: true, next, events: [EVENT.LOST] };
}

function sweep(input) {
  const { states, ownerOf, now, cfg } = input || {};
  const changes = [];
  if (!states || typeof states[Symbol.iterator] !== "function" || !isTime(now) || !cfg) {
    return { ok: false, reason: "CONTEST_INVALID_INPUT", changes };
  }
  for (const st of states) {
    if (!st || st.phase === PHASE.LOST) continue;
    if (typeof ownerOf === "function") {
      const owner = ownerOf(st.systemId);
      if (!owner || owner.corporationId !== st.ownerCorporationId) {
        changes.push({ officeId: st.officeId, next: null, events: [EVENT.RESET] });
        continue;
      }
    }
    let cur = st;
    const events = [];
    if (cur.phase === PHASE.REINFORCED && now >= cur.phaseEndsAt) {
      cur = toVulnerable(cur);
      events.push(EVENT.VULNERABLE);
    }
    if (cur.phase === PHASE.VULNERABLE
      && now >= Math.max(cur.phaseStartedAt, cur.lastDamageAt === null ? 0 : cur.lastDamageAt) + cfg.repairMs) {
      events.push(EVENT.REPAIRED);
      changes.push({ officeId: st.officeId, next: null, events });
      continue;
    }
    if (cur !== st) changes.push({ officeId: st.officeId, next: cur, events });
  }
  return { ok: true, changes };
}

module.exports = { PHASE, PHASES, VERDICT, EVENT, CONTEST_DEFAULTS, CONTEST_RANGES, normalizeContestConfig,
  exitAtOf, onHit, onDestroyed, sweep, isCondition };
