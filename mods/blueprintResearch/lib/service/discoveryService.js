"use strict";

const { pointsGain } = require("../core/research");
const { KIND, rollDrop } = require("../core/drop");
const { createRng } = require("../core/rng");
const { buildShipMatch } = require("../core/shipMatch");

const SHIP_SCAN = "ship";
const SOURCE_FIT = "fit";
const SOURCE_HULL = "hull";
const CHARGE_CATEGORY_ID = 8;
const SALVAGE_FIX_WARNING = "WARN blueprintDrops salvage copy fix inactive - blueprint copies will not drop";
const NO_KILL = Object.freeze({ consumed: true });

function createScanCounters() {
  return { recorded: 0, points: 0, errors: 0, registrySize: 0, skipped: {} };
}

function createKillCounters() {
  return { contexts: 0, settled: 0, duplicate: 0, ownerMismatch: 0, errors: 0 };
}

function createDropCounters() {
  return { BPC: 0, BPO: 0, unrecorded: 0, none: {}, errors: 0, lockedBpoSkipped: 0, lockedErrors: 0 };
}

function isClaimedRow(row) {
  return Boolean(row) && row.claimedAtMs !== null && row.claimedAtMs !== undefined;
}

function toInt(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) ? numeric : 0;
}

function hasAllowedPrefix(loadoutId, prefixes) {
  if (typeof loadoutId !== "string" || !Array.isArray(prefixes)) return false;
  return prefixes.some((prefix) => typeof prefix === "string" && prefix !== "" && loadoutId.startsWith(prefix));
}

function createDiscoveryService(deps) {
  const { registry, store, catalog, cfg, npc } = deps;
  const counters = deps.counters;
  const logger = deps.log && typeof deps.log.log === "function" ? deps.log : null;
  const isReady = typeof deps.isReady === "function" ? deps.isReady : () => false;
  if (!counters.scan) counters.scan = createScanCounters();
  if (!counters.kill) counters.kill = createKillCounters();
  if (!counters.drop) counters.drop = createDropCounters();
  const scan = counters.scan;
  const kill = counters.kill;
  const drops = counters.drop;
  const items = deps.items || null;
  const flow = deps.flow || null;
  const gate = deps.gate || null;
  const bootId = String(deps.bootId || "");
  const stack = [];
  let errorLogged = false;
  let salvageWarned = false;
  let shipMatch = null;
  let vanillaOff = false;

  function skip(reason) {
    scan.skipped[reason] = (scan.skipped[reason] || 0) + 1;
    return { ok: false, reason };
  }

  function revealedTypeIds(rows) {
    const typeIds = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      const typeId = toInt(Array.isArray(row) ? row[0] : 0);
      if (typeId <= 0) continue;
      if (cfg.scanIncludeCharges !== true && npc.getItemCategoryId(typeId) === CHARGE_CATEGORY_ID) continue;
      typeIds.push(typeId);
    }
    return typeIds;
  }

  function pointItems(characterId, newTypeIds) {
    const items = [];
    for (const typeId of newTypeIds) {
      const entry = catalog.byProduct(typeId);
      if (!entry) continue;
      const row = store.getProgress(characterId, entry.productTypeId);
      if (row && row.ok === false) return row;
      const gain = pointsGain(row, entry, cfg, cfg.scanPoints);
      if (!gain.ok) continue;
      items.push({ productTypeId: entry.productTypeId, blueprintTypeId: entry.blueprintTypeId, add: gain.add,
        source: "scan" });
    }
    return { ok: true, items };
  }

  function vanillaDrift(reason) {
    vanillaOff = true;
    if (logger) logger.log(`discovery: ships of vanilla npcs off - ${reason}`);
    return { ok: false, reason: "VANILLA_DRIFT" };
  }

  function vanillaShipOf(npcTypeId) {
    if (vanillaOff) return { ok: false, reason: "VANILLA_DRIFT" };
    if (shipMatch === null) {
      if (typeof catalog.available === "function" && catalog.available() !== true) {
        return { ok: false, reason: "CATALOG_UNAVAILABLE" };
      }
      const built = buildShipMatch(catalog.sortedByName(), npc.getTypeGraphic, deps.hulls);
      if (!built.ok) return vanillaDrift(built.reason);
      shipMatch = built;
      if (logger && cfg.log === true) {
        logger.log(`discovery: ships of vanilla npcs on - models=${built.size} hulls=${built.hullCount}`);
      }
    }
    const read = npc.getTypeGraphic(npcTypeId);
    if (!read || read.ok !== true) return vanillaDrift((read && read.reason) || "GRAPHIC_READ_FAILED");
    const own = read.published === true ? catalog.byProduct(npcTypeId) : null;
    if (own && own.isShip === true) return { ok: true, typeId: npcTypeId };
    const typeId = read.graphicId > 0 ? shipMatch.shipOf(read.graphicId) : 0;
    return typeId > 0 ? { ok: true, typeId } : { ok: false, reason: "NO_SHIP_MATCH" };
  }

  function onShipScan(args, result) {
    if (!isReady()) return skip("NOT_READY");
    if (cfg.discoveryEnabled !== true) return skip("DISABLED");
    const data = result && result.success === true ? result.data : null;
    if (!data || data.scanKind !== SHIP_SCAN || !Array.isArray(data.payload)) return skip("NOT_SHIP_SCAN");
    const session = args && args.session;
    const characterId = toInt(session && session.characterID);
    if (characterId <= 0) return skip("NO_CHARACTER");
    const callbacks = args && args.callbacks;
    const effectState = args && args.effectState;
    const target = callbacks && typeof callbacks.getEntityByID === "function"
      ? callbacks.getEntityByID(toInt(effectState && effectState.targetID))
      : null;
    if (!target) return skip("NO_TARGET");
    if (target.nativeNpc !== true) return skip("NOT_REAL_FIT");
    const shipId = toInt(target.itemID);
    if (shipId <= 0 || shipId !== toInt(data.payload[0])) return skip("NO_TARGET");
    let reveal;
    let source;
    if (hasAllowedPrefix(npc.getNativeLoadoutId(shipId), cfg.discoveryLoadoutPrefixes)) {
      reveal = { hullTypeId: toInt(target.typeID), typeIds: revealedTypeIds(data.rows) };
      source = SOURCE_FIT;
    } else {
      if (cfg.discoveryVanillaShips !== true) return skip("NOT_REAL_FIT");
      const matched = vanillaShipOf(toInt(target.typeID));
      if (!matched.ok) return skip(matched.reason);
      reveal = { hullTypeId: matched.typeId, typeIds: [] };
      source = SOURCE_HULL;
    }

    const recorded = registry.record(characterId, shipId, reveal);
    scan.recorded += 1;
    scan.registrySize = registry.size();
    const planned = pointItems(characterId, recorded.newTypeIds);
    if (!planned.ok) return skip(planned.reason);
    let points = 0;
    if (planned.items.length > 0) {
      const written = store.addPoints(characterId, planned.items);
      if (!written.ok) return skip("STORE_WRITE_FAILED");
      for (const item of planned.items) points += item.add;
      scan.points += points;
      if (flow) flow.afterGrant(characterId, planned.items, "scan");
    }
    if (logger && cfg.log === true && recorded.newTypeIds.length > 0) {
      logger.log(`scan character=${characterId} ship=${shipId} revealed=${recorded.entry.revealed.size} `
        + `new=${recorded.newTypeIds.length} points=${points} source=${source}`);
    }
    return { ok: true, recorded: true, points };
  }

  function onScanError(err) {
    scan.errors += 1;
    if (errorLogged || !logger) return;
    errorLogged = true;
    const detail = String((err && err.stack) || err);
    logger.log(`scan: handler failed - result passed through unchanged; further errors are only counted: ${detail}`);
  }

  function beginKill(systemID, shipEntity, options) {
    if (!isReady() || cfg.discoveryEnabled !== true) return null;
    const opts = options || {};
    const ownerId = toInt(opts.ownerCharacterID || opts.characterID || opts.killerCharacterID);
    const entityId = toInt(shipEntity && shipEntity.itemID);
    const entry = ownerId > 0 && entityId > 0 ? registry.get(ownerId, entityId) : null;
    if (!entry) {
      stack.push(NO_KILL);
      return NO_KILL;
    }
    const ctx = {
      ownerId,
      entityId,
      npcTypeId: toInt(shipEntity.typeID) || entry.hullTypeId,
      systemId: toInt(systemID),
      scan: entry,
      seed: `${cfg.seedSalt}|${bootId}|${entityId}|${ownerId}`,
      consumed: false,
      drop: null,
      rows: new Map(),
    };
    stack.push(ctx);
    kill.contexts += 1;
    return ctx;
  }

  function endKill(ctx) {
    const at = stack.lastIndexOf(ctx);
    if (at >= 0) stack.splice(at, 1);
  }

  function revealedEntries(ctx) {
    const seen = new Set();
    const list = [];
    for (const typeId of ctx.scan.revealed) {
      const entry = catalog.byProduct(typeId);
      if (!entry || seen.has(entry.productTypeId)) continue;
      seen.add(entry.productTypeId);
      let row = ctx.rows.get(entry.productTypeId);
      if (row === undefined) {
        row = store.getProgress(ctx.ownerId, entry.productTypeId);
        if (row && row.ok === false) return row;
        ctx.rows.set(entry.productTypeId, row);
      }
      list.push({ entry, row });
    }
    return { ok: true, list };
  }

  function withLocks(ownerId, candidates) {
    if (!gate || !gate.active() || candidates.length === 0) return candidates;
    let locks;
    try {
      locks = gate.lockMany(ownerId, candidates.map((c) => c.entry));
    } catch (_err) {
      locks = { ok: false };
    }
    if (!locks.ok) {
      drops.lockedErrors += 1;
      return candidates.map((c) => ({ ...c, locked: true }));
    }
    return candidates.map((c) => {
      const lock = locks.byType.get(c.entry.productTypeId);
      return { ...c, locked: Boolean(lock && lock.locked) };
    });
  }

  function noDrop(reason) {
    drops.none[reason] = (drops.none[reason] || 0) + 1;
  }

  function onLootRoll(entries) {
    const ctx = stack.length > 0 ? stack[stack.length - 1] : null;
    if (!ctx || ctx.consumed) return;
    ctx.consumed = true;
    const revealed = revealedEntries(ctx);
    if (!revealed.ok) {
      drops.errors += 1;
      return;
    }
    const candidates = withLocks(ctx.ownerId, revealed.list.filter((c) => !isClaimedRow(c.row)));
    const salvageFix = items !== null && items.salvageFixActive() === true;
    if (!salvageFix && !salvageWarned && logger) {
      salvageWarned = true;
      logger.log(SALVAGE_FIX_WARNING);
    }
    const rolled = rollDrop({ candidates, cfg, rng: createRng(ctx.seed), salvageFix });
    if (rolled.lockedSkipped > 0) drops.lockedBpoSkipped += rolled.lockedSkipped;
    if (rolled.kind === KIND.NONE) {
      noDrop(rolled.reason);
      return;
    }
    let lootEntry;
    try {
      lootEntry = rolled.kind === KIND.BPC
        ? items.buildBpcEntry(rolled.entry.blueprintTypeId, rolled.runs)
        : items.buildBpoEntry(rolled.entry.blueprintTypeId);
      entries.push(lootEntry);
    } catch (_err) {
      drops.errors += 1;
      return;
    }
    ctx.drop = { kind: rolled.kind, productTypeId: rolled.entry.productTypeId,
      blueprintTypeId: rolled.entry.blueprintTypeId, runs: rolled.runs || null };
  }

  function dropUnrecorded(ctx) {
    if (ctx.drop) drops.unrecorded += 1;
  }

  function finishKill(ctx, result) {
    if (!ctx || ctx === NO_KILL) return { ok: false, reason: "NOT_SETTLED" };
    if (!result || result.success !== true || result.duplicate === true) {
      dropUnrecorded(ctx);
      return { ok: false, reason: "NOT_SETTLED" };
    }
    const wreck = result.data && result.data.wreck;
    const wreckOwner = toInt(wreck && wreck.ownerID);
    if (wreckOwner > 0 && wreckOwner !== ctx.ownerId) {
      kill.ownerMismatch += 1;
      dropUnrecorded(ctx);
      return { ok: false, reason: "OWNER_MISMATCH" };
    }
    const revealed = revealedEntries(ctx);
    if (!revealed.ok) {
      kill.errors += 1;
      dropUnrecorded(ctx);
      return { ok: false, reason: "STORE_READ_FAILED" };
    }
    const points = [];
    for (const { entry, row } of revealed.list) {
      const gain = pointsGain(row, entry, cfg, cfg.killPoints);
      if (gain.ok) points.push({ productTypeId: entry.productTypeId, blueprintTypeId: entry.blueprintTypeId,
        add: gain.add });
    }
    const drop = ctx.drop
      ? { kind: ctx.drop.kind, productTypeId: ctx.drop.productTypeId, blueprintTypeId: ctx.drop.blueprintTypeId }
      : null;
    const recorded = store.recordKill({ killKey: `kill:${bootId}:${ctx.entityId}`, characterId: ctx.ownerId,
      npcEntityId: ctx.entityId, npcTypeId: ctx.npcTypeId, systemId: ctx.systemId, seed: ctx.seed, drop, points });
    if (!recorded.ok) {
      kill.errors += 1;
      dropUnrecorded(ctx);
      return { ok: false, reason: recorded.reason };
    }
    registry.remove(ctx.ownerId, ctx.entityId);
    scan.registrySize = registry.size();
    if (recorded.duplicate) {
      kill.duplicate += 1;
      dropUnrecorded(ctx);
      return { ok: true, duplicate: true };
    }
    kill.settled += 1;
    if (ctx.drop) drops[ctx.drop.kind] += 1;
    if (flow && points.length > 0) flow.afterGrant(ctx.ownerId, points, "kill");
    if (logger && cfg.log === true && ctx.drop) {
      logger.log(`drop ${ctx.drop.kind} character=${ctx.ownerId} npc=${ctx.entityId} `
        + `blueprint=${ctx.drop.blueprintTypeId}${ctx.drop.runs ? ` runs=${ctx.drop.runs}` : ""} `
        + `points=${points.reduce((sum, item) => sum + item.add, 0)}`);
    }
    return { ok: true, duplicate: false, drop: ctx.drop };
  }

  return Object.freeze({ onShipScan, onScanError, beginKill, endKill, onLootRoll, finishKill });
}

module.exports = { createScanCounters, createKillCounters, createDropCounters, createDiscoveryService };
