"use strict";

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const net = require("node:net");
const path = require("node:path");
const crypto = require("node:crypto");

const DIRECTORY_PARTS = ["gameStore", "mods", "images", "skinr", "chat"];
const MARKET = "market";
const PARTS = [...DIRECTORY_PARTS, MARKET];
const MARKET_DIR = ["externalservices", "market-server"];
const MARKET_CONFIG = ["config", "market-server.local.toml"];
const MARKET_DEFAULT = "data/generated/market.sqlite";
const SHARED_MEMORY = "-shm";
// The database comes first, so whenever it is in place its journals are there too.
const MARKET_SUFFIXES = ["", "-wal", "-journal", SHARED_MEMORY];
const SAVED_PLACES = [...DIRECTORY_PARTS, ...MARKET_SUFFIXES.map((suffix) => `${MARKET}/market.sqlite${suffix}`)];
const DATABASE_FILE = /\.(sqlite|sqlite3|db)(-wal|-journal)?$/i;
// libuv UV_FS_O_EXLOCK: on Windows the file is opened without sharing. Node does not export the name.
const EXCLUSIVE = 0x10000000;
const CHUNK_BYTES = 1024 * 1024;
const PORT_TIMEOUT_MS = 3000;

class WorldError extends Error {
  constructor(reason, detail) {
    super(detail);
    this.reason = reason;
  }
}

function statOf(file) {
  return fs.lstatSync(file, { bigint: true, throwIfNoEntry: false }) || null;
}

function inside(dir, file) {
  const relative = path.relative(dir, file);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function samePath(a, b) {
  return path.relative(a, b) === "";
}

/** @returns {string|null} database_path of [storage], null when it is not set; throws when it is not certain */
function marketPathIn(toml) {
  let section = null;
  let found = null;
  for (const raw of toml.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const header = /^\[\s*([\w-]+)\s*\]\s*(#.*)?$/.exec(line);
    if (line.startsWith("[")) section = header ? header[1] : null;
    if (header || !/database_path|storage/.test(line.replace(/#.*$/, ""))) continue;
    const value = /^database_path\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')\s*(#.*)?$/.exec(line);
    if (section !== "storage" || !value || found !== null) throw new Error(`cannot read the line: ${line}`);
    found = value[1].startsWith("'") ? value[1].slice(1, -1) : JSON.parse(value[1]);
    if (!found) throw new Error("database_path is empty");
  }
  return found;
}

const defaultMarketFile = (root) => path.resolve(path.join(root, ...MARKET_DIR), MARKET_DEFAULT);

/** The market service resolves a relative path against its own folder, which is its working directory. */
function marketFile(root) {
  const dir = path.join(root, ...MARKET_DIR);
  const config = path.join(dir, ...MARKET_CONFIG);
  let configured = null;
  try {
    configured = marketPathIn(fs.readFileSync(config, "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") throw new WorldError("MARKET_CONFIG_UNREADABLE", `${config}: ${err.message}`);
  }
  return path.resolve(dir, configured || MARKET_DEFAULT);
}

/** @returns {string|null} a folder from the environment; the server resolves a relative one against its own folder */
function absoluteFrom(env, name) {
  const value = String(env[name] || "").trim();
  if (value && !path.isAbsolute(value)) {
    throw new WorldError("AMBIGUOUS_WORLD", `${name} is the relative path ${value}; set it to a full path`);
  }
  return value ? path.resolve(value) : null;
}

/**
 * Where the parts of the world are. A unit is what one rename moves; saved is its path below world/ of a save.
 * @returns {{dataRoot:string, units:{part:string, live:string, saved:string}[]}}
 */
function layoutOf(root, env) {
  const dataRoot = absoluteFrom(env, "EVEJS_DATA_ROOT") || path.join(root, "_local");
  const market = marketFile(root);
  return {
    dataRoot,
    units: [
      ...DIRECTORY_PARTS.map((part) => ({ part, live: path.join(dataRoot, part), saved: part })),
      ...MARKET_SUFFIXES.map((suffix) => ({
        part: MARKET, live: `${market}${suffix}`, saved: `${MARKET}/market.sqlite${suffix}`,
      })),
    ],
  };
}

/** Throws when it is not certain which files are the world. */
function assertClearWorld({ root, env, layout, savesDir }) {
  const local = path.join(root, "_local");
  const { dataRoot, units } = layout;
  const ambiguous = (detail) => new WorldError("AMBIGUOUS_WORLD", detail);
  if (!samePath(dataRoot, local)) {
    const other = path.join(local, "gameStore", "gamestore.sqlite");
    if (statOf(other)) throw ambiguous(`EVEJS_DATA_ROOT points to ${dataRoot}, but ${other} exists too`);
  } else {
    const legacy = path.join(local, "newDatabase");
    const renamed = path.join(local, "gameStore", "newdatabase.sqlite");
    const waiting = statOf(legacy) && !statOf(path.join(local, "gameStore")) ? legacy : statOf(renamed) && renamed;
    if (waiting) {
      throw new WorldError("LEGACY_STORE", `${waiting} is from an older EveJS; run StartServer.bat once to move it`);
    }
  }
  const dataDir = absoluteFrom(env, "EVEJS_GAMESTORE_DATA_DIR");
  if (dataDir && !samePath(path.dirname(dataDir), path.join(dataRoot, "gameStore"))) {
    throw ambiguous(`EVEJS_GAMESTORE_DATA_DIR points to ${dataDir}, outside ${dataRoot}`);
  }
  const places = [...units.map((unit) => unit.live), savesDir];
  for (const a of places) {
    const nested = places.find((b) => a !== b && inside(a, b));
    if (nested) throw ambiguous(`${nested} lies inside ${a}`);
  }
}

function byName(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Everything below the entries. Shared memory files of databases are left out, SQLite builds them again.
 * @param {{abs:string, rel:string}[]} entries
 * @returns {{files:{path:string, abs:string, size:number, changed:bigint}[], dirs:string[], bytes:number}}
 */
function inventory(entries, { skipLinks = false } = {}) {
  const out = { files: [], dirs: [], bytes: 0 };
  const visit = (abs, rel) => {
    const st = statOf(abs);
    if (!st) return;
    if (st.isDirectory()) {
      out.dirs.push(rel);
      const names = fs.readdirSync(abs).sort(byName);
      const present = new Set(names);
      for (const name of names) {
        const database = name.endsWith(SHARED_MEMORY) ? name.slice(0, -SHARED_MEMORY.length) : "";
        if (!database || !present.has(database)) visit(path.join(abs, name), `${rel}/${name}`);
      }
    } else if (st.isFile()) {
      out.files.push({ path: rel, abs, size: Number(st.size), changed: st.mtimeNs });
      out.bytes += Number(st.size);
    } else if (!skipLinks) {
      throw new WorldError("LINK_IN_WORLD", `${abs} is a link or a special file; the world must be plain files`);
    }
  };
  for (const { abs, rel } of entries) visit(abs, rel);
  return out;
}

/** The world in its place, described with the paths it has in a save. */
function liveInventory(units) {
  const found = inventory(units.filter((unit) => !unit.live.endsWith(SHARED_MEMORY))
    .map((unit) => ({ abs: unit.live, rel: unit.saved })));
  const prefix = `${MARKET}/`;
  const misplaced = found.dirs.find((dir) => dir.startsWith(prefix))
    || found.files.find((file) => DIRECTORY_PARTS.includes(file.path));
  if (misplaced) throw new WorldError("WORLD_UNREADABLE", `${misplaced.path || misplaced} has an unexpected type`);
  if (found.files.some((file) => file.path.startsWith(prefix))) found.dirs.push(MARKET);
  return found;
}

/** The world inside a save or a staging folder. */
function savedInventory(worldDir) {
  const names = fs.readdirSync(worldDir).sort(byName);
  const found = inventory(names.map((name) => ({ abs: path.join(worldDir, name), rel: name })));
  const sharedMemory = SAVED_PLACES.at(-1);
  found.files = found.files.filter((file) => file.path !== sharedMemory);
  found.bytes = found.files.reduce((sum, file) => sum + file.size, 0);
  if (!found.files.some((file) => file.path.startsWith(`${MARKET}/`))) {
    found.dirs = found.dirs.filter((dir) => dir !== MARKET);
  }
  return found;
}

/** Whether a restore knows where the entry of a save belongs. */
function hasPlace(entry, isFile) {
  const [part, ...rest] = entry.split("/");
  if (part === MARKET) return isFile ? SAVED_PLACES.includes(entry) : rest.length === 0;
  return DIRECTORY_PARTS.includes(part) && (!isFile || rest.length > 0);
}

function listDigest({ files, dirs }) {
  const lines = [...files.map((file) => `f\0${file.path}\0${file.size}`), ...dirs.map((dir) => `d\0${dir}`)];
  return crypto.createHash("sha256").update(lines.sort(byName).join("\n")).digest("hex");
}

function unchanged(before, after) {
  return listDigest(before) === listDigest(after)
    && after.files.every((file, i) => file.path === before.files[i].path && file.changed === before.files[i].changed);
}

async function eachChunk(handle, size, signal, work) {
  const buffer = Buffer.allocUnsafe(Math.min(Math.max(size, 1), CHUNK_BYTES));
  const hash = crypto.createHash("sha256");
  for (;;) {
    if (signal) signal.throwIfAborted();
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
    if (bytesRead === 0) return hash.digest("hex");
    hash.update(buffer.subarray(0, bytesRead));
    await work(buffer, bytesRead);
  }
}

/** Copies into a new file and flushes it. @returns {Promise<string>} sha256 of what was read */
async function copyFile(from, to, { onBytes, signal = null }) {
  const source = await fsp.open(from, "r");
  try {
    const st = await source.stat();
    const target = await fsp.open(to, "wx");
    try {
      const digest = await eachChunk(source, st.size, signal, async (buffer, length) => {
        for (let done = 0; done < length;) done += (await target.write(buffer, done, length - done)).bytesWritten;
        onBytes(length);
      });
      await target.utimes(st.atime, st.mtime);
      await target.sync();
      return digest;
    } finally {
      await target.close();
    }
  } finally {
    await source.close();
  }
}

async function hashFile(file, { onBytes, signal = null }) {
  const handle = await fsp.open(file, "r");
  try {
    return await eachChunk(handle, (await handle.stat()).size, signal, (_buffer, length) => onBytes(length));
  } finally {
    await handle.close();
  }
}

/** Whether another program has the file open. @returns {"free"|"busy"|"unknown"} */
function probeLocked(file) {
  try {
    fs.closeSync(fs.openSync(file, fs.constants.O_RDONLY | EXCLUSIVE));
    return "free";
  } catch (err) {
    return err.code === "EBUSY" ? "busy" : "unknown";
  }
}

/** Whether something listens on the port of this computer. @returns {Promise<"free"|"busy"|"unknown">} */
function probePort(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const finish = (state) => {
      socket.destroy();
      resolve(state);
    };
    socket.setTimeout(PORT_TIMEOUT_MS, () => finish("unknown"));
    socket.once("connect", () => finish("busy"));
    socket.once("error", (err) => finish(err.code === "ECONNREFUSED" ? "free" : "unknown"));
  });
}

/** Opens the lock file without sharing: Windows ends the lock together with the process. @returns {number|null} fd */
function openLock(file) {
  try {
    return fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_CREAT | EXCLUSIVE);
  } catch (err) {
    if (err.code === "EBUSY") return null;
    throw err;
  }
}

module.exports = {
  PARTS, SAVED_PLACES, DATABASE_FILE, WorldError, statOf, inside, samePath, marketPathIn, layoutOf, assertClearWorld,
  inventory, liveInventory, savedInventory, hasPlace, listDigest, unchanged, copyFile, hashFile, probeLocked, probePort,
  openLock, defaultMarketFile,
};
