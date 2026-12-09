"use strict";

const { GANK_LIVE_METRICS, GANK_LIVE_SPAWN_REFUSALS, GANK_LIVE_CLAIM_REFUSALS, GANK_LIVE_ABORTS,
  EMPIRE_RACE_FACTION_IDS } = require("../schema");
const { LIVE_STATE, LIVE_AGGREGATE, LIVE_EVENT } = require("./schema");
const { GANG_STATE, pickGang, gangAfterGank, effectiveSec, slotNameOf } = require("./gangs");
const { pickVictim } = require("./victims");
const { gangCorpSpecOf, GANKER_OWNER_KIND } = require("./corps");
const { CONCORD, OUTCOME, VICTIM_KIND, liveStep, playerCandidatesOf, liveCrewOf } = require("./liveStep");

const GANKER_HULL_KEY = "ganker_catalyst";
const PILOT_ATTACK_KIND = "lne";
const MAX_SEC_MILLI = 1000;
const SEC_PER_MILLI = 1000;
const SECURITY_RATING_FLOOR = -10;
const SECURITY_RATING_CEIL = 10;
const PERMILLE = 1000;
const MAX_DETAIL = 160;
const MAX_SLOTS_READ = 64;
const MS_DECIMALS = 10;
const EVENT_MODE_LIVE = "LIVE";
const END_REASON_STALE = "STALE";
const IDENTITY = Object.freeze({ LINKED: "LINKED", REFUSED: "REFUSED", PENDING: "PENDING" });
const PLAYER_GROUP_CLASSES = Object.freeze({ 513: "FREIGHTER", 902: "FREIGHTER", 380: "DST" });
const PLAYER_DEFAULT_CLASS = "INDUSTRIAL";
const SCENE_NEEDS = Object.freeze(["readShips", "readPlayers", "readNodes", "despawn", "spawnGankers",
  "orderGankAttack", "warpGankers", "armPilotTarget", "disarmPilotTarget"]);
const TRAFFIC_NEEDS = Object.freeze(["gankVictimsIn", "holdForGank", "gankHoldState", "releaseGankHold"]);

const liveSettleKey = (systemId, bucket) => `hsgank2l:${systemId}:${bucket}`;
const isId = (v) => Number.isSafeInteger(v) && v > 0;

function messageOf(err) {
  return String((err && err.message) || err).slice(0, MAX_DETAIL);
}

function reasonIn(list, reason) {
  return list.includes(reason) ? reason : "OTHER";
}

function createGankLive(input) {
  const deps = input && input.deps;
  const G = input && input.settings;
  const core = input && input.core;
  if (!deps || !G || !core || !input.repo) return { ok: false, reason: "MISSING_DEPS", detail: "core" };
  for (const k of ["getStore", "getJournal", "getTraffic", "getTrafficScene", "getWrecks"]) {
    if (typeof deps[k] !== "function") return { ok: false, reason: "MISSING_DEPS", detail: k };
  }
  const repo = input.repo;
  const bump = input.bump;
  const metric = input.metric;
  const log = input.log;
  const nowMs = input.nowMs;
  const worldSeed = input.worldSeed;
  const civ = deps.civilianHulls || null;
  const gankerProfileId = civ && typeof civ.civilianProfileId === "function"
    ? civ.civilianProfileId(GANKER_HULL_KEY) : null;
  if (typeof gankerProfileId !== "string" || gankerProfileId === "") {
    return { ok: false, reason: "MISSING_DEPS", detail: "civilianHulls" };
  }
  const groupIds = new Set(G.livePlayerGroupIds);
  const pending = new Map();
  const active = new Map();
  const identityCache = new Map();
  const gankShips = new Set();
  let stopped = false;
  let recovered = false;
  let lastRecoverAt = -Infinity;
  let lastEnsureAt = -Infinity;
  let gangsDirty = true;

  const soft = (fn) => {
    try {
      return fn();
    } catch (_err) {
      return null;
    }
  };

  const sceneOf = () => {
    const s = soft(deps.getTrafficScene);
    return s && SCENE_NEEDS.every((k) => typeof s[k] === "function") ? s : null;
  };
  const trafficOf = () => {
    const t = soft(deps.getTraffic);
    return t && TRAFFIC_NEEDS.every((k) => typeof t[k] === "function") ? t : null;
  };
  const storeOf = () => {
    const s = soft(deps.getStore);
    return s && typeof s.transaction === "function" ? s : null;
  };
  const vcOf = () => {
    const v = typeof deps.getVirtualCorps === "function" ? soft(deps.getVirtualCorps) : null;
    return v && typeof v.ensureOwnerIdentity === "function" && typeof v.getOwnerIdentity === "function" ? v : null;
  };

  function inSystem(systemId) {
    let n = 0;
    for (const p of pending.values()) if (p.systemId === systemId) n += 1;
    for (const a of active.values()) if (a.systemId === systemId) n += 1;
    return n;
  }

  function offer(o) {
    if (stopped) return "NOT_READY";
    const key = core.v2Key(o.systemId, o.bucket);
    if (pending.has(key) || active.has(key)) return "TAKEN";
    if (!sceneOf() || !trafficOf()) return "NOT_READY";
    if (pending.size + active.size >= G.maxLiveGanksGlobal || inSystem(o.systemId) >= G.maxLiveGanksPerSystem) {
      return "CAP";
    }
    pending.set(key, { key, systemId: o.systemId, bucket: o.bucket, at: o.at, factionId: o.factionId, plan: o.plan,
      deadline: o.now + G.liveWaitMs, noCorpNoted: false });
    return "PENDING";
  }

  function isGankShip(id) {
    return gankShips.has(Number(id));
  }

  function tx(name, fn) {
    const store = storeOf();
    if (!store) return { ok: false, reason: "NO_STORE" };
    try {
      const r = store.transaction(name, fn);
      if (!r || r.ok !== true) return { ok: false, reason: (r && r.reason) || "TX_FAILED", stage: "tx" };
      return r.value && r.value.ok === true ? r.value : { ok: false, reason: (r.value && r.value.reason) || "READ" };
    } catch (err) {
      return { ok: false, reason: "THREW", detail: messageOf(err), stage: "tx" };
    }
  }

  function systemSecMilli(systemId) {
    const sec = typeof deps.systemSecMilliOf === "function" ? soft(() => deps.systemSecMilliOf(systemId)) : null;
    return Number.isSafeInteger(sec) ? sec : MAX_SEC_MILLI;
  }

  function securityRatingOf() {
    const sec = (Number.isSafeInteger(G.startSecMilli) ? G.startSecMilli : 0) / SEC_PER_MILLI;
    return Math.max(SECURITY_RATING_FLOOR, Math.min(SECURITY_RATING_CEIL, sec));
  }

  function bloodlineIds() {
    const out = [];
    if (typeof deps.bloodlinesOf !== "function") return out;
    for (const factionId of EMPIRE_RACE_FACTION_IDS) {
      const ids = soft(() => deps.bloodlinesOf(factionId));
      if (Array.isArray(ids)) for (const id of ids) if (isId(id)) out.push(id);
    }
    return out;
  }

  function ensureGangCorps(now) {
    const vc = vcOf();
    if (!vc) return null;
    const assigned = tx("highsecLife.gankLiveSlots", (t) => {
      const listed = repo.listUnslottedInTx(t, G.gankerCorpEnsurePerPass);
      if (!listed.ok) return listed;
      const results = [];
      for (const gang of listed.gangs) {
        results.push(repo.assignCorpSlotInTx(t, gang.gang_id, gang.version, { slots: G.gankerCorpSlots,
          nameOf: (slot) => slotNameOf(worldSeed, slot), now }));
      }
      const slots = repo.listActiveSlotsInTx(t, MAX_SLOTS_READ);
      if (!slots.ok) return slots;
      return { ok: true, results, slots: slots.slots, listed: listed.gangs.length };
    });
    if (!assigned.ok) {
      bump("liveFailed");
      return null;
    }
    for (const r of assigned.results) {
      if (r.ok) bump("liveGangSlotAssigned");
      else if (r.reason === "NO_FREE_SLOT") bump("liveGangSlotFull");
    }
    let ensured = 0;
    for (const slot of assigned.slots) {
      const cached = identityCache.get(slot);
      if (cached && (cached.state === IDENTITY.LINKED || cached.state === IDENTITY.REFUSED)) continue;
      const got = soft(() => vc.getOwnerIdentity(GANKER_OWNER_KIND, slot));
      if (got && got.ok === true && got.state === IDENTITY.LINKED && isId(got.corporationId)) {
        identityCache.set(slot, { state: IDENTITY.LINKED, corporationId: got.corporationId, requestedAt: null });
        continue;
      }
      if (got && got.ok === true && got.state === IDENTITY.REFUSED) {
        identityCache.set(slot, { state: IDENTITY.REFUSED, corporationId: null, requestedAt: null });
        bump("liveGangCorpRefused");
        continue;
      }
      const requestedAt = cached ? cached.requestedAt : null;
      if (ensured >= G.gankerCorpEnsurePerPass) continue;
      if (requestedAt !== null && now - requestedAt < G.gankerCorpEnsureStaleMs) continue;
      const stations = typeof deps.homeStations === "function" ? soft(deps.homeStations) : null;
      const spec = gangCorpSpecOf({ slot, slots: G.gankerCorpSlots, worldSeed,
        stations: Array.isArray(stations) ? stations : [],
        getSystem: (id) => (typeof deps.getSystem === "function" ? soft(() => deps.getSystem(id)) : null),
        bloodlineIds: bloodlineIds(), securityRating: securityRatingOf() });
      ensured += 1;
      identityCache.set(slot, { state: IDENTITY.PENDING, corporationId: null, requestedAt: now });
      if (!spec.ok) {
        bump("liveFailed");
        log(`live gang corporation ${slot} not planned - ${spec.reason}`);
        continue;
      }
      const r = soft(() => vc.ensureOwnerIdentity(spec.spec));
      if (r && r.ok === true) bump("liveGangCorpEnsured");
      else bump("liveFailed");
    }
    return assigned.listed;
  }

  function slotPending() {
    for (const c of identityCache.values()) {
      if (c.state !== IDENTITY.LINKED && c.state !== IDENTITY.REFUSED) return true;
    }
    return false;
  }

  function recoverDue(now) {
    return !recovered || G.liveRecoverIntervalMs === 0 || now - lastRecoverAt >= G.liveRecoverIntervalMs;
  }

  function ensureDue(now) {
    return G.gankerCorpEnsureIntervalMs === 0 || gangsDirty || pending.size > 0 || active.size > 0 || slotPending()
      || now - lastEnsureAt >= G.gankerCorpEnsureIntervalMs;
  }

  function markGangsDirty() {
    gangsDirty = true;
  }

  function corporationOf(slot) {
    const c = isId(slot) ? identityCache.get(slot) : null;
    return c && c.state === IDENTITY.LINKED ? c.corporationId : null;
  }

  function fallback(p, now) {
    const wrecks = soft(deps.getWrecks);
    const r = core.settleVirtual({ systemId: p.systemId, bucket: p.bucket, now, budget: { created: 0, attempts: 0 },
      plan: p.plan, factionId: p.factionId, wrecks });
    if (r === "stop") return;
    if (r === "retry") {
      if (now < p.at + G.fieldTtlMs) return;
      pending.delete(p.key);
      bump("tooLate");
      return;
    }
    pending.delete(p.key);
    bump("liveFallbackVirtual");
  }

  function preflight(p, players, now) {
    const journal = soft(deps.getJournal);
    if (!journal || typeof journal.findByKey !== "function") return { ok: false, reason: "NO_JOURNAL" };
    return tx("highsecLife.gankLivePreflight", (t) => {
      const found = journal.findByKey(t, p.key);
      if (!found.ok) return found;
      if (found.found === true) return { ok: true, taken: true, cooled: new Set() };
      const cooled = new Set();
      for (const c of players) {
        const cd = repo.playerOnCooldownInTx(t, c.characterId, now - G.livePlayerCooldownMs);
        if (!cd.ok) return cd;
        if (cd.onCooldown) cooled.add(c.characterId);
      }
      return { ok: true, taken: false, cooled };
    });
  }

  function pickedGang(p, now) {
    const store = storeOf();
    if (!store) return { ok: false, reason: "NO_STORE" };
    const read = core.readGangs(store, p.systemId);
    if (!read.ok) return read;
    const pick = pickGang(read.gangs, read.count, systemSecMilli(p.systemId), now, G,
      core.rngOf("hs-gank2-gang", p.systemId, p.bucket));
    return { ok: true, pick };
  }

  function pilotVictim(p, traffic) {
    const pop = typeof deps.getPopulation === "function" ? soft(deps.getPopulation) : null;
    if (!pop || typeof pop.liveGankViewOf !== "function") return null;
    const ships = soft(() => traffic.gankVictimsIn(p.systemId, G.liveCandidates));
    const candidates = [];
    for (const s of Array.isArray(ships) ? ships : []) {
      const v = soft(() => pop.liveGankViewOf(s.pilotId, p.systemId, { factionId: p.factionId,
        hullClasses: core.hullClasses }));
      if (v && v.ok === true && v.view && core.hullClasses.includes(v.view.hullClass)) {
        candidates.push({ ...v.view, entityId: s.entityId });
      }
    }
    const picked = pickVictim(candidates, core.valueTableFor(), core.W,
      core.rngOf("hs-gank2-victim", p.systemId, p.bucket));
    if (!picked.ok) return null;
    const c = picked.victim;
    return { kind: VICTIM_KIND.PILOT, entityId: c.entityId, pilotId: c.pilotId,
      identityKey: Number.isSafeInteger(c.identityKey) && c.identityKey >= 0 ? c.identityKey : 0,
      characterId: null, typeId: c.shipTypeId, hullClass: c.hullClass,
      escorts: Number.isSafeInteger(c.escorts) && c.escorts >= 0 ? c.escorts : 0,
      valueIsk: Number.isSafeInteger(picked.valueIsk) && picked.valueIsk >= 0 ? picked.valueIsk : 0 };
  }

  function playerShipsOf(p, scene) {
    if (G.liveTargetPlayers !== true) return [];
    const roll = core.rngOf("hs-gank3-player", p.systemId, p.bucket).nextInt(0, PERMILLE - 1);
    if (roll >= G.livePlayerPermille) return [];
    const read = soft(() => scene.readPlayers(p.systemId));
    if (!read || read.ok !== true) return [];
    return playerCandidatesOf(read.ships, groupIds, () => false);
  }

  function playerVictim(p, players, cooled) {
    const list = players.filter((c) => !cooled.has(c.characterId));
    if (list.length === 0) return null;
    const c = list[core.rngOf("hs-gank3-pick", p.systemId, p.bucket).nextInt(0, list.length - 1)];
    return { kind: VICTIM_KIND.PLAYER, entityId: c.entityId, pilotId: null, identityKey: null,
      characterId: c.characterId, typeId: c.typeId,
      hullClass: PLAYER_GROUP_CLASSES[c.groupId] || PLAYER_DEFAULT_CLASS, escorts: 0, valueIsk: 0 };
  }

  function release(scene, traffic, s, now) {
    const ids = [...s.gankerIds, ...(s.concordIds || [])];
    for (const id of s.gankerIds) gankShips.delete(id);
    if (ids.length > 0) soft(() => scene.despawn(s.systemId, ids));
    if (s.victimKind === VICTIM_KIND.PILOT) {
      if (s.borrowed) soft(() => scene.disarmPilotTarget(s.systemId, s.victimEntityId, s.borrowed));
      soft(() => traffic.releaseGankHold(s.victimEntityId, now));
    }
  }

  function spawnFor(p, gang, corporationId, victim, scene, traffic, now) {
    const refuse = (reason) => {
      bump(`liveSpawnRefused.${reasonIn(GANK_LIVE_SPAWN_REFUSALS, reason)}`);
      return null;
    };
    if (victim.kind === VICTIM_KIND.PILOT) {
      const held = soft(() => traffic.holdForGank(victim.entityId, p.deadline + G.liveMaxMs));
      if (!held || held.ok !== true) return refuse("HOLD");
    }
    const count = liveCrewOf(victim.hullClass, core.rngOf("hs-gank2-crew", p.systemId, p.bucket), G);
    const spawned = soft(() => scene.spawnGankers(p.systemId, { profileId: gankerProfileId, count,
      anchorEntityId: victim.entityId, distanceMeters: G.gankerSpawnDistanceMeters,
      identity: { corporationId, ownerMode: G.gankerOwnerMode,
        securityStatus: effectiveSec(gang, now, G) / SEC_PER_MILLI } }));
    const s = { systemId: p.systemId, victimKind: victim.kind, victimEntityId: victim.entityId, gankerIds: [],
      concordIds: [], borrowed: null };
    if (!spawned || spawned.ok !== true || !Array.isArray(spawned.entityIds) || spawned.entityIds.length === 0) {
      const leftover = spawned && Array.isArray(spawned.leftover) ? spawned.leftover.filter(isId) : [];
      if (leftover.length > 0) soft(() => scene.despawn(p.systemId, leftover));
      release(scene, traffic, s, now);
      return refuse(spawned ? spawned.reason : "SPAWN_FAILED");
    }
    s.gankerIds = spawned.entityIds.slice();
    for (const id of s.gankerIds) gankShips.add(id);
    if (victim.kind === VICTIM_KIND.PILOT) {
      const armed = soft(() => scene.armPilotTarget(p.systemId, victim.entityId, s.gankerIds, PILOT_ATTACK_KIND));
      if (!armed || armed.ok !== true) {
        release(scene, traffic, s, now);
        return refuse("ARM");
      }
      s.borrowed = Array.isArray(armed.borrowed) ? armed.borrowed : null;
    }
    return s;
  }

  function claim(p, gang, victim, s, now) {
    const wrecks = soft(deps.getWrecks);
    if (!wrecks || typeof wrecks.claimGankKeyWith !== "function") {
      return { ok: false, reason: "NO_WRECKS", stage: "tx" };
    }
    const effectInTx = (t) => {
      if (victim.kind === VICTIM_KIND.PLAYER) {
        const cd = repo.playerOnCooldownInTx(t, victim.characterId, now - G.livePlayerCooldownMs);
        if (!cd.ok) return cd;
        if (cd.onCooldown) return { ok: false, reason: "PLAYER_COOLDOWN" };
      }
      const listed = repo.listActiveIn(t, p.systemId, G.maxGangsPerSystem);
      if (!listed.ok) return listed;
      const counted = repo.countActive(t);
      if (!counted.ok) return counted;
      const pick = pickGang(listed.gangs, counted.count, systemSecMilli(p.systemId), now, G,
        core.rngOf("hs-gank2-gang", p.systemId, p.bucket));
      if (pick.kind !== "EXISTING" || pick.gang.gang_id !== gang.gang_id || pick.gang.corp_slot !== gang.corp_slot) {
        return { ok: false, reason: "GANG_CHANGED" };
      }
      const after = gangAfterGank(pick.gang, false, now, G);
      const written = repo.updateGangInTx(t, pick.gang.gang_id, pick.gang.version, { ...after, updated_at: now });
      if (!written.ok) return written;
      const inserted = repo.insertLiveInTx(t, { gank_key: p.key, system_id: p.systemId, bucket: p.bucket, at: p.at,
        gang_id: gang.gang_id, victim_kind: victim.kind, victim_pilot_id: victim.pilotId,
        victim_identity_key: victim.identityKey, victim_character_id: victim.characterId,
        victim_type_id: victim.typeId, victim_class: victim.hullClass, escorts: victim.escorts,
        gankers: s.gankerIds.length, value_isk: victim.valueIsk, opened_at: now, deadline_at: now + G.liveMaxMs });
      if (!inserted.ok) return inserted;
      const pruned = repo.pruneLiveInTx(t, now - G.eventRetentionMs, G.pruneMaxRows);
      if (!pruned.ok) return pruned;
      return { ok: true, gangId: gang.gang_id, retired: after.state === GANG_STATE.RETIRED };
    };
    try {
      return wrecks.claimGankKeyWith({ key: p.key, payload: { systemId: p.systemId, bucket: p.bucket, at: p.at, v: 2 },
        systemId: p.systemId, bucket: p.bucket, fieldIdPrefix: core.fieldIdPrefix,
        blockFieldId: core.v1FieldId(p.systemId, p.bucket) }, effectInTx);
    } catch (err) {
      return { ok: false, reason: "THREW", detail: messageOf(err), stage: "tx" };
    }
  }

  function stepPending(p, scene, traffic, now) {
    if (!core.observed(p.systemId) || now >= p.deadline) {
      fallback(p, now);
      return;
    }
    const gp = pickedGang(p, now);
    if (!gp.ok) {
      bump("liveFailed");
      return;
    }
    if (gp.pick.kind !== "EXISTING") {
      if (gp.pick.kind === "NEW") bump("liveNewGangVirtual");
      fallback(p, now);
      return;
    }
    const gang = gp.pick.gang;
    const corporationId = corporationOf(gang.corp_slot);
    if (corporationId === null) {
      if (!p.noCorpNoted) {
        p.noCorpNoted = true;
        bump("liveNoGangCorp");
      }
      return;
    }
    const players = playerShipsOf(p, scene);
    const pre = preflight(p, players, now);
    if (!pre.ok) {
      bump("liveFailed");
      return;
    }
    if (pre.taken) {
      pending.delete(p.key);
      bump("liveDuplicate");
      return;
    }
    const victim = playerVictim(p, players, pre.cooled) || pilotVictim(p, traffic);
    if (!victim) return;
    const s = spawnFor(p, gang, corporationId, victim, scene, traffic, now);
    if (s === null) return;
    const r = claim(p, gang, victim, s, now);
    if (!r || r.ok !== true || r.duplicate === true) {
      release(scene, traffic, s, now);
      if (r && r.ok === true) {
        pending.delete(p.key);
        bump("liveDuplicate");
      } else if (r && r.stage === "tx") {
        bump("liveClaimRetry");
      } else {
        bump(`liveClaimRefused.${reasonIn(GANK_LIVE_CLAIM_REFUSALS, r && r.reason)}`);
        if (r && r.reason === "GANG_CHANGED") pending.delete(p.key);
        else fallback(p, now);
      }
      return;
    }
    pending.delete(p.key);
    if (r.value && r.value.retired === true) bump("gangRetired");
    const a = { key: p.key, systemId: p.systemId, bucket: p.bucket, victimKind: victim.kind,
      victimEntityId: victim.entityId, victimCharacterId: victim.characterId, gankerIds: s.gankerIds, concordIds: [],
      borrowed: s.borrowed, concord: CONCORD.WAIT,
      concordAt: now + core.concordDelay(p.systemId) + G.concordExtraMs, leaveAt: 0, deadlineAt: now + G.liveMaxMs,
      settled: false, aborted: false, gate: null, version: 1 };
    active.set(a.key, a);
    soft(() => scene.orderGankAttack(a.systemId, a.gankerIds, [a.victimEntityId]));
    bump("liveOpened");
    if (victim.kind === VICTIM_KIND.PLAYER) bump("livePlayerTargets");
  }

  function factsOf(a, scene, traffic) {
    const ids = a.victimKind === VICTIM_KIND.PILOT ? [a.victimEntityId, ...a.gankerIds] : a.gankerIds.slice();
    const read = soft(() => scene.readShips(a.systemId, ids));
    if (!read || read.ok !== true || read.sceneLoaded !== true) return { sceneLoaded: false };
    const live = new Map((Array.isArray(read.live) ? read.live : []).map((s) => [s.entityId, s]));
    const gankersAlive = a.gankerIds.filter((id) => live.has(id));
    const lead = gankersAlive.length > 0 ? live.get(gankersAlive[0]).position : null;
    if (a.victimKind === VICTIM_KIND.PILOT) {
      const hold = soft(() => traffic.gankHoldState(a.victimEntityId)) || { state: "NONE" };
      if (hold.state === "NONE" || (hold.state === "ENDED" && hold.outcome !== "KILLED")) {
        return { sceneLoaded: false, victimLeft: true };
      }
      const seen = live.get(a.victimEntityId);
      const victimAlive = hold.state !== "ENDED" && Boolean(seen);
      return { sceneLoaded: true, victimAlive, victimInCapsule: false, gankersAlive,
        victimPosition: seen ? seen.position : null, lead };
    }
    const players = soft(() => scene.readPlayers(a.systemId));
    if (!players || players.ok !== true) return { sceneLoaded: false };
    const me = (Array.isArray(players.ships) ? players.ships : []).find((s) => s.characterId === a.victimCharacterId);
    const victimInCapsule = Boolean(me && me.capsule === true);
    const victimAlive = Boolean(me && !victimInCapsule && me.entityId === a.victimEntityId);
    return { sceneLoaded: true, victimAlive, victimInCapsule, gankersAlive,
      victimPosition: me ? me.position : null, lead };
  }

  function gateOf(a, scene) {
    if (a.gate) return a.gate;
    const nodes = soft(() => scene.readNodes(a.systemId));
    const gate = nodes && nodes.ok === true && Array.isArray(nodes.gates) && nodes.gates.length > 0
      ? nodes.gates[0].position : null;
    a.gate = gate;
    return gate;
  }

  function toLeave(a, scene, alive, now) {
    const gate = gateOf(a, scene);
    if (gate && alive.length > 0) soft(() => scene.warpGankers(a.systemId, alive, gate));
    a.concord = CONCORD.LEAVE;
    a.leaveAt = now + G.leaveMs;
  }

  function settleTx(a, outcome, now) {
    const journal = soft(deps.getJournal);
    if (!journal || typeof journal.applyOnce !== "function") return { ok: false, reason: "NO_JOURNAL" };
    return tx("highsecLife.gankLiveSettle", (t) => {
      const read = repo.readLiveInTx(t, a.key);
      if (!read.ok) return read;
      const row = read.row;
      if (!row) return { ok: false, reason: "NO_LIVE_ROW" };
      if (row.state === LIVE_STATE.SETTLED) return { ok: true, duplicate: true };
      if (row.state !== LIVE_STATE.OPEN) return { ok: false, reason: "NOT_OPEN" };
      const key = liveSettleKey(row.system_id, row.bucket);
      const payload = { systemId: row.system_id, bucket: row.bucket, victimKind: row.victim_kind,
        victimCharacterId: row.victim_character_id, outcome, gangId: row.gang_id, v: 2 };
      const applied = journal.applyOnce(t, { key, aggregate: { type: LIVE_AGGREGATE, id: key }, eventType: LIVE_EVENT,
        payload }, (t2) => {
        const settled = repo.settleLiveInTx(t2, row.gank_key, row.version, { outcome, endReason: outcome,
          endedAt: now });
        if (!settled.ok) return settled;
        if (row.victim_kind === VICTIM_KIND.PILOT) {
          const ev = repo.insertEventInTx(t2, { gank_key: row.gank_key, system_id: row.system_id, bucket: row.bucket,
            at: row.at, gang_id: row.gang_id, victim_pilot_id: row.victim_pilot_id,
            victim_identity_key: row.victim_identity_key, victim_type_id: row.victim_type_id,
            victim_class: row.victim_class, escorts: row.escorts, gankers: row.gankers, value_isk: row.value_isk,
            damage: 0, effective_ehp: core.ehpOf[row.victim_class], outcome, mode: EVENT_MODE_LIVE, field_id: null });
          if (!ev.ok) return ev;
        }
        if (outcome === OUTCOME.KILLED) {
          const got = repo.getGang(t2, row.gang_id);
          if (!got.ok) return got;
          if (got.gang) {
            const added = repo.addGangKillInTx(t2, row.gang_id, got.gang.version, now);
            if (!added.ok) return added;
          }
        }
        return { ok: true };
      });
      if (!applied || applied.ok !== true) {
        const refusal = applied && applied.reason === "APPLY_REFUSED" && applied.refusal ? applied.refusal : applied;
        return { ok: false, reason: (refusal && refusal.reason) || "SETTLE_FAILED" };
      }
      if (applied.duplicate === true) return { ok: true, duplicate: true };
      const gang = repo.getGang(t, row.gang_id);
      return { ok: true, duplicate: false, rumour: { systemId: row.system_id, bucket: row.bucket, at: row.at,
        shipsLost: row.gankers + (outcome === OUTCOME.KILLED ? 1 : 0), mode: EVENT_MODE_LIVE,
        gangName: gang.ok && gang.gang ? gang.gang.name : null, victimTypeId: row.victim_type_id } };
    });
  }

  function abortTx(a, endReason, now) {
    return tx("highsecLife.gankLiveAbort", (t) => {
      const read = repo.readLiveInTx(t, a.key);
      if (!read.ok) return read;
      if (!read.row || read.row.state !== LIVE_STATE.OPEN) return { ok: true, noop: true };
      return repo.abortLiveInTx(t, a.key, read.row.version, { endReason, endedAt: now });
    });
  }

  function stepActive(a, scene, traffic, now) {
    const facts = factsOf(a, scene, traffic);
    const { actions, next } = liveStep(a, facts, now, G);
    Object.assign(a, next);
    const alive = Array.isArray(facts.gankersAlive) ? facts.gankersAlive : [];
    let retry = false;
    for (const act of actions) {
      if (act.type === "attack" && alive.length > 0) {
        soft(() => scene.orderGankAttack(a.systemId, alive, act.targets));
      } else if (act.type === "spawnConcord") {
        const anchor = facts.lead || facts.victimPosition;
        const r = typeof deps.spawnConcordAgainst === "function" && anchor && alive.length > 0
          ? soft(() => deps.spawnConcordAgainst(a.systemId, alive, { ...anchor })) : null;
        const ids = r && r.ok === true && Array.isArray(r.entityIds) ? r.entityIds.filter(isId) : [];
        if (ids.length > 0) {
          a.concordIds = ids;
          a.concord = CONCORD.FIGHT;
          a.leaveAt = now + G.concordKillMs;
          bump("liveConcordSpawned");
        } else {
          bump("liveConcordRefused");
          toLeave(a, scene, alive, now);
        }
      } else if (act.type === "concordAttack" && a.concordIds.length > 0 && alive.length > 0) {
        soft(() => scene.orderGankAttack(a.systemId, a.concordIds, alive));
      } else if (act.type === "warpOut") {
        toLeave(a, scene, alive, now);
      } else if (act.type === "settle") {
        const r = settleTx(a, act.outcome, now);
        if (r.ok) {
          if (r.duplicate !== true) {
            bump(`liveSettled.${act.outcome}`);
            if (act.outcome === OUTCOME.KILLED) metric("count", core.killsMetric, 1);
            if (r.rumour && typeof deps.onRumour === "function") soft(() => deps.onRumour(r.rumour));
          }
        } else {
          a.settled = false;
          retry = true;
          bump("liveSettleRetry");
          log(`live gank ${a.key} settle failed - ${String(r.reason).slice(0, MAX_DETAIL)}`);
        }
      } else if (act.type === "abort") {
        const why = facts.victimLeft === true ? "VICTIM_LEFT" : act.reason;
        const r = abortTx(a, why, now);
        if (r.ok) {
          a.aborted = true;
          if (r.noop !== true) bump(`liveAborted.${reasonIn(GANK_LIVE_ABORTS, why)}`);
        } else {
          bump("liveFailed");
        }
      } else if (act.type === "end") {
        if (retry && facts.sceneLoaded === true && now < a.deadlineAt + G.liveMaxMs) continue;
        if (!a.settled && !a.aborted) {
          const r = abortTx(a, act.reason, now);
          if (r.ok && r.noop !== true) bump(`liveAborted.${reasonIn(GANK_LIVE_ABORTS, act.reason)}`);
        }
        release(scene, traffic, a, now);
        active.delete(a.key);
      }
    }
  }

  function recover(now) {
    const r = tx("highsecLife.gankLiveRecover", (t) => {
      const listed = repo.listOpenLiveInTx(t, { openedBefore: now - G.liveMaxMs - G.livePollMs * 2,
        limit: G.recoverMaxRows });
      if (!listed.ok) return listed;
      let n = 0;
      for (const row of listed.rows) {
        if (active.has(row.gank_key)) continue;
        const ab = repo.abortLiveInTx(t, row.gank_key, row.version, { endReason: END_REASON_STALE, endedAt: now });
        if (ab.ok) n += 1;
      }
      return { ok: true, n };
    });
    if (!r.ok) {
      bump("liveFailed");
      return false;
    }
    for (let i = 0; i < r.n; i += 1) bump("liveRecovered");
    return true;
  }

  function runPass(now) {
    if (stopped) return { ok: false, reason: "STOPPED" };
    const t0 = nowMs();
    bump("livePasses");
    try {
      if (recoverDue(now)) {
        if (recover(now)) lastRecoverAt = now;
        recovered = true;
      } else {
        bump("liveRecoverSkipped");
      }
      if (ensureDue(now)) {
        const listed = ensureGangCorps(now);
        lastEnsureAt = now;
        if (listed !== null && listed < G.gankerCorpEnsurePerPass) gangsDirty = false;
      } else {
        bump("liveEnsureSkipped");
      }
      const scene = sceneOf();
      const traffic = trafficOf();
      if (scene && traffic) {
        for (const p of [...pending.values()]) stepPending(p, scene, traffic, now);
        for (const a of [...active.values()]) stepActive(a, scene, traffic, now);
      } else {
        for (const p of [...pending.values()]) fallback(p, now);
      }
    } catch (err) {
      bump("liveFailed");
      log(`live pass failed - ${messageOf(err)}`);
    }
    metric("gauge", GANK_LIVE_METRICS.active, active.size);
    metric("observe", GANK_LIVE_METRICS.passMs, Math.round((nowMs() - t0) * MS_DECIMALS) / MS_DECIMALS);
    return { ok: true, pending: pending.size, active: active.size };
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    const scene = sceneOf();
    const traffic = trafficOf();
    if (scene && traffic) for (const a of active.values()) release(scene, traffic, a, null);
    active.clear();
    pending.clear();
    gankShips.clear();
  }

  function status() {
    let linked = 0;
    for (const c of identityCache.values()) if (c.state === IDENTITY.LINKED) linked += 1;
    return Object.freeze({ pending: pending.size, active: active.size, gankShips: gankShips.size,
      corporations: identityCache.size, linked, recovered });
  }

  return { ok: true, live: Object.freeze({ offer, runPass, isGankShip, stop, status, markGangsDirty }) };
}

module.exports = { createGankLive, liveSettleKey };
