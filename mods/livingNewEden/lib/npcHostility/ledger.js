"use strict";

function createLedger() {
  const attackers = new Map();
  const targets = new Map();
  const byOwner = new Map();
  const bySystem = new Map();
  const members = new Map();
  const membersByOwner = new Map();
  const countersByOwner = new Map();

  function index(map, key, id) {
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    set.add(id);
  }

  function unindex(map, key, id) {
    const set = map.get(key);
    if (!set) return;
    set.delete(id);
    if (set.size === 0) map.delete(key);
  }

  function removeOwner(ownerKey) {
    const set = membersByOwner.get(ownerKey);
    if (!set) return;
    for (const id of set) {
      const info = members.get(id);
      if (info && info.ownerKey === ownerKey) members.delete(id);
    }
    membersByOwner.delete(ownerKey);
  }

  function setMembers(ownerKey, ids, meta) {
    removeOwner(ownerKey);
    if (ids.length === 0) return;
    const factionId = meta && Number.isSafeInteger(meta.factionId) && meta.factionId > 0 ? meta.factionId : 0;
    const profileFlag = Boolean(meta && meta.profileFlag === true);
    const set = new Set(ids);
    membersByOwner.set(ownerKey, set);
    for (const id of set) members.set(id, Object.freeze({ ownerKey, factionId, profileFlag }));
  }

  function setCounter(target, counter) {
    if (target.counter) unindex(countersByOwner, target.counter.ownerKey, target.entityId);
    target.counter = counter;
    if (counter) index(countersByOwner, counter.ownerKey, target.entityId);
  }

  function ownerCounters(ownerKey) {
    return [...(countersByOwner.get(ownerKey) || [])].sort((a, b) => a - b);
  }

  function counterCount() {
    let n = 0;
    for (const set of countersByOwner.values()) n += set.size;
    return n;
  }

  function addTarget(entry) {
    const stored = { ...entry, piggyback: entry.piggyback === true, attackers: new Set(), counter: null,
      responder: { eligible: entry.responderEligible === true, attackerId: 0, retargets: 0 } };
    delete stored.responderEligible;
    targets.set(stored.entityId, stored);
    return stored;
  }

  function addAttacker(entry) {
    const stored = { ...entry };
    attackers.set(stored.entityId, stored);
    index(byOwner, stored.ownerKey, stored.entityId);
    index(bySystem, stored.systemId, stored.entityId);
    const target = targets.get(stored.targetId);
    if (target) target.attackers.add(stored.entityId);
    return stored;
  }

  function removeAttacker(entityId) {
    const entry = attackers.get(entityId);
    if (!entry) return { entry: null, orphan: null };
    attackers.delete(entityId);
    unindex(byOwner, entry.ownerKey, entityId);
    unindex(bySystem, entry.systemId, entityId);
    const target = targets.get(entry.targetId);
    if (target) target.attackers.delete(entityId);
    return { entry, orphan: target && target.attackers.size === 0 ? target : null };
  }

  function removeTarget(entityId) {
    const target = targets.get(entityId);
    if (!target) return null;
    targets.delete(entityId);
    if (target.counter) unindex(countersByOwner, target.counter.ownerKey, entityId);
    return target;
  }

  function ownerAttackers(ownerKey) {
    return [...(byOwner.get(ownerKey) || [])].sort((a, b) => a - b);
  }

  function systemAttackers(systemId) {
    const set = bySystem.get(systemId);
    return set ? [...set].sort((a, b) => a - b) : [];
  }

  function systemTargets(systemId) {
    const out = [];
    for (const target of targets.values()) if (target.systemId === systemId) out.push(target);
    return out;
  }

  function planSync(ownerKey, list) {
    const plan = { engage: [], keep: [], swap: [], release: [], foreign: [], counter: [], uncounter: [] };
    const listed = new Set();
    for (const item of list) {
      if (listed.has(item.entityId)) continue;
      listed.add(item.entityId);
      const entry = attackers.get(item.entityId);
      const target = targets.get(item.entityId);
      if (entry) {
        if (entry.ownerKey !== ownerKey) plan.foreign.push(item);
        else if (item.targetId === 0) plan.release.push(item.entityId);
        else if (item.targetId === entry.targetId) plan.keep.push(item);
        else plan.swap.push(item);
      } else if (target) {
        if (item.targetId > 0) plan.counter.push(item);
        else if (target.counter && target.counter.ownerKey === ownerKey) plan.uncounter.push(item.entityId);
      } else if (item.targetId > 0) plan.engage.push(item);
    }
    for (const id of ownerAttackers(ownerKey)) if (!listed.has(id)) plan.release.push(id);
    for (const id of ownerCounters(ownerKey)) if (!listed.has(id)) plan.uncounter.push(id);
    return plan;
  }

  function stale(olderThan, max) {
    const out = [];
    for (const entry of attackers.values()) {
      if (out.length >= max) break;
      if (entry.syncedAt < olderThan) out.push(entry.entityId);
    }
    return out;
  }

  return Object.freeze({
    attackers,
    targets,
    addTarget,
    addAttacker,
    removeAttacker,
    removeTarget,
    ownerAttackers,
    systemAttackers,
    systemTargets,
    hasSystem: (systemId) => bySystem.has(systemId),
    planSync,
    stale,
    setMembers,
    removeOwner,
    setCounter,
    ownerCounters,
    counterCount,
    memberOf: (entityId) => members.has(entityId),
    memberInfo: (entityId) => members.get(entityId) || null,
    owners: () => byOwner.size,
  });
}

module.exports = { createLedger };
