"use strict";

const { AMMO_RECEIPT_PREFIX, RELOAD_RECEIPT_PREFIX, RETURN_RECEIPT_PREFIX } = require("./combatTask");

const KEY_PARTS = Object.freeze([
  [AMMO_RECEIPT_PREFIX, 3], [RELOAD_RECEIPT_PREFIX, 5], [RETURN_RECEIPT_PREFIX, 3],
]);
const DIGITS_RE = /^\d+$/;

function parseAmmoReceiptKey(key) {
  if (typeof key !== "string") return null;
  const entry = KEY_PARTS.find(([prefix]) => key.startsWith(prefix));
  if (!entry) return null;
  const [prefix, count] = entry;
  const parts = key.slice(prefix.length).split(":");
  if (parts.length !== count || !parts.every((p) => DIGITS_RE.test(p))) return null;
  const numbers = parts.map(Number);
  if (!numbers.every(Number.isSafeInteger)) return null;
  return { prefix, shipItemId: numbers[0], launchedAtMs: numbers[1] };
}

function receiptAtMs(receipt) {
  const hasCompleted = receipt.completedAtMs !== undefined && receipt.completedAtMs !== null;
  return Number(hasCompleted ? receipt.completedAtMs : receipt.grantedAtMs);
}

function launchKey(shipItemId, launchedAtMs) {
  return `${shipItemId}:${launchedAtMs}`;
}

function createAmmoReceiptSweeper(deps) {
  const access = deps.access;
  const config = deps.config || {};
  const clock = deps.clock && typeof deps.clock.now === "function" ? deps.clock : { now: () => Date.now() };
  const intervalMs = Math.max(0, Number(config.combatAmmoReceiptPruneIntervalMs) || 0);
  let nextAtMs = null;

  function pass(minAgeMs, nowMs) {
    let live;
    try {
      live = new Set((deps.listRecords() || []).map((r) => launchKey(r.shipItemId, r.launchedAtMs)));
    } catch (_err) {
      return { ok: false, reason: "RECORDS_UNAVAILABLE" };
    }
    const isDead = (receipt) => {
      const parsed = parseAmmoReceiptKey(receipt && receipt.receiptKey);
      if (!parsed || live.has(launchKey(parsed.shipItemId, parsed.launchedAtMs))) return false;
      if (minAgeMs > 0) {
        const at = receiptAtMs(receipt);
        if (!Number.isFinite(at) || nowMs - at < minAgeMs) return false;
      }
      return true;
    };
    return access.pruneAmmoReceipts(isDead, config.combatAmmoReceiptPruneMaxPerPass);
  }

  function boot() {
    const nowMs = clock.now();
    if (intervalMs > 0) nextAtMs = nowMs + intervalMs;
    return pass(0, nowMs);
  }

  function tick(nowMs) {
    if (nextAtMs === null || !(nowMs >= nextAtMs)) return null;
    nextAtMs = nowMs + intervalMs;
    return pass(Math.max(0, Number(config.combatAmmoReceiptPruneMinAgeMs) || 0), nowMs);
  }

  return { boot, tick };
}

module.exports = { parseAmmoReceiptKey, createAmmoReceiptSweeper };
