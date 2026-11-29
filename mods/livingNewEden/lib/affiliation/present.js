"use strict";

const { MAX_DETAIL_LENGTH } = require("./schema");
const { POP_PREFIX } = require("./sources");
const { fmix32 } = require("../util/rng");

const STOPPED = Object.freeze({ ok: false, reason: "STOPPED" });
const BAD_REF = Object.freeze({ ok: false, reason: "BAD_REF" });
const NOT_READY = Object.freeze({ ok: false, reason: "NOT_READY" });
const SOURCES = Object.freeze(["sticky", "remembered", "exact", "faction", "fallback", "unregistered"]);

const isId = (x) => Number.isSafeInteger(x) && x > 0;
const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL_LENGTH);
const unregisteredKey = (populationKey) => `u:${populationKey}`;

function probe(list, hash, used) {
  const n = list.length;
  if (n === 0) return 0;
  const start = hash % n;
  for (let k = 0; k < n; k += 1) {
    const id = list[(start + k) % n];
    if (!used.has(id)) return id;
  }
  return 0;
}

function createPresenter(deps) {
  const reader = deps.reader;
  const clock = deps.clock;
  const bump = typeof deps.bump === "function" ? deps.bump : () => {};
  const note = (name, n = 1) => {
    if (n > 0) bump(name, n);
  };
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => Date.now();
  const isStopped = typeof deps.isStopped === "function" ? deps.isStopped : () => false;
  const ttlMs = deps.settings.presentTtlMs;
  const memoryCap = deps.settings.presentMemory;
  let current = new Map();
  const memory = new Map();
  let stopped = false;
  let atMs = null;
  let lastMs = 0;
  let maxMs = 0;

  function isReady() {
    try {
      const r = typeof deps.ready === "function" ? deps.ready() : null;
      return Boolean(r && r.virtualCorps === true && r.population === true);
    } catch (_err) {
      return false;
    }
  }

  function readEntries(demand) {
    const entries = [];
    const seenPilots = new Set();
    const seenKeys = new Set();
    let bad = 0;
    for (const sys of demand) {
      if (!sys || !isId(sys.systemId) || !Array.isArray(sys.pilots)) {
        bad += 1;
        continue;
      }
      for (const e of sys.pilots) {
        if (!e || !isId(e.pilotId) || !isId(e.populationKey)) {
          bad += 1;
          continue;
        }
        if (seenPilots.has(e.pilotId)) continue;
        const pid = reader.pilotIdOfKey(POP_PREFIX + e.populationKey);
        const registered = pid > 0 && reader.isActive(pid);
        const key = registered ? pid : unregisteredKey(e.populationKey);
        if (seenKeys.has(key)) continue;
        seenPilots.add(e.pilotId);
        seenKeys.add(key);
        entries.push({ systemId: sys.systemId, pilotId: e.pilotId, populationKey: e.populationKey,
          pid: registered ? pid : 0, key });
      }
    }
    return { entries, bad };
  }

  function tierPick(e, poolSet, used, cache) {
    const hash = fmix32(e.pid);
    const orgId = reader.orgOf(e.pid);
    if (orgId > 0) {
      if (!cache.own.has(orgId)) cache.own.set(orgId, reader.ownOrgCharacters(orgId).filter((id) => poolSet.has(id)));
      const id = probe(cache.own.get(orgId), hash, used);
      if (id > 0) return { characterId: id, source: "exact" };
    }
    const factionId = reader.factionOf(e.pid);
    if (factionId > 0) {
      if (!cache.faction.has(factionId)) {
        const list = reader.civilianCharactersByFaction().get(factionId) || [];
        cache.faction.set(factionId, list.filter((id) => poolSet.has(id)));
      }
      const id = probe(cache.faction.get(factionId), hash, used);
      if (id > 0) return { characterId: id, source: "faction" };
    }
    const id = probe(cache.pool, hash, used);
    return id > 0 ? { characterId: id, source: "fallback" } : null;
  }

  function plan(input) {
    const poolIds = input.poolIds.filter(isId);
    const poolSet = new Set(poolIds);
    const used = new Set();
    for (const id of input.taken === undefined || input.taken === null ? [] : input.taken) {
      if (poolSet.has(id)) used.add(id);
    }
    const { entries, bad } = readEntries(input.demand);
    const picks = new Array(entries.length).fill(null);
    entries.forEach((e, i) => {
      const prev = current.get(e.key);
      if (prev && poolSet.has(prev.characterId) && !used.has(prev.characterId)) {
        used.add(prev.characterId);
        picks[i] = { characterId: prev.characterId, source: "sticky" };
      }
    });
    const cache = { own: new Map(), faction: new Map(), pool: poolIds };
    let shortfall = 0;
    entries.forEach((e, i) => {
      if (picks[i] !== null) return;
      let pick = null;
      if (e.pid === 0) {
        const id = probe(poolIds, fmix32(e.populationKey), used);
        pick = id > 0 ? { characterId: id, source: "unregistered" } : null;
      } else {
        const mem = memory.get(e.pid);
        pick = mem !== undefined && poolSet.has(mem) && !used.has(mem) ? { characterId: mem, source: "remembered" }
          : tierPick(e, poolSet, used, cache);
      }
      if (pick === null) {
        shortfall += 1;
        return;
      }
      used.add(pick.characterId);
      picks[i] = pick;
    });
    return { entries, picks, bad, shortfall };
  }

  function commit(planned, now) {
    const tally = Object.fromEntries(SOURCES.map((s) => [s, 0]));
    const next = new Map();
    const leases = new Map();
    const bySystem = new Map();
    let noName = 0;
    planned.entries.forEach((e, i) => {
      const pick = planned.picks[i];
      if (pick === null) return;
      const info = reader.characterInfo(pick.characterId);
      if (info === null) noName += 1;
      const pilotOrg = e.pid > 0 ? reader.orgOf(e.pid) : 0;
      next.set(e.key, Object.freeze({ characterId: pick.characterId, corporationId: info ? info.corporationId : 0,
        orgId: info ? info.orgId : 0, exact: pilotOrg > 0 && info !== null && info.orgId === pilotOrg,
        name: info ? info.name : null, atMs: now }));
      leases.set(e.pilotId, pick.characterId);
      const ids = bySystem.get(e.systemId);
      if (ids) ids.push(pick.characterId);
      else bySystem.set(e.systemId, [pick.characterId]);
      tally[pick.source] += 1;
      if (e.pid > 0 && memoryCap > 0) {
        memory.delete(e.pid);
        memory.set(e.pid, pick.characterId);
      }
    });
    while (memory.size > memoryCap) memory.delete(memory.keys().next().value);
    current = next;
    atMs = now;
    return { tally, leases, bySystem, noName };
  }

  function timed(t0) {
    const ms = Math.max(0, nowMs() - t0);
    lastMs = ms;
    if (ms > maxMs) maxMs = ms;
    return ms;
  }

  function presentPilots(input) {
    if (stopped || isStopped()) return STOPPED;
    if (!input || typeof input !== "object" || !Array.isArray(input.demand) || !Array.isArray(input.poolIds)) {
      return { ok: false, reason: "BAD_INPUT", detail: "demand and poolIds must be arrays" };
    }
    const t0 = nowMs();
    if (input.demand.length === 0) {
      current = new Map();
      atMs = clock.now();
      return { ok: true, bySystem: new Map(), leases: new Map(), assigned: 0, shortfall: 0,
        ...Object.fromEntries(SOURCES.map((s) => [s, 0])), ms: timed(t0) };
    }
    if (!isReady()) {
      note("present.notReady");
      return NOT_READY;
    }
    let done;
    try {
      const planned = plan(input);
      done = { planned, ...commit(planned, clock.now()) };
    } catch (err) {
      return { ok: false, reason: "BAD_INPUT", detail: messageOf(err) };
    }
    note("present.passes");
    for (const s of SOURCES) note(`present.${s}`, done.tally[s]);
    note("present.shortfall", done.planned.shortfall);
    note("present.badEntry", done.planned.bad);
    note("present.noName", done.noName);
    return { ok: true, bySystem: done.bySystem, leases: done.leases, assigned: done.leases.size,
      shortfall: done.planned.shortfall, ...done.tally, ms: timed(t0) };
  }

  function presentPilot(ref) {
    if (stopped || isStopped()) return STOPPED;
    if (!ref || typeof ref !== "object") return BAD_REF;
    let pid = 0;
    let lease;
    if (ref.populationKey !== undefined) {
      if (!isId(ref.populationKey)) return BAD_REF;
      pid = reader.pilotIdOfKey(POP_PREFIX + ref.populationKey);
      lease = (pid > 0 ? current.get(pid) : undefined) || current.get(unregisteredKey(ref.populationKey));
    } else if (ref.pilotId !== undefined) {
      if (!isId(ref.pilotId)) return BAD_REF;
      pid = reader.pilotName(ref.pilotId) === null ? 0 : ref.pilotId;
      lease = current.get(ref.pilotId);
    } else {
      return BAD_REF;
    }
    const found = pid > 0;
    if (lease && clock.now() - lease.atMs <= ttlMs) {
      return { ok: true, found, leased: true, characterId: lease.characterId, corporationId: lease.corporationId,
        orgId: lease.orgId, exact: lease.exact, name: lease.name, atMs: lease.atMs };
    }
    return { ok: true, found, leased: false, name: found ? reader.pilotName(pid) : null };
  }

  function status() {
    return { leases: current.size, memory: memory.size, atMs, lastMs, maxMs };
  }

  function stop() {
    stopped = true;
    current = new Map();
    memory.clear();
  }

  return Object.freeze({ presentPilots, presentPilot, status, stop });
}

module.exports = { createPresenter };
