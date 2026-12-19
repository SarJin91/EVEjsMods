"use strict";

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { MIGRATIONS, runMigrations } = require("../../lib/persistence/migrations");

const TEMPLATE_DEFAULT_SEED = 1;
const TEMPLATE_DIR_PREFIX = "lne-tpl-";
const TEMPLATE_FILE_EXT = ".sqlite";
const SHARED_CACHE_DIR = path.join(os.tmpdir(), "lne-tpl-cache");
const SHARED_CACHE_ENV = "LNE_TEST_TEMPLATE_CACHE";

let templateDir = null;
let sourceDigest = null;
const files = new Map();

function cacheKey(migrations, seed) {
  return `${migrations.map((m) => `${m.version}:${m.name}`).join("|")}#${seed}`;
}

function ensureDir() {
  if (templateDir) return templateDir;
  templateDir = fs.mkdtempSync(path.join(os.tmpdir(), TEMPLATE_DIR_PREFIX));
  process.once("exit", () => {
    try {
      fs.rmSync(templateDir, { recursive: true, force: true });
    } catch (_err) {
    }
  });
  return templateDir;
}

function migrationSources() {
  if (sourceDigest !== null) return sourceDigest;
  const root = require.cache[require.resolve("../../lib/persistence/migrations")];
  const seen = new Set();
  const stack = [root];
  while (stack.length > 0) {
    const mod = stack.pop();
    if (!mod || seen.has(mod.filename)) continue;
    seen.add(mod.filename);
    for (const child of mod.children) stack.push(child);
  }
  const hash = crypto.createHash("sha256");
  for (const file of [...seen].sort()) {
    hash.update(file);
    hash.update(fs.readFileSync(file));
  }
  hash.update(fs.readFileSync(__filename));
  sourceDigest = hash.digest("hex");
  return sourceDigest;
}

function sharedCacheFile(driver, migrations, seed) {
  if (process.env[SHARED_CACHE_ENV] === "0") return null;
  if (migrations.length === 0 || migrations.some((m, i) => m !== MIGRATIONS[i])) return null;
  const probe = new driver.Database(":memory:");
  let sqliteVersion;
  try {
    sqliteVersion = probe.prepare("SELECT sqlite_version() AS v").get().v;
  } finally {
    probe.close();
  }
  const generation = crypto.createHash("sha256").update(migrationSources())
    .update(`${driver.version}|${sqliteVersion}`).digest("hex").slice(0, 24);
  const variant = crypto.createHash("sha256").update(cacheKey(migrations, seed)).digest("hex").slice(0, 12);
  return { file: path.join(SHARED_CACHE_DIR, `${generation}-${variant}${TEMPLATE_FILE_EXT}`), generation };
}

function publishShared(file, { file: shared, generation }) {
  try {
    fs.mkdirSync(SHARED_CACHE_DIR, { recursive: true });
    const staging = `${shared}.${process.pid}.tmp`;
    fs.copyFileSync(file, staging);
    try {
      if (fs.existsSync(shared)) fs.rmSync(staging, { force: true });
      else fs.renameSync(staging, shared);
    } catch (_err) {
      fs.rmSync(staging, { force: true });
    }
    for (const name of fs.readdirSync(SHARED_CACHE_DIR)) {
      const other = path.join(SHARED_CACHE_DIR, name);
      if (name.startsWith(`${generation}-`) || name.endsWith(".tmp")) continue;
      try {
        fs.rmSync(other, { force: true });
      } catch (_err) {
      }
    }
  } catch (_err) {
  }
}

function templateFile(driver, { migrations = MIGRATIONS, seed = TEMPLATE_DEFAULT_SEED } = {}) {
  const key = cacheKey(migrations, seed);
  const cached = files.get(key);
  if (cached) return cached;
  const file = path.join(ensureDir(), `t${files.size}${TEMPLATE_FILE_EXT}`);
  const shared = sharedCacheFile(driver, migrations, seed);
  if (shared !== null && fs.existsSync(shared.file)) {
    try {
      fs.copyFileSync(shared.file, file);
      files.set(key, file);
      return file;
    } catch (_err) {
      fs.rmSync(file, { force: true });
    }
  }
  const db = new driver.Database(file);
  try {
    db.pragma("journal_mode = WAL");
    const migrated = runMigrations(db, migrations, { randomSeed: () => seed });
    if (!migrated.ok) throw new Error(`template migration failed: ${JSON.stringify(migrated)}`);
  } finally {
    db.close();
  }
  if (fs.existsSync(`${file}-wal`)) throw new Error(`template left a WAL file: ${file}-wal`);
  if (shared !== null) publishShared(file, shared);
  files.set(key, file);
  return file;
}

function seedDbFile(driver, filePath, opts) {
  if (fs.existsSync(filePath)) return false;
  fs.copyFileSync(templateFile(driver, opts), filePath);
  return true;
}

module.exports = { TEMPLATE_DEFAULT_SEED, templateFile, seedDbFile };
