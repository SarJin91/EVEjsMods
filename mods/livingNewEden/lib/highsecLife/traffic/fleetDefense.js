"use strict";

const { SHIP_STATE, MINER_LEG } = require("./plan");
const { ESCORT_COUNTER_NAMES } = require("../schema");
const { CLS, RELEASE, classifyThreats, planDefense, coverTargetOf } = require("./fleetDefensePlan");

const DEFENSE_SCENE_METHODS = Object.freeze(["readFleetThreats", "orderEscortAttack", "releaseEscort",
  "presentPatrolOrbit", "releasePatrolMotion"]);
const DEFENSE_HOOKS = Object.freeze(["call", "log", "fleeShips", "leaveShip"]);
const CONTROL = Object.freeze({ NONE: "none", NO_FLEE: "noFlee", HOLD: "hold" });
const RELEASE_COUNTERS = Object.freeze({ [RELEASE.HOLD_EXPIRED]: "holdExpired", [RELEASE.MAX_ENGAGE]: "maxEngage",
  [RELEASE.TARGET_GONE]: "targetGone", [RELEASE.ESCORT_GONE]: "escortGone", [RELEASE.RETARGET]: "retarget" });
const REFUSED_COUNTERS = Object.freeze({ FOREIGN_FLAG: "refusedBusy", FOREIGN_ORDER: "refusedBusy",
  SELF_ENGAGED: "refusedBusy", CYCLE: "refusedBusy", CONCORD: "refusedConcord", GONE: "refusedGone",
  NOT_SCANNED: "refusedGone", NOT_TARGET: "refusedGone" });
const HOSTILITY_READY = "ready";
const SCENE_NOT_LOADED = "SCENE_NOT_LOADED";
const PERMILLE = 1000;
const MAX_DETAIL = 160;

function isCoreCls(cls) {
  return cls === CLS.RAT || cls === CLS.NPC;
}

function createFleetDefense(ctx) {
  const F = ctx && ctx.F;
  const E = F && F.escort;
  const T = ctx && ctx.T;
  const scene = ctx && ctx.scene;
  const ships = ctx && ctx.ships;
  const hooks = ctx && ctx.hooks;
  if (!E || typeof E !== "object" || !Array.isArray(E.escortHulls) || !Array.isArray(E.escortRatKinds)) {
    return { ok: false, reason: "INVALID_SETTINGS", detail: "miningFleet.escort" };
  }
  if (!T || typeof T !== "object" || !(ships instanceof Map)) {
    return { ok: false, reason: "MISSING_DEPS", detail: "settings,ships" };
  }
  const absent = DEFENSE_SCENE_METHODS.filter((name) => !scene || typeof scene[name] !== "function");
  if (absent.length > 0) return { ok: false, reason: "MISSING_DEPS", detail: `scene.${absent.join(",")}` };
  const noHook = hooks && typeof hooks === "object" ? DEFENSE_HOOKS.filter((name) => typeof hooks[name] !== "function")
    : DEFENSE_HOOKS;
  if (noHook.length > 0) return { ok: false, reason: "MISSING_DEPS", detail: `hooks.${noHook.join(",")}` };
  const call = hooks.call;
  const getNpcHostility = typeof hooks.getNpcHostility === "function" ? hooks.getNpcHostility : () => null;
  const counters = Object.fromEntries(ESCORT_COUNTER_NAMES.map((name) => [name, 0]));
  const logged = new Set();

  function bump(name, n = 1) {
    if (n > 0 && Object.prototype.hasOwnProperty.call(counters, name)) counters[name] += n;
  }

  function whyOf(r) {
    return r && (r.detail ? `${r.reason} ${r.detail}` : r.reason);
  }

  function fail(kind, detail) {
    bump("failed");
    if (logged.has(kind)) return;
    logged.add(kind);
    hooks.log(`mining fleet escort ${kind} failed (${String(detail || "NO_RESULT").slice(0, MAX_DETAIL)}); further `
      + "failures only counted");
  }

  function init(fleet) {
    fleet.defense = { fleeing: false, seenAggressedAt: new Map(), engage: new Map(), cover: new Map(),
      threatSentAt: null, hostilitySynced: false };
  }

  function ownerKeyOf(fleet) {
    return `fleet:${fleet.fleetId}`;
  }

  function readyHostility() {
    try {
      const h = getNpcHostility();
      const status = h && typeof h.getStatus === "function" ? h.getStatus() : null;
      return status && status.state === HOSTILITY_READY && typeof h.scan === "function"
        && typeof h.sync === "function" && typeof h.releaseOwner === "function" ? h : null;
    } catch (err) {
      fail("npcHostility", (err && err.message) || err);
      return null;
    }
  }

  function releaseOwnerOf(fleet, core) {
    const D = fleet.defense;
    if (D.hostilitySynced !== true) return;
    D.hostilitySynced = false;
    if (!core) return;
    const r = call(() => core.releaseOwner(ownerKeyOf(fleet)));
    if (!r || r.ok !== true) fail("releaseOwner", whyOf(r));
  }

  function uncover(fleet, escortId) {
    fleet.defense.cover.delete(escortId);
    const ship = ships.get(escortId);
    if (ship) ship.orbiting = false;
  }

  function dropRat(fleet, escortId) {
    fleet.defense.engage.delete(escortId);
    uncover(fleet, escortId);
  }

  function syncHostility(fleet, systemId, core, coreOrders, memberIds, now) {
    const D = fleet.defense;
    if (!core) {
      for (const [escortId, eng] of [...D.engage]) {
        if (!isCoreCls(eng.cls)) continue;
        dropRat(fleet, escortId);
        bump("released");
        bump("targetGone");
      }
      D.hostilitySynced = false;
      return;
    }
    const roster = [];
    const seen = new Set();
    for (const id of memberIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      roster.push({ entityId: id, targetId: 0 });
    }
    const items = [];
    for (const id of [...fleet.escortIds, ...D.engage.keys()]) {
      if (seen.has(id) || !ships.has(id)) continue;
      seen.add(id);
      const eng = D.engage.get(id);
      const ordered = coreOrders.get(id);
      const held = eng && isCoreCls(eng.cls) ? eng : null;
      const targetId = ordered ? ordered.targetId : held ? held.targetId : 0;
      roster.push({ entityId: id, targetId });
      if (targetId > 0) items.push({ entityId: id, targetId, ordered: ordered || null, held });
    }
    if (items.length === 0) {
      releaseOwnerOf(fleet, core);
      return;
    }
    const ids = [...new Set(items.map((x) => x.targetId))];
    const scanned = call(() => core.scan({ systemId, probeEntityId: items[0].entityId, ids,
      excludeIds: roster.map((a) => a.entityId) }));
    if (!scanned || scanned.ok !== true) {
      if (scanned && scanned.reason === SCENE_NOT_LOADED) return;
      fail("scan", whyOf(scanned));
    }
    D.hostilitySynced = true;
    const r = call(() => core.sync({ ownerKey: ownerKeyOf(fleet), systemId, attackers: roster, replaceOrders: true,
      counterPriority: "playerFirst", attackOrbitMeters: E.escortAttackOrbitMeters }));
    if (!r || r.ok !== true) {
      if (!(r && r.reason === SCENE_NOT_LOADED)) fail("sync", whyOf(r));
      return;
    }
    const live = new Set([...(Array.isArray(r.engaged) ? r.engaged : []), ...(Array.isArray(r.kept) ? r.kept : []),
      ...(Array.isArray(r.countering) ? r.countering : [])]);
    const why = new Map((Array.isArray(r.refused) ? r.refused : []).map((x) => [x.entityId, x.reason]));
    for (const x of items) {
      if (live.has(x.entityId)) {
        if (!x.ordered) continue;
        D.engage.set(x.entityId, { targetId: x.targetId, cls: x.ordered.cls, ratKind: x.ordered.ratKind || null,
          since: now, lastThreatAt: now });
        uncover(fleet, x.entityId);
        bump("ordered");
      } else if (x.held) {
        dropRat(fleet, x.entityId);
        bump("released");
        bump("targetGone");
      } else {
        bump(REFUSED_COUNTERS[why.get(x.entityId)] || "refusedOther");
      }
    }
  }

  function grudgesFor(fleet, systemId) {
    if (typeof hooks.grudgeTargets !== "function") return [];
    try {
      const list = hooks.grudgeTargets(fleet, systemId);
      return Array.isArray(list) ? list.filter((g) => g && Number.isSafeInteger(g.aggressorId) && g.aggressorId > 0)
        : [];
    } catch (err) {
      fail("grudge", (err && err.message) || err);
      return [];
    }
  }

  function isReady(id, live) {
    const s = ships.get(id);
    const seen = live.get(id);
    return Boolean(s && s.fleetId !== undefined && s.state === SHIP_STATE.MINING && seen && seen.inWarp !== true);
  }

  function haulerIdsOf(fleet) {
    const id = fleet.hauler ? fleet.hauler.entityId : null;
    const s = id !== null && id !== undefined ? ships.get(id) : null;
    return s && s.fleetId === fleet.fleetId && s.leg !== MINER_LEG.EXIT ? [id] : [];
  }

  function releaseList(systemId, list) {
    if (list.length === 0) return;
    const r = call(() => scene.releaseEscort(systemId, list));
    if (r && r.reason === "SCENE_NOT_LOADED") return;
    if (!r || r.ok !== true) {
      bump("releaseFailed", list.length);
      fail("release", whyOf(r));
      return;
    }
    const failed = Array.isArray(r.failed) ? r.failed.length : 0;
    if (failed > 0) {
      bump("releaseFailed", failed);
      fail("release", r.detail || "ENTRY_FAILED");
    }
  }

  function flee(fleet, systemId, live, cls, grudges, now, onThreat) {
    const D = fleet.defense;
    D.fleeing = true;
    const first = cls.newHits[0] || cls.locks[0] || grudges[0] || null;
    if (D.threatSentAt === null && first && typeof onThreat === "function") {
      D.threatSentAt = now;
      try {
        onThreat({ aggressorId: first.aggressorId, cls: first.cls || CLS.PLAYER, characterId: first.characterId });
      } catch (_err) {
      }
    }
    const kept = typeof hooks.retreatFleet === "function" && hooks.retreatFleet(fleet, systemId, live, now) === true;
    if (kept) return;
    const ids = [...fleet.bargeIds, ...(fleet.boostId !== null ? [fleet.boostId] : []), ...haulerIdsOf(fleet)];
    const entries = [];
    for (const id of ids) {
      const ship = ships.get(id);
      const seen = live.get(id);
      if (!ship || !seen) continue;
      entries.push({ ship, seen: { live: true, inWarp: seen.inWarp === true, position: seen.position || null } });
    }
    if (entries.length === 0) return;
    const n = hooks.fleeShips(systemId, entries, now);
    bump("fleeOrders", Number.isSafeInteger(n) ? n : 0);
  }

  function release(fleet, systemId, releases) {
    const D = fleet.defense;
    const list = [];
    for (const rel of releases) {
      const eng = D.engage.get(rel.escortId);
      if (!eng) continue;
      if (eng.cls === CLS.PLAYER) list.push({ escortId: rel.escortId, targetId: eng.targetId });
      D.engage.delete(rel.escortId);
      D.cover.delete(rel.escortId);
      bump("released");
      bump(RELEASE_COUNTERS[rel.reason]);
    }
    releaseList(systemId, list);
  }

  function order(fleet, systemId, orders, now) {
    if (orders.length === 0) return;
    const D = fleet.defense;
    const r = call(() => scene.orderEscortAttack(systemId,
      orders.map((o) => ({ escortId: o.escortId, targetId: o.targetId })),
      { orbitMeters: E.escortAttackOrbitMeters }));
    if (!r || r.ok !== true) {
      if (!(r && r.reason === SCENE_NOT_LOADED)) fail("order", whyOf(r));
      return;
    }
    const wanted = new Map(orders.map((o) => [o.escortId, o]));
    for (const done of Array.isArray(r.issued) ? r.issued : []) {
      const o = wanted.get(done.escortId);
      if (!o) continue;
      D.engage.set(done.escortId, { targetId: o.targetId, cls: done.cls || o.cls, ratKind: o.ratKind || null,
        since: now, lastThreatAt: now });
      uncover(fleet, done.escortId);
      bump("ordered");
    }
    for (const no of Array.isArray(r.refused) ? r.refused : []) bump(REFUSED_COUNTERS[no.reason] || "refusedOther");
  }

  function cover(fleet, systemId, live, now) {
    if (fleet.retreat) return;
    const D = fleet.defense;
    const liveBargeIds = new Set(fleet.bargeIds.filter((id) => isReady(id, live)));
    for (const id of fleet.escortIds) {
      if (D.engage.has(id) || !isReady(id, live)) continue;
      const ship = ships.get(id);
      if (fleet.bargeIds.length === 0) {
        D.cover.delete(id);
        hooks.leaveShip(ship, now);
        bump("escortsLeft");
        continue;
      }
      const c = D.cover.get(id) || { bargeId: null, nextAt: 0 };
      if (now < c.nextAt) continue;
      const t = coverTargetOf({ escortIds: fleet.escortIds, escortId: id, bargeIds: fleet.bargeIds, liveBargeIds });
      if (t === null) {
        D.cover.set(id, { bargeId: c.bargeId, nextAt: now + T.miningBeamRetryMs });
        continue;
      }
      if (t === c.bargeId && ship.orbiting === true) continue;
      const r = call(() => scene.presentPatrolOrbit(systemId, id, t, { meters: E.escortOrbitMeters,
        speedFraction: E.escortOrbitSpeedPermille / PERMILLE, allowAggressed: true }));
      if (r && r.ok === true && r.orbiting === true) {
        ship.orbiting = true;
        D.cover.set(id, { bargeId: t, nextAt: now + F.boostRepositionMs });
        bump("covers");
      } else {
        D.cover.set(id, { bargeId: c.bargeId, nextAt: now + T.miningBeamRetryMs });
        bump("coverRefused");
      }
    }
  }

  function step(fleet, systemId, live, now, onThreat) {
    const D = fleet && fleet.defense;
    if (!D) return;
    const dropped = [...D.engage.keys()].filter((id) => !ships.has(id));
    if (dropped.length > 0) {
      release(fleet, systemId, dropped.map((escortId) => ({ escortId, reason: RELEASE.ESCORT_GONE })));
    }
    const memberIds = [...fleet.bargeIds, ...(fleet.boostId !== null ? [fleet.boostId] : []), ...haulerIdsOf(fleet)];
    const escortIds = [...new Set([...fleet.escortIds, ...D.engage.keys()])];
    if (memberIds.length === 0 && escortIds.length === 0) return;
    bump("reads");
    const read = call(() => scene.readFleetThreats(systemId, { memberIds, escortIds, lockCounts: E.escortLockCounts,
      ratKinds: E.escortRatKinds, ratMeters: E.escortRatMeters, maxThreats: E.escortMaxThreatsRead }));
    if (!read || read.ok !== true) {
      if (!(read && read.reason === "SCENE_NOT_LOADED")) fail("read", whyOf(read));
      return;
    }
    const cls = classifyThreats({ read, seenAggressedAt: D.seenAggressedAt, memberIds: new Set(memberIds),
      escortIds: new Set(escortIds) });
    D.seenAggressedAt = cls.nextSeen;
    bump("hits", cls.newHits.length);
    bump("locks", cls.locks.length);
    bump("ratsSeen", Array.isArray(read.rats) ? read.rats.length : 0);
    bump("concordSkipped", read.skipped && Number.isSafeInteger(read.skipped.concord) ? read.skipped.concord : 0);
    const core = readyHostility();
    const rats = Array.isArray(read.rats) ? read.rats : [];
    const grudges = grudgesFor(fleet, systemId);
    bump("grudgeSeen", grudges.length);
    const plan = planDefense({ now, E, fleeing: D.fleeing, hits: read.hits, newHits: cls.newHits, locks: cls.locks,
      rats: core ? rats : [], escorts: read.escorts, escortHits: cls.escortHits, engage: D.engage,
      readyIds: fleet.escortIds.filter((id) => isReady(id, live)),
      npcDefense: core !== null && E.escortNpcDefense === true, ...(grudges.length > 0 ? { grudges } : {}) });
    if (plan.flee) flee(fleet, systemId, live, cls, grudges, now, onThreat);
    for (const id of plan.refresh) {
      const eng = D.engage.get(id);
      if (eng) eng.lastThreatAt = now;
    }
    release(fleet, systemId, plan.releases);
    const busyRats = new Set(rats.filter((r) => r && r.busy === true).map((r) => r.entityId));
    const playerOrders = [];
    const coreOrders = new Map();
    for (const o of plan.orders) {
      if (o.cls === CLS.PLAYER) playerOrders.push(o);
      else if (!core) bump("refusedOther");
      else if (o.cls === CLS.RAT && busyRats.has(o.targetId)) bump("refusedBusy");
      else coreOrders.set(o.escortId, o);
    }
    syncHostility(fleet, systemId, core, coreOrders, memberIds, now);
    order(fleet, systemId, playerOrders, now);
    cover(fleet, systemId, live, now);
  }

  function controlOf(fleet, ship) {
    if (!fleet || !fleet.defense || !ship) return CONTROL.NONE;
    return fleet.defense.engage.has(ship.entityId) ? CONTROL.HOLD : CONTROL.NO_FLEE;
  }

  function releaseAll(fleet) {
    try {
      const D = fleet && fleet.defense;
      if (!D) return;
      const entries = [...D.engage];
      const list = entries.filter(([, eng]) => eng.cls === CLS.PLAYER)
        .map(([escortId, eng]) => ({ escortId, targetId: eng.targetId }));
      D.engage.clear();
      bump("released", entries.length);
      releaseList(fleet.systemId, list);
      if (D.hostilitySynced === true) releaseOwnerOf(fleet, readyHostility());
    } catch (err) {
      fail("release", (err && err.message) || err);
    }
  }

  function noteSpawned(n) {
    bump("spawned", n);
  }

  function status(fleets) {
    let escorts = 0;
    let engaged = 0;
    for (const f of fleets || []) {
      escorts += Array.isArray(f.escortIds) ? f.escortIds.length : 0;
      engaged += f.defense ? f.defense.engage.size : 0;
    }
    return Object.freeze({ escorts, engaged, counters: Object.freeze({ ...counters }) });
  }

  return { ok: true, defense: Object.freeze({ init, step, controlOf, releaseAll, noteSpawned, status }) };
}

module.exports = { createFleetDefense, CONTROL, DEFENSE_SCENE_METHODS };
