"use strict";

const { createRng, deriveSeed } = require("../../util/rng");
const { PERMILLE } = require("./schema");
const { pickRole } = require("./sites");

const PLAN = "plan";
const BOOTSTRAP = "bootstrap";

const nonNeg = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);

function liveOf(counts, band) {
  const c = counts && counts[band];
  return c ? nonNeg(c.online) + nonNeg(c.anchoring) : 0;
}

function anchoringOf(counts) {
  return Object.keys(counts || {}).reduce((n, band) => n + nonNeg(counts[band] && counts[band].anchoring), 0);
}

function targetOf(params, band, mode) {
  const full = nonNeg(params.targets && params.targets[band]);
  return mode === BOOTSTRAP ? Math.floor((full * nonNeg(params.bootstrapPermille)) / PERMILLE) : full;
}

function defaultRngFor(worldSeed) {
  return (factionId, seq) => createRng(deriveSeed(worldSeed, "civil-site", factionId, seq));
}

function gateOf(snapshot, params) {
  if (snapshot.mode === BOOTSTRAP) return null;
  const last = snapshot.lastCreatedAt;
  if (Number.isSafeInteger(last) && snapshot.now - last < params.planMs) return { notes: ["PACED"], skipped: null };
  const b = snapshot.budget || {};
  if (nonNeg(b.unpaid) > 0 || !(Number.isSafeInteger(b.resourceUnits) && b.resourceUnits >= params.minResourceUnits)) {
    return { notes: [], skipped: "BUDGET" };
  }
  if (anchoringOf(snapshot.counts) >= params.maxAnchoringPerFaction) return { notes: [], skipped: "FACTION_CAP" };
  return null;
}

/**
 * A band without a free site and without a site in rebuild cooldown cannot grow: note NO_ROOM, no skip reason.
 * @returns {{intents:{type:'CIVIL_PLAN', factionId:number, seq:number, systemId:number, band:string, role:string,
 *   family:string, typeId:number, onlineNow:boolean}[], notes:string[], skipped:string|null}}
 */
function planCivil(snapshot, params, rngFor) {
  const intents = [];
  const gate = gateOf(snapshot, params);
  if (gate) return { intents, notes: gate.notes, skipped: gate.skipped };
  const mode = snapshot.mode === BOOTSTRAP ? BOOTSTRAP : PLAN;
  const rngOf = typeof rngFor === "function" ? rngFor : defaultRngFor(params.worldSeed);
  const maxIntents = mode === BOOTSTRAP ? nonNeg(snapshot.maxIntents) : Math.min(1, nonNeg(snapshot.maxIntents));
  const bands = Array.isArray(params.bands) ? params.bands : [];
  const candidates = Array.isArray(snapshot.candidates) ? snapshot.candidates : [];
  const occupied = snapshot.occupied instanceof Map ? snapshot.occupied : new Map();
  const lostAt = snapshot.lostAt instanceof Map ? snapshot.lostAt : new Map();
  const added = new Map();
  const chosen = new Map();
  const notes = [];
  let skipped = null;

  const cooling = (systemId) => {
    const lost = lostAt.get(systemId);
    return Number.isSafeInteger(lost) && lost + params.rebuildCooldownMs > snapshot.now;
  };
  const free = (systemId) => {
    if ((occupied.get(systemId) || 0) + (chosen.get(systemId) || 0) >= params.maxPerSystem) return false;
    return !cooling(systemId);
  };

  for (let k = 0; k < maxIntents; k += 1) {
    const deficits = bands.map((band, order) => ({ band, order,
      gap: targetOf(params, band, mode) - liveOf(snapshot.counts, band) - (added.get(band) || 0) }))
      .filter((d) => d.gap > 0).sort((a, b) => b.gap - a.gap || a.order - b.order);
    if (deficits.length === 0) {
      if (k === 0) notes.push("AT_TARGET");
      break;
    }
    if (nonNeg(snapshot.totalLive) + k >= params.maxTotal) {
      skipped = "TOTAL_CAP";
      break;
    }
    const seq = snapshot.nextSeq + k;
    const rng = rngOf(snapshot.factionId, seq);
    let intent = null;
    for (const d of deficits) {
      const pool = candidates.filter((c) => c.band === d.band && free(c.systemId));
      if (pool.length === 0) continue;
      const site = pool[rng.nextInt(0, pool.length - 1)];
      const role = pickRole(d.band, rng, params.largePermille);
      if (!role) continue;
      intent = { type: "CIVIL_PLAN", factionId: snapshot.factionId, seq, systemId: site.systemId, band: d.band,
        role: role.role, family: role.family, typeId: role.typeId, onlineNow: mode === BOOTSTRAP };
      break;
    }
    if (!intent) {
      const waiting = deficits.some((d) => candidates.some((c) => c.band === d.band && cooling(c.systemId)));
      if (waiting) skipped = "NO_SITE";
      else notes.push("NO_ROOM");
      break;
    }
    intents.push(intent);
    added.set(intent.band, (added.get(intent.band) || 0) + 1);
    chosen.set(intent.systemId, (chosen.get(intent.systemId) || 0) + 1);
  }
  return { intents, notes, skipped };
}

function bootstrapRemaining(counts, params) {
  return (Array.isArray(params.bands) ? params.bands : [])
    .reduce((n, band) => n + Math.max(0, targetOf(params, band, BOOTSTRAP) - liveOf(counts, band)), 0);
}

module.exports = { planCivil, bootstrapRemaining, PLAN, BOOTSTRAP };
