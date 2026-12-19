"use strict";

const { isClaimed, isStarter, targetPoints, minTargetPoints } = require("../core/research");
const view = require("../core/codexView");
const { researchableIds, buildTreeView, nodeToList } = require("../core/treeView");
const { characterOf, clientLoaded } = require("./probeService");

const CODEX_VIEW = "codex";
const TREE_TAB = "tree";
const RATE_KEYS_MAX = 4096;
const METHODS = Object.freeze({ codex: "GetCodex", claim: "Claim", tree: "GetTree" });

function createCodexCounters() {
  return { opens: 0, pages: 0, claims: 0, claimRefused: 0, rateLimited: 0, errors: 0 };
}

function isFailure(value) {
  return value !== null && typeof value === "object" && value.ok === false;
}

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function createCodexService(deps) {
  const { store, catalog, claimService, cfg } = deps;
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const counters = deps.counters || createCodexCounters();
  const log = deps.log || null;
  const scans = typeof deps.scans === "function" ? deps.scans : () => null;
  const typeName = typeof deps.typeName === "function" ? deps.typeName : () => "";
  const onClaim = typeof deps.onClaim === "function" ? deps.onClaim : () => {};
  const delivery = deps.delivery || null;
  const sendOpen = deps.sendOpen;
  const recipes = typeof deps.recipes === "function" ? deps.recipes : () => null;
  const pathsOf = typeof deps.pathsOf === "function" ? deps.pathsOf : () => [];
  const gate = deps.gate || null;
  const lastCallAt = new Map();

  function treeOn() {
    return cfg.codexTreeEnabled === true;
  }

  function tabAllowed(tab) {
    return view.TABS.includes(tab) && (tab !== TREE_TAB || treeOn());
  }

  function logLine(line) {
    try {
      if (log && cfg.log === true) log.log(line);
    } catch (_err) {
    }
  }

  function catalogReady() {
    return typeof catalog.available !== "function" || catalog.available() === true;
  }

  function rowsFor(characterId, entries) {
    const ids = entries.map((entry) => entry.productTypeId);
    const progress = store.getProgressMany(characterId, ids);
    if (isFailure(progress)) return progress;
    const noPoints = store.getNoPointsMany(characterId, ids);
    if (isFailure(noPoints)) return noPoints;
    const locks = locksOf(characterId, entries);
    if (!locks.ok) return locks;
    return entries.map((entry) => view.toRow(entry, progress.get(entry.productTypeId) || null,
      noPoints.get(entry.productTypeId) || 0, cfg, locks.byType.get(entry.productTypeId) || null));
  }

  function locksOf(characterId, entries) {
    if (!gate) return { ok: true, byType: new Map() };
    return gate.lockMany(characterId, entries);
  }

  function rowsOfStored(characterId, stored) {
    const entries = [];
    for (const row of stored) {
      const entry = catalog.byProduct(row.productTypeId);
      if (entry) entries.push(entry);
    }
    return rowsFor(characterId, entries);
  }

  function summaryOf(characterId) {
    const counted = store.countStates(characterId, minTargetPoints(cfg));
    if (isFailure(counted)) return counted;
    const readyEntries = [];
    for (const candidate of counted.readyCandidates) {
      const entry = catalog.byProduct(candidate.productTypeId);
      if (entry && !isStarter(entry) && candidate.points >= targetPoints(entry, cfg)) readyEntries.push(entry);
    }
    const starters = starterEntries();
    const starterActive = activeCount(characterId, starters);
    if (isFailure(starterActive)) return starterActive;
    let locked = 0;
    if (gate && gate.active() && readyEntries.length > 0) {
      const locks = gate.lockMany(characterId, readyEntries);
      if (!locks.ok) return locks;
      for (const lock of locks.byType.values()) if (lock.locked) locked += 1;
    }
    const ready = readyEntries.length - locked;
    return { open: Math.max(0, counted.active - starterActive - readyEntries.length), ready, claimed: counted.claimed,
      starter: starters.length, tree: treeOn() ? 1 : 0, locked };
  }

  function activeCount(characterId, entries) {
    if (entries.length === 0) return 0;
    const progress = store.getProgressMany(characterId, entries.map((entry) => entry.productTypeId));
    if (isFailure(progress)) return progress;
    let active = 0;
    for (const row of progress.values()) if (!isClaimed(row) && row.points > 0) active += 1;
    return active;
  }

  function starterEntries() {
    return typeof catalog.starterEntries === "function" ? catalog.starterEntries() : [];
  }

  function filteredPage(characterId, page, filter, entries, current) {
    const needle = view.normalizeFilter(filter, cfg.codexFilterMaxChars);
    const matches = needle === "" ? entries : entries.filter((entry) => entry.nameLower.includes(needle));
    const paged = view.pageOf(matches, page, cfg.codexPageSize);
    const rows = rowsFor(characterId, current ? paged.rows.map(current) : paged.rows);
    if (isFailure(rows)) return rows;
    return { rows, hasMore: paged.hasMore, filter: needle };
  }

  function catalogPage(characterId, page, filter) {
    return filteredPage(characterId, page, filter, catalog.sortedByName(),
      (entry) => catalog.byProduct(entry.productTypeId) || entry);
  }

  function starterPage(characterId, page, filter) {
    return filteredPage(characterId, page, filter, starterEntries(), null);
  }

  function storedPage(characterId, page, list) {
    const size = cfg.codexPageSize;
    const stored = list(characterId, size + 1, page * size);
    if (isFailure(stored)) return stored;
    const rows = rowsOfStored(characterId, stored.slice(0, size));
    if (isFailure(rows)) return rows;
    return { rows, hasMore: stored.length > size };
  }

  function scanPage(characterId, page) {
    const registry = scans();
    const recent = registry ? registry.listFor(characterId, cfg.codexScanRowsMax) : [];
    const flat = [];
    for (let index = 0; index < recent.length; index += 1) {
      const seen = new Set();
      for (const typeId of recent[index].typeIds) {
        if (seen.size >= cfg.codexScanTypesMax) break;
        const entry = catalog.byProduct(typeId);
        if (!entry || seen.has(entry.productTypeId)) continue;
        seen.add(entry.productTypeId);
        flat.push({ scan: index, entry });
      }
    }
    const paged = view.pageOf(flat, page, cfg.codexPageSize);
    const unique = [...new Map(paged.rows.map((item) => [item.entry.productTypeId, item.entry])).values()];
    const rows = rowsFor(characterId, unique);
    if (isFailure(rows)) return rows;
    const byType = new Map(rows.map((row) => [row.typeId, row]));
    const groups = [];
    paged.rows.forEach((item, position) => {
      const last = groups[groups.length - 1];
      if (last && last.index === item.scan) {
        last.count += 1;
        return;
      }
      const scan = recent[item.scan];
      groups.push({ index: item.scan, shipId: scan.shipId, hullTypeId: scan.hullTypeId,
        hullName: typeName(scan.hullTypeId) || `type ${scan.hullTypeId}`, atMs: scan.atMs, first: position, count: 1 });
    });
    return { rows: paged.rows.map((item) => byType.get(item.entry.productTypeId)), hasMore: paged.hasMore,
      scans: groups };
  }

  function getCodex(characterId, tab, page, filter) {
    if (!positiveInt(characterId)) return { ok: false, reason: "NO_CHARACTER" };
    if (!tabAllowed(tab)) return { ok: false, reason: "BAD_TAB" };
    if (!Number.isSafeInteger(page) || page < 0 || page > cfg.codexMaxPage) return { ok: false, reason: "BAD_PAGE" };
    if (!catalogReady()) return { ok: false, reason: "CATALOG_UNAVAILABLE" };
    let part;
    if (tab === TREE_TAB) part = { rows: [], hasMore: false };
    else if (tab === "starter") part = starterPage(characterId, page, filter);
    else if (tab === "catalog") part = catalogPage(characterId, page, filter);
    else if (tab === "progress") part = storedPage(characterId, page, store.listInProgress);
    else if (tab === "discovered") part = storedPage(characterId, page, store.listDiscoveries);
    else if (tab === "scans") part = scanPage(characterId, page);
    else part = storedPage(characterId, page, store.listAnalyzed);
    if (isFailure(part)) return { ok: false, reason: "STORE_READ_FAILED" };
    const summary = summaryOf(characterId);
    if (isFailure(summary)) return { ok: false, reason: "STORE_READ_FAILED" };
    return { ok: true, tab, page, hasMore: part.hasMore, rows: part.rows, scans: part.scans || [], summary,
      filter: part.filter || "" };
  }

  function walkOf(productTypeId) {
    const graph = recipes();
    if (graph && typeof graph.walkDown === "function") {
      return graph.walkDown(productTypeId, { maxDepth: cfg.codexTreeMaxDepth, maxNodes: cfg.codexTreeMaxNodes });
    }
    return { nodes: [{ i: 0, parent: -1, typeId: productTypeId, quantity: 1, share: 1, depth: 0, kind: "item" }],
      truncated: false };
  }

  function getTree(characterId, typeId) {
    if (!treeOn()) return { ok: false, reason: "DISABLED" };
    if (!positiveInt(characterId)) return { ok: false, reason: "NO_CHARACTER" };
    if (!catalogReady()) return { ok: false, reason: "CATALOG_UNAVAILABLE" };
    const entry = positiveInt(typeId) ? catalog.resolve(typeId) : null;
    if (!entry) return { ok: false, reason: "NOT_DISCOVERABLE" };
    const walk = walkOf(entry.productTypeId);
    const ids = researchableIds(walk, catalog);
    const gated = gate && gate.active() ? ids.map((id) => catalog.byProduct(id)).filter(Boolean) : [];
    const wanted = gated.length > 0 ? [...new Set([...ids, ...gate.prerequisiteIds(gated)])] : ids;
    const progress = store.getProgressMany(characterId, wanted);
    if (isFailure(progress)) return { ok: false, reason: "STORE_READ_FAILED" };
    const locks = gated.length > 0 ? gate.lockMany(characterId, gated, progress) : { ok: true, byType: new Map() };
    if (!locks.ok) return { ok: false, reason: "STORE_READ_FAILED" };
    const gateView = gated.length > 0
      ? { lockOf: (id) => locks.byType.get(id) || null, needOf: (parentId, childId) => gate.needOf(parentId, childId) }
      : undefined;
    const tree = buildTreeView(walk, catalog, progress, pathsOf, cfg, typeName, gateView);
    return { ok: true, rootTypeId: entry.productTypeId, truncated: tree.truncated, fields: view.TREE_NODE_FIELDS,
      nodes: tree.nodes.map(nodeToList) };
  }

  function claimFromClient(characterId, typeId, session) {
    if (!positiveInt(characterId)) return { ok: false, reason: "NO_CHARACTER" };
    if (!catalogReady()) return { ok: false, reason: "CATALOG_UNAVAILABLE" };
    const entry = positiveInt(typeId) ? catalog.resolve(typeId) : null;
    if (!entry) return { ok: false, reason: "UNKNOWN_TYPE" };
    const result = claimService.claim(characterId, entry.productTypeId, session || null);
    try {
      onClaim(characterId, entry.productTypeId, result);
    } catch (_err) {
    }
    if (!result.ok) {
      const reason = result.reason === "NOT_DISCOVERABLE" ? "UNKNOWN_TYPE" : result.reason;
      return { ok: false, reason, ...(result.reason === "NOT_READY" ? { points: result.points,
        target: result.target } : {}), ...(result.reason === "LOCKED" ? { blockers: view.blockersText(result.blockers) }
        : {}) };
    }
    return { ok: true, receipt: { blueprintTypeId: result.blueprintTypeId, tokenId: result.tokenId,
      duplicate: result.duplicate === true } };
  }

  function throttle(characterId, method) {
    const key = `${characterId}:${method}`;
    const at = now();
    const last = lastCallAt.get(key);
    if (last !== undefined && at - last < cfg.rpcMinIntervalMs) {
      counters.rateLimited += 1;
      return { ok: false, reason: "RATE_LIMITED", retryMs: cfg.rpcMinIntervalMs - (at - last) };
    }
    lastCallAt.delete(key);
    lastCallAt.set(key, at);
    while (lastCallAt.size > RATE_KEYS_MAX) lastCallAt.delete(lastCallAt.keys().next().value);
    return null;
  }

  function toWirePage(result) {
    return {
      ok: true,
      tab: result.tab,
      page: result.page,
      hasMore: result.hasMore,
      pageSize: cfg.codexPageSize,
      filter: result.filter,
      fields: view.CODEX_ROW_FIELDS,
      rows: result.rows.map(view.rowToList),
      scanFields: view.SCAN_FIELDS,
      scans: result.scans.map((scan) => view.scanToList(scan, now())),
      summary: result.summary,
    };
  }

  function rpcGetCodex(session, tab, page, filter) {
    try {
      const characterId = characterOf(session);
      if (!characterId) return { ok: false, reason: "NO_CHARACTER" };
      if (!tabAllowed(tab)) return { ok: false, reason: "BAD_TAB" };
      if (!Number.isSafeInteger(page) || page < 0 || page > cfg.codexMaxPage) return { ok: false, reason: "BAD_PAGE" };
      if (filter !== null && filter !== undefined && typeof filter !== "string") {
        return { ok: false, reason: "BAD_INPUT" };
      }
      const limited = throttle(characterId, METHODS.codex);
      if (limited) return limited;
      const result = getCodex(characterId, tab, page, filter);
      if (!result.ok) {
        counters.errors += 1;
        return result;
      }
      counters.pages += 1;
      return toWirePage(result);
    } catch (_err) {
      counters.errors += 1;
      return { ok: false, reason: "INTERNAL" };
    }
  }

  function rpcGetTree(session, typeId) {
    try {
      const characterId = characterOf(session);
      if (!characterId) return { ok: false, reason: "NO_CHARACTER" };
      if (!treeOn()) return { ok: false, reason: "DISABLED" };
      const limited = throttle(characterId, METHODS.tree);
      if (limited) return limited;
      const result = getTree(characterId, typeId);
      if (!result.ok) {
        counters.errors += 1;
        return result;
      }
      counters.pages += 1;
      return result;
    } catch (_err) {
      counters.errors += 1;
      return { ok: false, reason: "INTERNAL" };
    }
  }

  function rpcClaim(session, typeId) {
    try {
      const characterId = characterOf(session);
      if (!characterId) return { ok: false, reason: "NO_CHARACTER" };
      const limited = throttle(characterId, METHODS.claim);
      if (limited) return limited;
      const result = claimFromClient(characterId, typeId, session);
      const shown = positiveInt(typeId) ? typeId : 0;
      if (result.ok) {
        counters.claims += 1;
        logLine(`codex claim character=${characterId} type=${shown} ok blueprint=${result.receipt.blueprintTypeId} `
          + `duplicate=${result.receipt.duplicate}`);
      } else {
        counters.claimRefused += 1;
        logLine(`codex claim character=${characterId} type=${shown} refused reason=${result.reason}`);
      }
      return result;
    } catch (_err) {
      counters.errors += 1;
      return { ok: false, reason: "INTERNAL" };
    }
  }

  function open(session) {
    if (!characterOf(session)) return { ok: false, reason: "NO_CHARACTER" };
    if (!clientLoaded(delivery, session)) return { ok: false, reason: "CLIENT_NOT_LOADED" };
    const sent = sendOpen(session, { view: CODEX_VIEW, pollMs: cfg.codexPollMs, pageSize: cfg.codexPageSize });
    if (sent && sent.ok) counters.opens += 1;
    return sent;
  }

  return Object.freeze({ getCodex, getTree, claimFromClient, rpcGetCodex, rpcGetTree, rpcClaim, open, counters });
}

module.exports = { CODEX_VIEW, METHODS, createCodexCounters, createCodexService };
