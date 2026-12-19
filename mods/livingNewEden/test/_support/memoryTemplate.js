"use strict";

const fs = require("fs");
const { TEMPLATE_DEFAULT_SEED, templateFile } = require("./dbTemplate");

const ALLOWED_INTERNAL_TABLES = Object.freeze(["sqlite_sequence"]);
const OBJECT_ORDER = Object.freeze({ table: 0, index: 1, view: 2, trigger: 3 });

const scripts = new Map();

const ident = (name) => `"${String(name).replace(/"/g, "\"\"")}"`;

function dumpScript(db) {
  const objects = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL").all();
  const internal = objects.filter((o) => o.name.startsWith("sqlite_"));
  for (const o of internal) {
    if (o.type !== "table" || !ALLOWED_INTERNAL_TABLES.includes(o.name)) {
      throw new Error(`memory template: unsupported internal object ${o.type} ${o.name}`);
    }
  }
  const own = objects.filter((o) => !o.name.startsWith("sqlite_"));
  for (const o of own) {
    if (!(o.type in OBJECT_ORDER)) throw new Error(`memory template: unsupported object ${o.type} ${o.name}`);
    if (o.type === "table" && /^\s*CREATE\s+VIRTUAL\s/i.test(o.sql)) {
      throw new Error(`memory template: unsupported virtual table ${o.name}`);
    }
  }
  const byType = (type) => own.filter((o) => o.type === type);
  const tables = byType("table");
  const out = ["BEGIN"];
  for (const t of tables) out.push(t.sql);
  const rowInserts = (name) => {
    const cols = db.prepare(`PRAGMA table_info(${ident(name)})`).all().map((c) => c.name);
    if (cols.length === 0) return [];
    const values = cols.map((c) => `quote(${ident(c)})`).join(" || ',' || ");
    const head = `INSERT INTO ${ident(name)} (${cols.map(ident).join(", ")}) VALUES (`;
    return db.prepare(`SELECT ${values} AS v FROM ${ident(name)}`).all().map((r) => `${head}${r.v})`);
  };
  for (const t of tables) out.push(...rowInserts(t.name));
  if (internal.length > 0) out.push("DELETE FROM sqlite_sequence", ...rowInserts("sqlite_sequence"));
  for (const type of ["index", "view", "trigger"]) for (const o of byType(type)) out.push(o.sql);
  out.push("COMMIT");
  return `${out.join(";\n")};`;
}

function scriptOf(driver, seed) {
  const file = templateFile(driver, { seed });
  const cached = scripts.get(file);
  if (cached) return cached;
  const db = new driver.Database(file);
  let script;
  try {
    script = dumpScript(db);
  } finally {
    db.close();
  }
  scripts.set(file, script);
  return script;
}

const HEADER_WRITE_VERSION = 18;
const HEADER_READ_VERSION = 19;
const ROLLBACK_JOURNAL_FORMAT = 1;

const images = new Map();

function imageOf(driver, seed) {
  const file = templateFile(driver, { seed });
  if (images.has(file)) return images.get(file);
  let image = null;
  if (typeof driver.Database.prototype.serialize === "function") {
    const bytes = fs.readFileSync(file);
    // A WAL-format header makes an in-memory deserialized database fail to open.
    bytes[HEADER_WRITE_VERSION] = ROLLBACK_JOURNAL_FORMAT;
    bytes[HEADER_READ_VERSION] = ROLLBACK_JOURNAL_FORMAT;
    try {
      new driver.Database(bytes).close();
      image = bytes;
    } catch (_err) {
      image = null;
    }
  }
  images.set(file, image);
  return image;
}

function migratedMemoryDatabase(driver, { seed = TEMPLATE_DEFAULT_SEED } = {}) {
  const image = imageOf(driver, seed);
  if (image) return new driver.Database(image);
  const script = scriptOf(driver, seed);
  const db = new driver.Database(":memory:");
  try {
    db.exec(script);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

module.exports = { migratedMemoryDatabase };
