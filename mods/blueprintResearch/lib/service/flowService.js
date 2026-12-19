"use strict";

const { planFlow, flowAward, planClaimBonus } = require("../core/flow");
const { dayKeyOf } = require("../core/usage");
const { DAILY_SOURCES, SOURCES } = require("../store/blueprintResearchStore");

const ERROR_LOG_EVERY_MS = 60000;

function createFlowCounters() {
  return { calls: 0, points: 0, capped: 0, bonus: 0, errors: 0 };
}

function isFailure(value) {
  return value !== null && typeof value === "object" && value.ok === false;
}

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function mergeGrants(grants) {
  const merged = new Map();
  for (const grant of Array.isArray(grants) ? grants : []) {
    const productTypeId = Number(grant && grant.productTypeId);
    const add = Number(grant && grant.add);
    if (!positiveInt(productTypeId) || !positiveInt(add)) continue;
    merged.set(productTypeId, (merged.get(productTypeId) || 0) + add);
  }
  return merged;
}

function createFlowService(deps) {
  const { store, catalog, cfg } = deps;
  const recipes = typeof deps.recipes === "function" ? deps.recipes : () => null;
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const counters = deps.counters || createFlowCounters();
  const log = deps.log || null;
  const sources = new Set((Array.isArray(cfg.flowSources) ? cfg.flowSources : [])
    .filter((source) => source !== SOURCES.flow));
  let lastErrorLogMs = null;

  function noteError(reason, detail) {
    counters.errors += 1;
    const at = now();
    if (lastErrorLogMs !== null && at - lastErrorLogMs < ERROR_LOG_EVERY_MS) return;
    lastErrorLogMs = at;
    try {
      if (log) log.log(`flow: error ${reason}${detail ? ` ${detail}` : ""} - further errors this minute are only counted`);
    } catch (_err) {
    }
  }

  function enabled() {
    return cfg.flowEnabled === true;
  }

  function award(characterId, plan) {
    const ids = [...plan.keys()];
    const progress = store.getProgressMany(characterId, ids);
    if (isFailure(progress)) return progress;
    const dayKey = dayKeyOf(now());
    const day = store.getSourceDay(characterId, dayKey, DAILY_SOURCES.flow, ids);
    if (isFailure(day)) return day;
    let dayCharacter = Number(day.total) || 0;
    const items = [];
    let capped = 0;
    for (const [typeId, want] of plan) {
      const entry = catalog.byProduct(typeId);
      const row = progress.get(typeId) || null;
      const given = flowAward({ row, entry, cfg, want, dayType: day.perType.get(typeId) || 0, dayCharacter });
      dayCharacter += given.add;
      capped += want - given.add;
      if (given.add > 0) {
        items.push({ productTypeId: entry.productTypeId, blueprintTypeId: entry.blueprintTypeId, add: given.add });
      }
    }
    if (items.length === 0) return { ok: true, added: 0, capped };
    const written = store.addSourcePoints(characterId, dayKey, DAILY_SOURCES.flow, items);
    if (isFailure(written)) return written;
    return { ok: true, added: items.reduce((sum, item) => sum + item.add, 0), capped };
  }

  function afterGrant(characterId, grants, source) {
    try {
      if (!enabled() || !sources.has(source)) return { ok: true, added: 0, capped: 0 };
      if (!positiveInt(characterId)) return { ok: false, reason: "BAD_INPUT" };
      const merged = mergeGrants(grants);
      if (merged.size === 0) return { ok: true, added: 0, capped: 0 };
      const graph = recipes();
      if (!graph) return { ok: false, reason: "RECIPES_UNAVAILABLE" };
      counters.calls += 1;
      const roots = store.getProgressMany(characterId, [...merged.keys()]);
      if (isFailure(roots)) {
        noteError(roots.reason, roots.detail);
        return { ok: false, reason: roots.reason };
      }
      const planned = [];
      for (const [productTypeId, add] of merged) {
        const row = roots.get(productTypeId);
        if (!row || (row.claimedAtMs !== null && row.claimedAtMs !== undefined)) continue;
        const points = Number(row.points) || 0;
        planned.push({ productTypeId, add, pointsBefore: Math.max(0, points - add) });
      }
      const plan = planFlow(planned, graph, catalog, cfg);
      if (plan.size === 0) return { ok: true, added: 0, capped: 0 };
      const outcome = award(characterId, plan);
      if (isFailure(outcome)) {
        noteError(outcome.reason, outcome.detail);
        return { ok: false, reason: outcome.reason };
      }
      counters.points += outcome.added;
      counters.capped += outcome.capped;
      return outcome;
    } catch (err) {
      noteError("INTERNAL", String((err && err.message) || err));
      return { ok: false, reason: "INTERNAL" };
    }
  }

  function claimBonusItems(characterId, entry) {
    try {
      if (!positiveInt(cfg.claimComponentPercent) || !entry) return [];
      const graph = recipes();
      if (!graph) return [];
      const ids = graph.componentsOf(entry.productTypeId).filter((child) => child.researchable)
        .map((child) => child.typeId);
      if (ids.length === 0) return [];
      const progress = store.getProgressMany(characterId, ids);
      if (isFailure(progress)) {
        noteError(progress.reason, progress.detail);
        return [];
      }
      return planClaimBonus(entry, graph, catalog, progress, cfg).map((item) => ({ ...item, source: SOURCES.flow }));
    } catch (err) {
      noteError("INTERNAL", String((err && err.message) || err));
      return [];
    }
  }

  function noteBonus(points) {
    if (positiveInt(points)) counters.bonus += points;
  }

  function pruneAtStart() {
    const outcome = store.pruneDailyPoints(dayKeyOf(now()) - cfg.usageDailyRetentionDays, cfg.usageDailyPruneBatch);
    if (isFailure(outcome) || !outcome) {
      noteError((outcome && outcome.reason) || "STORE_WRITE_FAILED", "old daily rows not pruned");
      return outcome || { ok: false, reason: "STORE_WRITE_FAILED" };
    }
    if (outcome.removed > 0 && log) log.log(`flow: pruned ${outcome.removed} old daily rows`);
    return outcome;
  }

  return Object.freeze({ afterGrant, claimBonusItems, noteBonus, pruneAtStart, counters });
}

module.exports = { createFlowCounters, createFlowService };
