"use strict";

const { isBusyError } = require("./plannerPin");
const { readTriggerSql } = require("./triggerProbe");
const fixture = require("./structureDeltaFixture");

const TRIGGER = "structure_collection_write";
const CHANGES_TABLE = "sspf_structure_changes";
const PRINTS_TABLE = "sspf_structure_record_prints";
const ROOT = "json_object('structures', json(NEW.json))";
const EACH = "json_each(source.document, '$.structures') AS entry";
const ELEMENT_WALK = "'$.structures') AS entry";
const DELETE_ALL = "DELETE FROM structure_records WHERE parent_id = "
  + "(SELECT row_id FROM structure_collection WHERE legacy_key = NEW.key);";
const COLLECTION_ROW = "(SELECT row_id FROM structure_collection WHERE legacy_key = NEW.key)";
const UPSERT_SQL = "INSERT INTO \"structures\"(key, json) VALUES (?, jsonb(?))";

const SIDE_TABLES_SQL = `CREATE TABLE ${CHANGES_TABLE} (
  key INTEGER PRIMARY KEY,
  value ANY,
  type TEXT
) STRICT;
CREATE TABLE ${PRINTS_TABLE} (
  record_id INTEGER PRIMARY KEY REFERENCES structure_records(row_id) ON DELETE CASCADE,
  structure_id INTEGER,
  ordinal INTEGER NOT NULL,
  json TEXT NOT NULL
) STRICT;`;

const DROP_SIDE_TABLES_SQL = `DROP TABLE IF EXISTS ${PRINTS_TABLE};
DROP TABLE IF EXISTS ${CHANGES_TABLE};`;

// Only elements whose text differs from the print saved with their record are rewritten.
const COLLECT = `DELETE FROM ${CHANGES_TABLE};
      INSERT INTO ${CHANGES_TABLE} (key, value, type)
        SELECT entry.key, entry.value, entry.type
        FROM (SELECT row_id, ${ROOT} AS document
              FROM structure_collection WHERE legacy_key = NEW.key) AS source
        CROSS JOIN ${EACH}
        LEFT JOIN structure_records AS saved ON saved.parent_id = source.row_id AND saved.ordinal = entry.key
        LEFT JOIN ${PRINTS_TABLE} AS print ON print.record_id = saved.row_id
        WHERE json_type(source.document, '$.structures') = 'array'
          AND (print.record_id IS NULL OR print.ordinal IS NOT entry.key
            OR print.structure_id IS NOT saved.structure_id OR print.json IS NOT entry.value);
      DELETE FROM structure_records
        WHERE parent_id = ${COLLECTION_ROW}
          AND (ordinal IN (SELECT key FROM ${CHANGES_TABLE})
            OR ordinal >= (CASE WHEN json_type(NEW.json) = 'array' THEN json_array_length(NEW.json) ELSE 0 END));`;

const REMEMBER = `INSERT INTO ${PRINTS_TABLE} (record_id, structure_id, ordinal, json)
        SELECT saved.row_id, saved.structure_id, saved.ordinal, changed.value
        FROM ${CHANGES_TABLE} AS changed
        CROSS JOIN structure_records AS saved
          ON saved.parent_id = ${COLLECTION_ROW}
         AND saved.ordinal = changed.key
        WHERE changed.type = 'object';
      DELETE FROM ${CHANGES_TABLE};
    END`;

const TRAILING_END = /END\s*$/u;

function occurrences(text, needle) {
  return text.split(needle).length - 1;
}

function transformStructuresTrigger(vendorSql) {
  const text = typeof vendorSql === "string" ? vendorSql : "";
  const deletes = occurrences(text, DELETE_ALL);
  if (deletes === 0) return { ok: false, reason: "NO_DELETE_ALL" };
  if (deletes > 1) return { ok: false, reason: "MANY_DELETE_ALL" };
  const walks = occurrences(text, EACH);
  if (walks === 0) return { ok: false, reason: "NO_ELEMENT_WALK" };
  if (!TRAILING_END.test(text)) return { ok: false, reason: "NO_END" };
  let sql = text.split(EACH).join(`${CHANGES_TABLE} AS entry`);
  sql = sql.split(DELETE_ALL).join(COLLECT);
  sql = sql.replace(TRAILING_END, () => REMEMBER);
  if (occurrences(sql, ELEMENT_WALK) !== 1 || sql.includes(DELETE_ALL) || !TRAILING_END.test(sql)) {
    return { ok: false, reason: "LEFTOVER_WALK" };
  }
  return { ok: true, sql, walks };
}

function mentionsDelta(sql) {
  return typeof sql === "string" && sql.includes(CHANGES_TABLE);
}

function classifyTrigger(liveSql, vendorSql, deltaSql) {
  if (typeof liveSql !== "string") return "MISSING";
  if (liveSql === vendorSql) return "VENDOR";
  if (typeof deltaSql === "string" && liveSql === deltaSql) return "DELTA";
  if (mentionsDelta(liveSql)) return "DELTA_STALE";
  return "FOREIGN";
}

function sideTablesPresent(db) {
  return db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN (?, ?)")
    .get(CHANGES_TABLE, PRINTS_TABLE).n > 0;
}

function inWriteTransaction(db, operation) {
  db.exec("BEGIN IMMEDIATE");
  let result;
  try {
    result = operation();
    db.exec("COMMIT");
  } catch (error) {
    if (db.inTransaction) db.exec("ROLLBACK");
    throw error;
  }
  return result;
}

function closeQuietly(db) {
  if (!db) return;
  try {
    db.close();
  } catch (_error) {
    // A probe connection holds nothing worth reporting.
  }
}

function memoryOpener(deps, db) {
  if (typeof deps.openMemoryDb === "function") return deps.openMemoryDb;
  return () => new db.constructor(":memory:");
}

function cacheOf(deps) {
  const holder = deps.cache && typeof deps.cache === "object" ? deps.cache : {};
  if (!holder.structureDelta) holder.structureDelta = {};
  return holder.structureDelta;
}

function vendorTriggerOf(deps, db = null) {
  const cache = cacheOf(deps);
  if (cache.vendor) return cache.vendor;
  let outcome;
  let memory = null;
  try {
    if (typeof deps.vendorSchemaSql !== "function") throw new Error("no vendor schema generator");
    memory = memoryOpener(deps, db)();
    memory.exec(deps.vendorSchemaSql());
    const vendorTriggerSql = readTriggerSql(memory, TRIGGER);
    if (vendorTriggerSql === null) {
      outcome = { ok: false, detail: "generator has no structures trigger" };
    } else {
      const transformed = transformStructuresTrigger(vendorTriggerSql);
      outcome = transformed.ok
        ? { ok: true, vendorTriggerSql, deltaSql: transformed.sql, walks: transformed.walks }
        : { ok: false, detail: `transform ${transformed.reason}`, vendorTriggerSql };
    }
  } catch (error) {
    outcome = { ok: false, detail: String(error && error.message) };
  } finally {
    closeQuietly(memory);
  }
  cache.vendor = outcome;
  return outcome;
}

function installDelta(db, deltaSql) {
  db.exec(DROP_SIDE_TABLES_SQL);
  db.exec(SIDE_TABLES_SQL);
  db.exec(`DROP TRIGGER IF EXISTS ${TRIGGER}`);
  db.exec(deltaSql);
}

function restoreVendor(db, vendorTriggerSql) {
  db.exec(`DROP TRIGGER IF EXISTS ${TRIGGER}`);
  db.exec(vendorTriggerSql);
  db.exec(DROP_SIDE_TABLES_SQL);
}

function openSchemaDb(deps) {
  const db = deps.openMemoryDb();
  db.pragma("foreign_keys = ON");
  const dependencies = typeof deps.dependencySql === "function" ? deps.dependencySql() : [];
  for (const sql of dependencies) db.exec(sql);
  db.exec(deps.vendorSchemaSql());
  return db;
}

function probeStatements(db) {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'structure%' ORDER BY name")
    .all().map((entry) => entry.name);
  return {
    upsert: db.prepare(UPSERT_SQL),
    projection: db.prepare("SELECT json FROM structures WHERE key = 'structures'"),
    counts: db.prepare(`SELECT ${tables.map((name) => `(SELECT count(*) FROM "${name}")`).join(" || ',' || ")} AS counts`),
  };
}

function writeDocument(statements, json) {
  try {
    statements.upsert.run("structures", json);
    return null;
  } catch (error) {
    return String(error && error.message);
  }
}

function snapshot(statements) {
  const row = statements.projection.get();
  return { projection: row ? row.json : null, counts: statements.counts.get().counts };
}

function sideCounts(db) {
  return {
    records: db.prepare("SELECT count(*) AS n FROM structure_records").get().n,
    prints: db.prepare(`SELECT count(*) AS n FROM ${PRINTS_TABLE}`).get().n,
    staged: db.prepare(`SELECT count(*) AS n FROM ${CHANGES_TABLE}`).get().n,
  };
}

function probeEquivalence(deps) {
  const now = typeof deps.now === "function" ? deps.now : Date.now;
  const started = now();
  const different = (step, detail) => ({ ok: false, reason: "DIFFERENT", step, detail, ms: Math.max(0, now() - started) });
  let vendorDb = null;
  let deltaDb = null;
  let step = "schema";
  try {
    vendorDb = openSchemaDb(deps);
    deltaDb = openSchemaDb(deps);
    if (readTriggerSql(vendorDb, TRIGGER) !== deps.vendorTriggerSql) return different(step, "generator trigger differs");
    inWriteTransaction(deltaDb, () => installDelta(deltaDb, deps.deltaSql));
    const vendorStatements = probeStatements(vendorDb);
    const deltaStatements = probeStatements(deltaDb);
    for (const entry of fixture.steps()) {
      step = entry.name;
      const vendorError = writeDocument(vendorStatements, entry.json);
      const deltaError = writeDocument(deltaStatements, entry.json);
      if (vendorError !== deltaError) return different(step, `vendor ${vendorError || "ok"}, delta ${deltaError || "ok"}`);
      if (Boolean(entry.fails) !== (vendorError !== null)) return different(step, `vendor ${vendorError || "ok"}`);
      if (entry.error && !String(vendorError).includes(entry.error)) return different(step, `vendor ${vendorError}`);
      const expected = snapshot(vendorStatements);
      const actual = snapshot(deltaStatements);
      if (expected.projection !== actual.projection) return different(step, "projection");
      if (expected.counts !== actual.counts) return different(step, `rows ${expected.counts} / ${actual.counts}`);
      const side = sideCounts(deltaDb);
      if (side.staged !== 0 || side.prints !== side.records) {
        return different(step, `prints ${side.prints} records ${side.records} staged ${side.staged}`);
      }
    }
    return { ok: true, reason: "EQUAL", ms: Math.max(0, now() - started) };
  } catch (error) {
    return { ok: false, reason: "ERROR", step, detail: String(error && error.message), ms: Math.max(0, now() - started) };
  } finally {
    closeQuietly(vendorDb);
    closeQuietly(deltaDb);
  }
}

function probeOf(deps, vendor, db) {
  const cache = cacheOf(deps);
  if (!cache.probe) {
    cache.probe = probeEquivalence({
      vendorSchemaSql: deps.vendorSchemaSql,
      dependencySql: deps.dependencySql,
      vendorTriggerSql: vendor.vendorTriggerSql,
      deltaSql: vendor.deltaSql,
      openMemoryDb: memoryOpener(deps, db),
      now: deps.now,
    });
  }
  return cache.probe;
}

function removeStructureDelta(db, { vendorTriggerSql, now = Date.now } = {}) {
  const started = now();
  const finish = (ok, reason, extra = {}) => ({ ok, reason, ...extra, ms: Math.max(0, now() - started) });
  if (typeof vendorTriggerSql !== "string" || !vendorTriggerSql.startsWith(`CREATE TRIGGER ${TRIGGER} `)) {
    return finish(false, "FOREIGN", { detail: "no vendor trigger text" });
  }
  try {
    if (db.inTransaction) return finish(false, "BUSY", { detail: "connection is inside a transaction" });
    const live = readTriggerSql(db, TRIGGER);
    if (!mentionsDelta(live)) {
      if (live !== vendorTriggerSql) return finish(false, "FOREIGN", { detail: live === null ? "MISSING" : "FOREIGN" });
      if (!sideTablesPresent(db)) return finish(true, "NOT_INSTALLED");
    }
    return inWriteTransaction(db, () => {
      const current = readTriggerSql(db, TRIGGER);
      if (mentionsDelta(current)) {
        restoreVendor(db, vendorTriggerSql);
        return finish(true, "RESTORED");
      }
      if (current !== vendorTriggerSql) return finish(false, "FOREIGN", { detail: current === null ? "MISSING" : "FOREIGN" });
      if (!sideTablesPresent(db)) return finish(true, "NOT_INSTALLED");
      db.exec(DROP_SIDE_TABLES_SQL);
      return finish(true, "RESTORED");
    });
  } catch (error) {
    if (isBusyError(error)) return finish(false, "BUSY", { detail: String(error.message) });
    throw error;
  }
}

function applyStructureDelta(db, deps = {}) {
  const now = typeof deps.now === "function" ? deps.now : Date.now;
  const started = now();
  const finish = (ok, reason, extra = {}) => ({ ok, reason, ...extra, ms: Math.max(0, now() - started) });
  if (deps.readOnly === true) return finish(true, "READ_ONLY");
  try {
    if (db.pragma("application_id", { simple: true }) !== deps.applicationId) return finish(true, "NOT_SHARED");
    if (db.inTransaction) return finish(false, "BUSY", { detail: "connection is inside a transaction" });
    const enabled = deps.enabled !== false;
    const live = readTriggerSql(db, TRIGGER);
    if (!enabled && !mentionsDelta(live) && !sideTablesPresent(db)) return finish(true, "DISABLED");

    const vendor = vendorTriggerOf(deps, db);
    if (typeof vendor.vendorTriggerSql !== "string") {
      return finish(false, "DRIFT", { detail: vendor.detail, deltaLeft: mentionsDelta(live) });
    }
    const state = classifyTrigger(live, vendor.vendorTriggerSql, vendor.ok ? vendor.deltaSql : null);
    if (state === "FOREIGN" || state === "MISSING") return finish(false, "DRIFT", { detail: `trigger ${state}` });

    if (!enabled || !vendor.ok) {
      const removed = removeStructureDelta(db, { vendorTriggerSql: vendor.vendorTriggerSql, now });
      if (removed.reason === "FOREIGN") return finish(false, "DRIFT", { detail: `trigger ${removed.detail}` });
      if (removed.reason === "BUSY") return finish(false, "BUSY", { detail: removed.detail });
      if (enabled) {
        return finish(false, "DRIFT", removed.reason === "RESTORED" ? { detail: vendor.detail, restored: true } : { detail: vendor.detail });
      }
      if (removed.reason === "NOT_INSTALLED") return finish(true, "DISABLED");
      return finish(removed.ok, removed.reason, removed.detail ? { detail: removed.detail } : {});
    }
    if (state === "DELTA") return finish(true, "ALREADY");

    const probe = probeOf(deps, vendor, db);
    const probeExtra = { probeMs: probe.ms };
    const failed = () => ({ detail: `${probe.reason} at ${probe.step}: ${probe.detail}`, ...probeExtra });
    if (!probe.ok && state === "VENDOR") return finish(false, "PROBE_FAILED", failed());

    return inWriteTransaction(db, () => {
      const current = classifyTrigger(readTriggerSql(db, TRIGGER), vendor.vendorTriggerSql, vendor.deltaSql);
      if (current === "DELTA") return finish(true, "ALREADY", probeExtra);
      if (current === "FOREIGN" || current === "MISSING") return finish(false, "DRIFT", { detail: `trigger ${current}` });
      if (probe.ok) {
        installDelta(db, vendor.deltaSql);
        return finish(true, "INSTALLED", { ...probeExtra, replacedStale: current === "DELTA_STALE" });
      }
      if (current === "DELTA_STALE") {
        restoreVendor(db, vendor.vendorTriggerSql);
        return finish(false, "PROBE_FAILED", { ...failed(), restored: true });
      }
      return finish(false, "PROBE_FAILED", failed());
    });
  } catch (error) {
    if (isBusyError(error)) return finish(false, "BUSY", { detail: String(error.message) });
    throw error;
  }
}

function deltaTriggerFor(vendorTriggerSql) {
  const transformed = transformStructuresTrigger(vendorTriggerSql);
  return transformed.ok ? transformed.sql : null;
}

function deltaStatus(db, vendorTriggerSql) {
  const live = readTriggerSql(db, TRIGGER);
  const state = classifyTrigger(live, vendorTriggerSql, deltaTriggerFor(vendorTriggerSql));
  const tables = sideTablesPresent(db);
  const counts = tables && db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(PRINTS_TABLE)
    ? {
      prints: db.prepare(`SELECT count(*) AS n FROM ${PRINTS_TABLE}`).get().n,
      records: db.prepare("SELECT count(*) AS n FROM structure_records").get().n,
    }
    : null;
  return { state, sideTables: tables, counts };
}

module.exports = {
  CHANGES_TABLE,
  DELETE_ALL,
  EACH,
  PRINTS_TABLE,
  ROOT,
  SIDE_TABLES_SQL,
  TRIGGER,
  applyStructureDelta,
  classifyTrigger,
  deltaStatus,
  deltaTriggerFor,
  probeEquivalence,
  removeStructureDelta,
  transformStructuresTrigger,
  vendorTriggerOf,
};
