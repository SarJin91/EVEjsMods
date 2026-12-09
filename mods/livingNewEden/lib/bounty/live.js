"use strict";

const S = require("./schema");
const R = require("./repository");
const { createRng, deriveSeed } = require("../util/rng");
const { BOSS_SPAWN, ESCORT_CLASSES, SMUGGLER_EXTRA_ESCORTS, SMUGGLER_JUMP_FREIGHTER_LEVEL } = require("./data/levels");
const LOOT = require("./data/loot");
const { planBountyLoot, officerLootSeedOf } = require("./loot");
const { splitHostiles } = require("../npcHostility/owner");

const RNG_STREAM_ESCORT = "escort";
const RUNNER = "RUNNER";
const BRAWLER = "BRAWLER";
const KITER = "KITER";
const AMBUSH = "AMBUSH";
const SMUGGLER = "SMUGGLER";
const MAX_CARGO = 32;
const MAX_DETAIL = 160;
const NAME_MIN = 3;
const NAME_MAX = 37;
const LIVE_COUNTER_NAMES = Object.freeze(["live", "escaped", "killed", "despawned", "spawnFailed", "lostScene",
  "killLate", "liveDeferred", "liveNoAnchor", "liveRetryWait", "escortLost", "warpOff", "ambush", "runnerFightBack",
  "liveEndFailed", "liveDisabled", "killRetry", "lootItems", "lootSkipped", "smugglerSpawned", "claimJournalFailed", "killGaveUp",
  "liveSceneRefused",
  "liveWoken", "liveWakeFailed",
  "fleeGate", "fleeNoGate", "fleeRetry", "fleeApproach", "gateJump", "arrivalSpawn",
  "gateArrivalEvents", "gateDepartureEvents", "preAlign", "preAlignDriftHold", "preAlignDriftHoldFailed",
  "threat", "escortCover", "escortFlee", "escortJump", "escortTail", "escortTailKilled",
  "brawlerFlee", "kiterFlee", "ambushThreat", "ambushAtAggressor", "gateReapproach", "gateJumpHeld",
  "escapeAvoidFallback", "npcCountered", "npcSyncFailed", "lostToNpc"]);
const LIVE_STATUS_COUNTERS = Object.freeze(["live", "escaped", "killed", "despawned", "lostScene", "spawnFailed",
  "fleeGate", "fleeRetry", "fleeNoGate", "fleeApproach", "gateJump", "gateReapproach", "gateJumpHeld", "brawlerFlee",
  "kiterFlee", "ambush", "ambushThreat", "escortTail", "lostToNpc", "preAlignDriftHold"]);
const HOSTILITY_READY = "ready";
const FLEE_PHASES = Object.freeze(["warp", "gate", "jumping"]);
const FLEE_FALLBACK_REASONS = Object.freeze(["NO_GATE", "SEAM_UNAVAILABLE", "INVALID_INPUT"]);
const TAIL_STUCK_REASONS = Object.freeze(["NO_GATE", "GONE", "INVALID_INPUT", "SEAM_UNAVAILABLE"]);
const FLEE_ARCHETYPES = Object.freeze([RUNNER, SMUGGLER]);
const isReady = (g) => g.phase === "idle" || g.phase === "aligned";

const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL);
const isId = (v) => Number.isSafeInteger(v) && v > 0;
const byLevelThenId = (a, b) => b.level - a.level || (a.wantedId < b.wantedId ? -1 : a.wantedId > b.wantedId ? 1 : 0);

function safeCall(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function slimNameOf(name) {
  if (typeof name !== "string") return null;
  const t = name.trim();
  return t.length >= NAME_MIN && t.length <= NAME_MAX && !/[<>]/.test(t) ? t : null;
}

function tallyOf(list, key) {
  const counts = new Map();
  for (const item of list) {
    const k = String(item && item[key]);
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  const keys = [...counts.keys()].sort();
  return keys.length > 0 ? keys.map((k) => `${k}:${counts.get(k)}`).join(",") : "-";
}

function formatLiveStatusLine(status, counters) {
  const s = status && typeof status === "object" ? status : {};
  const c = counters && typeof counters === "object" ? counters : {};
  const live = Array.isArray(s.live) ? s.live : [];
  const groups = Number.isSafeInteger(s.groups) ? s.groups : live.length;
  const tails = Number.isSafeInteger(s.tails) ? s.tails : 0;
  const parts = [`live status groups=${groups}`, `tails=${tails}`, `phases=${tallyOf(live, "phase")}`,
    `archetypes=${tallyOf(live, "archetype")}`,
    ...LIVE_STATUS_COUNTERS.map((n) => `${n}=${Number.isFinite(c[n]) ? c[n] : 0}`)];
  if (groups > 0 && live.length > 0) {
    parts.push(`list=${live.map((g) => `${g.wantedId}:${g.archetype}:${g.phase}@${g.systemId}`).join(",")}`);
  }
  return parts.join(" ");
}

function escortsOf(row, levels, maxShipsPerTarget, extra = 0) {
  const data = levels[row.level];
  const classes = ESCORT_CLASSES[row.level] || [];
  if (!data || !Array.isArray(data.escorts) || classes.length === 0) return [];
  const rng = createRng(deriveSeed(row.seed >>> 0, RNG_STREAM_ESCORT, row.stayIndex));
  const [lo, hi] = data.escorts;
  const rolled = rng.nextInt(lo, hi) + extra;
  const n = Math.max(0, Math.min(rolled - (row.escortsLost || 0), maxShipsPerTarget - 1));
  const out = [];
  for (let i = 0; i < n; i += 1) out.push({ hullClass: classes[rng.nextInt(0, classes.length - 1)] });
  return out;
}

function createLiveStep(deps) {
  const P = deps.settings;
  const { store, ram, levels } = deps;
  const bump = deps.bump;
  const log = deps.log;
  const groups = new Map();
  const retryAt = new Map();
  const orphans = new Map();
  const pendingKills = new Map();
  const arrivals = new Map();
  const tails = new Map();
  const getNpcHostility = typeof deps.getNpcHostility === "function" ? deps.getNpcHostility : () => null;
  const hostilityFlag = P.npcHostilityEnabled === true;
  let passHostility;
  let hostilityLogged = false;

  const sceneOf = () => {
    const seam = safeCall(() => deps.getScene(), null);
    return seam && typeof seam.spawnGroup === "function" ? seam : null;
  };
  const presenceOf = () => {
    const p = safeCall(() => deps.getPresence(), null);
    return p && typeof p.getSystemPresence === "function" && typeof p.observedSystems === "function" ? p : null;
  };
  const spaceIn = (presence, systemId) => {
    const pres = presence ? safeCall(() => presence.getSystemPresence(systemId), null) : null;
    return pres && Number.isFinite(pres.space) ? pres.space : 0;
  };

  function write(name, fn) {
    const res = safeCall(() => store.transaction(name, fn), null);
    if (!res || res.ok !== true) {
      return { ok: false, reason: String((res && res.reason) || "no_result")
        + (res && res.error ? ` ${messageOf(res.error)}` : "") };
    }
    const r = res.value;
    if (!r || r.ok !== true) {
      if (r && r.reason === "CAS_LOST") deps.onStale();
      return { ok: false, reason: String((r && r.reason) || "no_result") };
    }
    ram.apply([r.target]);
    return r;
  }

  function noteHostilityFailure(g, what, r) {
    bump("npcSyncFailed");
    if (hostilityLogged) return;
    hostilityLogged = true;
    log(`live ${g.wantedId} npcHostility ${what} refused - ${(r && (r.detail || r.reason)) || "no_result"}; `
      + "further failures only counted");
  }

  function readyHostility() {
    if (!hostilityFlag) return null;
    if (passHostility !== undefined) return passHostility;
    const h = safeCall(getNpcHostility, null);
    const status = h && typeof h.getStatus === "function" ? safeCall(() => h.getStatus(), null) : null;
    passHostility = status && status.state === HOSTILITY_READY && typeof h.scan === "function"
      && typeof h.sync === "function" ? h : null;
    return passHostility;
  }

  function releaseOwnerOf(g) {
    if (!hostilityFlag || g.hostilitySynced !== true) return;
    g.hostilitySynced = false;
    const h = safeCall(getNpcHostility, null);
    if (!h || typeof h.releaseOwner !== "function") return;
    const r = safeCall(() => h.releaseOwner(`bounty:${g.wantedId}`), null);
    if (!r || r.ok !== true) noteHostilityFailure(g, "release", r);
  }

  function release(seam, g, ids, keep = []) {
    releaseOwnerOf(g);
    const list = (ids || g.allIds).filter((id) => !keep.includes(id));
    if (seam && list.length > 0) safeCall(() => seam.despawn(g.systemId, list), null);
    if (seam) safeCall(() => seam.forgetShips(g.allIds.filter((id) => !keep.includes(id))), null);
  }

  function releaseTail(seam, tail) {
    tails.delete(tail.wantedId);
    const left = [...tail.escorts.keys()];
    if (seam && left.length > 0) safeCall(() => seam.despawn(tail.systemId, left), null);
    if (seam) safeCall(() => seam.forgetShips(tail.allIds), null);
  }

  function endRow(row, move, now) {
    const r = write("bounty.liveEnd", (tx) => R.endLiveInTx(tx, row, move, now));
    if (r.ok) {
      orphans.delete(row.wantedId);
      return true;
    }
    bump("liveEndFailed");
    orphans.set(row.wantedId, now);
    log(`live end ${row.wantedId} refused - ${r.reason}`);
    return false;
  }

  function residentsChanged(systemId) {
    if (typeof deps.onResidentsChanged === "function") safeCall(() => deps.onResidentsChanged(systemId), null);
  }

  function end(seam, g, row, move, now, counter, retry, keep = []) {
    release(seam, g, null, keep);
    groups.delete(g.wantedId);
    if (retry) retryAt.set(g.wantedId, now + P.liveRetryMs);
    bump(counter);
    if (row && row.state === S.STATES.LIVE && endRow(row, move, now) && move) residentsChanged(row.systemId);
  }

  function doWarpOff(seam, g, now) {
    const r = safeCall(() => seam.warpOff(g.systemId, [g.bossId], g.aggressorId), null);
    if (r && r.ok === true && r.ordered.includes(g.bossId)) {
      g.phase = "warp";
      g.phaseAt = now;
      if (g.warpOffAt === null) g.warpOffAt = now;
      bump("warpOff");
    }
  }

  function fleeNoGate(seam, g, now, reason) {
    if (g.fleeMode !== "warpOff") {
      g.fleeMode = "warpOff";
      bump("fleeNoGate");
      log(`live flee ${g.wantedId} (${g.archetype}) without a gate - ${reason}, warp-off`);
    }
    doWarpOff(seam, g, now);
  }

  function coverEscorts(seam, g, now) {
    if (g.cover !== "pending" || g.coverAt === now) return;
    g.coverAt = now;
    const escorts = g.ids.filter((id) => id !== g.bossId).sort((a, b) => a - b);
    if (P.escortCoverEnabled !== true || typeof seam.readCoverTargets !== "function" || escorts.length === 0) {
      g.cover = "done";
      return;
    }
    const r = safeCall(() => seam.readCoverTargets(g.systemId, g.bossId, P.escortCoverTargets), null);
    if (!r || r.ok !== true || !Array.isArray(r.targetIds) || r.targetIds.length === 0) return;
    let ordered = 0;
    escorts.forEach((id, i) => {
      const o = safeCall(() => seam.orderAttack(g.systemId, id, r.targetIds[i % r.targetIds.length]), null);
      if (o && o.ok === true) ordered += 1;
    });
    if (ordered === 0) return;
    bump("escortCover", ordered);
    g.cover = "done";
  }

  function doFlee(seam, g, row, now) {
    if (g.cover === null) g.cover = "pending";
    coverEscorts(seam, g, now);
    if (g.escape !== null && g.escape.pickedAt !== null && g.escape.pickedAt < now) {
      g.escape = { systemId: g.escape.systemId, nextMoveAt: g.escape.nextMoveAt + (now - g.escape.pickedAt),
        pickedAt: null };
    }
    if (g.fleeMode === "warpOff") {
      doWarpOff(seam, g, now);
      return;
    }
    if (P.escapeViaGate !== true || typeof seam.fleeToGate !== "function") {
      fleeNoGate(seam, g, now, P.escapeViaGate !== true ? "escapeViaGate off" : "SEAM_UNAVAILABLE");
      return;
    }
    if (g.escape === null) {
      const pick = safeCall(() => deps.pickEscape(row, now, g.avoidSystemId), null);
      if (!pick || pick.ok !== true) {
        fleeNoGate(seam, g, now, "NO_ESCAPE");
        return;
      }
      g.escape = { systemId: pick.systemId, nextMoveAt: pick.nextMoveAt, pickedAt: null };
    }
    const r = safeCall(() => seam.fleeToGate(g.systemId, g.bossId, g.escape.systemId,
      { landingMeters: P.gateLandingMeters, jumpRangeMeters: P.gateJumpRangeMeters }), null);
    const reason = String((r && r.reason) || "no_result");
    if (!r || (r.ok !== true && FLEE_FALLBACK_REASONS.includes(reason))) {
      fleeNoGate(seam, g, now, `${reason}${r && r.detail ? ` (${r.detail})` : ""}`);
      return;
    }
    if (r.ok !== true && reason !== "ORDER_FAILED") return;
    bump(g.fleeCount === 0 ? "fleeGate" : "fleeRetry");
    g.fleeCount += 1;
    if (r.ok === true && r.mode === "approach") bump("fleeApproach");
    if (g.phase !== "gate") {
      g.phase = "gate";
      g.phaseAt = now;
    }
    g.fleeAt = now;
    if (r.ok === true) g.gateId = r.gateId;
    g.gateMode = r.ok === true ? r.mode : null;
    if (g.warpOffAt === null) g.warpOffAt = now;
  }

  function escapeViaGate(seam, g, row, now) {
    const to = g.escape.systemId;
    if (P.gateControllerEventsEnabled === true && isId(g.gateId) && typeof seam.presentGateDeparture === "function") {
      const r = safeCall(() => seam.presentGateDeparture(g.systemId, g.bossId, g.gateId), null);
      if (r && r.ok === true && r.sent === true) bump("gateDepartureEvents");
    }
    const old = tails.get(g.wantedId);
    if (old) releaseTail(seam, old);
    const keep = g.ids.filter((id) => id !== g.bossId);
    const tail = P.escortCoverEnabled === true && P.escortTailMs > 0 && isId(g.gateId) && keep.length > 0
      && tails.size < P.maxLive;
    end(seam, g, row, { systemId: to, nextMoveAt: g.escape.nextMoveAt }, now, "escaped", false, tail ? keep : []);
    if (tail) {
      tails.set(g.wantedId, { wantedId: g.wantedId, version: g.version, systemId: g.systemId, toSystemId: to,
        gateId: g.gateId, until: now + P.escortTailMs, allIds: keep.slice(),
        escorts: new Map(keep.map((id) => [id, { state: "hold", at: null, mode: null }])) });
      bump("escortTail");
    }
    bump("gateJump");
    if (P.followSpawnWindowMs > 0) {
      arrivals.set(g.wantedId, { fromSystemId: g.systemId, toSystemId: to, until: now + P.followSpawnWindowMs });
    }
    log(`live escape ${g.wantedId} ${g.archetype}${g.fleeTrigger ? ` (${g.fleeTrigger})` : ""} ${g.systemId}->${to}`
      + ` via gate ${g.gateId}`);
  }

  function preAlign(seam, g, row, now, renew = true) {
    g.alignAt = now;
    if (P.preAlignEnabled !== true || P.escapeViaGate !== true || g.fleeMode === "warpOff"
      || typeof seam.alignToGate !== "function") return;
    const limited = P.preAlignMaxDriftMeters > 0 && Boolean(g.alignOrigin);
    if (!renew && !limited) return;
    if (g.escape === null) {
      const pick = safeCall(() => deps.pickEscape(row, now, g.avoidSystemId), null);
      if (!pick || pick.ok !== true) return;
      g.escape = { systemId: pick.systemId, nextMoveAt: pick.nextMoveAt, pickedAt: now };
    }
    const drift = limited ? { origin: g.alignOrigin, maxDriftMeters: P.preAlignMaxDriftMeters } : {};
    const r = safeCall(() => seam.alignToGate(g.systemId, g.bossId, g.escape.systemId,
      { landingMeters: P.gateLandingMeters, jumpRangeMeters: P.gateJumpRangeMeters, ...drift,
        ...(renew ? {} : { holdOnly: true }) }), null);
    if (r && r.ok === false && r.step === "stop") bump("preAlignDriftHoldFailed");
    if (!r || r.ok !== true || !isId(r.gateId)) return;
    g.gateId = r.gateId;
    if (!g.alignOrigin && r.position && typeof r.position === "object") g.alignOrigin = r.position;
    if (r.mode !== "held") {
      g.alignHeld = false;
    } else if (!g.alignHeld) {
      g.alignHeld = true;
      bump("preAlignDriftHold");
    }
    if (g.phase !== "aligned") {
      g.phase = "aligned";
      g.phaseAt = now;
      bump("preAlign");
    }
  }

  function isThreat(ship) {
    return ship.targetedByPlayer === true || (P.threatRangeMeters > 0 && typeof ship.nearestPlayerMeters === "number"
      && Number.isFinite(ship.nearestPlayerMeters) && ship.nearestPlayerMeters <= P.threatRangeMeters);
  }

  function fleeTriggerOf(g, boss) {
    if (g.archetype === BRAWLER && P.brawlerFleeEnabled === true && typeof boss.hpPermille === "number"
      && boss.hpPermille < P.brawlerFleePermille) return "hp";
    if (g.archetype === KITER && P.kiterFleeEnabled === true && boss.scrambled === true
      && typeof boss.nearestPlayerMeters === "number" && boss.nearestPlayerMeters <= P.kiterMinRangeMeters) return "kite";
    return null;
  }

  function isReapproach(j) {
    return P.gateReapproachMeters > 0 && Boolean(j) && j.ok === true && j.jumped !== true
      && typeof j.distanceMeters === "number" && j.distanceMeters <= P.gateReapproachMeters;
  }

  function noteWake(r, wantedId, archetype) {
    const w = r && r.wake;
    if (!w || typeof w !== "object") return;
    bump("liveWoken", Number.isSafeInteger(w.woken) ? w.woken : 0);
    const failed = Number.isSafeInteger(w.failed) ? w.failed : 0;
    if (failed > 0) {
      bump("liveWakeFailed", failed);
      log(`live wake ${wantedId} (${archetype}) refused for ${failed} ship(s)`);
    }
  }

  function spawnAmbush(seam, g, boss) {
    g.ambushDone = true;
    if (g.pendingEscorts.length === 0) return;
    const npcOnly = g.aggressorId === null && g.threatAt === null;
    const wanted = P.ambushAtAggressor === true && !npcOnly
      ? [g.aggressorId, boss ? boss.nearestPlayerId : null, g.bossId] : [g.bossId];
    const anchors = wanted.filter((id, i) => isId(id) && wanted.indexOf(id) === i);
    let r = null;
    let anchorId = null;
    for (const entityId of anchors) {
      anchorId = entityId;
      r = safeCall(() => seam.spawnGroup({ systemId: g.systemId, anchor: { kind: "entity", entityId },
        factionId: g.factionId, boss: null, escorts: g.pendingEscorts, slimName: null, archetype: g.archetype,
        seedKey: g.wantedId }), null);
      if (!r || r.ok === true || r.reason !== "NO_ANCHOR") break;
    }
    if (!r || r.ok !== true || r.escortIds.length === 0) {
      log(`ambush escort ${g.wantedId} refused - ${(r && r.reason) || "no_result"}`);
      return;
    }
    if (anchorId !== g.bossId) bump("ambushAtAggressor");
    noteWake(r, g.wantedId, g.archetype);
    safeCall(() => seam.markShips(r.escortIds, { wantedId: g.wantedId, version: g.version, role: "escort",
      cap: P.victimRegisterCap }), null);
    g.ids.push(...r.escortIds);
    g.allIds.push(...r.escortIds);
    bump("ambush");
  }

  function handleGroup(seam, presence, g, now) {
    g.pass = null;
    if (pendingKills.has(g.wantedId)) return;
    if (g.killedAt !== null) {
      if (now >= g.killedAt + P.killedDespawnMs) {
        release(seam, g, null);
        groups.delete(g.wantedId);
      }
      return;
    }
    const row = ram.get(g.wantedId);
    if (!row || row.state !== S.STATES.LIVE || row.version !== g.version) {
      release(seam, g, null);
      groups.delete(g.wantedId);
      return;
    }
    const piloted = spaceIn(presence, g.systemId) >= 1;
    if (piloted) g.lastPlayerSeenAt = now;
    if (now - g.lastPlayerSeenAt >= P.idleDespawnMs) {
      end(seam, g, row, null, now, "despawned", false);
      return;
    }
    const read = safeCall(() => seam.readAggression(g.systemId, g.ids), null);
    if (!read || read.ok !== true) {
      if (read && read.reason === "SCENE_NOT_LOADED") {
        end(seam, g, row, null, now, piloted ? "lostScene" : "despawned", piloted);
      }
      return;
    }
    const byId = new Map(read.ships.map((s) => [s.entityId, s]));
    g.ids = g.ids.filter((id) => byId.get(id) && byId.get(id).alive);
    g.pass = { ships: byId };
    const boss = byId.get(g.bossId);
    if (g.phase === "jumping") {
      if (now - g.jumpAt >= P.gateJumpDespawnMs || !boss || !boss.alive) escapeViaGate(seam, g, row, now);
      return;
    }
    if (!boss || !boss.alive) {
      if (g.phase === "warp") {
        if (now - g.phaseAt < P.escapeConfirmMs) return;
        const pick = g.escape || safeCall(() => deps.pickEscape(row, now, g.avoidSystemId), null);
        end(seam, g, row, pick && (pick === g.escape || pick.ok === true)
          ? { systemId: pick.systemId, nextMoveAt: pick.nextMoveAt } : null, now, "escaped", false);
        return;
      }
      if (g.npcHitAt !== null && now - g.npcHitAt <= P.npcLossWindowMs) bump("lostToNpc");
      end(seam, g, row, null, now, "lostScene", true);
      return;
    }
    const npcHit = !isId(boss.aggressorId) && isId(boss.npcAggressorId);
    if (!npcHit) {
      g.npcHitKey = null;
    } else {
      const hitKey = `${boss.npcAggressorId}:${typeof boss.aggressedAtMs === "number" ? boss.aggressedAtMs : ""}`;
      if (hitKey !== g.npcHitKey) {
        g.npcHitKey = hitKey;
        g.npcHitAt = now;
      }
    }
    if (isId(boss.aggressorId) || npcHit) {
      if (!npcHit) g.aggressorId = boss.aggressorId;
      if (g.firstAggressionAt === null) {
        g.firstAggressionAt = now;
        if (g.archetype === RUNNER && isReady(g)) doFlee(seam, g, row, now);
      }
    }
    if (P.threatEnabled === true && g.threatAt === null && (FLEE_ARCHETYPES.includes(g.archetype)
      || (g.archetype === AMBUSH && P.ambushThreatEnabled === true && !g.ambushDone)) && isThreat(boss)) {
      g.threatAt = now;
      bump("threat");
    }
    if (g.fleeTrigger === null && isReady(g)) {
      const trigger = fleeTriggerOf(g, boss);
      if (trigger !== null) {
        g.fleeTrigger = trigger;
        bump(trigger === "hp" ? "brawlerFlee" : "kiterFlee");
        doFlee(seam, g, row, now);
      }
    }
    if (g.archetype === RUNNER && g.threatAt !== null && isReady(g)) doFlee(seam, g, row, now);
    if (g.archetype === SMUGGLER && isReady(g)
      && ((g.firstAggressionAt !== null && now >= g.firstAggressionAt + P.smugglerWarpOffDelayMs)
        || (g.threatAt !== null && now >= g.threatAt + P.smugglerThreatDelayMs))) {
      doFlee(seam, g, row, now);
    }
    if (FLEE_ARCHETYPES.includes(g.archetype) && isReady(g) && g.threatAt === null && g.firstAggressionAt === null
      && now - g.alignAt >= P.fleeRetryMs) {
      preAlign(seam, g, row, now, typeof boss.nearestPlayerMeters === "number");
    }
    if (g.phase === "gate" && !boss.inWarp) {
      let reapproach = false;
      if (g.gateId !== null) {
        if (now < g.spawnedAt + P.gateJumpMinGridMs) {
          if (!g.jumpHeld) {
            g.jumpHeld = true;
            bump("gateJumpHeld");
          }
        } else {
          const j = safeCall(() => seam.jumpAtGate(g.systemId, g.bossId, g.gateId,
            { jumpRangeMeters: P.gateJumpRangeMeters }), null);
          if (j && j.ok === true && j.jumped === true) {
            g.phase = "jumping";
            g.phaseAt = now;
            g.jumpAt = now;
            return;
          }
          reapproach = g.gateMode === "warp" && isReapproach(j);
        }
      }
      if (now - g.fleeAt >= P.fleeRetryMs) {
        doFlee(seam, g, row, now);
      } else if (reapproach) {
        bump("gateReapproach");
        doFlee(seam, g, row, now);
      }
    }
    if (g.archetype === AMBUSH && !g.ambushDone) {
      const threatAt = P.ambushThreatEnabled === true ? g.threatAt : null;
      const aggrAt = g.firstAggressionAt;
      const startAt = aggrAt === null ? threatAt : threatAt === null ? aggrAt : Math.min(aggrAt, threatAt);
      if (startAt !== null && now >= startAt + P.ambushDelayMs) {
        if (threatAt !== null && (aggrAt === null || threatAt < aggrAt)) bump("ambushThreat");
        spawnAmbush(seam, g, boss);
      }
    }
    if ((g.archetype === RUNNER || g.fleeTrigger !== null) && g.firstAggressionAt !== null) {
      if (isReady(g)) {
        doFlee(seam, g, row, now);
      } else if (P.runnerWarpRetryMs > 0) {
        if ((g.phase === "warp" || (g.phase === "gate" && g.gateMode !== "approach"))
          && now - g.phaseAt >= P.runnerWarpRetryMs && !boss.inWarp && isId(g.aggressorId)) {
          const r = safeCall(() => seam.orderAttack(g.systemId, g.bossId, g.aggressorId), null);
          if (r && r.ok === true) {
            g.phase = "fight";
            g.phaseAt = now;
            bump("runnerFightBack");
          }
        } else if (g.phase === "fight" && now - g.phaseAt >= P.runnerWarpRetryMs) {
          doFlee(seam, g, row, now);
        }
      }
    }
    if (g.cover === "pending" && g.phase !== "jumping") coverEscorts(seam, g, now);
  }

  function npcTargetsOf(g, split) {
    const fleeing = FLEE_PHASES.includes(g.phase) || g.fleeMode === "warpOff";
    return g.ids.map((id) => {
      if (split === null || fleeing || (id === g.bossId && g.phase === "aligned")) return { entityId: id, targetId: 0 };
      const ship = g.pass.ships.get(id);
      if (ship && isId(ship.aggressorId)) return { entityId: id, targetId: 0 };
      return { entityId: id, targetId: split.npcAttackerOf.get(id) || 0 };
    });
  }

  function hostilityStep(presence, g) {
    if (groups.get(g.wantedId) !== g) return;
    if (g.killedAt !== null || pendingKills.has(g.wantedId)) {
      releaseOwnerOf(g);
      return;
    }
    if (g.pass === null) return;
    const hostility = readyHostility();
    if (hostility === null) {
      releaseOwnerOf(g);
      return;
    }
    const boss = g.pass.ships.get(g.bossId);
    let split = null;
    if (spaceIn(presence, g.systemId) >= 1 && boss && boss.alive && boss.position) {
      const r = safeCall(() => hostility.scan({ systemId: g.systemId, selfFactionId: g.factionId,
        center: boss.position, rangeMeters: P.npcScanRangeMeters, probeEntityId: g.bossId,
        excludeIds: g.allIds.slice() }), null);
      if (r && r.ok === true && Array.isArray(r.hostiles)) split = splitHostiles(r.hostiles);
      else if (!r || r.reason !== "SCENE_NOT_LOADED") noteHostilityFailure(g, "scan", r);
    }
    const attackers = npcTargetsOf(g, split);
    if (attackers.every((a) => a.targetId === 0)) {
      releaseOwnerOf(g);
      return;
    }
    g.hostilitySynced = true;
    const r = safeCall(() => hostility.sync({ ownerKey: `bounty:${g.wantedId}`, systemId: g.systemId,
      factionId: g.factionId, profileFlag: false, replaceOrders: false, counterPriority: "playerFirst", attackers }),
    null);
    if (!r || r.ok !== true) {
      noteHostilityFailure(g, "sync", r);
      return;
    }
    const refused = new Set((Array.isArray(r.refused) ? r.refused : []).map((x) => x && x.entityId));
    bump("npcCountered", attackers.filter((a) => a.targetId > 0 && !refused.has(a.entityId)).length);
  }

  function tailFlee(seam, tail, id, e, now) {
    const r = typeof seam.fleeToGate === "function" ? safeCall(() => seam.fleeToGate(tail.systemId, id,
      tail.toSystemId, { landingMeters: P.gateLandingMeters, jumpRangeMeters: P.gateJumpRangeMeters }), null)
      : { ok: false, reason: "SEAM_UNAVAILABLE" };
    e.at = now;
    if (r && r.ok === true) {
      if (e.state === "hold") bump("escortFlee");
      e.state = "flee";
      e.mode = r.mode;
    } else if (r && TAIL_STUCK_REASONS.includes(String(r.reason))) {
      e.state = "stuck";
    }
  }

  function tailJump(seam, tail, id, e, now) {
    const j = typeof seam.jumpAtGate === "function" ? safeCall(() => seam.jumpAtGate(tail.systemId, id, tail.gateId,
      { jumpRangeMeters: P.gateJumpRangeMeters }), null) : null;
    if (!j || j.ok !== true || j.jumped !== true) return j;
    bump("escortJump");
    if (P.gateControllerEventsEnabled === true && typeof seam.presentGateDeparture === "function") {
      const r = safeCall(() => seam.presentGateDeparture(tail.systemId, id, tail.gateId), null);
      if (r && r.ok === true && r.sent === true) bump("gateDepartureEvents");
    }
    e.state = "jumping";
    e.at = now;
    return j;
  }

  function tailStep(seam, presence, now) {
    for (const tail of [...tails.values()]) {
      if (now >= tail.until || spaceIn(presence, tail.systemId) < 1 || tail.escorts.size === 0) {
        releaseTail(seam, tail);
        continue;
      }
      const read = safeCall(() => seam.readAggression(tail.systemId, [...tail.escorts.keys()]), null);
      if (!read || read.ok !== true) {
        if (read && read.reason === "SCENE_NOT_LOADED") releaseTail(seam, tail);
        continue;
      }
      const byId = new Map(read.ships.map((s) => [s.entityId, s]));
      for (const [id, e] of [...tail.escorts]) {
        const ship = byId.get(id);
        if (!ship || !ship.alive) {
          tail.escorts.delete(id);
        } else if (e.state === "hold") {
          const engaged = isId(ship.combatTargetId) && typeof ship.combatTargetMeters === "number"
            && ship.combatTargetMeters <= P.escortEngagedRangeMeters;
          if (!engaged && (e.at === null || now - e.at >= P.fleeRetryMs)) tailFlee(seam, tail, id, e, now);
        } else if (e.state === "flee" && !ship.inWarp) {
          const j = tailJump(seam, tail, id, e, now);
          if (j && j.ok === true && j.jumped === true) continue;
          if (now - e.at >= P.fleeRetryMs) {
            tailFlee(seam, tail, id, e, now);
          } else if (e.mode === "warp" && isReapproach(j)) {
            bump("gateReapproach");
            tailFlee(seam, tail, id, e, now);
          }
        } else if (e.state === "jumping" && now - e.at >= P.gateJumpDespawnMs) {
          safeCall(() => seam.despawn(tail.systemId, [id]), null);
          safeCall(() => seam.forgetShips([id]), null);
          tail.escorts.delete(id);
        }
      }
      if (tail.escorts.size === 0) releaseTail(seam, tail);
    }
  }

  function lootOf(row, smuggler) {
    const byType = new Map();
    for (const it of planBountyLoot(row.seed, row.level, smuggler, LOOT)) byType.set(it.typeId, it.quantity);
    if (row.level >= LOOT.OFFICER_LOOT_MIN_LEVEL && typeof deps.rollOfficerLoot === "function") {
      const o = safeCall(() => deps.rollOfficerLoot(row.factionId, officerLootSeedOf(row.seed)), null);
      if (o && o.ok === true && Array.isArray(o.items)) {
        for (const it of o.items) {
          if (isId(it.typeId) && isId(it.quantity)) byType.set(it.typeId, (byType.get(it.typeId) || 0) + it.quantity);
        }
        bump("lootSkipped", o.skipped || 0);
      } else {
        bump("lootSkipped");
      }
    }
    const all = [...byType].sort((a, b) => a[0] - b[0]).map(([typeId, quantity]) => ({ typeId, quantity }));
    if (all.length > MAX_CARGO) bump("lootSkipped", all.length - MAX_CARGO);
    return all.slice(0, MAX_CARGO);
  }

  function groupSizeOf(row) {
    const smuggler = row.smuggler === 1 && P.smugglerEnabled === true;
    const archetype = smuggler ? SMUGGLER : row.smuggler === 1 ? RUNNER : row.archetype;
    const levelData = levels[row.level];
    const boss = levelData && BOSS_SPAWN[levelData.boss] ? 1 : 0;
    const escorts = archetype === AMBUSH ? 0
      : escortsOf(row, levels, P.maxShipsPerTarget, smuggler ? SMUGGLER_EXTRA_ESCORTS : 0).length;
    return boss + escorts;
  }

  function spawnOne(seam, row, secClass, now) {
    if (!safeCall(() => seam.isSceneLoaded(row.systemId), false)) return;
    if (typeof deps.admitScene === "function") {
      const gate = safeCall(() => deps.admitScene(row.systemId, groupSizeOf(row), "bounty"), null);
      if (gate && gate.ok === false) {
        bump("liveSceneRefused");
        retryAt.set(row.wantedId, now + P.liveRetryMs);
        return;
      }
    }
    const marked = write("bounty.live", (tx) => R.markLiveInTx(tx, row, now));
    if (!marked.ok) return;
    const live = marked.target;
    const smuggler = live.smuggler === 1 && P.smugglerEnabled === true;
    const archetype = smuggler ? SMUGGLER : live.smuggler === 1 ? RUNNER : live.archetype;
    const levelData = levels[live.level];
    const hullBoss = levelData ? BOSS_SPAWN[levelData.boss] : null;
    const boss = hullBoss && smuggler ? { kind: "freighter", hullClass: hullBoss.hullClass,
      jump: live.level >= SMUGGLER_JUMP_FREIGHTER_LEVEL } : hullBoss;
    const escorts = escortsOf(live, levels, P.maxShipsPerTarget, smuggler ? SMUGGLER_EXTRA_ESCORTS : 0);
    const name = deps.characterNameOf ? slimNameOf(safeCall(() => deps.characterNameOf(live.characterId), null)) : null;
    const cargo = P.lootEnabled === true ? lootOf(live, smuggler) : [];
    const arrival = arrivals.get(live.wantedId) || null;
    arrivals.delete(live.wantedId);
    const belt = { kind: "belt", index: live.stayIndex, gateFallback: secClass !== "highsec" };
    const anchor = arrival && arrival.until > now && arrival.toSystemId === live.systemId
      ? { kind: "gateTo", systemId: arrival.fromSystemId, index: belt.index, gateFallback: belt.gateFallback } : belt;
    const r = boss ? safeCall(() => seam.spawnGroup({ systemId: live.systemId, anchor,
      factionId: live.factionId, boss, escorts: archetype === AMBUSH ? [] : escorts, slimName: name, archetype,
      seedKey: live.wantedId, ...(cargo.length > 0 ? { cargo } : {}),
      ...(anchor.kind === "gateTo" && P.gateControllerEventsEnabled === true ? { gateEvents: true } : {}) }), null)
      : { ok: false, reason: "NO_PROFILE", detail: "level" };
    if (!r || r.ok !== true || !isId(r.bossId)) {
      const reason = String((r && r.reason) || "no_result");
      bump(reason === "SCENE_NPC_BUDGET" ? "liveSceneRefused" : "spawnFailed");
      if (reason === "NO_ANCHOR") bump("liveNoAnchor");
      retryAt.set(live.wantedId, now + P.liveRetryMs);
      if (r && r.ok === true) safeCall(() => seam.despawn(live.systemId, r.escortIds), null);
      log(`live spawn ${live.wantedId} in ${live.systemId} refused - ${reason}${r && r.detail ? ` (${r.detail})` : ""}`);
      endRow(live, null, now);
      return;
    }
    const ids = [r.bossId, ...r.escortIds];
    if (r.cargo) {
      bump("lootItems", r.cargo.seeded);
      bump("lootSkipped", r.cargo.skipped);
    }
    if (smuggler) bump("smugglerSpawned");
    if (anchor.kind === "gateTo" && r.arrivalGate === true) bump("arrivalSpawn");
    if (Number.isSafeInteger(r.arrivals) && r.arrivals > 0) bump("gateArrivalEvents", r.arrivals);
    noteWake(r, live.wantedId, archetype);
    safeCall(() => seam.markShips([r.bossId], { wantedId: live.wantedId, version: live.version, role: "boss",
      cap: P.victimRegisterCap }), null);
    if (r.escortIds.length > 0) {
      safeCall(() => seam.markShips(r.escortIds, { wantedId: live.wantedId, version: live.version, role: "escort",
        cap: P.victimRegisterCap }), null);
    }
    groups.set(live.wantedId, { wantedId: live.wantedId, systemId: live.systemId, factionId: live.factionId,
      version: live.version, archetype, bossId: r.bossId, ids: ids.slice(), allIds: ids.slice(),
      pendingEscorts: archetype === AMBUSH ? escorts : [], spawnedAt: now, firstAggressionAt: null, aggressorId: null,
      warpOffAt: null, phase: "idle", phaseAt: now, ambushDone: archetype !== AMBUSH, lastPlayerSeenAt: now,
      killedAt: null,
      escape: null, gateId: null, gateMode: null, fleeAt: now, fleeCount: 0, jumpAt: null, fleeMode: null,
      threatAt: null, alignAt: now, alignOrigin: null, alignHeld: false, cover: null, coverAt: null, fleeTrigger: null,
      jumpHeld: false, hostilitySynced: false, pass: null, npcHitAt: null, npcHitKey: null,
      avoidSystemId: P.escapeAvoidSpawnGate === true && isId(r.anchorGateTo) ? r.anchorGateTo : null });
    bump("live");
    if (FLEE_ARCHETYPES.includes(archetype)) preAlign(seam, groups.get(live.wantedId), live, now);
  }

  function endAll(now, writeRows) {
    const seam = sceneOf();
    arrivals.clear();
    for (const tail of [...tails.values()]) releaseTail(seam, tail);
    for (const g of [...groups.values()]) {
      release(seam, g, null);
      groups.delete(g.wantedId);
      const row = ram.get(g.wantedId);
      if (writeRows && g.killedAt === null && !pendingKills.has(g.wantedId) && row && row.state === S.STATES.LIVE) {
        bump("liveDisabled");
        endRow(row, null, now);
      }
    }
  }

  function step(now) {
    for (const [wantedId, k] of [...pendingKills]) {
      bossKill(wantedId, k, true);
      if (pendingKills.has(wantedId) && now - k.at >= P.killRetryMaxMs) {
        pendingKills.delete(wantedId);
        bump("killGaveUp");
        log(`kill ${wantedId} dropped - refused for ${now - k.at} ms`);
      }
    }
    for (const wantedId of [...orphans.keys()]) {
      if (pendingKills.has(wantedId)) continue;
      const row = ram.get(wantedId);
      if (!row || row.state !== S.STATES.LIVE || groups.has(wantedId)) orphans.delete(wantedId);
      else endRow(row, null, now);
    }
    if (P.liveEnabled !== true) {
      if (groups.size > 0 || tails.size > 0) endAll(now, true);
      return { groups: 0, spawned: 0 };
    }
    const seam = sceneOf();
    const presence = presenceOf();
    if (!seam || !presence) return { groups: groups.size, spawned: 0 };
    tailStep(seam, presence, now);
    passHostility = undefined;
    for (const g of [...groups.values()]) {
      handleGroup(seam, presence, g, now);
      if (hostilityFlag) hostilityStep(presence, g);
    }
    for (const [id, at] of retryAt) if (at <= now) retryAt.delete(id);
    for (const [id, a] of arrivals) if (a.until <= now) arrivals.delete(id);
    const active = [...groups.values()].filter((g) => g.killedAt === null).length;
    const candidates = [];
    for (const systemId of safeCall(() => presence.observedSystems(), []) || []) {
      const rows = ram.bySystem(systemId);
      if (rows.length === 0 || spaceIn(presence, systemId) < 1) continue;
      for (const row of rows) {
        if (row.state !== S.STATES.ROAMING || row.expiresAt <= now || groups.has(row.wantedId)) continue;
        if ((retryAt.get(row.wantedId) || 0) > now) {
          bump("liveRetryWait");
          continue;
        }
        candidates.push(row);
      }
    }
    if (candidates.length === 0) return { groups: groups.size, spawned: 0 };
    candidates.sort(byLevelThenId);
    const room = Math.max(0, Math.min(P.liveSpawnsPerPass, P.maxLive - active));
    let spawned = 0;
    for (const row of candidates.slice(0, room)) {
      const before = groups.size;
      spawnOne(seam, row, safeCall(() => deps.secClassOf(row.systemId), null), now);
      if (groups.size > before) spawned += 1;
    }
    if (candidates.length > room) bump("liveDeferred", candidates.length - room);
    return { groups: groups.size, spawned };
  }

  function onNpcKill(obs, now) {
    if (!obs || typeof obs.wantedId !== "string" || !isId(obs.version) || !isId(obs.characterId)
      || (obs.role !== "boss" && obs.role !== "escort")) {
      return { ok: false, reason: "INVALID_INPUT" };
    }
    const g = groups.get(obs.wantedId) || null;
    if (obs.role === "escort") {
      const tail = tails.get(obs.wantedId);
      if (tail && tail.version === obs.version && tail.escorts.has(obs.victimId)) {
        tail.escorts.delete(obs.victimId);
        bump("escortTailKilled");
        return { ok: true, outcome: "NOOP" };
      }
      const r = write("bounty.kill", (tx) => R.escortLostInTx(tx, obs.wantedId, obs.version, now));
      if (!r.ok) return r.reason === "CAS_LOST" ? { ok: true, outcome: "NOOP" } : { ok: false, reason: r.reason };
      if (g) g.ids = g.ids.filter((id) => id !== obs.victimId);
      bump("escortLost");
      return { ok: true, outcome: "ESCORT_LOST" };
    }
    return bossKill(obs.wantedId, { characterId: obs.characterId, version: obs.version, victimId: obs.victimId,
      at: now }, false);
  }

  function bossKill(wantedId, k, retry) {
    let journaled = null;
    let revenged = null;
    const r = write("bounty.kill", (tx) => {
      journaled = null;
      revenged = null;
      const killed = R.killInTx(tx, wantedId, k.version, k.characterId, k.at);
      if (killed.ok && deps.journal && typeof deps.journal.applyOnce === "function") {
        journaled = deps.journal.applyOnce(tx, { key: `${killed.payout.payoutKey}:claimed`,
          aggregate: { type: S.BOUNTY_AGGREGATE, id: wantedId }, eventType: S.EVENT_BOUNTY_CLAIMED,
          payload: { wantedId, level: killed.target.level, factionId: killed.target.factionId, at: k.at } },
        () => ({ ok: true }));
      }
      if (killed.ok && typeof deps.revengeInTx === "function") {
        revenged = deps.revengeInTx(tx, killed.target, k.characterId, k.at);
      }
      return killed;
    });
    if (r.ok && journaled && journaled.ok !== true) {
      bump("claimJournalFailed");
      log(`kill ${wantedId} news fact refused - ${String(journaled.reason || "no_result")}`);
    }
    if (!r.ok) {
      if (r.reason === "INVALID_INPUT") {
        pendingKills.delete(wantedId);
        return { ok: false, reason: r.reason };
      }
      if (r.reason !== "CAS_LOST") {
        bump("killRetry");
        if (!pendingKills.has(wantedId)) log(`kill ${wantedId} refused - ${r.reason}, retried every pass`);
        pendingKills.set(wantedId, k);
        return { ok: false, reason: r.reason };
      }
      pendingKills.delete(wantedId);
      bump("killLate");
      return { ok: true, outcome: "NOOP" };
    }
    pendingKills.delete(wantedId);
    const g = groups.get(wantedId) || null;
    if (g) {
      g.killedAt = k.at;
      g.ids = g.ids.filter((id) => id !== k.victimId);
    }
    retryAt.delete(wantedId);
    bump("killed");
    if (retry) log(`kill ${wantedId} settled on retry`);
    residentsChanged(r.target.systemId);
    if (typeof deps.onKilled === "function") {
      safeCall(() => deps.onKilled({ target: r.target, payout: r.payout, characterId: k.characterId, at: k.at,
        revenge: revenged }), null);
    }
    return { ok: true, outcome: "KILLED" };
  }

  return {
    step,
    onNpcKill,
    stop: () => endAll(0, false),
    status: () => Object.freeze({ groups: groups.size, retryWaiting: retryAt.size, orphans: orphans.size,
      pendingKills: pendingKills.size, tails: tails.size,
      live: [...groups.values()].map((g) => Object.freeze({ wantedId: g.wantedId, systemId: g.systemId,
        archetype: g.archetype, ships: g.ids.length, phase: g.killedAt !== null ? "killed" : g.phase })) }),
  };
}

module.exports = { createLiveStep, escortsOf, slimNameOf, formatLiveStatusLine, LIVE_COUNTER_NAMES,
  LIVE_STATUS_COUNTERS };
