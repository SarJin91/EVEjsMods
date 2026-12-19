"use strict";

const { KIND, cyclesSince, usageAward, dayKeyOf } = require("../core/usage");

function createUsageCounters() {
  return { activations: 0, tracked: 0, skipped: {}, cycles: 0, localNoCombat: 0, hullMs: 0, points: 0, capped: 0,
    flushes: 0, flushErrors: 0, pendingDropped: 0, pendingExpired: 0, probeErrors: 0, sampleMsMax: 0, tickErrors: 0 };
}

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function validFact(f) {
  return Boolean(f) && positiveInt(f.characterId) && positiveInt(f.shipId) && positiveInt(f.shipTypeId)
    && positiveInt(f.moduleId) && positiveInt(f.typeId)
    && Number.isSafeInteger(f.chargeTypeId) && f.chargeTypeId >= 0
    && positiveInt(f.bankSize) && Object.prototype.hasOwnProperty.call(KIND, f.kind)
    && Number.isFinite(f.startedAtMs) && Number.isFinite(f.durationMs) && f.durationMs >= 0
    && typeof f.probe === "function";
}

function createUsageService(deps) {
  const { store, catalog, cfg, counters, log } = deps;
  const isOn = typeof deps.isOn === "function" ? deps.isOn : () => false;
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const flow = deps.flow || null;
  const records = new Map();
  const combat = new Map();
  const pending = new Map();
  const shipRecords = new Map();
  let errorLogged = false;
  let pendingFullLogged = false;

  function addRecord(key, rec) {
    records.set(key, rec);
    shipRecords.set(rec.shipId, (shipRecords.get(rec.shipId) || 0) + 1);
  }

  function dropRecord(key) {
    const rec = records.get(key);
    if (!rec) return;
    records.delete(key);
    const left = (shipRecords.get(rec.shipId) || 0) - 1;
    if (left > 0) shipRecords.set(rec.shipId, left);
    else shipRecords.delete(rec.shipId);
  }

  function noteError(message) {
    if (errorLogged) return;
    errorLogged = true;
    log.log(`usage: ${message}; further errors are only counted`);
  }

  function refuse(reason) {
    counters.skipped[reason] = (counters.skipped[reason] || 0) + 1;
    return { ok: false, reason };
  }

  function moduleEntry(rec) {
    return cfg.usageModulesEnabled === true ? catalog.byProduct(rec.typeId) : null;
  }

  function chargeEntry(rec) {
    return cfg.usageChargesEnabled === true && rec.chargeTypeId > 0 ? catalog.byProduct(rec.chargeTypeId) : null;
  }

  function hullEntry(shipTypeId) {
    return cfg.usageHullsEnabled === true ? catalog.byProduct(shipTypeId) : null;
  }

  function pendingOf(characterId, entry) {
    const key = `${characterId}:${entry.productTypeId}`;
    let item = pending.get(key);
    if (item) {
      item.touchedAtMs = now();
      return item;
    }
    if (pending.size >= cfg.usageMaxPending) {
      if (!pendingFullLogged) {
        pendingFullLogged = true;
        log.log(`usage: ${cfg.usageMaxPending} pending entries reached - new item use is only counted until entries `
          + "expire");
      }
      counters.pendingDropped += 1;
      return null;
    }
    item = { characterId, productTypeId: entry.productTypeId, blueprintTypeId: entry.blueprintTypeId,
      moduleCycles: 0, chargeCycles: 0, hullMs: 0, touchedAtMs: now() };
    pending.set(key, item);
    return item;
  }

  function creditCycles(rec, cycles) {
    if (cycles <= 0) return;
    counters.cycles += cycles;
    const units = cycles * rec.bankSize;
    const moduleProduct = moduleEntry(rec);
    const modulePending = moduleProduct ? pendingOf(rec.characterId, moduleProduct) : null;
    if (modulePending) modulePending.moduleCycles += units;
    const chargeProduct = chargeEntry(rec);
    const chargePending = chargeProduct ? pendingOf(rec.characterId, chargeProduct) : null;
    if (chargePending) chargePending.chargeCycles += units;
  }

  function inCombat(shipId, nowMs) {
    const window = combat.get(shipId);
    return Boolean(window) && nowMs <= window.untilMs;
  }

  function markCombat(rec, nowMs) {
    const window = combat.get(rec.shipId);
    const untilMs = nowMs + cfg.usageCombatGraceMs;
    if (window && nowMs <= window.untilMs) {
      window.untilMs = Math.max(window.untilMs, untilMs);
      window.characterId = rec.characterId;
      window.shipTypeId = rec.shipTypeId;
      return;
    }
    combat.set(rec.shipId, { untilMs, characterId: rec.characterId, shipTypeId: rec.shipTypeId, lastHullMs: nowMs });
  }

  function creditLocal(rec, cycles, nowMs) {
    if (cycles <= 0) return 0;
    if (!inCombat(rec.shipId, nowMs)) {
      counters.localNoCombat += 1;
      return 0;
    }
    creditCycles(rec, cycles);
    return cycles;
  }

  function sampleRecord(key, rec, nowMs) {
    if (nowMs - rec.trackedAtMs > cfg.usageMaxActivationMs) {
      dropRecord(key);
      return { removed: true, cycles: 0 };
    }
    let state;
    try {
      state = rec.probe();
    } catch (_err) {
      counters.probeErrors += 1;
      dropRecord(key);
      return { removed: true, cycles: 0 };
    }
    if (!state || state.alive !== true) {
      dropRecord(key);
      return { removed: true, cycles: 0 };
    }
    const cycles = cyclesSince(rec.lastStartedAtMs, state.startedAtMs, state.durationMs, cfg.usageMinCycleMs);
    if (cycles > 0) rec.lastStartedAtMs = state.startedAtMs;
    if (rec.kind === KIND.LOCAL) return { removed: false, cycles: creditLocal(rec, cycles, nowMs) };
    if (rec.kind === KIND.OFFENSIVE) markCombat(rec, nowMs);
    creditCycles(rec, cycles);
    return { removed: false, cycles };
  }

  function researchable(fact) {
    if (moduleEntry(fact) || chargeEntry(fact)) return true;
    return fact.kind === KIND.OFFENSIVE && Boolean(hullEntry(fact.shipTypeId));
  }

  function onActivation(fact) {
    counters.activations += 1;
    if (cfg.usageEnabled !== true) return refuse("DISABLED");
    if (!isOn()) return refuse("NOT_READY");
    if (!validFact(fact)) return refuse("BAD_FACT");
    if (!researchable(fact)) return refuse("NOT_RESEARCHABLE");
    const nowMs = now();
    const key = `${fact.shipId}:${fact.moduleId}`;
    const previous = records.get(key);
    if (previous) {
      sampleRecord(key, previous, nowMs);
      dropRecord(key);
    }
    if (records.size >= cfg.usageMaxTracked) {
      counters.tracked = records.size;
      return refuse("TRACK_FULL");
    }
    const rec = { characterId: fact.characterId, shipId: fact.shipId, shipTypeId: fact.shipTypeId,
      moduleId: fact.moduleId, typeId: fact.typeId, chargeTypeId: fact.chargeTypeId, bankSize: fact.bankSize,
      kind: fact.kind, lastStartedAtMs: fact.startedAtMs, probe: fact.probe, trackedAtMs: nowMs };
    addRecord(key, rec);
    counters.tracked = records.size;
    if (rec.kind === KIND.LOCAL) {
      creditLocal(rec, 1, nowMs);
    } else {
      if (rec.kind === KIND.OFFENSIVE) markCombat(rec, nowMs);
      creditCycles(rec, 1);
    }
    return { ok: true, tracked: true };
  }

  function creditHull(nowMs) {
    let total = 0;
    for (const [shipId, window] of combat) {
      if (nowMs > window.untilMs) {
        if (!shipRecords.has(shipId)) combat.delete(shipId);
        continue;
      }
      const ms = Math.min(nowMs - window.lastHullMs, 2 * cfg.usageSampleMs);
      window.lastHullMs = nowMs;
      if (ms <= 0) continue;
      const hull = hullEntry(window.shipTypeId);
      const item = hull ? pendingOf(window.characterId, hull) : null;
      if (!item) continue;
      item.hullMs += ms;
      total += ms;
    }
    counters.hullMs += total;
    return total;
  }

  function sample(nowMs) {
    const started = now();
    let cycles = 0;
    let removed = 0;
    if (cfg.usageEnabled === true) {
      for (const pass of [false, true]) {
        for (const [key, rec] of [...records]) {
          if ((rec.kind === KIND.LOCAL) !== pass) continue;
          const outcome = sampleRecord(key, rec, nowMs);
          cycles += outcome.cycles;
          if (outcome.removed) removed += 1;
        }
      }
    }
    const hullMs = cfg.usageEnabled === true ? creditHull(nowMs) : 0;
    counters.tracked = records.size;
    const ms = Math.max(0, now() - started);
    counters.sampleMsMax = Math.max(counters.sampleMsMax, ms);
    return { ok: true, tracked: records.size, cycles, hullMs, removed, ms };
  }

  function wholePoints(item) {
    return {
      module: Math.floor(item.moduleCycles / cfg.usageCyclesPerPoint),
      charge: Math.floor(item.chargeCycles / cfg.usageChargeCyclesPerPoint),
      hull: Math.floor(item.hullMs / cfg.usageHullMsPerPoint),
    };
  }

  function consume(key, item, whole) {
    item.moduleCycles -= whole.module * cfg.usageCyclesPerPoint;
    item.chargeCycles -= whole.charge * cfg.usageChargeCyclesPerPoint;
    item.hullMs -= whole.hull * cfg.usageHullMsPerPoint;
    if (item.moduleCycles === 0 && item.chargeCycles === 0 && item.hullMs === 0) pending.delete(key);
  }

  function flushCharacter(characterId, batch, dayKey) {
    const ids = batch.map((part) => part.item.productTypeId);
    const progress = store.getProgressMany(characterId, ids);
    const day = store.getUsageDay(characterId, dayKey, ids);
    if (!(progress instanceof Map) || !day || day.ok !== true) {
      counters.flushErrors += 1;
      noteError(`progress not read - ${(day && day.reason) || (progress && progress.reason) || "STORE_READ_FAILED"}`);
      return { ok: false, points: 0, capped: 0 };
    }
    let dayCharacter = Number(day.total) || 0;
    const items = [];
    const plans = [];
    for (const part of batch) {
      const { item, want } = part;
      const award = usageAward({ row: progress.get(item.productTypeId) || null,
        entry: catalog.byProduct(item.productTypeId), cfg, want,
        dayType: day.byType.get(item.productTypeId) || 0, dayCharacter });
      dayCharacter += award.add;
      if (award.add > 0) {
        items.push({ productTypeId: item.productTypeId, blueprintTypeId: item.blueprintTypeId, add: award.add });
      }
      plans.push({ part, award });
    }
    if (items.length > 0) {
      const outcome = store.addUsagePoints(characterId, dayKey, items);
      if (!outcome || outcome.ok !== true) {
        counters.flushErrors += 1;
        noteError(`points not saved - ${(outcome && outcome.reason) || "STORE_WRITE_FAILED"}`);
        return { ok: false, points: 0, capped: 0 };
      }
      if (flow) flow.afterGrant(characterId, items, "usage");
    }
    let points = 0;
    let capped = 0;
    for (const { part, award } of plans) {
      consume(part.key, part.item, part.whole);
      points += award.add;
      capped += part.want - award.add;
    }
    return { ok: true, points, capped };
  }

  function flush(nowMs) {
    const result = { ok: true, rows: 0, characters: 0, points: 0, capped: 0, errors: 0 };
    if (cfg.usageEnabled !== true || !isOn()) return result;
    const byCharacter = new Map();
    for (const [key, item] of pending) {
      if (!catalog.byProduct(item.productTypeId)) {
        pending.delete(key);
        continue;
      }
      const whole = wholePoints(item);
      const want = whole.module + whole.charge + whole.hull;
      if (want < 1) {
        if (nowMs - item.touchedAtMs > cfg.usagePendingIdleMs) {
          pending.delete(key);
          counters.pendingExpired += 1;
        }
        continue;
      }
      if (result.rows >= cfg.usageFlushMaxRows) continue;
      result.rows += 1;
      if (!byCharacter.has(item.characterId)) byCharacter.set(item.characterId, []);
      byCharacter.get(item.characterId).push({ key, item, whole, want });
    }
    const dayKey = dayKeyOf(nowMs);
    for (const [characterId, batch] of byCharacter) {
      const outcome = flushCharacter(characterId, batch, dayKey);
      if (!outcome.ok) {
        result.errors += 1;
        continue;
      }
      if (outcome.points > 0) result.characters += 1;
      result.points += outcome.points;
      result.capped += outcome.capped;
    }
    counters.flushes += 1;
    counters.points += result.points;
    counters.capped += result.capped;
    return result;
  }

  function pruneAtStart() {
    const outcome = store.pruneUsageDaily(dayKeyOf(now()) - cfg.usageDailyRetentionDays, cfg.usageDailyPruneBatch);
    if (!outcome || outcome.ok !== true) {
      noteError(`old daily rows not pruned - ${(outcome && outcome.reason) || "STORE_WRITE_FAILED"}`);
      return outcome || { ok: false, reason: "STORE_WRITE_FAILED" };
    }
    if (outcome.removed > 0) log.log(`usage: pruned ${outcome.removed} old daily rows`);
    return outcome;
  }

  return Object.freeze({ onActivation, sample, flush, pruneAtStart });
}

module.exports = { createUsageCounters, createUsageService };
