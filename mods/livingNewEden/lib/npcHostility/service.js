"use strict";

const { performance } = require("node:perf_hooks");
const { buildStandingHostility, factionOfCandidate, factionOfRegistryCandidate, rankHostiles, engagementKindOf,
  HOSTILITY_KIND } = require("./rules");
const { createLedger } = require("./ledger");
const { METRICS, COUNTER_KEYS, MAX_DETAIL_LENGTH, RESPONDER_PRIORITIES } = require("./schema");

const STOPPED = Object.freeze({ ok: false, reason: "STOPPED" });
const INVALID_INPUT = Object.freeze({ ok: false, reason: "INVALID_INPUT" });
const QUIET_RESPOND = Object.freeze(["BUSY_PLAYER", "OWNED", "NO_ATTACKER", "GONE"]);

function isId(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function messageOf(err) {
  return String((err && err.message) || err).slice(0, MAX_DETAIL_LENGTH);
}

function orbitOf(ctx) {
  return ctx.attackOrbitMeters > 0 ? { orbitMeters: ctx.attackOrbitMeters } : {};
}

function strictOf(ctx) {
  return ctx.strictOrders ? { strictOrder: true } : {};
}

function validAttackers(list) {
  return Array.isArray(list) && list.every((a) => a && isId(a.entityId) && (a.targetId === 0 || isId(a.targetId))
    && a.entityId !== a.targetId);
}

function validSyncExtras(input) {
  const { factionId, profileFlag, replaceOrders, strictOrders, counterPriority, attackOrbitMeters } = input;
  return (factionId === undefined || factionId === 0 || isId(factionId))
    && (attackOrbitMeters === undefined || isId(attackOrbitMeters))
    && (profileFlag === undefined || typeof profileFlag === "boolean")
    && (replaceOrders === undefined || typeof replaceOrders === "boolean")
    && (strictOrders === undefined || typeof strictOrders === "boolean")
    && (counterPriority === undefined || RESPONDER_PRIORITIES.includes(counterPriority));
}

function createNpcHostility(deps) {
  const { scene, standingRows, friendly, settings, clock } = deps;
  const getAffiliation = typeof deps.getAffiliation === "function" ? deps.getAffiliation : () => null;
  const getTrafficPresented = typeof deps.getTrafficPresented === "function" ? deps.getTrafficPresented : () => null;
  const registryKinds = Array.isArray(settings.registryKinds) ? settings.registryKinds : [];
  const trafficEnabled = settings.trafficEnabled === true;
  const sceneExcludeKinds = trafficEnabled ? settings.excludeKinds
    : Object.freeze([...new Set([...settings.excludeKinds, ...registryKinds])]);
  const telemetry = deps.telemetry || null;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => performance.now();
  const isHostile = buildStandingHostility(standingRows, friendly, settings);
  const ledger = createLedger();
  const counters = Object.fromEntries(COUNTER_KEYS.map((key) => [key, 0]));
  const refusedBy = {};
  const strayFlags = new Set();
  const quarantine = new Map();
  const pendingKind = new Map();
  const counterBlock = new Map();
  let hints = new Map();
  let stopped = false;
  let syncCtx = null;
  const logged = new Set();

  function metric(kind, name, value) {
    if (!telemetry || typeof telemetry[kind] !== "function") return;
    try {
      telemetry[kind](name, value);
    } catch (_err) {
    }
  }

  function bump(key, n = 1) {
    counters[key] += n;
    metric("count", METRICS[key], n);
  }

  function logOnce(where, detail) {
    if (logged.has(where)) return;
    logged.add(where);
    try {
      logger.log(`npcHostility: ${where} failed (${detail}); further failures only counted`);
    } catch (_err) {
    }
  }

  function responderCount() {
    let n = 0;
    for (const target of ledger.targets.values()) if (target.responder.attackerId > 0) n += 1;
    return n;
  }

  function gauges() {
    metric("gauge", METRICS.attackers, ledger.attackers.size);
    metric("gauge", METRICS.targets, ledger.targets.size);
    metric("gauge", METRICS.responders, responderCount());
    metric("gauge", METRICS.counters, ledger.counterCount());
  }

  function refuse(out, entityId, targetId, reason) {
    bump("refused");
    refusedBy[reason] = (refusedBy[reason] || 0) + 1;
    out.refused.push({ entityId, targetId, reason });
  }

  function safeCall(fn) {
    try {
      return fn();
    } catch (err) {
      return { ok: false, reason: "THREW", detail: messageOf(err) };
    }
  }

  function markStray(entityId) {
    strayFlags.delete(entityId);
    strayFlags.add(entityId);
    while (strayFlags.size > settings.maxEngaged) strayFlags.delete(strayFlags.values().next().value);
  }

  function quarantined(targetId, at) {
    const until = quarantine.get(targetId);
    if (until === undefined) return false;
    if (until > at) return true;
    quarantine.delete(targetId);
    return false;
  }

  function putInQuarantine(targetId, at) {
    if (settings.repairQuarantineMs <= 0) return;
    quarantine.delete(targetId);
    quarantine.set(targetId, at + settings.repairQuarantineMs);
    while (quarantine.size > settings.maxEngaged) quarantine.delete(quarantine.keys().next().value);
    bump("quarantined");
  }

  function counterBlocked(entityId, key, at) {
    const block = counterBlock.get(entityId);
    if (block === undefined) return false;
    if (block.until > at) return block.key === key;
    counterBlock.delete(entityId);
    return false;
  }

  function blockCounter(entityId, key, at) {
    counterBlock.delete(entityId);
    counterBlock.set(entityId, { key, until: at + settings.repairQuarantineMs });
    while (counterBlock.size > settings.maxEngaged) counterBlock.delete(counterBlock.keys().next().value);
  }

  function attemptPending(entityId, pending) {
    const r = safeCall(() => scene.releaseTarget(pending.systemId, { targetId: entityId, borrow: pending.borrow }));
    return Boolean(r && (r.ok === true || r.kindRestored === true));
  }

  function keepPendingKind(entityId, systemId, borrow) {
    pendingKind.delete(entityId);
    pendingKind.set(entityId, { systemId, borrow: { ...borrow, hadFlag: true, responded: false, clearIds: [] } });
    while (pendingKind.size > settings.maxEngaged) {
      const [oldId, oldest] = pendingKind.entries().next().value;
      pendingKind.delete(oldId);
      if (!attemptPending(oldId, oldest)) {
        bump("pendingKindDropped");
        logOnce("pendingKind", `entity ${oldId} dropped from the retry queue, its guard stays`);
      }
    }
  }

  function releaseTargetEntry(target, clearIds = []) {
    ledger.removeTarget(target.entityId);
    if (target.piggyback === true) return;
    pendingKind.delete(target.entityId);
    const counter = target.counter;
    target.counter = null;
    const ids = counter && counter.attackerId > 0 && !clearIds.includes(counter.attackerId)
      ? [...clearIds, counter.attackerId] : clearIds;
    if (counter) bump("counterReleased");
    if (target.responder.attackerId > 0) bump("responseReleased");
    const responded = target.responder.eligible === true || target.responder.attackerId > 0 || counter !== null;
    const borrow = { kindBefore: target.kindBefore, hadFlag: target.hadFlag, retagged: target.retagged,
      guarded: target.guarded, responded, clearIds: ids };
    const r = safeCall(() => scene.releaseTarget(target.systemId, { targetId: target.entityId, borrow }));
    if (!r || r.ok !== true) {
      if (!target.hadFlag) markStray(target.entityId);
      if (target.retagged && !(r && r.kindRestored === true)) keepPendingKind(target.entityId, target.systemId, borrow);
      bump("releaseFailed");
      logOnce("releaseTarget", (r && (r.detail || r.reason)) || "NO_RESULT");
    }
  }

  function retryPendingKind(entityId) {
    const pending = pendingKind.get(entityId);
    if (!pending || ledger.attackers.has(entityId) || ledger.targets.has(entityId)) return false;
    if (!attemptPending(entityId, pending)) return false;
    pendingKind.delete(entityId);
    return true;
  }

  function releaseResponderOf(target, clearIds) {
    const r = safeCall(() => scene.releaseResponder(target.systemId, { responderId: target.entityId, clearIds }));
    if (!r || r.ok !== true) {
      bump("releaseFailed");
      logOnce("releaseResponder", (r && (r.detail || r.reason)) || "NO_RESULT");
    }
    if (target.responder.attackerId > 0) bump("responseReleased");
    target.responder.attackerId = 0;
  }

  function uncounter(target, out) {
    const counter = target.counter;
    if (!counter) return;
    ledger.setCounter(target, null);
    const r = safeCall(() => scene.releaseResponder(target.systemId, { responderId: target.entityId,
      clearIds: counter.attackerId > 0 ? [counter.attackerId] : [] }));
    if (!r || r.ok !== true) {
      bump("releaseFailed");
      logOnce("releaseResponder", (r && (r.detail || r.reason)) || "NO_RESULT");
    }
    bump("counterReleased");
    if (out) out.uncountered.push(target.entityId);
  }

  function respondTo(target) {
    return safeCall(() => scene.respond(target.systemId, { responderId: target.entityId,
      attackerIds: [...target.attackers].sort((a, b) => a - b), priority: settings.responderPriority }));
  }

  function moveResponder(target, releasedId, retarget, budget) {
    if (retarget && settings.returnFireEnabled === true && (!budget || budget.left > 0)) {
      const r = respondTo(target);
      if (r && r.ok === true) {
        target.responder.attackerId = r.attackerId;
        if (!r.unchanged) {
          bump("retargeted");
          if (budget) budget.left -= 1;
        }
        return;
      }
      if (r && r.reason === "OWNED") target.responder.eligible = false;
    }
    releaseResponderOf(target, [releasedId]);
  }

  function flushDeferred(ctx) {
    for (const { target, releasedId } of ctx.deferred.splice(0)) {
      if (ledger.targets.get(target.entityId) !== target || target.responder.attackerId !== releasedId) continue;
      moveResponder(target, releasedId, true, ctx.budget);
    }
  }

  function releaseAttackerEntry(entityId, opts = {}) {
    if (!releaseAttackerOnly(entityId, opts)) return false;
    cascadeFrom(entityId, opts);
    return true;
  }

  function cascadeFrom(entityId, opts) {
    const queue = [entityId];
    const visited = new Set(queue);
    while (queue.length > 0) {
      const target = ledger.targets.get(queue.shift());
      if (!target || target.piggyback !== true) continue;
      for (const attackerId of [...target.attackers].sort((a, b) => a - b)) {
        if (visited.has(attackerId)) continue;
        visited.add(attackerId);
        if (!releaseAttackerOnly(attackerId, opts)) continue;
        bump("cascadeReleased");
        if (syncCtx && syncCtx.out.cascaded) syncCtx.out.cascaded.push(attackerId);
        queue.push(attackerId);
      }
    }
  }

  function releaseAttackerOnly(entityId, { retarget = true } = {}) {
    const { entry, orphan } = ledger.removeAttacker(entityId);
    if (!entry) return false;
    const r = safeCall(() => scene.releaseAttacker(entry.systemId, { attackerId: entry.entityId,
      targetId: entry.targetId, borrow: { attackerKindBefore: entry.kindBefore, attackerHadFlag: entry.hadFlag,
        attackerGuarded: entry.guarded } }));
    if (!r || r.ok !== true) {
      if (!entry.hadFlag) markStray(entry.entityId);
      hints.delete(entry.entityId);
      bump("releaseFailed");
      logOnce("releaseAttacker", (r && (r.detail || r.reason)) || "NO_RESULT");
    } else {
      const hint = hints.get(entry.entityId);
      hints.set(entry.entityId, { liveKind: entry.kindBefore,
        responderEligible: Boolean(hint && hint.responderEligible === true) });
      while (hints.size > settings.maxScanEntities) hints.delete(hints.keys().next().value);
      bump("released");
    }
    if (orphan) {
      releaseTargetEntry(orphan, [entityId]);
      return true;
    }
    const target = ledger.targets.get(entry.targetId);
    if (!target) return true;
    if (target.counter && target.counter.attackerId === entityId) {
      uncounter(target, syncCtx ? syncCtx.out : null);
    } else if (target.responder.attackerId === entityId) {
      if (syncCtx && retarget) syncCtx.deferred.push({ target, releasedId: entityId });
      else moveResponder(target, entityId, retarget, null);
    }
    return true;
  }

  function currentKindOf(targetId) {
    const attacker = ledger.attackers.get(targetId);
    if (attacker) return { known: true, kind: attacker.engagementKind };
    const target = ledger.targets.get(targetId);
    if (target) return { known: true, kind: target.retagged ? HOSTILITY_KIND : target.kindBefore };
    const hint = hints.get(targetId);
    return hint ? { known: true, kind: hint.liveKind } : { known: false, kind: null };
  }

  function profileFlagOf(entityId) {
    const info = ledger.memberInfo(entityId);
    return Boolean(info && info.profileFlag === true);
  }

  function reaches(fromId, needleId) {
    let id = fromId;
    for (let step = 0; step <= settings.maxEngaged; step += 1) {
      if (id === needleId) return true;
      const entry = ledger.attackers.get(id);
      if (!entry) return false;
      id = entry.targetId;
    }
    return false;
  }

  function engageOne(ownerKey, systemId, attackerId, targetId, out, at, ctx) {
    const targetAttacker = ledger.attackers.get(targetId) || null;
    if ((ledger.targets.has(attackerId) && !ledger.attackers.has(attackerId))
      || (targetAttacker !== null && settings.attackerTargetsEnabled !== true)) {
      refuse(out, attackerId, targetId, "SELF_ENGAGED");
      return;
    }
    if (targetAttacker !== null && reaches(targetId, attackerId)) {
      refuse(out, attackerId, targetId, "CYCLE");
      return;
    }
    if (ledger.attackers.size >= settings.maxEngaged) {
      refuse(out, attackerId, targetId, "LEDGER_FULL");
      return;
    }
    if (quarantined(targetId, at)) {
      refuse(out, attackerId, targetId, "QUARANTINED");
      return;
    }
    const current = currentKindOf(targetId);
    if (!current.known) {
      refuse(out, attackerId, targetId, "NOT_SCANNED");
      return;
    }
    const target = ledger.targets.get(targetId) || null;
    const engagementKind = engagementKindOf(current.kind);
    const r = safeCall(() => scene.engage(systemId, { attackerId, targetId, engagementKind,
      targetEngaged: target !== null || targetAttacker !== null, targetStrayFlag: strayFlags.has(targetId),
      attackerStrayFlag: strayFlags.has(attackerId), targetProfileFlag: profileFlagOf(targetId),
      replaceOrder: ctx.replaceOrders, ...strictOf(ctx), ...orbitOf(ctx) }));
    if (!r || r.ok !== true || !r.borrow) {
      refuse(out, attackerId, targetId, (r && r.reason) || "NO_RESULT");
      return;
    }
    strayFlags.delete(attackerId);
    strayFlags.delete(targetId);
    if (target === null && targetAttacker !== null) {
      ledger.addTarget({ entityId: targetId, systemId, kindBefore: targetAttacker.kindBefore, hadFlag: true,
        retagged: false, guarded: false, responderEligible: false, piggyback: true });
    } else if (target === null) {
      const pending = pendingKind.get(targetId);
      pendingKind.delete(targetId);
      const t = pending ? { ...r.borrow.target, kindBefore: pending.borrow.kindBefore, retagged: true,
        guarded: pending.borrow.guarded || r.borrow.target.guarded } : r.borrow.target;
      const hint = hints.get(targetId);
      const responderEligible = settings.returnFireEnabled === true && Boolean(hint) && hint.responderEligible === true
        && !t.hadFlag && !ledger.memberOf(targetId);
      ledger.addTarget({ entityId: targetId, systemId, kindBefore: t.kindBefore, hadFlag: t.hadFlag,
        retagged: t.retagged, guarded: t.guarded, responderEligible });
    }
    ledger.addAttacker({ entityId: attackerId, systemId, ownerKey, targetId, kindBefore: r.borrow.attackerKindBefore,
      hadFlag: r.borrow.attackerHadFlag, guarded: r.borrow.attackerGuarded, engagementKind, syncedAt: at,
      repairs: 0 });
    bump("engaged");
    out.engaged.push(attackerId);
  }

  function keepOne(entry, out, at, ctx) {
    const seen = safeCall(() => scene.inspect(entry.systemId,
      { attackerId: entry.entityId, targetId: entry.targetId }));
    if (!seen || seen.ok !== true) {
      if (seen && seen.reason === "SCENE_NOT_LOADED") {
        releaseAttackerEntry(entry.entityId);
        out.released.push(entry.entityId);
        return;
      }
      logOnce("inspect", (seen && (seen.detail || seen.reason)) || "NO_RESULT");
      entry.syncedAt = at;
      out.kept.push(entry.entityId);
      return;
    }
    if (seen.attacker === "gone" || seen.target === "gone") {
      releaseAttackerEntry(entry.entityId);
      out.released.push(entry.entityId);
      return;
    }
    if (seen.attacker === "ok" && seen.target === "ok") {
      entry.syncedAt = at;
      out.kept.push(entry.entityId);
      return;
    }
    entry.repairs += 1;
    if (entry.repairs > settings.maxRepairs) {
      releaseAttackerEntry(entry.entityId);
      putInQuarantine(entry.targetId, at);
      refuse(out, entry.entityId, entry.targetId, "REPAIR_LIMIT");
      return;
    }
    const r = safeCall(() => scene.engage(entry.systemId, { attackerId: entry.entityId, targetId: entry.targetId,
      engagementKind: entry.engagementKind, targetEngaged: true, refreshTarget: seen.target !== "ok",
      replaceOrder: ctx.replaceOrders, ...strictOf(ctx), ...orbitOf(ctx) }));
    if (!r || r.ok !== true) {
      releaseAttackerEntry(entry.entityId);
      refuse(out, entry.entityId, entry.targetId, (r && r.reason) || "NO_RESULT");
      return;
    }
    entry.syncedAt = at;
    bump("repaired");
    out.kept.push(entry.entityId);
  }

  function takeOver(target, ownerKey, attackerId, repairs) {
    const counter = target.counter;
    if (!counter || counter.ownerKey !== ownerKey) ledger.setCounter(target, { ownerKey, attackerId, repairs });
    else {
      counter.attackerId = attackerId;
      counter.repairs = repairs;
    }
    target.responder.attackerId = 0;
    target.responder.eligible = false;
  }

  function counterOne(ownerKey, item, out, at, ctx) {
    const target = ledger.targets.get(item.entityId);
    if (!target || target.attackers.size === 0) {
      refuse(out, item.entityId, item.targetId, "NO_ATTACKER");
      return;
    }
    const entityId = target.entityId;
    const requested = target.attackers.has(item.targetId) ? [item.targetId]
      : [...target.attackers].sort((a, b) => a - b);
    const key = requested.join(",");
    if (counterBlocked(entityId, key, at)) {
      refuse(out, entityId, item.targetId, "COUNTER_REPAIR_LIMIT");
      return;
    }
    const read = safeCall(() => scene.readResponder(target.systemId, { responderId: entityId }));
    if (!read || read.ok !== true) {
      logOnce("readResponder", (read && (read.detail || read.reason)) || "NO_RESULT");
      refuse(out, entityId, item.targetId, "READ_FAILED");
      return;
    }
    if (read.state === "gone") return;
    const own = target.counter && target.counter.ownerKey === ownerKey ? target.counter : null;
    let repairs = own ? own.repairs : 0;
    if (read.state === "own" && requested.includes(read.orderTargetId)) {
      takeOver(target, ownerKey, read.orderTargetId, repairs);
      return;
    }
    const orderLost = own !== null && target.attackers.has(own.attackerId)
      && !(read.state === "own" && target.attackers.has(read.orderTargetId));
    if (orderLost) {
      repairs += 1;
      if (repairs > settings.maxRepairs) {
        uncounter(target, out);
        blockCounter(entityId, key, at);
        refuse(out, entityId, item.targetId, "COUNTER_REPAIR_LIMIT");
        return;
      }
    }
    if (ctx.budget.left <= 0) {
      refuse(out, entityId, item.targetId, "BUDGET");
      return;
    }
    const r = safeCall(() => scene.respond(target.systemId, { responderId: entityId, attackerIds: requested,
      priority: ctx.counterPriority, replaceOrder: ctx.replaceOrders }));
    if (r && r.ok === true) {
      takeOver(target, ownerKey, r.attackerId, repairs);
      if (r.unchanged) return;
      ctx.budget.left -= 1;
      out.countered.push(entityId);
      bump("countered");
      if (orderLost) bump("counterRepaired");
      return;
    }
    const reason = (r && r.reason) || "NO_RESULT";
    if (!QUIET_RESPOND.includes(reason)) logOnce("respond", (r && r.detail) || reason);
    refuse(out, entityId, item.targetId, reason);
  }

  function sweep(at) {
    for (const id of ledger.stale(at - settings.ledgerTtlMs, settings.maxSweepPerCall)) {
      if (releaseAttackerEntry(id)) bump("swept");
    }
    for (const id of [...pendingKind.keys()].slice(0, settings.maxSweepPerCall)) {
      if (retryPendingKind(id) || !pendingKind.has(id)) continue;
      const pending = pendingKind.get(id);
      pendingKind.delete(id);
      pendingKind.set(id, pending);
    }
  }

  function ownerTargets(ownerKey, systemId) {
    const ids = new Set();
    for (const id of ledger.ownerAttackers(ownerKey)) {
      const entry = ledger.attackers.get(id);
      if (entry && entry.systemId === systemId && ledger.targets.has(entry.targetId)) ids.add(entry.targetId);
    }
    return [...ids].sort((a, b) => a - b).map((id) => ledger.targets.get(id));
  }

  function giveUp(target, out, reason) {
    const attackerId = target.responder.attackerId;
    target.responder.eligible = false;
    if (attackerId > 0) releaseResponderOf(target, [attackerId]);
    refuse(out, target.entityId, attackerId, reason);
  }

  function respondOne(target, out, budget) {
    const responder = target.responder;
    if (!responder.eligible) return;
    if (ledger.memberOf(target.entityId)) {
      giveUp(target, out, "OWNED");
      return;
    }
    const read = safeCall(() => scene.readResponder(target.systemId, { responderId: target.entityId }));
    if (!read || read.ok !== true) {
      logOnce("readResponder", (read && (read.detail || read.reason)) || "NO_RESULT");
      return;
    }
    if (read.state === "gone") return;
    if (read.state === "foreign") {
      responder.attackerId = 0;
      responder.eligible = false;
      refuse(out, target.entityId, 0, "OWNED");
      return;
    }
    if (read.state === "own" && target.attackers.has(read.orderTargetId)) {
      responder.attackerId = read.orderTargetId;
      return;
    }
    if (responder.attackerId > 0 && target.attackers.has(responder.attackerId)) {
      responder.retargets += 1;
      if (responder.retargets > settings.maxRepairs) {
        giveUp(target, out, "RESPONDER_REPAIR_LIMIT");
        return;
      }
    }
    if (budget.left <= 0) return;
    const previous = responder.attackerId;
    const r = respondTo(target);
    if (r && r.ok === true) {
      responder.attackerId = r.attackerId;
      if (r.unchanged) return;
      budget.left -= 1;
      out.responded.push(target.entityId);
      bump("responded");
      if (previous > 0) bump("retargeted");
      return;
    }
    const reason = (r && r.reason) || "NO_RESULT";
    if (read.state === "own") releaseResponderOf(target, read.orderTargetId > 0 ? [read.orderTargetId] : []);
    responder.attackerId = 0;
    if (reason === "OWNED") responder.eligible = false;
    else if (!QUIET_RESPOND.includes(reason)) logOnce("respond", (r && r.detail) || reason);
    refuse(out, target.entityId, 0, reason);
  }

  function respondPass(ownerKey, systemId, out, budget) {
    for (const target of ownerTargets(ownerKey, systemId)) respondOne(target, out, budget);
  }

  function usableCandidate(c, exclude, at) {
    const attacker = ledger.attackers.get(c.entityId);
    if (attacker && exclude.has(attacker.targetId)) return attacker.targetId;
    if (attacker && settings.excludeKinds.includes(attacker.kindBefore)) return -1;
    if (attacker && settings.attackerTargetsEnabled !== true) return -1;
    if (quarantined(c.entityId, at)) return -1;
    if (attacker) return 0;
    if (c.hasFlag && !ledger.targets.has(c.entityId) && !strayFlags.has(c.entityId) && !profileFlagOf(c.entityId)) {
      return -1;
    }
    return 0;
  }

  function ownKindOf(c) {
    const attacker = ledger.attackers.get(c.entityId);
    if (attacker) return attacker.kindBefore;
    const target = ledger.targets.get(c.entityId);
    if (target) return target.retagged ? null : target.kindBefore;
    return c.liveKind;
  }

  function factionOf(c, affiliation, tally) {
    const info = ledger.memberInfo(c.entityId);
    const tag = info ? info.factionId : 0;
    const own = ownKindOf(c);
    const registry = own !== null && own !== undefined && registryKinds.includes(own);
    if (!registry || (!trafficEnabled && c.attackingId > 0)) return factionOfCandidate(c, affiliation, tag).factionId;
    if (!trafficEnabled) {
      tally.skipped += 1;
      return -1;
    }
    const f = factionOfRegistryCandidate(c, affiliation, tag || 0, getTrafficPresented, settings.trafficRelations);
    if (c.attackingId > 0) return f.factionId;
    if (f.factionId === 0) {
      tally.skipped += 1;
      return -1;
    }
    tally.targets += 1;
    return f.factionId;
  }

  function validIds(ids) {
    return Array.isArray(ids) && ids.length > 0 && ids.length <= settings.maxCandidates && ids.every(isId)
      && new Set(ids).size === ids.length;
  }

  function byIdsOrder(a, b) {
    return (b.attackingId > 0) - (a.attackingId > 0) || a.distanceMeters - b.distanceMeters || a.entityId - b.entityId;
  }

  function scan(input) {
    if (stopped) return STOPPED;
    const { systemId, selfFactionId, center, rangeMeters, probeEntityId, excludeIds, ids } = input || {};
    const byIds = ids !== undefined;
    const skipSiteContent = input ? input.skipSiteContent : undefined;
    if (!isId(systemId) || !isId(probeEntityId) || !Array.isArray(excludeIds)) return INVALID_INPUT;
    if (skipSiteContent !== undefined && typeof skipSiteContent !== "boolean") return INVALID_INPUT;
    const targetFactionIds = input.targetFactionIds;
    if (targetFactionIds !== undefined && !(Array.isArray(targetFactionIds) && targetFactionIds.every(isId))) {
      return INVALID_INPUT;
    }
    if (byIds ? !validIds(ids) || !(selfFactionId === undefined || selfFactionId === 0 || isId(selfFactionId))
      : !isId(selfFactionId)) {
      return INVALID_INPUT;
    }
    hints = new Map();
    const t0 = nowMs();
    try {
      const common = { probeEntityId, excludeIds, excludeKinds: sceneExcludeKinds,
        maxScanEntities: settings.maxScanEntities, responderKinds: settings.responderKinds || [],
        responderSiteContent: settings.responderSiteContent === true,
        ...(skipSiteContent === undefined ? {} : { skipSiteContent }) };
      const read = scene.readCandidates(systemId, byIds ? { onlyIds: ids, ...common }
        : { center, rangeMeters, ...common });
      if (!read || read.ok !== true) return { ok: false, reason: (read && read.reason) || "NO_RESULT" };
      const affiliation = getAffiliation();
      const at = clock.now();
      const exclude = new Set(excludeIds);
      const next = new Map();
      const usable = [];
      const tally = { skipped: 0, targets: 0 };
      for (const c of read.candidates) {
        next.set(c.entityId, { liveKind: c.liveKind, responderEligible: c.responderEligible === true });
        const attackingId = usableCandidate(c, exclude, at);
        if (attackingId < 0) continue;
        const factionId = factionOf({ ...c, attackingId }, affiliation, tally);
        if (factionId < 0) {
          next.delete(c.entityId);
          continue;
        }
        usable.push({ ...c, attackingId, factionId });
      }
      if (tally.skipped > 0) bump("registrySkipped", tally.skipped);
      if (tally.targets > 0) bump("registryTargets", tally.targets);
      hints = next;
      if (byIds) {
        return { ok: true, hostiles: usable.map((c) => ({ entityId: c.entityId, distanceMeters: c.distanceMeters,
          factionId: c.factionId, attackingId: c.attackingId })).sort(byIdsOrder) };
      }
      const wanted = targetFactionIds === undefined ? null : new Set(targetFactionIds);
      const ranked = wanted === null ? usable : usable.filter((c) => c.attackingId > 0 || wanted.has(c.factionId));
      return { ok: true, hostiles: rankHostiles(ranked, selfFactionId, isHostile, settings.maxCandidates) };
    } catch (err) {
      return { ok: false, reason: "SCAN_FAILED", detail: messageOf(err) };
    } finally {
      metric("observe", METRICS.scanMs, Math.round((nowMs() - t0) * 100) / 100);
    }
  }

  function sync(input) {
    if (stopped) return STOPPED;
    const { ownerKey, systemId, attackers } = input || {};
    if (typeof ownerKey !== "string" || ownerKey === "" || !isId(systemId) || !validAttackers(attackers)
      || !validSyncExtras(input)) {
      return INVALID_INPUT;
    }
    const at = clock.now();
    const out = { ok: true, engaged: [], kept: [], released: [], refused: [], responded: [], countered: [],
      uncountered: [] };
    if (settings.attackerTargetsEnabled === true) out.cascaded = [];
    const ctx = { out, budget: { left: settings.maxResponsesPerSync }, deferred: [],
      replaceOrders: input.replaceOrders === true, counterPriority: input.counterPriority || "attackerFirst",
      attackOrbitMeters: input.attackOrbitMeters || 0, strictOrders: input.strictOrders === true };
    syncCtx = ctx;
    try {
      const plan = ledger.planSync(ownerKey, attackers);
      for (const item of plan.foreign) refuse(out, item.entityId, item.targetId, "SELF_ENGAGED");
      for (const id of plan.release) {
        if (releaseAttackerEntry(id)) out.released.push(id);
      }
      for (const item of plan.swap) {
        if (releaseAttackerEntry(item.entityId)) out.released.push(item.entityId);
        engageOne(ownerKey, systemId, item.entityId, item.targetId, out, at, ctx);
      }
      for (const item of plan.engage) engageOne(ownerKey, systemId, item.entityId, item.targetId, out, at, ctx);
      for (const item of plan.keep) {
        const entry = ledger.attackers.get(item.entityId);
        if (entry) keepOne(entry, out, at, ctx);
        else if (item.targetId > 0) engageOne(ownerKey, systemId, item.entityId, item.targetId, out, at, ctx);
      }
      for (const id of plan.uncounter) {
        const target = ledger.targets.get(id);
        if (target && target.counter && target.counter.ownerKey === ownerKey) uncounter(target, out);
      }
      for (const item of plan.counter) counterOne(ownerKey, item, out, at, ctx);
      ledger.setMembers(ownerKey, attackers.map((a) => a.entityId),
        { factionId: input.factionId, profileFlag: input.profileFlag });
      flushDeferred(ctx);
      if (settings.returnFireEnabled === true) respondPass(ownerKey, systemId, out, ctx.budget);
      sweep(at);
      flushDeferred(ctx);
      if (trafficEnabled) {
        out.countering = [...new Set(plan.counter.map((item) => item.entityId))].filter((id) => {
          const target = ledger.targets.get(id);
          return Boolean(target && target.counter && target.counter.ownerKey === ownerKey);
        }).sort((a, b) => a - b);
      }
      return out;
    } catch (err) {
      return { ok: false, reason: "SYNC_FAILED", detail: messageOf(err) };
    } finally {
      syncCtx = null;
      gauges();
    }
  }

  function releaseOwner(ownerKey) {
    if (typeof ownerKey !== "string" || ownerKey === "") return INVALID_INPUT;
    let released = 0;
    for (const id of ledger.ownerAttackers(ownerKey)) if (releaseAttackerEntry(id)) released += 1;
    for (const id of ledger.ownerCounters(ownerKey)) {
      const target = ledger.targets.get(id);
      if (target) uncounter(target, null);
    }
    ledger.removeOwner(ownerKey);
    gauges();
    return { ok: true, released };
  }

  function releaseSystem(systemId) {
    if (!isId(systemId)) return INVALID_INPUT;
    if (!ledger.hasSystem(systemId) && ledger.targets.size === 0 && pendingKind.size === 0) {
      return { ok: true, released: 0 };
    }
    for (const [id, pending] of [...pendingKind]) if (pending.systemId === systemId) retryPendingKind(id);
    let released = 0;
    for (const id of ledger.systemAttackers(systemId)) {
      if (releaseAttackerEntry(id, { retarget: false })) released += 1;
    }
    for (const target of ledger.systemTargets(systemId)) releaseTargetEntry(target);
    if (released > 0) bump("sceneReleased", released);
    gauges();
    return { ok: true, released };
  }

  function ownsFlag(entityId) {
    const attacker = ledger.attackers.get(entityId);
    if (attacker) return attacker.hadFlag !== true;
    const target = ledger.targets.get(entityId);
    if (target) return target.hadFlag !== true;
    return strayFlags.has(entityId);
  }

  function ownerOf(entityId) {
    const attacker = ledger.attackers.get(entityId);
    if (attacker) return attacker.ownerKey;
    const info = ledger.memberInfo(entityId);
    return info ? info.ownerKey : null;
  }

  function getStatus() {
    return Object.freeze({ state: stopped ? "stopped" : "ready", attackers: ledger.attackers.size,
      targets: ledger.targets.size, owners: ledger.owners(), responders: responderCount(),
      countering: ledger.counterCount(),
      counters: Object.freeze({ ...counters, refusedBy: Object.freeze({ ...refusedBy }) }) });
  }

  function stop() {
    if (stopped) return;
    for (const id of [...ledger.attackers.keys()]) releaseAttackerEntry(id, { retarget: false });
    for (const target of [...ledger.targets.values()]) releaseTargetEntry(target);
    stopped = true;
    gauges();
  }

  return Object.freeze({ scan, sync, releaseOwner, releaseSystem, ownsFlag, isHostile: (a, b) => isHostile(a, b),
    getStatus, stop, ownerOf });
}

module.exports = { createNpcHostility };
