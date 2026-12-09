"use strict";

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

function migratedMemoryDatabase(driver, { seed = TEMPLATE_DEFAULT_SEED } = {}) {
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
