"use strict";

const { SCHEMA } = require("../../config");

const CONFIG_PREFIX = "customsOffices.capture.";

function rowOf(name) {
  const row = SCHEMA.find((r) => r.key === `${CONFIG_PREFIX}${name}`);
  if (!row) throw new Error(`config row ${CONFIG_PREFIX}${name} missing`);
  return row;
}

const rangeOf = (name) => Object.freeze([rowOf(name).min, rowOf(name).max]);

const CAPTURE_DEFAULTS = Object.freeze({
  enabled: rowOf("enabled").default,
  holdMs: rowOf("holdMs").default,
  claimMs: rowOf("claimMs").default,
  maxWrites: rowOf("maxWritesPerRebuild").default,
});

const CAPTURE_RANGES = Object.freeze({
  holdMs: rangeOf("holdMs"),
  claimMs: rangeOf("claimMs"),
  maxWrites: rangeOf("maxWritesPerRebuild"),
});

const WRITE_OP = Object.freeze({ UPSERT: "UPSERT", DELETE: "DELETE" });

function boolOr(value, fallback) {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return fallback;
}

function intOr(value, fallback, [lo, hi]) {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, Math.trunc(n)));
}

function normalizeCaptureConfig(raw) {
  const src = raw && typeof raw === "object" && raw.capture && typeof raw.capture === "object" ? raw.capture : {};
  const D = CAPTURE_DEFAULTS;
  return Object.freeze({
    enabled: boolOr(src.enabled, D.enabled),
    holdMs: intOr(src.holdMs, D.holdMs, CAPTURE_RANGES.holdMs),
    claimMs: intOr(src.claimMs, D.claimMs, CAPTURE_RANGES.claimMs),
    maxWrites: intOr(src.maxWritesPerRebuild ?? src.maxWrites, D.maxWrites, CAPTURE_RANGES.maxWrites),
  });
}

function refOf(owner) {
  if (!owner) return null;
  return Object.freeze({
    corporationId: owner.corporationId,
    factionId: owner.factionId,
    allianceId: Number.isSafeInteger(owner.allianceId) ? owner.allianceId : 0,
    ownerKind: owner.ownerKind,
    source: owner.source,
  });
}

function sameOwner(a, b) {
  if (!a || !b) return !a && !b;
  return a.corporationId === b.corporationId && (a.allianceId || 0) === (b.allianceId || 0);
}

function entryOf(systemId, shown, row) {
  if (!shown) return null;
  const entry = {
    systemId,
    factionId: shown.factionId,
    corporationId: shown.corporationId,
    allianceId: shown.allianceId || 0,
    ownerKind: shown.ownerKind,
    source: shown.source,
  };
  if (row && row.switchAt !== null) {
    entry.pending = Object.freeze({
      corporationId: row.pending ? row.pending.corporationId : 0,
      factionId: row.pending ? row.pending.factionId : 0,
      switchAt: row.switchAt,
    });
  }
  return Object.freeze(entry);
}

function rowEntry(systemId, row) {
  return entryOf(systemId, row.shown, row);
}

function isRealRow(row) {
  return row !== null && (row.shown !== null || row.switchAt !== null);
}

function stableRow(systemId, shown, version, now) {
  return Object.freeze({ systemId, shown, pending: null, pendingSince: null, switchAt: null, version,
    updatedAt: now });
}

function pendingRow(systemId, shown, target, now, delayMs, version) {
  return Object.freeze({ systemId, shown, pending: target, pendingSince: now, switchAt: now + delayMs, version,
    updatedAt: now });
}

function planSystem(systemId, derived, row, now, cfg) {
  const target = refOf(derived);
  const real = row && isRealRow(row) ? row : null;
  const expected = row ? row.version : null;
  const nextVersion = row ? row.version + 1 : 1;

  if (!real) {
    if (!target) {
      return row ? { write: { op: WRITE_OP.DELETE, row, expectedVersion: expected }, entry: null } : { entry: null };
    }
    if (cfg.claimMs === 0) {
      return { write: { op: WRITE_OP.UPSERT, row: stableRow(systemId, target, nextVersion, now),
        expectedVersion: expected }, entry: entryOf(systemId, target, null), deferredEntry: entryOf(systemId, target,
        null) };
    }
    const next = pendingRow(systemId, null, target, now, cfg.claimMs, nextVersion);
    return { write: { op: WRITE_OP.UPSERT, row: next, expectedVersion: expected }, entry: null, count: "started" };
  }

  const shown = real.shown;
  const pending = real.switchAt !== null;
  const delayMs = shown ? cfg.holdMs : cfg.claimMs;

  const settle = (count) => {
    if (!target) {
      return { write: { op: WRITE_OP.DELETE, row: real, expectedVersion: expected }, entry: null, count };
    }
    return { write: { op: WRITE_OP.UPSERT, row: stableRow(systemId, target, nextVersion, now),
      expectedVersion: expected }, entry: entryOf(systemId, target, null), count };
  };
  const moveTo = (count) => {
    if (delayMs === 0) return settle("completed");
    const next = pendingRow(systemId, shown, target, now, delayMs, nextVersion);
    return { write: { op: WRITE_OP.UPSERT, row: next, expectedVersion: expected }, entry: entryOf(systemId, shown,
      next), count };
  };

  if (!pending) {
    if (sameOwner(target, shown)) return { entry: rowEntry(systemId, real) };
    return moveTo("started");
  }
  if (sameOwner(target, shown)) {
    if (!shown) return settle("cancelled");
    return { write: { op: WRITE_OP.UPSERT, row: stableRow(systemId, shown, nextVersion, now),
      expectedVersion: expected }, entry: entryOf(systemId, shown, null), count: "cancelled" };
  }
  if (sameOwner(target, real.pending)) {
    if (now < real.switchAt) return { entry: rowEntry(systemId, real) };
    return settle("completed");
  }
  return moveTo("restarted");
}

function planCapture(input) {
  const { derived, rows, now, cfg } = input || {};
  const derivedMap = derived instanceof Map ? derived : new Map();
  const rowMap = rows instanceof Map ? rows : new Map();
  const maxWrites = cfg && Number.isSafeInteger(cfg.maxWrites) ? cfg.maxWrites : CAPTURE_DEFAULTS.maxWrites;
  const effective = new Map();
  const writes = [];
  const claims = [];
  const counts = { started: 0, completed: 0, cancelled: 0, restarted: 0, deferred: 0 };
  let pendingSystems = 0;
  const ids = [...new Set([...derivedMap.keys(), ...rowMap.keys()])].sort((a, b) => a - b);
  for (const systemId of ids) {
    const row = rowMap.get(systemId) || null;
    const plan = planSystem(systemId, derivedMap.get(systemId) || null, row, now, cfg);
    let entry = plan.entry;
    let after = row;
    if (plan.write) {
      if (writes.length < maxWrites) {
        writes.push(Object.freeze(plan.write));
        if (plan.count) counts[plan.count] += 1;
        after = plan.write.op === WRITE_OP.DELETE ? null : plan.write.row;
      } else {
        counts.deferred += 1;
        if (row && isRealRow(row)) entry = rowEntry(systemId, row);
        else entry = plan.deferredEntry || null;
      }
    }
    if (after && after.switchAt !== null) {
      pendingSystems += 1;
      if (after.shown === null && after.pending) {
        const p = after.pending;
        claims.push(Object.freeze({ systemId, factionId: 0, pending: Object.freeze({ corporationId: p.corporationId,
          factionId: p.factionId, switchAt: after.switchAt }) }));
      }
    }
    if (entry) effective.set(systemId, entry);
  }
  return { ok: true, effective, writes, counts, pendingSystems, claims };
}

module.exports = { CAPTURE_DEFAULTS, CAPTURE_RANGES, WRITE_OP, normalizeCaptureConfig, planCapture, sameOwner };
