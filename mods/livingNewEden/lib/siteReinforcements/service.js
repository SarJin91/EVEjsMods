"use strict";

const { createRng, deriveSeed } = require("../util/rng");
const { createAbortSentinel } = require("../persistence/store");
const S = require("./schema");
const { decideWave } = require("./policy");

const { REASON } = S;
const TX_NAME = "siteReinforcementReserve";
const WRITE_ABORT = createAbortSentinel("siteReinforcements.write");
const MAX_DETAIL = 120;
const ROLL2_MAX = 65535;
const SEED_TAG = "site-reinf";

const RESERVE_COUNTERS = Object.freeze({
  [REASON.DUPLICATE]: "duplicate",
  [REASON.LIMIT_SYSTEM]: "limitSystem",
  [REASON.LIMIT_DAY]: "limitDay",
});

function positiveInt(value) {
  const n = typeof value === "number" ? value : Number.NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function messageOf(err) {
  return String((err && err.message) || err).slice(0, MAX_DETAIL);
}

function safeCall(fn, fallback = null) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function createSiteReinforcements(deps) {
  const { store, journal, worldSeed } = deps;
  const p = deps.settings;
  const getSeam = typeof deps.getSeam === "function" ? deps.getSeam : () => null;
  const readStanding = typeof deps.readStanding === "function" ? deps.readStanding : null;
  const getGraph = typeof deps.getGraph === "function" ? deps.getGraph : () => null;
  const getPresence = typeof deps.getPresence === "function" ? deps.getPresence : () => null;
  const telemetry = deps.telemetry || null;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : null;
  const counters = Object.fromEntries(S.COUNTER_NAMES.map((name) => [name, 0]));
  const killsBySite = new Map();
  const siteFacts = new Map();
  const live = new Map();

  function bump(name, n = 1) {
    if (!Object.prototype.hasOwnProperty.call(counters, name)) return;
    counters[name] += n;
    if (!telemetry || typeof telemetry.count !== "function") return;
    try {
      telemetry.count(`events.siteReinforcements.${name}`, n);
    } catch (_err) {
    }
  }

  function gaugeLive() {
    if (!telemetry || typeof telemetry.gauge !== "function") return;
    try {
      telemetry.gauge("events.siteReinforcements.live", live.size);
    } catch (_err) {
    }
  }

  function log(line) {
    if (!logger) return;
    try {
      logger.log(`siteReinforcements: ${line}`);
    } catch (_err) {
    }
  }

  function remember(map, key, value) {
    map.delete(key);
    map.set(key, value);
    while (map.size > p.memoryMax) map.delete(map.keys().next().value);
    return value;
  }

  function siteEntry(instanceId, characterId, atMs) {
    const key = `${instanceId}:${characterId}`;
    const entry = killsBySite.get(key) || { kills: 0, waves: 0, lastWaveAt: null, touchedAt: atMs };
    entry.touchedAt = atMs;
    return remember(killsBySite, key, entry);
  }

  function factsOfSite(seam, instanceId) {
    if (siteFacts.has(instanceId)) return siteFacts.get(instanceId);
    const r = typeof seam.readCombatSiteFacts === "function" ? seam.readCombatSiteFacts(instanceId) : null;
    if (!r || r.ok !== true) return { ok: false, reason: String((r && r.reason) || REASON.SEAM_UNAVAILABLE) };
    const facts = Object.freeze({ ok: true, combatAnomaly: r.combatAnomaly === true, excluded: r.excluded === true,
      factionId: positiveInt(r.factionId) || null });
    return remember(siteFacts, instanceId, facts);
  }

  function secClassOf(systemId) {
    const graph = safeCall(getGraph);
    const sys = graph && typeof graph.getSystem === "function" ? safeCall(() => graph.getSystem(systemId)) : null;
    return sys && typeof sys.secClass === "string" ? sys.secClass : null;
  }

  function standingOf(characterId, factionId) {
    if (!readStanding) return null;
    const r = safeCall(() => readStanding(characterId, factionId));
    if (!r || r.ok !== true || r.found !== true) return null;
    return typeof r.standing === "number" && Number.isFinite(r.standing) ? r.standing : null;
  }

  function reserveInTx(decision, systemId, payload) {
    try {
      const r = store.transaction(TX_NAME, (db) => {
        const seen = journal.findByKey(db, decision.key);
        if (!seen || seen.ok !== true) throw WRITE_ABORT;
        if (seen.found) return { ok: false, reason: REASON.DUPLICATE };
        const [sysFrom, sysTo] = S.systemRangeOf(decision.day, systemId);
        const inSystem = journal.countKeyRange(db, sysFrom, sysTo, p.maxPerSystemPerDay);
        if (!inSystem || inSystem.ok !== true) throw WRITE_ABORT;
        if (inSystem.count >= p.maxPerSystemPerDay) return { ok: false, reason: REASON.LIMIT_SYSTEM };
        const [dayFrom, dayTo] = S.dayRangeOf(decision.day);
        const inDay = journal.countKeyRange(db, dayFrom, dayTo, p.maxPerDay);
        if (!inDay || inDay.ok !== true) throw WRITE_ABORT;
        if (inDay.count >= p.maxPerDay) return { ok: false, reason: REASON.LIMIT_DAY };
        const a = journal.applyOnce(db, { key: decision.key, aggregate: { type: S.AGGREGATE, id: systemId },
          eventType: S.EVENT_TYPE, payload }, () => null);
        if (!a || a.ok !== true || a.duplicate === true) throw WRITE_ABORT;
        return { ok: true };
      });
      if (!r || r.ok !== true) return { ok: false, reason: REASON.TX_FAILED, detail: String((r && r.reason) || "") };
      return r.value && r.value.ok === true ? { ok: true } : r.value;
    } catch (err) {
      return { ok: false, reason: REASON.TX_FAILED, detail: messageOf(err) };
    }
  }

  function killOf(raw) {
    if (!raw || typeof raw !== "object") return null;
    const characterId = positiveInt(raw.characterId);
    const factionId = positiveInt(raw.victimFactionId);
    const systemId = positiveInt(raw.systemId);
    const atMs = Number.isSafeInteger(raw.atMs) && raw.atMs >= 0 ? raw.atMs : -1;
    if (!characterId || !factionId || !systemId || atMs < 0) return null;
    return { characterId, factionId, systemId, instanceId: positiveInt(raw.siteInstanceId) || null, atMs };
  }

  function consumeWave(entry, atMs) {
    entry.waves += 1;
    entry.lastWaveAt = atMs;
  }

  function spawnWave(seam, kill, entry, decision, factionKey) {
    let reservation = null;
    const payload = { v: 1, band: decision.band, count: decision.count, specialKind: decision.specialKind };
    const res = seam.spawnRatGroupAtPilot({ systemId: kill.systemId, characterId: kill.characterId, factionKey,
      count: decision.count, specialKind: decision.specialKind, distanceMeters: p.spawnDistanceMeters,
      reserve: () => {
        reservation = reserveInTx(decision, kill.systemId, payload);
        if (reservation.ok === true) bump("reserved");
        return reservation;
      } });
    if (res && res.ok === true) {
      consumeWave(entry, kill.atMs);
      const ids = Array.isArray(res.entityIds) ? res.entityIds.filter((id) => positiveInt(id) > 0) : [];
      for (const id of ids) {
        live.set(id, { characterId: kill.characterId, systemId: kill.systemId, spawnedAt: kill.atMs });
      }
      bump("spawned");
      bump(`band${decision.band}`);
      gaugeLive();
      log(`${factionKey} wave ${decision.waveIndex} (band ${decision.band}, ${ids.length} ships) in ${kill.systemId} `
        + `for ${kill.characterId}`);
      return { ok: true, outcome: "SPAWNED" };
    }
    const reason = String((res && res.reason) || REASON.SPAWN_FAILED);
    if (reason === REASON.RESERVE_REFUSED) {
      const why = reservation && reservation.ok === false ? reservation.reason : REASON.TX_FAILED;
      if (why === REASON.DUPLICATE) {
        consumeWave(entry, kill.atMs);
        bump("duplicate");
        return { ok: true, outcome: "DUPLICATE" };
      }
      if (RESERVE_COUNTERS[why]) {
        bump(RESERVE_COUNTERS[why]);
        return { ok: true, outcome: "LIMIT", reason: why };
      }
      bump("errors");
      return { ok: false, reason: why, ...(reservation && reservation.detail ? { detail: reservation.detail } : {}) };
    }
    if (reservation && reservation.ok === true) {
      consumeWave(entry, kill.atMs);
      bump("spawnFailed");
      return { ok: false, reason: REASON.SPAWN_FAILED, ...(res && res.detail ? { detail: String(res.detail) } : {}) };
    }
    bump(S.SEAM_COUNTERS[reason] || "spawnRefused");
    return { ok: true, outcome: "SKIPPED", reason };
  }

  function onNpcKill(raw) {
    try {
      bump("killsSeen");
      const kill = killOf(raw);
      if (!kill) return { ok: false, reason: REASON.INVALID_INPUT };
      if (kill.instanceId === null) {
        bump("notSiteKill");
        return { ok: true, outcome: "SKIPPED", reason: REASON.NOT_SITE_KILL };
      }
      bump("siteKills");
      const entry = siteEntry(kill.instanceId, kill.characterId, kill.atMs);
      entry.kills += 1;
      const seam = getSeam();
      if (!seam || typeof seam.spawnRatGroupAtPilot !== "function" || typeof seam.factionKeyOf !== "function") {
        bump("seamUnavailable");
        return { ok: true, outcome: "SKIPPED", reason: REASON.SEAM_UNAVAILABLE };
      }
      const site = factsOfSite(seam, kill.instanceId);
      if (site.ok !== true && site.reason !== "NO_INSTANCE") {
        bump("seamUnavailable");
        return { ok: true, outcome: "SKIPPED", reason: REASON.SEAM_UNAVAILABLE };
      }
      const key = S.waveKey(S.dayOf(kill.atMs), kill.systemId, kill.instanceId, kill.characterId, entry.waves);
      const rollPermille = createRng(deriveSeed(worldSeed, SEED_TAG, `${key}:${entry.kills}`)).nextInt(0, 999);
      const rng = createRng(deriveSeed(worldSeed, SEED_TAG, key));
      rng.nextInt(0, 999); // The count roll stays the second draw of the wave key stream.
      const roll2 = rng.nextInt(0, ROLL2_MAX);
      const facts = { site, secClass: secClassOf(kill.systemId), standing: standingOf(kill.characterId, kill.factionId),
        killsInSite: entry.kills, wavesInSite: entry.waves, lastWaveAt: entry.lastWaveAt };
      const decision = decideWave(kill, facts, p, rollPermille, roll2);
      if (!decision.spawn) {
        bump(S.camelOf(decision.reason));
        return { ok: true, outcome: "SKIPPED", reason: decision.reason };
      }
      const factionKey = seam.factionKeyOf(kill.factionId);
      if (typeof factionKey !== "string" || factionKey === "") {
        bump("factionOff");
        return { ok: true, outcome: "SKIPPED", reason: REASON.FACTION_OFF };
      }
      return spawnWave(seam, kill, entry, decision, factionKey);
    } catch (err) {
      bump("errors");
      return { ok: false, reason: REASON.THREW, detail: messageOf(err) };
    }
  }

  function presentSet() {
    const presence = safeCall(getPresence);
    if (!presence || typeof presence.listPresence !== "function") return null;
    if (typeof presence.getStatus === "function") {
      const status = safeCall(() => presence.getStatus());
      if (!status || status.available === false) return null;
    }
    const list = safeCall(() => presence.listPresence());
    if (!Array.isArray(list)) return null;
    const here = new Set();
    for (const sys of list) {
      if (!sys || !positiveInt(sys.systemId) || !Array.isArray(sys.characters)) continue;
      for (const c of sys.characters) if (c && positiveInt(c.characterId)) here.add(`${sys.systemId}:${c.characterId}`);
    }
    return here;
  }

  function sweep(nowMs) {
    let swept = 0;
    try {
      if (live.size === 0 || !Number.isFinite(nowMs)) return { ok: true, swept };
      const here = presentSet();
      if (!here) return { ok: true, swept };
      const bySystem = new Map();
      for (const [id, e] of live) {
        if (nowMs - e.spawnedAt < p.lingerMs || here.has(`${e.systemId}:${e.characterId}`)) continue;
        if (!bySystem.has(e.systemId)) bySystem.set(e.systemId, []);
        bySystem.get(e.systemId).push(id);
      }
      if (bySystem.size === 0) return { ok: true, swept };
      const seam = getSeam();
      if (!seam || typeof seam.despawn !== "function") return { ok: true, swept };
      for (const [systemId, ids] of bySystem) {
        const r = safeCall(() => seam.despawn(systemId, ids), null);
        const failed = new Set(r && Array.isArray(r.failed) ? r.failed : []);
        if (!r || (r.ok !== true && failed.size === 0)) {
          bump("despawnFailed");
          continue;
        }
        if (failed.size > 0) bump("despawnFailed");
        for (const id of ids) {
          if (failed.has(id)) continue;
          live.delete(id);
          swept += 1;
        }
      }
      if (swept > 0) bump("swept", swept);
      gaugeLive();
      return { ok: true, swept };
    } catch (_err) {
      bump("errors");
      return { ok: true, swept };
    }
  }

  function getStatus() {
    return Object.freeze({ state: "running", counters: Object.freeze({ ...counters }), live: live.size });
  }

  return Object.freeze({ onNpcKill, sweep, getStatus });
}

module.exports = { createSiteReinforcements };
