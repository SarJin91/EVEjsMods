"use strict";

const fs = require("node:fs");
const path = require("node:path");

const SCHEMA_VERSION = 6;
const MEMORY_PATH = ":memory:";
const SOURCES = Object.freeze({ scan: "scan", kill: "kill", debug: "debug", analysis: "analysis", usage: "usage",
  flow: "flow", lab: "lab" });
const OP_MODE = Object.freeze({ ANALYSIS: "analysis", LAB: "lab" });
const DAILY_SOURCES = Object.freeze({ flow: "flow", lab: "lab", grant: "grant" });
const OP_STATE = Object.freeze({ PENDING: "PENDING", DONE: "DONE", ABORTED: "ABORTED" });
const ABORT_REASON_MAX_CHARS = 120;
const NO_POINTS_SOURCES = Object.freeze({ market: "market", industry: "industry" });
const DROP_KINDS = Object.freeze({ BPC: "BPC", BPO: "BPO" });

function createV1(db, nowMs) {
  db.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE progress (
      character_id INTEGER NOT NULL, product_type_id INTEGER NOT NULL, blueprint_type_id INTEGER NOT NULL,
      points INTEGER NOT NULL DEFAULT 0 CHECK (points >= 0),
      points_scan INTEGER NOT NULL DEFAULT 0, points_kill INTEGER NOT NULL DEFAULT 0,
      bpc_dropped INTEGER NOT NULL DEFAULT 0 CHECK (bpc_dropped >= 0),
      bpo_dropped INTEGER NOT NULL DEFAULT 0 CHECK (bpo_dropped >= 0),
      claimed_at_ms INTEGER, claim_token_id INTEGER,
      version INTEGER NOT NULL DEFAULT 1, updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (character_id, product_type_id));
    CREATE TABLE kills (
      kill_key TEXT PRIMARY KEY, character_id INTEGER NOT NULL, npc_entity_id INTEGER NOT NULL,
      npc_type_id INTEGER NOT NULL, system_id INTEGER NOT NULL, seed TEXT NOT NULL,
      drop_kind TEXT NOT NULL CHECK (drop_kind IN ('NONE','BPC','BPO')),
      drop_product_type_id INTEGER, drop_blueprint_type_id INTEGER, points_awarded INTEGER NOT NULL,
      created_at_ms INTEGER NOT NULL);
    CREATE INDEX kills_by_character ON kills (character_id, created_at_ms);
  `);
  db.prepare("INSERT INTO meta (key, value) VALUES ('created_at_ms', ?), ('boot_count', '0')").run(String(nowMs));
}

function createV2(db) {
  db.exec(`
    CREATE TABLE no_points (
      character_id INTEGER NOT NULL, product_type_id INTEGER NOT NULL,
      stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
      bought INTEGER NOT NULL DEFAULT 0 CHECK (bought >= 0),
      built INTEGER NOT NULL DEFAULT 0 CHECK (built >= 0),
      version INTEGER NOT NULL DEFAULT 1, updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (character_id, product_type_id));
    CREATE TABLE no_points_events (
      event_key TEXT PRIMARY KEY, character_id INTEGER NOT NULL, product_type_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      source TEXT NOT NULL CHECK (source IN ('market','industry')), created_at_ms INTEGER NOT NULL);
    CREATE INDEX no_points_events_by_time ON no_points_events (created_at_ms);
  `);
}

function createV3(db) {
  db.exec(`
    ALTER TABLE progress ADD COLUMN points_analysis INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE analysis_ops (
      op_key TEXT PRIMARY KEY,
      quote_id TEXT NOT NULL, character_id INTEGER NOT NULL, item_id INTEGER NOT NULL,
      type_id INTEGER NOT NULL, blueprint_type_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0), gain INTEGER NOT NULL CHECK (gain >= 0),
      no_points_used INTEGER NOT NULL CHECK (no_points_used >= 0),
      state TEXT NOT NULL CHECK (state IN ('PENDING','DONE','ABORTED')), abort_reason TEXT,
      custody_key TEXT NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
    CREATE INDEX analysis_ops_pending ON analysis_ops (state, created_at_ms);
    CREATE INDEX analysis_ops_by_quote ON analysis_ops (quote_id);
  `);
}

function createV4(db) {
  db.exec(`
    ALTER TABLE progress ADD COLUMN points_usage INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE usage_daily (
      character_id INTEGER NOT NULL, day_key INTEGER NOT NULL, product_type_id INTEGER NOT NULL,
      points INTEGER NOT NULL CHECK (points >= 0),
      PRIMARY KEY (character_id, day_key, product_type_id));
    CREATE INDEX usage_daily_by_day ON usage_daily (day_key);
  `);
}

function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((info) => info.name === column);
}

function createV5(db) {
  if (!hasColumn(db, "progress", "points_flow")) {
    db.exec("ALTER TABLE progress ADD COLUMN points_flow INTEGER NOT NULL DEFAULT 0");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS daily_points (
      character_id INTEGER NOT NULL, day_key INTEGER NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('flow','lab','grant')),
      product_type_id INTEGER NOT NULL, points INTEGER NOT NULL CHECK (points >= 0),
      PRIMARY KEY (character_id, day_key, source, product_type_id));
    CREATE INDEX IF NOT EXISTS daily_points_by_day ON daily_points (day_key);
  `);
}

function createV6(db) {
  if (!hasColumn(db, "progress", "points_lab")) {
    db.exec("ALTER TABLE progress ADD COLUMN points_lab INTEGER NOT NULL DEFAULT 0");
  }
  if (!hasColumn(db, "analysis_ops", "mode")) {
    db.exec(`ALTER TABLE analysis_ops ADD COLUMN mode TEXT NOT NULL DEFAULT 'analysis'
      CHECK (mode IN ('analysis','lab'))`);
  }
  if (!hasColumn(db, "analysis_ops", "target_type_id")) {
    db.exec("ALTER TABLE analysis_ops ADD COLUMN target_type_id INTEGER");
  }
  if (!hasColumn(db, "analysis_ops", "target_blueprint_type_id")) {
    db.exec("ALTER TABLE analysis_ops ADD COLUMN target_blueprint_type_id INTEGER");
  }
}

const MIGRATIONS = Object.freeze({ 1: createV1, 2: createV2, 3: createV3, 4: createV4, 5: createV5, 6: createV6 });

function messageOf(err) {
  return String((err && err.message) || err);
}

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function badInput(detail) {
  const err = new Error(detail);
  err.blueprintResearchBadInput = true;
  return err;
}

function failure(err, reason) {
  if (err && err.blueprintResearchBadInput === true) return { ok: false, reason: "BAD_INPUT", detail: messageOf(err) };
  return { ok: false, reason, detail: messageOf(err) };
}

function rowOf(raw) {
  if (!raw) return null;
  return {
    characterId: raw.character_id,
    productTypeId: raw.product_type_id,
    blueprintTypeId: raw.blueprint_type_id,
    points: raw.points,
    pointsScan: raw.points_scan,
    pointsKill: raw.points_kill,
    pointsAnalysis: raw.points_analysis || 0,
    pointsUsage: raw.points_usage || 0,
    pointsFlow: raw.points_flow || 0,
    pointsLab: raw.points_lab || 0,
    bpcDropped: raw.bpc_dropped,
    bpoDropped: raw.bpo_dropped,
    claimedAtMs: raw.claimed_at_ms,
    claimTokenId: raw.claim_token_id,
    version: raw.version,
    updatedAtMs: raw.updated_at_ms,
  };
}

function migrate(db, fromVersion, nowMs) {
  for (let version = fromVersion + 1; version <= SCHEMA_VERSION; version += 1) {
    db.transaction(() => {
      MIGRATIONS[version](db, nowMs);
      db.pragma(`user_version = ${version}`);
    })();
  }
}

function prepareStatements(db) {
  return {
    get: db.prepare("SELECT * FROM progress WHERE character_id = ? AND product_type_id = ?"),
    list: db.prepare(`SELECT * FROM progress WHERE character_id = ?
      ORDER BY (claimed_at_ms IS NOT NULL), points DESC, product_type_id LIMIT ? OFFSET ?`),
    addPoints: db.prepare(`INSERT INTO progress
        (character_id, product_type_id, blueprint_type_id, points, points_scan, points_kill, points_analysis,
         points_usage, points_flow, points_lab, updated_at_ms)
      VALUES (@characterId, @productTypeId, @blueprintTypeId, @add, @scan, @kill, @analysis, @usage, @flow, @lab,
        @now)
      ON CONFLICT (character_id, product_type_id) DO UPDATE SET
        points = points + excluded.points,
        points_scan = points_scan + excluded.points_scan,
        points_kill = points_kill + excluded.points_kill,
        points_analysis = points_analysis + excluded.points_analysis,
        points_usage = points_usage + excluded.points_usage,
        points_flow = points_flow + excluded.points_flow,
        points_lab = points_lab + excluded.points_lab,
        version = version + 1,
        updated_at_ms = excluded.updated_at_ms
      WHERE claimed_at_ms IS NULL`),
    addDrop: db.prepare(`INSERT INTO progress
        (character_id, product_type_id, blueprint_type_id, bpc_dropped, bpo_dropped, updated_at_ms)
      VALUES (@characterId, @productTypeId, @blueprintTypeId, @bpc, @bpo, @now)
      ON CONFLICT (character_id, product_type_id) DO UPDATE SET
        bpc_dropped = bpc_dropped + excluded.bpc_dropped,
        bpo_dropped = bpo_dropped + excluded.bpo_dropped,
        version = version + 1,
        updated_at_ms = excluded.updated_at_ms
      WHERE claimed_at_ms IS NULL`),
    insertKill: db.prepare(`INSERT INTO kills
        (kill_key, character_id, npc_entity_id, npc_type_id, system_id, seed, drop_kind,
         drop_product_type_id, drop_blueprint_type_id, points_awarded, created_at_ms)
      VALUES (@killKey, @characterId, @npcEntityId, @npcTypeId, @systemId, @seed, @dropKind,
         @dropProductTypeId, @dropBlueprintTypeId, @pointsAwarded, @now)
      ON CONFLICT (kill_key) DO NOTHING`),
    markClaimed: db.prepare(`UPDATE progress SET claimed_at_ms = ?, claim_token_id = ?, version = version + 1,
        updated_at_ms = ?
      WHERE character_id = ? AND product_type_id = ? AND claimed_at_ms IS NULL`),
    bumpBoot: db.prepare("UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'boot_count'"),
    insertNoPointsEvent: db.prepare(`INSERT INTO no_points_events
        (event_key, character_id, product_type_id, quantity, source, created_at_ms)
      VALUES (@eventKey, @characterId, @productTypeId, @quantity, @source, @now)
      ON CONFLICT (event_key) DO NOTHING`),
    addNoPoints: db.prepare(`INSERT INTO no_points
        (character_id, product_type_id, stock, bought, built, updated_at_ms)
      VALUES (@characterId, @productTypeId, @quantity, @bought, @built, @now)
      ON CONFLICT (character_id, product_type_id) DO UPDATE SET
        stock = stock + excluded.stock,
        bought = bought + excluded.bought,
        built = built + excluded.built,
        version = version + 1,
        updated_at_ms = excluded.updated_at_ms`),
    getNoPoints: db.prepare(`SELECT stock, bought, built FROM no_points
      WHERE character_id = ? AND product_type_id = ?`),
    pruneNoPointsEvents: db.prepare(`DELETE FROM no_points_events WHERE rowid IN (
      SELECT rowid FROM no_points_events WHERE created_at_ms < ? ORDER BY created_at_ms LIMIT ?)`),
    listInProgress: db.prepare(`SELECT * FROM progress
      WHERE character_id = ? AND claimed_at_ms IS NULL AND points > 0
      ORDER BY points DESC, product_type_id LIMIT ? OFFSET ?`),
    listDiscoveries: db.prepare(`SELECT * FROM progress
      WHERE character_id = ? AND (claimed_at_ms IS NOT NULL OR bpc_dropped > 0 OR bpo_dropped > 0)
      ORDER BY (claimed_at_ms IS NULL), claimed_at_ms DESC, updated_at_ms DESC, product_type_id LIMIT ? OFFSET ?`),
    countStates: db.prepare(`SELECT COALESCE(SUM(claimed_at_ms IS NOT NULL), 0) AS claimed,
        COALESCE(SUM(claimed_at_ms IS NULL AND points > 0), 0) AS active
      FROM progress WHERE character_id = ?`),
    readyCandidates: db.prepare(`SELECT product_type_id, points FROM progress
      WHERE character_id = ? AND claimed_at_ms IS NULL AND points >= ?`),
    listAnalyzed: db.prepare(`SELECT * FROM progress WHERE character_id = ? AND points_analysis > 0
      ORDER BY points_analysis DESC, product_type_id LIMIT ? OFFSET ?`),
    insertOp: db.prepare(`INSERT INTO analysis_ops
        (op_key, quote_id, character_id, item_id, type_id, blueprint_type_id, quantity, gain, no_points_used, state,
         custody_key, created_at_ms, updated_at_ms, mode, target_type_id, target_blueprint_type_id)
      VALUES (@opKey, @quoteId, @characterId, @itemId, @typeId, @blueprintTypeId, @quantity, @gain, @noPointsUsed,
         'PENDING', @custodyKey, @now, @now, @mode, @targetTypeId, @targetBlueprintTypeId)`),
    getOp: db.prepare("SELECT * FROM analysis_ops WHERE op_key = ?"),
    closeOp: db.prepare(`UPDATE analysis_ops SET state = ?, abort_reason = ?, updated_at_ms = ?
      WHERE op_key = ? AND state = 'PENDING'`),
    takeNoPoints: db.prepare(`UPDATE no_points SET stock = stock - ?, version = version + 1, updated_at_ms = ?
      WHERE character_id = ? AND product_type_id = ? AND stock >= ?`),
    clearNoPoints: db.prepare(`UPDATE no_points SET stock = 0, version = version + 1, updated_at_ms = ?
      WHERE character_id = ? AND product_type_id = ?`),
    listPendingOps: db.prepare(`SELECT * FROM analysis_ops WHERE state = 'PENDING'
      ORDER BY (updated_at_ms > created_at_ms), updated_at_ms, created_at_ms, op_key LIMIT ?`),
    deferOp: db.prepare(`UPDATE analysis_ops SET updated_at_ms = MAX(?, updated_at_ms + 1)
      WHERE op_key = ? AND state = 'PENDING'`),
    countOpsByQuote: db.prepare("SELECT COUNT(*) AS n FROM analysis_ops WHERE quote_id = ?"),
    pendingLabGain: db.prepare(`SELECT COALESCE(SUM(gain), 0) AS total,
      COALESCE(SUM(CASE WHEN target_type_id = ? THEN gain ELSE 0 END), 0) AS per_type FROM analysis_ops
      WHERE state = 'PENDING' AND mode = 'lab' AND character_id = ?`),
    usageDayTotal: db.prepare(`SELECT COALESCE(SUM(points), 0) AS total FROM usage_daily
      WHERE character_id = ? AND day_key = ?`),
    addUsageDay: db.prepare(`INSERT INTO usage_daily (character_id, day_key, product_type_id, points)
      VALUES (?, ?, ?, ?)
      ON CONFLICT (character_id, day_key, product_type_id) DO UPDATE SET points = points + excluded.points`),
    pruneUsageDaily: db.prepare(`DELETE FROM usage_daily WHERE rowid IN (
      SELECT rowid FROM usage_daily WHERE day_key < ? ORDER BY day_key LIMIT ?)`),
    sourceDayTotal: db.prepare(`SELECT COALESCE(SUM(points), 0) AS total FROM daily_points
      WHERE character_id = ? AND day_key = ? AND source = ?`),
    addSourceDay: db.prepare(`INSERT INTO daily_points (character_id, day_key, source, product_type_id, points)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (character_id, day_key, source, product_type_id) DO UPDATE SET points = points + excluded.points`),
    pruneDailyPoints: db.prepare(`DELETE FROM daily_points WHERE rowid IN (
      SELECT rowid FROM daily_points WHERE day_key < ? ORDER BY day_key LIMIT ?)`),
  };
}

function idList(ids) {
  if (!Array.isArray(ids)) throw badInput("type id list is required");
  const unique = [...new Set(ids)];
  if (unique.some((id) => !positiveInt(id))) throw badInput("type ids must be positive integers");
  return unique;
}

function placeholders(count) {
  return new Array(count).fill("?").join(", ");
}

function checkPointItem(item, sourceRequired) {
  if (!item || !positiveInt(item.productTypeId) || !positiveInt(item.blueprintTypeId) || !positiveInt(item.add)) {
    throw badInput("points item needs positive integer productTypeId, blueprintTypeId and add");
  }
  if (sourceRequired && !Object.prototype.hasOwnProperty.call(SOURCES, item.source)) {
    throw badInput(`unknown points source ${item.source}`);
  }
}

function createBlueprintResearchStore(db, now) {
  const st = prepareStatements(db);
  let closed = false;

  function applyPoint(characterId, item, source) {
    return st.addPoints.run({
      characterId,
      productTypeId: item.productTypeId,
      blueprintTypeId: item.blueprintTypeId,
      add: item.add,
      scan: source === SOURCES.scan ? item.add : 0,
      kill: source === SOURCES.kill ? item.add : 0,
      analysis: source === SOURCES.analysis ? item.add : 0,
      usage: source === SOURCES.usage ? item.add : 0,
      flow: source === SOURCES.flow ? item.add : 0,
      lab: source === SOURCES.lab ? item.add : 0,
      now: now(),
    }).changes;
  }

  function applyPoints(characterId, items, sourceOf) {
    let changed = 0;
    for (const item of items) changed += applyPoint(characterId, item, sourceOf(item));
    return changed;
  }

  function getProgress(characterId, productTypeId) {
    try {
      return rowOf(st.get.get(characterId, productTypeId));
    } catch (err) {
      return failure(err, "STORE_READ_FAILED");
    }
  }

  function listProgress(characterId, options = {}) {
    try {
      const limit = Number.isSafeInteger(options.limit) && options.limit > 0 ? options.limit : 1;
      const offset = Number.isSafeInteger(options.offset) && options.offset > 0 ? options.offset : 0;
      return st.list.all(characterId, limit, offset).map(rowOf);
    } catch (err) {
      return failure(err, "STORE_READ_FAILED");
    }
  }

  function addPoints(characterId, items) {
    try {
      if (!positiveInt(characterId) || !Array.isArray(items)) throw badInput("characterId and items are required");
      for (const item of items) checkPointItem(item, true);
      const changed = db.transaction(() => applyPoints(characterId, items, (item) => item.source))();
      return { ok: true, changed };
    } catch (err) {
      return failure(err, "STORE_WRITE_FAILED");
    }
  }

  function recordKill(kill) {
    try {
      const k = kill || {};
      if (typeof k.killKey !== "string" || k.killKey === "" || !positiveInt(k.characterId)) {
        throw badInput("killKey and characterId are required");
      }
      const points = Array.isArray(k.points) ? k.points : [];
      for (const item of points) checkPointItem(item, false);
      const drop = k.drop || null;
      if (drop && (!Object.prototype.hasOwnProperty.call(DROP_KINDS, drop.kind)
        || !positiveInt(drop.productTypeId) || !positiveInt(drop.blueprintTypeId))) {
        throw badInput("drop needs kind BPC or BPO and positive type ids");
      }
      const duplicate = db.transaction(() => {
        const inserted = st.insertKill.run({
          killKey: k.killKey,
          characterId: k.characterId,
          npcEntityId: Number(k.npcEntityId) || 0,
          npcTypeId: Number(k.npcTypeId) || 0,
          systemId: Number(k.systemId) || 0,
          seed: String(k.seed === undefined || k.seed === null ? "" : k.seed),
          dropKind: drop ? drop.kind : "NONE",
          dropProductTypeId: drop ? drop.productTypeId : null,
          dropBlueprintTypeId: drop ? drop.blueprintTypeId : null,
          pointsAwarded: points.reduce((sum, item) => sum + item.add, 0),
          now: now(),
        });
        if (inserted.changes === 0) return true;
        applyPoints(k.characterId, points, () => SOURCES.kill);
        if (drop) {
          st.addDrop.run({
            characterId: k.characterId,
            productTypeId: drop.productTypeId,
            blueprintTypeId: drop.blueprintTypeId,
            bpc: drop.kind === DROP_KINDS.BPC ? 1 : 0,
            bpo: drop.kind === DROP_KINDS.BPO ? 1 : 0,
            now: now(),
          });
        }
        return false;
      })();
      return { ok: true, duplicate };
    } catch (err) {
      return failure(err, "STORE_WRITE_FAILED");
    }
  }

  function markClaimed(characterId, productTypeId, claim = {}, bonusItems = []) {
    try {
      const bonus = Array.isArray(bonusItems) ? bonusItems : [];
      for (const item of bonus) checkPointItem(item, false);
      const atMs = Number.isSafeInteger(claim.atMs) ? claim.atMs : now();
      return db.transaction(() => {
        const info = st.markClaimed.run(atMs, Number(claim.tokenId) || null, now(), characterId, productTypeId);
        if (info.changes > 0) {
          if (bonus.length === 0) return { ok: true, alreadyClaimed: false };
          let points = 0;
          for (const item of bonus) {
            if (applyPoint(characterId, item, SOURCES.flow) > 0) points += item.add;
          }
          return { ok: true, alreadyClaimed: false, bonus: points };
        }
        if (!st.get.get(characterId, productTypeId)) {
          return { ok: false, reason: "STORE_WRITE_FAILED", detail: "no progress row to claim" };
        }
        return { ok: true, alreadyClaimed: true };
      })();
    } catch (err) {
      return failure(err, "STORE_WRITE_FAILED");
    }
  }

  function addNoPoints(event) {
    try {
      const e = event || {};
      if (typeof e.eventKey !== "string" || e.eventKey === "" || !positiveInt(e.characterId)
        || !positiveInt(e.productTypeId) || !positiveInt(e.quantity)
        || !Object.prototype.hasOwnProperty.call(NO_POINTS_SOURCES, e.source)) {
        throw badInput("no-points event needs eventKey, positive ids and quantity, and source market or industry");
      }
      const duplicate = db.transaction(() => {
        const at = now();
        const inserted = st.insertNoPointsEvent.run({ eventKey: e.eventKey, characterId: e.characterId,
          productTypeId: e.productTypeId, quantity: e.quantity, source: e.source, now: at });
        if (inserted.changes === 0) return true;
        st.addNoPoints.run({
          characterId: e.characterId,
          productTypeId: e.productTypeId,
          quantity: e.quantity,
          bought: e.source === NO_POINTS_SOURCES.market ? e.quantity : 0,
          built: e.source === NO_POINTS_SOURCES.industry ? e.quantity : 0,
          now: at,
        });
        return false;
      })();
      return { ok: true, duplicate };
    } catch (err) {
      return failure(err, "STORE_WRITE_FAILED");
    }
  }

  function getNoPoints(characterId, productTypeId) {
    try {
      const raw = st.getNoPoints.get(characterId, productTypeId);
      return raw ? { stock: raw.stock, bought: raw.bought, built: raw.built } : null;
    } catch (err) {
      return failure(err, "STORE_READ_FAILED");
    }
  }

  function pageArgs(characterId, limit, offset) {
    if (!positiveInt(characterId) || !positiveInt(limit) || !Number.isSafeInteger(offset) || offset < 0) {
      throw badInput("characterId, limit and offset are required");
    }
  }

  function listInProgress(characterId, limit, offset) {
    try {
      pageArgs(characterId, limit, offset);
      return st.listInProgress.all(characterId, limit, offset).map(rowOf);
    } catch (err) {
      return failure(err, "STORE_READ_FAILED");
    }
  }

  function listDiscoveries(characterId, limit, offset) {
    try {
      pageArgs(characterId, limit, offset);
      return st.listDiscoveries.all(characterId, limit, offset).map(rowOf);
    } catch (err) {
      return failure(err, "STORE_READ_FAILED");
    }
  }

  function getProgressMany(characterId, productTypeIds) {
    try {
      const ids = idList(productTypeIds);
      const out = new Map();
      if (ids.length === 0) return out;
      const raw = db.prepare(`SELECT * FROM progress WHERE character_id = ?
        AND product_type_id IN (${placeholders(ids.length)})`).all(characterId, ...ids);
      for (const row of raw) out.set(row.product_type_id, rowOf(row));
      return out;
    } catch (err) {
      return failure(err, "STORE_READ_FAILED");
    }
  }

  function getNoPointsMany(characterId, productTypeIds) {
    try {
      const ids = idList(productTypeIds);
      const out = new Map();
      if (ids.length === 0) return out;
      const raw = db.prepare(`SELECT product_type_id, stock FROM no_points WHERE character_id = ?
        AND product_type_id IN (${placeholders(ids.length)})`).all(characterId, ...ids);
      for (const row of raw) out.set(row.product_type_id, row.stock);
      return out;
    } catch (err) {
      return failure(err, "STORE_READ_FAILED");
    }
  }

  function countStates(characterId, readyMinPoints) {
    try {
      if (!positiveInt(characterId) || !positiveInt(readyMinPoints)) {
        throw badInput("characterId and readyMinPoints are required");
      }
      const counts = st.countStates.get(characterId);
      const candidates = st.readyCandidates.all(characterId, readyMinPoints)
        .map((row) => ({ productTypeId: row.product_type_id, points: row.points }));
      return { ok: true, claimed: counts.claimed, active: counts.active, readyCandidates: candidates };
    } catch (err) {
      return failure(err, "STORE_READ_FAILED");
    }
  }

  function listAnalyzed(characterId, limit, offset) {
    try {
      pageArgs(characterId, limit, offset);
      return st.listAnalyzed.all(characterId, limit, offset).map(rowOf);
    } catch (err) {
      return failure(err, "STORE_READ_FAILED");
    }
  }

  function checkOp(op) {
    const o = op || {};
    const text = (value) => typeof value === "string" && value !== "";
    const count = (value) => Number.isSafeInteger(value) && value >= 0;
    if (!text(o.opKey) || !text(o.quoteId) || !text(o.custodyKey) || !positiveInt(o.characterId)
      || !positiveInt(o.itemId) || !positiveInt(o.typeId) || !positiveInt(o.blueprintTypeId)
      || !positiveInt(o.quantity) || !count(o.gain) || !count(o.noPointsUsed)) {
      throw badInput("analysis op needs keys, positive ids and quantity, and non-negative gain and noPointsUsed");
    }
    const mode = o.mode === undefined ? OP_MODE.ANALYSIS : o.mode;
    if (mode !== OP_MODE.ANALYSIS && mode !== OP_MODE.LAB) throw badInput(`unknown op mode ${o.mode}`);
    if (mode === OP_MODE.LAB && (!positiveInt(o.targetTypeId) || !positiveInt(o.targetBlueprintTypeId)
      || o.noPointsUsed !== 0)) {
      throw badInput("lab op needs positive target ids and no noPointsUsed");
    }
    return mode;
  }

  function insertAnalysisOps(ops) {
    try {
      if (!Array.isArray(ops) || ops.length === 0) throw badInput("analysis ops are required");
      const modes = ops.map(checkOp);
      db.transaction(() => {
        const at = now();
        ops.forEach((op, index) => {
          const lab = modes[index] === OP_MODE.LAB;
          st.insertOp.run({ opKey: op.opKey, quoteId: op.quoteId, characterId: op.characterId, itemId: op.itemId,
            typeId: op.typeId, blueprintTypeId: op.blueprintTypeId, quantity: op.quantity, gain: op.gain,
            noPointsUsed: op.noPointsUsed, custodyKey: op.custodyKey, now: at, mode: modes[index],
            targetTypeId: lab ? op.targetTypeId : null, targetBlueprintTypeId: lab ? op.targetBlueprintTypeId : null });
        });
      })();
      return { ok: true, inserted: ops.length };
    } catch (err) {
      return failure(err, "STORE_WRITE_FAILED");
    }
  }

  function finishLabOp(op, at, dayKey) {
    let added = 0;
    if (op.gain > 0) {
      const item = { productTypeId: op.target_type_id, blueprintTypeId: op.target_blueprint_type_id, add: op.gain };
      added = applyPoint(op.character_id, item, SOURCES.lab) > 0 ? op.gain : 0;
      if (added > 0) st.addSourceDay.run(op.character_id, dayKey, DAILY_SOURCES.lab, op.target_type_id, added);
    }
    return { ok: true, changed: true, state: OP_STATE.DONE, stockClamped: false, mode: OP_MODE.LAB,
      characterId: op.character_id, productTypeId: op.target_type_id, targetTypeId: op.target_type_id,
      gain: added, noPointsUsed: 0 };
  }

  function finishAnalysisOp(opKey, dayKey) {
    try {
      return db.transaction(() => {
        const op = st.getOp.get(opKey);
        if (!op) throw badInput(`unknown analysis op ${opKey}`);
        const lab = op.mode === OP_MODE.LAB;
        if (lab) dayKeyArg(dayKey);
        const at = now();
        if (st.closeOp.run(OP_STATE.DONE, null, at, opKey).changes === 0) {
          return { ok: true, changed: false, state: op.state, stockClamped: false, mode: op.mode || OP_MODE.ANALYSIS };
        }
        if (lab) return finishLabOp(op, at, dayKey);
        let added = 0;
        if (op.gain > 0) {
          added = applyPoints(op.character_id, [{ productTypeId: op.type_id, blueprintTypeId: op.blueprint_type_id,
            add: op.gain }], () => SOURCES.analysis) > 0 ? op.gain : 0;
        }
        let stockClamped = false;
        if (op.no_points_used > 0) {
          const took = st.takeNoPoints.run(op.no_points_used, at, op.character_id, op.type_id, op.no_points_used);
          if (took.changes === 0) {
            st.clearNoPoints.run(at, op.character_id, op.type_id);
            stockClamped = true;
          }
        }
        return { ok: true, changed: true, state: OP_STATE.DONE, stockClamped, mode: OP_MODE.ANALYSIS,
          characterId: op.character_id, productTypeId: op.type_id, gain: added, noPointsUsed: op.no_points_used };
      })();
    } catch (err) {
      return failure(err, "STORE_WRITE_FAILED");
    }
  }

  function abortAnalysisOp(opKey, reason) {
    try {
      const text = String(reason === undefined || reason === null ? "" : reason).slice(0, ABORT_REASON_MAX_CHARS);
      const changed = st.closeOp.run(OP_STATE.ABORTED, text || null, now(), opKey).changes > 0;
      return { ok: true, changed };
    } catch (err) {
      return failure(err, "STORE_WRITE_FAILED");
    }
  }

  function opOf(raw) {
    if (!raw) return null;
    return { opKey: raw.op_key, quoteId: raw.quote_id, characterId: raw.character_id, itemId: raw.item_id,
      typeId: raw.type_id, blueprintTypeId: raw.blueprint_type_id, quantity: raw.quantity, gain: raw.gain,
      noPointsUsed: raw.no_points_used, state: raw.state, abortReason: raw.abort_reason,
      custodyKey: raw.custody_key, createdAtMs: raw.created_at_ms, updatedAtMs: raw.updated_at_ms,
      mode: raw.mode || OP_MODE.ANALYSIS, targetTypeId: raw.target_type_id || 0,
      targetBlueprintTypeId: raw.target_blueprint_type_id || 0 };
  }

  function getAnalysisOp(opKey) {
    try {
      return opOf(st.getOp.get(opKey));
    } catch (err) {
      return failure(err, "STORE_READ_FAILED");
    }
  }

  function listPendingAnalysisOps(limit) {
    try {
      if (!positiveInt(limit)) throw badInput("limit is required");
      return st.listPendingOps.all(limit).map(opOf);
    } catch (err) {
      return failure(err, "STORE_READ_FAILED");
    }
  }

  function deferAnalysisOp(opKey) {
    try {
      return { ok: true, changed: st.deferOp.run(now(), opKey).changes > 0 };
    } catch (err) {
      return failure(err, "STORE_WRITE_FAILED");
    }
  }

  function countAnalysisOps(quoteId) {
    try {
      return { ok: true, count: st.countOpsByQuote.get(String(quoteId)).n };
    } catch (err) {
      return failure(err, "STORE_READ_FAILED");
    }
  }

  function getPendingLabGain(characterId, targetTypeId) {
    try {
      if (!positiveInt(characterId) || !positiveInt(targetTypeId)) {
        throw badInput("characterId and targetTypeId are required");
      }
      const raw = st.pendingLabGain.get(targetTypeId, characterId);
      return { ok: true, perType: raw.per_type, total: raw.total };
    } catch (err) {
      return failure(err, "STORE_READ_FAILED");
    }
  }

  function pruneNoPointsEvents(beforeMs, limit) {
    try {
      if (!Number.isSafeInteger(beforeMs) || !positiveInt(limit)) throw badInput("beforeMs and limit are required");
      return { ok: true, removed: st.pruneNoPointsEvents.run(beforeMs, limit).changes };
    } catch (err) {
      return failure(err, "STORE_WRITE_FAILED");
    }
  }

  function dayKeyArg(dayKey) {
    if (!Number.isSafeInteger(dayKey) || dayKey < 0) throw badInput("dayKey must be a non-negative integer");
  }

  function getUsageDay(characterId, dayKey, productTypeIds) {
    try {
      if (!positiveInt(characterId)) throw badInput("characterId is required");
      dayKeyArg(dayKey);
      const ids = idList(productTypeIds);
      const byType = new Map();
      if (ids.length > 0) {
        const raw = db.prepare(`SELECT product_type_id, points FROM usage_daily WHERE character_id = ? AND day_key = ?
          AND product_type_id IN (${placeholders(ids.length)})`).all(characterId, dayKey, ...ids);
        for (const row of raw) byType.set(row.product_type_id, row.points);
      }
      return { ok: true, total: st.usageDayTotal.get(characterId, dayKey).total, byType };
    } catch (err) {
      return failure(err, "STORE_READ_FAILED");
    }
  }

  function addUsagePoints(characterId, dayKey, items) {
    try {
      if (!positiveInt(characterId) || !Array.isArray(items)) throw badInput("characterId and items are required");
      dayKeyArg(dayKey);
      for (const item of items) checkPointItem(item, false);
      const changed = db.transaction(() => {
        let total = 0;
        for (const item of items) {
          const changes = applyPoint(characterId, item, SOURCES.usage);
          if (changes > 0) st.addUsageDay.run(characterId, dayKey, item.productTypeId, item.add);
          total += changes;
        }
        return total;
      })();
      return { ok: true, changed };
    } catch (err) {
      return failure(err, "STORE_WRITE_FAILED");
    }
  }

  function pruneUsageDaily(beforeDayKey, limit) {
    try {
      if (!Number.isSafeInteger(beforeDayKey) || !positiveInt(limit)) {
        throw badInput("beforeDayKey and limit are required");
      }
      return { ok: true, removed: st.pruneUsageDaily.run(beforeDayKey, limit).changes };
    } catch (err) {
      return failure(err, "STORE_WRITE_FAILED");
    }
  }

  function sourceArg(source) {
    if (!Object.prototype.hasOwnProperty.call(DAILY_SOURCES, source)) throw badInput(`unknown daily source ${source}`);
  }

  function addSourcePoints(characterId, dayKey, source, items) {
    try {
      if (!positiveInt(characterId) || !Array.isArray(items)) throw badInput("characterId and items are required");
      dayKeyArg(dayKey);
      sourceArg(source);
      for (const item of items) checkPointItem(item, false);
      const changed = db.transaction(() => {
        let total = 0;
        for (const item of items) {
          const changes = applyPoint(characterId, item, source);
          if (changes > 0) st.addSourceDay.run(characterId, dayKey, source, item.productTypeId, item.add);
          total += changes;
        }
        return total;
      })();
      return { ok: true, changed };
    } catch (err) {
      return failure(err, "STORE_WRITE_FAILED");
    }
  }

  function getSourceDay(characterId, dayKey, source, productTypeIds) {
    try {
      if (!positiveInt(characterId)) throw badInput("characterId is required");
      dayKeyArg(dayKey);
      sourceArg(source);
      const ids = idList(productTypeIds);
      const perType = new Map();
      if (ids.length > 0) {
        const raw = db.prepare(`SELECT product_type_id, points FROM daily_points WHERE character_id = ? AND day_key = ?
          AND source = ? AND product_type_id IN (${placeholders(ids.length)})`).all(characterId, dayKey, source, ...ids);
        for (const row of raw) perType.set(row.product_type_id, row.points);
      }
      return { ok: true, perType, total: st.sourceDayTotal.get(characterId, dayKey, source).total };
    } catch (err) {
      return failure(err, "STORE_READ_FAILED");
    }
  }

  function pruneDailyPoints(beforeDayKey, limit) {
    try {
      if (!Number.isSafeInteger(beforeDayKey) || !positiveInt(limit)) {
        throw badInput("beforeDayKey and limit are required");
      }
      return { ok: true, removed: st.pruneDailyPoints.run(beforeDayKey, limit).changes };
    } catch (err) {
      return failure(err, "STORE_WRITE_FAILED");
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    try {
      db.close();
    } catch (_err) {
    }
  }

  return Object.freeze({ getProgress, listProgress, addPoints, recordKill, markClaimed, addNoPoints, getNoPoints,
    listInProgress, listDiscoveries, getProgressMany, getNoPointsMany, countStates, listAnalyzed,
    insertAnalysisOps, finishAnalysisOp, abortAnalysisOp, getAnalysisOp, listPendingAnalysisOps, deferAnalysisOp,
    countAnalysisOps, getPendingLabGain, getUsageDay, addUsagePoints, pruneUsageDaily, addSourcePoints, getSourceDay,
    pruneDailyPoints, pruneNoPointsEvents, close, bumpBootCount: () => st.bumpBoot.run() });
}

function openStore(deps) {
  const Database = deps && deps.Database;
  const filePath = deps && deps.filePath;
  const now = deps && typeof deps.now === "function" ? deps.now : () => Date.now();
  let db = null;
  try {
    if (typeof Database !== "function") throw new Error("Database driver missing");
    if (typeof filePath !== "string" || filePath === "") throw new Error("filePath missing");
    if (filePath !== MEMORY_PATH) fs.mkdirSync(path.dirname(filePath), { recursive: true });
    db = new Database(filePath);
    const version = Number(db.pragma("user_version", { simple: true })) || 0;
    if (version > SCHEMA_VERSION) {
      db.close();
      return { ok: false, reason: "SCHEMA_FUTURE", detail: `user_version ${version} > ${SCHEMA_VERSION}` };
    }
    if (filePath !== MEMORY_PATH) db.pragma("journal_mode = WAL");
    migrate(db, version, now());
    const store = createBlueprintResearchStore(db, now);
    store.bumpBootCount();
    return { ok: true, store };
  } catch (err) {
    if (db) {
      try {
        db.close();
      } catch (_err) {
      }
    }
    return { ok: false, reason: "STORE_OPEN_FAILED", detail: messageOf(err) };
  }
}

module.exports = { SCHEMA_VERSION, MIGRATIONS, SOURCES, DAILY_SOURCES, NO_POINTS_SOURCES, OP_STATE, OP_MODE,
  openStore };
