"use strict";

const crypto = require("node:crypto");
const { analysisGain, targetPoints } = require("../core/research");
const { clipBytes } = require("../core/codexView");
const { characterOf, clientLoaded } = require("./probeService");
const { CUSTODY_PREFIX, isFailure, idsOf, createOpsCounters, createGate, createOpsRunner, guardedWith,
  rowsOf } = require("./opsRunner");

const ANALYSIS_VIEW = "analysis";
const BLUEPRINT_CATEGORY_ID = 9;
const CUSTODY_KEY_PREFIX = CUSTODY_PREFIX.analysis;
const QUOTES_MAX = 4096;
const METHODS = Object.freeze({ list: "GetAnalysisItems", quote: "QuoteAnalysis", analyze: "Analyze" });
const ITEM_FIELDS = Object.freeze(["itemId", "typeId", "name", "quantity", "analyzable", "reason"]);
const LINE_FIELDS = Object.freeze(["itemId", "typeId", "blueprintTypeId", "name", "quantity", "gain", "noPointsUsed",
  "pointsBefore", "pointsAfter", "threshold", "bpcDrops", "bpcMax", "ok", "reason"]);

const createAnalysisCounters = createOpsCounters;

function defaultQuoteId(characterId) {
  return `${characterId}:${crypto.randomBytes(8).toString("hex")}`;
}

function blockedOf(cfg) {
  return new Set(Array.isArray(cfg.analysisBlockedSingletonCategoryIds) ? cfg.analysisBlockedSingletonCategoryIds : []);
}

function physicalRefusal(items, blocked, characterId, stationId, item, flag) {
  if (item.ownerId !== characterId || item.locationId !== stationId || item.flagId !== flag) return "NOT_IN_HANGAR";
  if (item.quantity <= 0 || item.categoryId === BLUEPRINT_CATEGORY_ID
    || (item.singleton && blocked.has(item.categoryId))) {
    return "NOT_ANALYZABLE";
  }
  const inside = items.hasContents(item.itemId);
  if (!inside.ok || inside.value) return "NOT_ANALYZABLE";
  return null;
}

function createAnalysisService(deps) {
  const { store, catalog, cfg, items } = deps;
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const counters = deps.counters || createAnalysisCounters();
  const log = deps.log || null;
  const newQuoteId = typeof deps.quoteId === "function" ? deps.quoteId : defaultQuoteId;
  const delivery = deps.delivery || null;
  const sendOpen = deps.sendOpen;
  const runner = deps.runner || createOpsRunner({ store, items, cfg, now, log, flow: deps.flow || null,
    countersOf: () => counters });
  const blocked = blockedOf(cfg);
  const quotes = new Map();

  function logLine(line, always = false) {
    try {
      if (log && (always || cfg.log === true)) log.log(line);
    } catch (_err) {
    }
  }

  function enabled() {
    return cfg.analysisEnabled === true;
  }

  const gate = createGate({ cfg, now, counters, enabled });

  function inspect(characterId, stationId, item, flag) {
    const refused = physicalRefusal(items, blocked, characterId, stationId, item, flag);
    if (refused) return { reason: refused };
    const entry = catalog.byProduct(item.typeId);
    if (!entry) return { reason: "NOT_IN_CATALOG" };
    return { entry };
  }

  function nameOf(item, entry) {
    return clipBytes(entry ? entry.productName : (item && item.name) || `type ${item ? item.typeId : 0}`);
  }

  function emptyLine(itemId, item, reason) {
    return { itemId, typeId: item ? item.typeId : 0, blueprintTypeId: 0, name: item ? nameOf(item, null) : "",
      quantity: item ? item.quantity : 0, gain: 0, noPointsUsed: 0, pointsBefore: 0, pointsAfter: 0, threshold: 0,
      bpcDrops: 0, bpcMax: cfg.bpcLimitPerType, ok: false, reason };
  }

  function priceLines(characterId, stationId, itemIds) {
    const flag = items.hangarFlag();
    const checked = [];
    for (const itemId of itemIds) {
      const found = items.findHangarItem(itemId);
      if (!found.ok) return { failure: found };
      const item = found.item;
      if (!item || item.itemId !== itemId) {
        checked.push({ itemId, line: emptyLine(itemId, null, "NOT_FOUND") });
        continue;
      }
      const verdict = inspect(characterId, stationId, item, flag);
      if (verdict.reason) checked.push({ itemId, line: emptyLine(itemId, item, verdict.reason) });
      else checked.push({ itemId, item, entry: verdict.entry });
    }
    const typeIds = [...new Set(checked.filter((c) => c.entry).map((c) => c.entry.productTypeId))];
    const progress = store.getProgressMany(characterId, typeIds);
    if (isFailure(progress)) return { failure: progress };
    const noPoints = store.getNoPointsMany(characterId, typeIds);
    if (isFailure(noPoints)) return { failure: noPoints };
    const running = new Map();
    const lines = checked.map((c) => {
      if (!c.entry) return c.line;
      const typeId = c.entry.productTypeId;
      const stored = progress.get(typeId) || null;
      let state = running.get(typeId);
      if (!state) {
        state = { row: stored ? { ...stored } : null, stock: noPoints.get(typeId) || 0 };
        running.set(typeId, state);
      }
      const priced = analysisGain(state.row, c.entry, cfg, c.item.quantity, state.stock);
      const line = { itemId: c.itemId, typeId, blueprintTypeId: c.entry.blueprintTypeId, name: nameOf(c.item, c.entry),
        quantity: c.item.quantity, gain: priced.gain, noPointsUsed: priced.noPointsUsed,
        pointsBefore: priced.pointsBefore, pointsAfter: priced.pointsAfter, threshold: targetPoints(c.entry, cfg),
        bpcDrops: stored ? stored.bpcDropped : 0, bpcMax: cfg.bpcLimitPerType, ok: true };
      if (priced.state === "CLAIMED" || priced.state === "READY") return { ...line, ok: false, reason: "ALREADY_COMPLETE" };
      if (priced.tooFew) return { ...line, ok: false, reason: "BELOW_ONE_RUN" };
      state.stock -= priced.noPointsUsed;
      state.row = { ...(state.row || {}), points: priced.pointsBefore + priced.gain, claimedAtMs: null };
      return line;
    });
    return { lines };
  }

  function rememberQuote(quote) {
    quotes.delete(quote.characterId);
    quotes.set(quote.characterId, quote);
    while (quotes.size > QUOTES_MAX) quotes.delete(quotes.keys().next().value);
  }

  function quote(session, itemIds) {
    const opened = gate(session, METHODS.quote);
    if (opened.refused) return opened.refused;
    const ids = idsOf(itemIds);
    if (ids === null) return { ok: false, reason: "BAD_INPUT" };
    if (ids.length === 0) return { ok: false, reason: "EMPTY" };
    if (ids.length > cfg.analysisMaxItems) return { ok: false, reason: "TOO_MANY", max: cfg.analysisMaxItems };
    const priced = priceLines(opened.characterId, opened.stationId, ids);
    if (priced.failure) {
      counters.errors += 1;
      return { ok: false, reason: "STORE_READ_FAILED" };
    }
    const at = now();
    const made = { quoteId: newQuoteId(opened.characterId), characterId: opened.characterId,
      stationId: opened.stationId, itemIds: ids, lines: priced.lines, createdAtMs: at,
      expiresAtMs: at + cfg.analysisQuoteTtlMs, used: false };
    rememberQuote(made);
    counters.quotes += 1;
    return { ok: true, quoteId: made.quoteId, expiresAtMs: made.expiresAtMs, lines: priced.lines };
  }

  function sameLine(a, b) {
    return a.ok === b.ok && a.itemId === b.itemId && a.typeId === b.typeId && a.quantity === b.quantity
      && a.gain === b.gain && a.noPointsUsed === b.noPointsUsed;
  }

  function knownQuote(characterId, quoteId) {
    const held = quotes.get(characterId);
    if (held && held.quoteId === quoteId) return { quote: held };
    const stored = store.countAnalysisOps(quoteId);
    if (isFailure(stored)) return { refused: { ok: false, reason: "STORE_READ_FAILED" } };
    return { refused: { ok: false, reason: stored.count > 0 ? "QUOTE_USED" : "QUOTE_UNKNOWN" } };
  }

  function analyze(session, quoteId) {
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
    const fresh = priceLines(opened.characterId, opened.stationId, held.itemIds);
    if (fresh.failure) {
      counters.errors += 1;
      return { ok: false, reason: "STORE_READ_FAILED" };
    }
    if (fresh.lines.length !== held.lines.length || fresh.lines.some((line, i) => !sameLine(line, held.lines[i]))) {
      counters.stale += 1;
      return { ok: false, reason: "QUOTE_STALE" };
    }
    const ops = held.lines.filter((line) => line.ok).map((line) => {
      const opKey = `${held.quoteId}:${line.itemId}`;
      return { opKey, quoteId: held.quoteId, characterId: opened.characterId, itemId: line.itemId,
        typeId: line.typeId, blueprintTypeId: line.blueprintTypeId, quantity: line.quantity, gain: line.gain,
        noPointsUsed: line.noPointsUsed, custodyKey: `${CUSTODY_KEY_PREFIX}${opKey}` };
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
    logLine(`analysis character=${opened.characterId} quote=${held.quoteId} done=${tally.done} `
      + `aborted=${tally.aborted} pending=${tally.pending} points=${tally.points}`);
    return { ok: true, done: tally.done, aborted: tally.aborted, pending: tally.pending, points: tally.points };
  }

  function listItems(session, page) {
    const opened = gate(session, METHODS.list);
    if (opened.refused) return opened.refused;
    if (!Number.isSafeInteger(page) || page < 0 || page > cfg.codexMaxPage) return { ok: false, reason: "BAD_PAGE" };
    const size = cfg.analysisListMax;
    const listed = items.listHangar(opened.characterId, opened.stationId, (page + 1) * size);
    if (!listed.ok) {
      counters.errors += 1;
      return { ok: false, reason: "ITEM_READ_FAILED" };
    }
    const flag = items.hangarFlag();
    const rows = listed.items.slice(page * size).map((item) => {
      const verdict = inspect(opened.characterId, opened.stationId, item, flag);
      return { itemId: item.itemId, typeId: item.typeId, name: nameOf(item, verdict.entry || null),
        quantity: item.quantity, analyzable: !verdict.reason, ...(verdict.reason ? { reason: verdict.reason } : {}) };
    });
    rows.sort((a, b) => (a.analyzable === b.analyzable ? (a.name < b.name ? -1 : a.name > b.name ? 1 : a.itemId - b.itemId)
      : a.analyzable ? -1 : 1));
    return { ok: true, items: rows, hasMore: listed.hasMore };
  }

  function recoverAtStart() {
    return runner.recoverAtStart();
  }

  const guarded = guardedWith(counters);

  function rpcListItems(session, page) {
    const result = listItems(session, page);
    if (!result.ok) return result;
    return { ok: true, page, hasMore: result.hasMore, fields: ITEM_FIELDS, items: rowsOf(ITEM_FIELDS, result.items) };
  }

  function rpcQuote(session, itemIds) {
    const result = quote(session, itemIds);
    if (!result.ok) return result;
    const total = result.lines.reduce((sum, line) => sum + (line.ok ? line.gain : 0), 0);
    return { ok: true, quoteId: result.quoteId, expiresAtMs: result.expiresAtMs, ttlMs: cfg.analysisQuoteTtlMs,
      total, fields: LINE_FIELDS, lines: rowsOf(LINE_FIELDS, result.lines) };
  }

  function open(session) {
    if (!enabled()) return { ok: false, reason: "DISABLED" };
    if (!characterOf(session)) return { ok: false, reason: "NO_CHARACTER" };
    if (!clientLoaded(delivery, session)) return { ok: false, reason: "CLIENT_NOT_LOADED" };
    return sendOpen(session, { view: ANALYSIS_VIEW, maxItems: cfg.analysisMaxItems,
      minIntervalMs: cfg.rpcMinIntervalMs });
  }

  return Object.freeze({ listItems, quote, analyze, recoverAtStart, open, counters,
    rpcListItems: guarded(rpcListItems), rpcQuote: guarded(rpcQuote), rpcAnalyze: guarded(analyze) });
}

module.exports = { ANALYSIS_VIEW, BLUEPRINT_CATEGORY_ID, CUSTODY_KEY_PREFIX, METHODS, ITEM_FIELDS, LINE_FIELDS,
  createAnalysisCounters, createAnalysisService, blockedOf, physicalRefusal };
