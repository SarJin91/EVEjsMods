"use strict";

const crypto = require("node:crypto");
const { targetPoints, statusOf } = require("../core/research");
const { labInputsFor, labRemaining, labQuoteLine } = require("../core/lab");
const { dayKeyOf } = require("../core/usage");
const { clipBytes } = require("../core/codexView");
const { DAILY_SOURCES, OP_MODE } = require("../store/blueprintResearchStore");
const { characterOf, clientLoaded } = require("./probeService");
const { blockedOf, physicalRefusal } = require("./analysisService");
const { CUSTODY_PREFIX, positiveInt, isFailure, idsOf, createOpsCounters, createGate, createOpsRunner, guardedWith,
  rowsOf } = require("./opsRunner");

const LAB_VIEW = "lab";
const LAB_CUSTODY_KEY_PREFIX = CUSTODY_PREFIX.lab;
const QUOTES_MAX = 4096;
const INPUT_CACHE_MAX = 512;
const LAB_METHODS = Object.freeze({ inputs: "LabInputs", quote: "LabQuote", run: "LabRun" });
const INPUT_FIELDS = Object.freeze(["typeId", "name", "pointsPer100", "rule"]);
const LAB_LINE_FIELDS = Object.freeze(["itemId", "typeId", "name", "quantity", "units", "gain", "ok", "reason"]);
const UNITS_PER_RATE = 100;

function defaultQuoteId(characterId) {
  return `${characterId}:lab:${crypto.randomBytes(8).toString("hex")}`;
}

function createLabService(deps) {
  const { store, catalog, cfg, items } = deps;
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const counters = deps.counters || createOpsCounters();
  const log = deps.log || null;
  const newQuoteId = typeof deps.quoteId === "function" ? deps.quoteId : defaultQuoteId;
  const delivery = deps.delivery || null;
  const sendOpen = deps.sendOpen;
  const recipes = typeof deps.recipes === "function" ? deps.recipes : () => null;
  const typeFacts = typeof deps.typeFacts === "function" ? deps.typeFacts : () => null;
  const groupTypes = typeof deps.groupTypes === "function" ? deps.groupTypes : null;
  const overrides = deps.overrides || {};
  const runner = deps.runner || createOpsRunner({ store, items, cfg, now, log, flow: deps.flow || null,
    countersOf: () => counters });
  const blocked = blockedOf(cfg);
  const quotes = new Map();
  const inputCache = new Map();
  let cachedGraph = null;

  function logLine(line, always = false) {
    try {
      if (log && (always || cfg.log === true)) log.log(line);
    } catch (_err) {
    }
  }

  function enabled() {
    return cfg.labEnabled === true;
  }

  const gate = createGate({ cfg, now, counters, enabled });

  function outputPerRun(typeId) {
    const entry = catalog.byProduct(typeId);
    return entry ? entry.outputPerRun : 1;
  }

  function inputsOf(entry) {
    const graph = recipes();
    if (graph !== cachedGraph) {
      inputCache.clear();
      cachedGraph = graph;
    }
    let held = inputCache.get(entry.productTypeId);
    if (!held) {
      held = labInputsFor(entry, { graph, typeFacts, overrides, groupTypes, outputPerRun }, cfg);
      inputCache.set(entry.productTypeId, held);
      while (inputCache.size > INPUT_CACHE_MAX) inputCache.delete(inputCache.keys().next().value);
    }
    return held;
  }

  function nameOf(typeId, fallback) {
    const entry = catalog.byProduct(typeId);
    if (entry) return clipBytes(entry.productName);
    const facts = typeFacts(typeId);
    return clipBytes((facts && facts.name) || fallback || `type ${typeId}`);
  }

  function targetOf(targetTypeId) {
    if (!positiveInt(targetTypeId)) return { refused: { ok: false, reason: "BAD_INPUT" } };
    const entry = catalog.byProduct(targetTypeId);
    if (!entry) return { refused: { ok: false, reason: "NOT_IN_CATALOG" } };
    return { entry };
  }

  function standing(characterId, entry) {
    const row = store.getProgress(characterId, entry.productTypeId);
    if (isFailure(row)) return { failure: row };
    const day = store.getSourceDay(characterId, dayKeyOf(now()), DAILY_SOURCES.lab, [entry.productTypeId]);
    if (isFailure(day)) return { failure: day };
    const pending = store.getPendingLabGain(characterId, entry.productTypeId);
    if (isFailure(pending)) return { failure: pending };
    return { row, dayType: (day.perType.get(entry.productTypeId) || 0) + pending.perType,
      dayCharacter: day.total + pending.total, pendingType: pending.perType };
  }

  function inputs(session, targetTypeId, page) {
    const opened = gate(session, LAB_METHODS.inputs);
    if (opened.refused) return opened.refused;
    if (!Number.isSafeInteger(page) || page < 0 || page > cfg.codexMaxPage) return { ok: false, reason: "BAD_PAGE" };
    const target = targetOf(targetTypeId);
    if (target.refused) return target.refused;
    const entry = target.entry;
    const stand = standing(opened.characterId, entry);
    if (stand.failure) {
      counters.errors += 1;
      return { ok: false, reason: "STORE_READ_FAILED" };
    }
    const status = statusOf(stand.row, entry, cfg);
    const list = [...inputsOf(entry)].map(([typeId, input]) => ({ typeId, pointsPerUnit: input.pointsPerUnit,
      rule: input.rule }));
    list.sort((a, b) => b.pointsPerUnit - a.pointsPerUnit || a.typeId - b.typeId);
    const size = cfg.labInputsPageSize;
    const rows = list.slice(page * size, (page + 1) * size).map((input) => ({ ...input,
      name: nameOf(input.typeId), pointsPer100: Math.round(input.pointsPerUnit * UNITS_PER_RATE) }));
    return { ok: true, target: { typeId: entry.productTypeId, name: clipBytes(entry.productName), points: status.points,
      threshold: targetPoints(entry, cfg), state: status.state, today: stand.dayType,
      dailyMax: cfg.labDailyPointsPerType, todayCharacter: stand.dayCharacter,
      dailyCharacterMax: cfg.labDailyPointsPerCharacter }, inputs: rows, hasMore: list.length > (page + 1) * size,
      total: list.length };
  }

  function emptyLine(itemId, item, reason) {
    return { itemId, typeId: item ? item.typeId : 0, name: item ? nameOf(item.typeId, item.name) : "",
      quantity: item ? item.quantity : 0, units: 0, gain: 0, ok: false, reason };
  }

  function priceLines(characterId, stationId, entry, itemIds) {
    const stand = standing(characterId, entry);
    if (stand.failure) return { failure: stand.failure };
    const accepted = inputsOf(entry);
    const flag = items.hangarFlag();
    const running = { points: (stand.row ? stand.row.points : 0) + stand.pendingType, dayType: stand.dayType,
      dayCharacter: stand.dayCharacter };
    const lines = [];
    for (const itemId of itemIds) {
      const found = items.findHangarItem(itemId);
      if (!found.ok) return { failure: found };
      const item = found.item;
      if (!item || item.itemId !== itemId) {
        lines.push(emptyLine(itemId, null, "NOT_FOUND"));
        continue;
      }
      const refused = physicalRefusal(items, blocked, characterId, stationId, item, flag);
      if (refused) {
        lines.push(emptyLine(itemId, item, refused));
        continue;
      }
      if (item.typeId === entry.productTypeId) {
        lines.push(emptyLine(itemId, item, "USE_ANALYSIS"));
        continue;
      }
      const row = stand.row ? { ...stand.row, points: running.points } : (running.points > 0
        ? { points: running.points, claimedAtMs: null } : null);
      const state = labRemaining({ row, entry, cfg, dayType: running.dayType, dayCharacter: running.dayCharacter });
      const priced = labQuoteLine(accepted.get(item.typeId), item.quantity, state);
      if (priced.reason) {
        lines.push(emptyLine(itemId, item, priced.reason));
        continue;
      }
      running.points += priced.gain;
      running.dayType += priced.gain;
      running.dayCharacter += priced.gain;
      lines.push({ itemId, typeId: item.typeId, name: nameOf(item.typeId, item.name), quantity: item.quantity,
        units: priced.units, gain: priced.gain, ok: true });
    }
    return { lines };
  }

  function rememberQuote(quote) {
    quotes.delete(quote.characterId);
    quotes.set(quote.characterId, quote);
    while (quotes.size > QUOTES_MAX) quotes.delete(quotes.keys().next().value);
  }

  function quote(session, targetTypeId, itemIds) {
    const opened = gate(session, LAB_METHODS.quote);
    if (opened.refused) return opened.refused;
    const target = targetOf(targetTypeId);
    if (target.refused) return target.refused;
    const ids = idsOf(itemIds);
    if (ids === null) return { ok: false, reason: "BAD_INPUT" };
    if (ids.length === 0) return { ok: false, reason: "EMPTY" };
    if (ids.length > cfg.labMaxItems) return { ok: false, reason: "TOO_MANY", max: cfg.labMaxItems };
    const priced = priceLines(opened.characterId, opened.stationId, target.entry, ids);
    if (priced.failure) {
      counters.errors += 1;
      return { ok: false, reason: "STORE_READ_FAILED" };
    }
    const at = now();
    const made = { quoteId: newQuoteId(opened.characterId), characterId: opened.characterId,
      stationId: opened.stationId, entry: target.entry, itemIds: ids, lines: priced.lines, createdAtMs: at,
      expiresAtMs: at + cfg.labQuoteTtlMs, used: false };
    rememberQuote(made);
    counters.quotes += 1;
    return { ok: true, quoteId: made.quoteId, expiresAtMs: made.expiresAtMs, targetTypeId: target.entry.productTypeId,
      lines: priced.lines };
  }

  function sameLine(a, b) {
    return a.ok === b.ok && a.itemId === b.itemId && a.typeId === b.typeId && a.quantity === b.quantity
      && a.units === b.units && a.gain === b.gain;
  }

  function knownQuote(characterId, quoteId) {
    const held = quotes.get(characterId);
    if (held && held.quoteId === quoteId) return { quote: held };
    const stored = store.countAnalysisOps(quoteId);
    if (isFailure(stored)) return { refused: { ok: false, reason: "STORE_READ_FAILED" } };
    return { refused: { ok: false, reason: stored.count > 0 ? "QUOTE_USED" : "QUOTE_UNKNOWN" } };
  }

  function run(session, quoteId) {
    const opened = gate(session, null);
    if (opened.refused) return opened.refused;
    if (typeof quoteId !== "string" || quoteId === "") return { ok: false, reason: "QUOTE_UNKNOWN" };
    const known = knownQuote(opened.characterId, quoteId);
    if (known.refused) return known.refused;
    const held = known.quote;
    if (held.used) return { ok: false, reason: "QUOTE_USED" };
    if (now() > held.expiresAtMs) return { ok: false, reason: "QUOTE_EXPIRED" };
    if (held.stationId !== opened.stationId) {
      counters.stale += 1;
      return { ok: false, reason: "QUOTE_STALE" };
    }
    const fresh = priceLines(opened.characterId, opened.stationId, held.entry, held.itemIds);
    if (fresh.failure) {
      counters.errors += 1;
      return { ok: false, reason: "STORE_READ_FAILED" };
    }
    if (fresh.lines.length !== held.lines.length || fresh.lines.some((line, i) => !sameLine(line, held.lines[i]))) {
      counters.stale += 1;
      return { ok: false, reason: "QUOTE_STALE" };
    }
    const entry = held.entry;
    const ops = held.lines.filter((line) => line.ok).map((line) => {
      const opKey = `${held.quoteId}:${line.itemId}`;
      return { opKey, quoteId: held.quoteId, characterId: opened.characterId, itemId: line.itemId,
        typeId: line.typeId, blueprintTypeId: entry.blueprintTypeId, quantity: line.units, gain: line.gain,
        noPointsUsed: 0, custodyKey: `${LAB_CUSTODY_KEY_PREFIX}${opKey}`, mode: OP_MODE.LAB,
        targetTypeId: entry.productTypeId, targetBlueprintTypeId: entry.blueprintTypeId };
    });
    if (ops.length === 0) return { ok: false, reason: "EMPTY" };
    held.used = true;
    const inserted = store.insertAnalysisOps(ops);
    if (!inserted.ok) {
      counters.errors += 1;
      return { ok: false, reason: "STORE_WRITE_FAILED" };
    }
    const tally = runner.execute(session, opened, ops);
    counters.executed += 1;
    logLine(`lab character=${opened.characterId} target=${entry.productTypeId} quote=${held.quoteId} `
      + `done=${tally.done} aborted=${tally.aborted} pending=${tally.pending} points=${tally.points}`);
    return { ok: true, done: tally.done, aborted: tally.aborted, pending: tally.pending, points: tally.points };
  }

  const guarded = guardedWith(counters);

  function rpcInputs(session, targetTypeId, page) {
    const result = inputs(session, targetTypeId, page);
    if (!result.ok) return result;
    return { ok: true, page, hasMore: result.hasMore, total: result.total, target: result.target,
      fields: INPUT_FIELDS, inputs: rowsOf(INPUT_FIELDS, result.inputs) };
  }

  function rpcQuote(session, targetTypeId, itemIds) {
    const result = quote(session, targetTypeId, itemIds);
    if (!result.ok) return result;
    const total = result.lines.reduce((sum, line) => sum + (line.ok ? line.gain : 0), 0);
    return { ok: true, quoteId: result.quoteId, expiresAtMs: result.expiresAtMs, ttlMs: cfg.labQuoteTtlMs,
      targetTypeId: result.targetTypeId, total, fields: LAB_LINE_FIELDS, lines: rowsOf(LAB_LINE_FIELDS, result.lines) };
  }

  function open(session, targetTypeId) {
    if (!enabled()) return { ok: false, reason: "DISABLED" };
    if (!characterOf(session)) return { ok: false, reason: "NO_CHARACTER" };
    if (!clientLoaded(delivery, session)) return { ok: false, reason: "CLIENT_NOT_LOADED" };
    return sendOpen(session, { view: LAB_VIEW, target: positiveInt(targetTypeId) ? targetTypeId : 0,
      maxItems: cfg.labMaxItems, minIntervalMs: cfg.rpcMinIntervalMs });
  }

  return Object.freeze({ inputs, quote, run, open, counters, rpcInputs: guarded(rpcInputs),
    rpcQuote: guarded(rpcQuote), rpcRun: guarded(run) });
}

module.exports = { LAB_VIEW, LAB_CUSTODY_KEY_PREFIX, LAB_METHODS, INPUT_FIELDS, LAB_LINE_FIELDS, createLabService };
