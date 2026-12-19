"use strict";

const research = require("../core/research");

const RECEIPT_PREFIX = "blueprintResearch:bpo";
const STARTER_RECEIPT_PREFIX = "blueprintResearch:starter";

function messageOf(err) {
  return String((err && err.message) || err);
}

function isFailure(value) {
  return value !== null && typeof value === "object" && value.ok === false;
}

function receiptKeyOf(characterId, blueprintTypeId) {
  return `${RECEIPT_PREFIX}:${characterId}:${blueprintTypeId}`;
}

function starterReceiptKeyOf(characterId, blueprintTypeId, atMs) {
  return `${STARTER_RECEIPT_PREFIX}:${characterId}:${blueprintTypeId}:${atMs}`;
}

function createClaimService(deps) {
  const { store, catalog, redeem, cfg } = deps;
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const flow = deps.flow || null;
  const gate = deps.gate || null;
  const lastStarterClaimMs = new Map();

  function lockOf(characterId, entry) {
    return gate ? gate.lockOf(characterId, entry) : { ok: true, locked: false, blockers: [] };
  }

  function locksOf(characterId, entries) {
    if (!gate) return { ok: true, byType: new Map() };
    return gate.lockMany(characterId, entries);
  }

  function claimStarter(characterId, entry, session) {
    const atMs = now();
    const cooldownKey = `${characterId}:${entry.blueprintTypeId}`;
    const cooldownMs = Number(cfg.starterClaimCooldownMs) || 0;
    const last = lastStarterClaimMs.get(cooldownKey);
    if (cooldownMs > 0 && last !== undefined && atMs - last < cooldownMs) {
      return { ok: false, reason: "STARTER_COOLDOWN", waitMs: cooldownMs - (atMs - last) };
    }
    const granted = redeem.grantBpo(characterId, {
      receiptKey: starterReceiptKeyOf(characterId, entry.blueprintTypeId, atMs),
      blueprintTypeId: entry.blueprintTypeId,
      label: entry.blueprintName,
      description: `Blueprint Research starter: ${entry.productName}`,
    });
    if (!granted.ok) return { ok: false, reason: granted.reason, detail: granted.detail };
    lastStarterClaimMs.set(cooldownKey, atMs);
    redeem.notifyRedeemQueue(session);
    return { ok: true, blueprintTypeId: entry.blueprintTypeId, tokenId: granted.tokenId,
      duplicate: granted.duplicate, starter: true };
  }

  function starterEntries() {
    return typeof catalog.starterEntries === "function" ? catalog.starterEntries() : [];
  }

  function readRow(characterId, productTypeId) {
    try {
      return store.getProgress(characterId, productTypeId);
    } catch (err) {
      return { ok: false, reason: "STORE_READ_FAILED", detail: messageOf(err) };
    }
  }

  function catalogMiss() {
    if (typeof catalog.available === "function" && catalog.available() !== true) {
      return { ok: false, reason: "CATALOG_UNAVAILABLE" };
    }
    return { ok: false, reason: "NOT_DISCOVERABLE" };
  }

  function claim(characterId, typeId, session) {
    if (cfg.claimEnabled !== true) return { ok: false, reason: "CLAIM_DISABLED" };
    const entry = catalog.resolve(typeId);
    if (!entry) return catalogMiss();
    if (research.isStarter(entry)) return claimStarter(characterId, entry, session);
    const row = readRow(characterId, entry.productTypeId);
    if (isFailure(row)) return row;
    const check = research.claimCheck(row, entry, cfg);
    if (!check.ok) return check;
    const lock = lockOf(characterId, entry);
    if (!lock.ok) return lock;
    if (lock.locked) return { ok: false, reason: research.STATE.LOCKED, blockers: lock.blockers };
    const storedBlueprintId = Number(row && row.blueprintTypeId);
    const blueprintTypeId = Number.isSafeInteger(storedBlueprintId) && storedBlueprintId > 0
      ? storedBlueprintId : entry.blueprintTypeId;
    const blueprintEntry = blueprintTypeId === entry.blueprintTypeId ? entry : catalog.byBlueprint(blueprintTypeId);
    const granted = redeem.grantBpo(characterId, {
      receiptKey: receiptKeyOf(characterId, blueprintTypeId),
      blueprintTypeId,
      label: blueprintEntry ? blueprintEntry.blueprintName : entry.blueprintName,
      description: `Blueprint Research research: ${entry.productName}`,
    });
    if (!granted.ok) return { ok: false, reason: granted.reason, detail: granted.detail };
    let marked;
    try {
      const bonus = flow ? flow.claimBonusItems(characterId, entry) : [];
      marked = store.markClaimed(characterId, entry.productTypeId, { tokenId: granted.tokenId, atMs: now() }, bonus);
      if (flow && marked && marked.ok === true) flow.noteBonus(marked.bonus);
    } catch (err) {
      marked = { ok: false, reason: "STORE_WRITE_FAILED", detail: messageOf(err) };
    }
    if (!marked || marked.ok !== true) {
      return { ok: false, reason: (marked && marked.reason) || "STORE_WRITE_FAILED", detail: marked && marked.detail };
    }
    redeem.notifyRedeemQueue(session);
    return { ok: true, blueprintTypeId, tokenId: granted.tokenId, duplicate: granted.duplicate };
  }

  function listPage(characterId, limit, offset) {
    try {
      const rows = store.listProgress(characterId, { limit, offset });
      if (Array.isArray(rows)) return rows;
      return isFailure(rows) ? rows : { ok: false, reason: "STORE_READ_FAILED" };
    } catch (err) {
      return { ok: false, reason: "STORE_READ_FAILED", detail: messageOf(err) };
    }
  }

  function withLocks(characterId, items) {
    const locks = locksOf(characterId, items.map((item) => item.entry));
    if (!locks.ok) return locks;
    for (const item of items) {
      const lock = locks.byType.get(item.entry.productTypeId);
      item.lock = lock ? { locked: lock.locked, blockers: lock.blockers } : { locked: false, blockers: [] };
    }
    return { ok: true, items };
  }

  function status(characterId, typeId) {
    const listed = statusItems(characterId, typeId);
    if (!listed.ok) return listed;
    const locked = withLocks(characterId, listed.items);
    return locked.ok ? { ...listed, items: locked.items } : locked;
  }

  function statusItems(characterId, typeId) {
    if (typeId !== undefined && typeId !== null) {
      const entry = catalog.resolve(typeId);
      if (!entry) return catalogMiss();
      const row = readRow(characterId, entry.productTypeId);
      if (isFailure(row)) return row;
      return { ok: true, items: [{ entry, status: research.statusOf(row, entry, cfg) }] };
    }
    if (typeof catalog.available === "function" && catalog.available() !== true) return catalogMiss();
    const limit = cfg.statusListLimit;
    const items = [];
    for (let offset = 0; items.length < limit; offset += limit) {
      const rows = listPage(characterId, limit, offset);
      if (!Array.isArray(rows)) return rows;
      for (const row of rows) {
        const entry = catalog.byProduct(row.productTypeId);
        if (entry && !research.isStarter(entry) && items.length < limit) items.push({ entry, status: research.statusOf(row, entry, cfg) });
      }
      if (rows.length < limit) break;
    }
    return { ok: true, items, starters: starterEntries().length };
  }

  function addDebugPoints(characterId, typeId, n) {
    if (cfg.debugCommands !== true) return { ok: false, reason: "DEBUG_DISABLED" };
    const entry = catalog.resolve(typeId);
    if (!entry) return catalogMiss();
    const row = readRow(characterId, entry.productTypeId);
    if (isFailure(row)) return row;
    const gain = research.pointsGain(row, entry, cfg, n);
    if (!gain.ok) return gain;
    const items = [{ productTypeId: entry.productTypeId, blueprintTypeId: entry.blueprintTypeId, add: gain.add,
      source: "debug" }];
    const written = store.addPoints(characterId, items);
    if (flow && written && written.ok === true && written.changed > 0) flow.afterGrant(characterId, items, "debug");
    return written;
  }

  return Object.freeze({ claim, status, addDebugPoints });
}

module.exports = { RECEIPT_PREFIX, STARTER_RECEIPT_PREFIX, receiptKeyOf, starterReceiptKeyOf,
  createClaimService };
