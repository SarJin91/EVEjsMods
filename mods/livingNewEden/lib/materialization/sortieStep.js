"use strict";

const { planSortie, retargetOnArrival, parseSortieKinds } = require("../playerHunt/sortie");
const { approachSystems } = require("../playerHunt/approach");
const { locateCharacter } = require("../playerHunt/pursuit");
const PH = require("../playerHunt/schema");
const { isPosted } = require("../guardPosts/posted");

const SPACE = "space";

function noop() {}

function createSortieStep(deps) {
  const S = deps.settings || {};
  const C = S.sortie && typeof S.sortie === "object" ? S.sortie : {};
  const kinds = parseSortieKinds(C.factionKinds) || [];
  const secClasses = PH.parseSecClassList(C.secClasses) || [];
  const roles = PH.parseRoleList(C.roles) || [];
  const excluded = Array.isArray(deps.excluded) ? deps.excluded : [];
  const bump = typeof deps.bump === "function" ? deps.bump : noop;
  const log = typeof deps.log === "function" ? deps.log : noop;
  const call = (fn) => {
    try {
      return typeof fn === "function" ? fn() : null;
    } catch (_err) {
      return null;
    }
  };

  const pending = new Map();
  const open = new Map();
  const cooledUntil = new Map();
  const retryAt = new Map();
  let pass = { at: null, planned: 0, controller: new Map() };

  const enabled = () => C.enabled === true;

  function beginPass(now) {
    if (pass.at !== now) pass = { at: now, planned: 0, controller: new Map() };
  }

  function active() {
    return pending.size + open.size;
  }

  function cool(characterId, now) {
    if (C.cooldownMs > 0) cooledUntil.set(characterId, now + C.cooldownMs);
  }

  function prune(now) {
    for (const [huntId, characterId] of [...open]) {
      if (deps.hasHunt(huntId)) continue;
      open.delete(huntId);
      cool(characterId, now);
    }
    for (const [characterId, until] of [...cooledUntil]) if (until <= now) cooledUntil.delete(characterId);
    for (const [systemId, at] of [...retryAt]) if (at <= now) retryAt.delete(systemId);
  }

  function controllerOf(systemId) {
    if (pass.controller.has(systemId)) return pass.controller.get(systemId);
    const world = call(deps.getWorld);
    const r = world && typeof world.getControllerMemo === "function"
      ? call(() => world.getControllerMemo(systemId)) : null;
    const id = r && r.ok === true && Number.isSafeInteger(r.controllerFactionId) && r.controllerFactionId > 0
      ? r.controllerFactionId : null;
    if (!r || r.ok !== true) bump("readFailed");
    pass.controller.set(systemId, id);
    return id;
  }

  function routeOf(from, to) {
    const graph = deps.graphOf();
    const r = graph ? call(() => graph.findRoute(from, to, { maxJumps: C.maxJumps + C.retargetMaxJumps })) : null;
    return r && r.ok === true && Array.isArray(r.route) && Number.isSafeInteger(r.jumps) ? r : null;
  }

  function without(characters) {
    if (!enabled() || pending.size === 0) return characters;
    return characters.filter((c) => !pending.has(c));
  }

  function eligible(f, factionId) {
    return f && f.state === "IDLE" && (f.operationId === null || f.operationId === undefined)
      && f.refitPending !== true && f.factionId === factionId && roles.includes(f.fleetRole)
      && !excluded.includes(f.factionId) && !isPosted(f.fleetId)
      && ![...pending.values()].some((p) => p.fleetId === f.fleetId);
  }

  function readSources(ph, jumpsOf, controller, hostiles) {
    const fleets = call(deps.getFleets);
    const repo = fleets && fleets.repository;
    if (!repo || typeof repo.listFleetsInSystems !== "function") return { ok: false, reason: "FLEETS_UNAVAILABLE" };
    return deps.tx("huntSortieRead", (db) => {
      const listed = repo.listFleetsInSystems(db, [...jumpsOf.keys()], { states: ["IDLE"],
        limitPerSystem: S.fleetScanMax });
      if (!listed || listed.ok !== true) return listed;
      const candidates = [];
      for (const [systemId, list] of listed.bySystem) {
        for (const fleet of list) {
          if (eligible(fleet, controller)) candidates.push({ fleet, jumps: jumpsOf.get(systemId) });
        }
      }
      const lastEnded = new Map(hostiles.map((h) => [h.characterId,
        deps.lastEndedOf(ph, db, h.characterId, controller)]));
      return { ok: true, candidates, lastEnded };
    });
  }

  function considerSystem(ph, s, characters, now) {
    if (!enabled()) return false;
    beginPass(now);
    prune(now);
    const sys = s.systemId;
    if (pass.planned >= C.maxPerPass || active() >= C.maxActive) return false;
    if (retryAt.has(sys) || !secClasses.includes(deps.secClassOf(sys))) return false;
    const controller = controllerOf(sys);
    if (controller === null || excluded.includes(controller) || !kinds.includes(deps.kindOf(controller))) return false;
    const hostiles = [];
    for (const characterId of characters) {
      if (pending.has(characterId) || cooledUntil.has(characterId) || deps.isHunted(characterId)) continue;
      const t = deps.targetByStanding(characterId, controller, null);
      if (t.target) hostiles.push({ characterId, standing: t.standing });
    }
    if (hostiles.length === 0) return false;
    const found = approachSystems(deps.graphOf(), sys, { maxJumps: C.maxJumps, maxSystems: C.maxSystems,
      avoidSecClasses: [] });
    if (!found.ok || found.systems.length === 0) {
      retryAt.set(sys, now + S.approachRetryMs);
      bump("sortieNoSource");
      return false;
    }
    const jumpsOf = new Map(found.systems.map((x) => [x.systemId, x.jumps]));
    const read = readSources(ph, jumpsOf, controller, hostiles);
    if (!read || read.ok !== true) {
      retryAt.set(sys, now + S.approachRetryMs);
      bump("readFailed");
      return false;
    }
    const pick = hostiles.find((h) => !deps.inCooldown(read.lastEnded.get(h.characterId), now)) || null;
    if (pick === null) {
      retryAt.set(sys, now + S.approachRetryMs);
      bump("sortieCooldown");
      return false;
    }
    const scaleCap = S.scaleEnabled === true ? deps.huntCapOf(sys, pick.characterId) : null;
    const plan = planSortie({ characterId: pick.characterId, systemId: sys, controllerFactionId: controller,
      candidates: read.candidates, keepShipsMin: C.keepShipsMin, maxShips: C.maxShips, scaleCap, now,
      musterMs: C.musterMs, jumpMs: C.jumpMs });
    if (!plan.ok) {
      retryAt.set(sys, now + S.approachRetryMs);
      bump(plan.reason === "TOO_SMALL" ? "sortieTooSmall" : "sortieNoSource");
      return false;
    }
    const who = (Array.isArray(s.presence.characters) ? s.presence.characters : [])
      .find((c) => c && c.characterId === pick.characterId);
    pending.set(pick.characterId, { characterId: pick.characterId, systemId: sys, factionId: controller,
      standing: pick.standing, fleetId: plan.fleetId, maxMembers: plan.maxMembers, originSystemId: plan.originSystemId,
      jumps: plan.jumps, arriveAt: plan.arriveAt, plannedAt: now, quarryName: who && who.name ? who.name : null });
    pass.planned += 1;
    bump("sortiePlanned");
    if (S.warningEnabled === true) deps.sendWarning(sys, pick.characterId, controller, now);
    log(now, `playerHunt: sortie planned ${plan.fleetId} ${plan.originSystemId} -> ${sys} quarry=${pick.characterId}`
      + ` jumps=${plan.jumps} ships=${plan.maxMembers} arriveAt=${plan.arriveAt}`);
    return true;
  }

  function expire(p, now, reason, counter) {
    pending.delete(p.characterId);
    cool(p.characterId, now);
    if (counter) bump(counter);
    bump("sortieExpired");
    log(now, `playerHunt: sortie ${p.fleetId} -> ${p.systemId} quarry=${p.characterId} lapsed - ${reason}`);
  }

  function jumpsBetween(from, to) {
    if (from === to) return 0;
    const r = routeOf(from, to);
    return r ? r.jumps : null;
  }

  function placeOf(presence, characterId) {
    const located = locateCharacter(presence, characterId);
    return located && located.state === SPACE ? located.systemId : null;
  }

  function readFleet(fleetId) {
    const fleets = call(deps.getFleets);
    const repo = fleets && fleets.repository;
    if (!repo || typeof repo.getFleet !== "function") return null;
    const got = deps.tx("huntSortieFleet", (db) => repo.getFleet(db, fleetId));
    return got && got.ok === true ? got.fleet : null;
  }

  function stepArrivals(ph, seam, presence, now, out) {
    if (pending.size === 0) return false;
    if (!enabled()) {
      for (const p of [...pending.values()]) expire(p, now, "DISABLED", null);
      return false;
    }
    prune(now);
    const due = [...pending.values()].filter((p) => now >= p.arriveAt).sort((a, b) => a.characterId - b.characterId);
    let starts = 0;
    for (const p of due) {
      if (starts >= S.maxNewHuntsPerPass) break;
      if (deps.isHunted(p.characterId)) {
        expire(p, now, "ALREADY_HUNTED", null);
        continue;
      }
      const playerSystemId = placeOf(presence, p.characterId);
      const d = retargetOnArrival({ plan: p, playerSystemId,
        playerSecClass: playerSystemId === null ? null : deps.secClassOf(playerSystemId),
        jumpsFromOrigin: playerSystemId === null ? null : jumpsBetween(p.originSystemId, playerSystemId),
        jumpsFromTarget: playerSystemId === null ? null : jumpsBetween(p.systemId, playerSystemId),
        maxJumps: C.maxJumps, retargetMaxJumps: C.retargetMaxJumps, secClasses, now, graceMs: C.graceMs });
      if (d.action === "wait") continue;
      if (d.action === "expire") {
        expire(p, now, d.reason, null);
        continue;
      }
      if (!deps.canStart(d.systemId)) {
        if (now >= p.arriveAt + C.graceMs) expire(p, now, "START_REFUSED", "sortieRefused");
        continue;
      }
      const fleet = readFleet(p.fleetId);
      if (!fleet || fleet.state !== "IDLE" || fleet.currentSystemId !== p.originSystemId) {
        expire(p, now, `SOURCE_BUSY ${fleet ? `${fleet.state} in ${fleet.currentSystemId}` : "gone"}`,
          "sortieRefused");
        continue;
      }
      const maxMembers = Math.min(p.maxMembers, (Number.isSafeInteger(fleet.shipCount) ? fleet.shipCount : 0)
        - C.keepShipsMin);
      if (maxMembers < 1) {
        expire(p, now, "TOO_SMALL", "sortieTooSmall");
        continue;
      }
      const route = routeOf(p.originSystemId, d.systemId);
      const entry = route && route.route.length >= 2 ? route.route[route.route.length - 2] : null;
      starts += 1;
      const huntId = PH.huntIdOf(fleet.fleetId, fleet.version);
      const r = deps.startHunt(ph, seam, fleet, p.characterId, p.standing, d.systemId, now, out, p.quarryName,
        { originSystemId: p.originSystemId, maxMembers, entryFromSystemId: entry });
      if (r.started) {
        pending.delete(p.characterId);
        open.set(huntId, p.characterId);
        bump("sortieSpawned");
        if (d.systemId !== p.systemId) bump("sortieRetargeted");
        log(now, `playerHunt: sortie ${huntId} entered ${d.systemId} from ${entry === null ? "?" : entry}`
          + `${d.systemId !== p.systemId ? ` (planned ${p.systemId})` : ""}`);
      } else if (!r.aborted) {
        expire(p, now, "START_REFUSED", "sortieRefused");
      }
      if (r.aborted) return true;
    }
    return false;
  }

  function status() {
    return { pending: [...pending.values()].map((p) => ({ ...p })), open: open.size };
  }

  return Object.freeze({ considerSystem, stepArrivals, without, status, pendingCount: () => pending.size,
    enabled });
}

module.exports = { createSortieStep };
