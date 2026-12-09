"use strict";

const path = require("node:path");
const nodeFs = require("node:fs");

const WING_SETS_FILE_NAME = "wingSets.json";
const SCHEMA_VERSION = 1;
const BOM_CODE = 0xfeff;
const BACKUP_INFIX = ".dropped-";
const SET_ID_RE = /^w([0-9]{1,9})$/;
const NAME_RE = /^[\p{L}\p{N}_-]+$/u;
const AUTO_NAME_PREFIX = "Wing";
const RESERVED_SET_NAMES = Object.freeze(["all", "new", "rename", "delete", "add", "remove"]);
const STORE_COUNTER_NAMES = Object.freeze([
  "wingSets.store.write.ok", "wingSets.store.write.failed", "wingSets.store.load.corrupt",
  "wingSets.store.entry.dropped", "wingSets.store.host.evicted", "wingSets.store.full",
  "wingSets.store.backup.failed",
]);

function isObj(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function posInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function normalizeSetName(raw, maxChars) {
  const name = String(raw === undefined || raw === null ? "" : raw).trim();
  const length = Array.from(name).length;
  if (length < 1 || length > maxChars || !NAME_RE.test(name)) return { ok: false, reason: "NAME_INVALID" };
  if (RESERVED_SET_NAMES.includes(name.toLowerCase())) return { ok: false, reason: "NAME_RESERVED" };
  return { ok: true, name };
}

function copyHost(entry) {
  return { active: entry.active, nextId: entry.nextId, usedAtMs: entry.usedAtMs,
    sets: entry.sets.map((set) => ({ id: set.id, name: set.name, ships: [...set.ships] })) };
}

function createWingSetStore(deps) {
  const fsApi = (deps && deps.fs) || nodeFs;
  const now = deps && typeof deps.now === "function" ? deps.now : () => Date.now();
  const filePath = deps && deps.filePath;
  const limit = (key) => (deps && posInt(deps[key]) ? deps[key] : 0);
  const maxPilots = limit("maxPilots");
  const maxHostsPerPilot = limit("maxHostsPerPilot");
  const maxSetsPerHost = limit("maxSetsPerHost");
  const maxShipsPerSet = limit("maxShipsPerSet");
  const nameMaxChars = limit("nameMaxChars");
  const keepBackups = limit("keepBackups");
  const pilots = new Map();
  const counters = Object.fromEntries(STORE_COUNTER_NAMES.map((name) => [name, 0]));
  let dirty = false;
  let readOnly = false;

  function bump(name, by = 1) {
    counters[name] += by;
  }

  function serialize() {
    const out = {};
    for (const charId of [...pilots.keys()].sort((a, b) => a - b)) {
      const hosts = pilots.get(charId);
      const entry = {};
      for (const hostId of [...hosts.keys()].sort((a, b) => a - b)) entry[String(hostId)] = copyHost(hosts.get(hostId));
      out[String(charId)] = entry;
    }
    return `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, pilots: out }, null, 2)}\n`;
  }

  function unlinkQuiet(file) {
    try {
      fsApi.unlinkSync(file);
      return true;
    } catch (_err) {
      return false;
    }
  }

  function readQuiet(file) {
    try {
      return String(fsApi.readFileSync(file, "utf8"));
    } catch (_err) {
      return null;
    }
  }

  function writeAtomic(target, text) {
    const tmp = `${target}.tmp`;
    fsApi.mkdirSync(path.dirname(target), { recursive: true });
    try {
      const fd = fsApi.openSync(tmp, "w");
      try {
        fsApi.writeFileSync(fd, text);
        fsApi.fsyncSync(fd);
      } finally {
        fsApi.closeSync(fd);
      }
      fsApi.renameSync(tmp, target);
    } catch (err) {
      unlinkQuiet(tmp);
      throw err;
    }
  }

  function backups() {
    const prefix = `${path.basename(filePath)}${BACKUP_INFIX}`;
    let names;
    try {
      names = fsApi.readdirSync(path.dirname(filePath));
    } catch (_err) {
      return [];
    }
    return names.map(String).filter((name) => name.startsWith(prefix) && /^[0-9]+$/.test(name.slice(prefix.length)))
      .map((name) => ({ file: `${filePath}${BACKUP_INFIX}${name.slice(prefix.length)}`,
        at: Number(name.slice(prefix.length)) }))
      .sort((a, b) => b.at - a.at);
  }

  function write() {
    try {
      if (typeof filePath !== "string" || filePath === "") throw new Error("no wing sets file path");
      writeAtomic(filePath, serialize());
      bump("wingSets.store.write.ok");
      return { ok: true };
    } catch (_err) {
      bump("wingSets.store.write.failed");
      return { ok: false, reason: "WRITE_FAILED" };
    }
  }

  function quarantine(reason) {
    bump("wingSets.store.load.corrupt");
    const movedTo = `${filePath}.corrupt-${now()}`;
    try {
      fsApi.renameSync(filePath, movedTo);
      return { reason, movedTo };
    } catch (_err) {
      readOnly = true;
      return { reason, movedTo: null };
    }
  }

  function readSet(raw, taken, ids) {
    if (!isObj(raw) || typeof raw.id !== "string" || !SET_ID_RE.test(raw.id) || ids.has(raw.id)
      || !Array.isArray(raw.ships)) {
      return { set: null, dropped: 1 };
    }
    const named = normalizeSetName(raw.name, nameMaxChars);
    if (!named.ok || named.name !== raw.name || taken.has(named.name.toLowerCase())) return { set: null, dropped: 1 };
    const ships = [];
    let dropped = 0;
    for (const id of raw.ships) {
      if (!posInt(id) || ships.includes(id) || ships.length >= maxShipsPerSet) dropped += 1;
      else ships.push(id);
    }
    return { set: { id: raw.id, name: named.name, ships }, dropped };
  }

  function readHost(raw) {
    if (!isObj(raw) || !Array.isArray(raw.sets) || !posInt(raw.nextId)
      || !Number.isSafeInteger(raw.usedAtMs) || raw.usedAtMs < 0
      || !(raw.active === null || typeof raw.active === "string")) {
      return { entry: null, dropped: 1, repaired: false };
    }
    const sets = [];
    const taken = new Set();
    const ids = new Set();
    let dropped = 0;
    let repaired = false;
    let nextId = raw.nextId;
    for (const item of raw.sets) {
      if (sets.length >= maxSetsPerHost) {
        dropped += 1;
        continue;
      }
      const read = readSet(item, taken, ids);
      dropped += read.dropped;
      if (!read.set) continue;
      sets.push(read.set);
      taken.add(read.set.name.toLowerCase());
      ids.add(read.set.id);
      const n = Number(SET_ID_RE.exec(read.set.id)[1]);
      if (n >= nextId) {
        nextId = n + 1;
        repaired = true;
      }
    }
    const active = typeof raw.active === "string" && ids.has(raw.active) ? raw.active : null;
    return { entry: { active, nextId, usedAtMs: raw.usedAtMs, sets }, dropped, repaired };
  }

  function loadInner() {
    pilots.clear();
    dirty = false;
    readOnly = false;
    let text;
    try {
      text = fsApi.readFileSync(filePath, "utf8");
    } catch (err) {
      if (err && err.code === "ENOENT") return { ok: true, dropped: 0 };
      return { ok: true, dropped: 0, recovered: quarantine("read_failed") };
    }
    let parsed;
    try {
      const raw = String(text);
      parsed = JSON.parse(raw.charCodeAt(0) === BOM_CODE ? raw.slice(1) : raw);
    } catch (_err) {
      return { ok: true, dropped: 0, recovered: quarantine("bad_json") };
    }
    if (!isObj(parsed) || !isObj(parsed.pilots)) return { ok: true, dropped: 0, recovered: quarantine("bad_shape") };
    if (!posInt(parsed.schemaVersion)) return { ok: true, dropped: 0, recovered: quarantine("bad_version") };
    if (parsed.schemaVersion > SCHEMA_VERSION) return { ok: true, dropped: 0, recovered: quarantine("future_version") };
    let dropped = 0;
    for (const [charKey, rawHosts] of Object.entries(parsed.pilots)) {
      const charId = Number(charKey);
      if (!posInt(charId) || String(charId) !== charKey || !isObj(rawHosts) || pilots.size >= maxPilots) {
        dropped += 1;
        continue;
      }
      const hosts = new Map();
      for (const [hostKey, rawHost] of Object.entries(rawHosts)) {
        const hostId = Number(hostKey);
        if (!posInt(hostId) || String(hostId) !== hostKey || hosts.size >= maxHostsPerPilot) {
          dropped += 1;
          continue;
        }
        const read = readHost(rawHost);
        dropped += read.dropped;
        if (read.repaired) dirty = true;
        if (read.entry) hosts.set(hostId, read.entry);
      }
      if (hosts.size > 0) pilots.set(charId, hosts);
      else dropped += 1;
    }
    if (dropped === 0) return { ok: true, dropped };
    bump("wingSets.store.entry.dropped", dropped);
    return { ok: true, dropped, backup: backUp(String(text)) };
  }

  function backUp(text) {
    const existing = backups();
    const same = existing.find((b) => readQuiet(b.file) === text);
    if (same) {
      dirty = true;
      return same.file;
    }
    const at = now();
    const target = `${filePath}${BACKUP_INFIX}${at}`;
    try {
      writeAtomic(target, text);
    } catch (_err) {
      bump("wingSets.store.backup.failed");
      readOnly = true;
      return null;
    }
    dirty = true;
    if (keepBackups > 0) {
      const older = existing.filter((b) => b.file !== target);
      for (const b of older.slice(Math.max(0, keepBackups - 1))) unlinkQuiet(b.file);
    }
    return target;
  }

  function load() {
    return { ...loadInner(), readOnly };
  }

  function entryOf(charId, hostShipId) {
    const hosts = pilots.get(Number(charId));
    return hosts ? hosts.get(Number(hostShipId)) || null : null;
  }

  function hostOf(charId, hostShipId) {
    const entry = entryOf(charId, hostShipId);
    return entry ? copyHost(entry) : null;
  }

  function touch(entry) {
    entry.usedAtMs = now();
    dirty = true;
  }

  function validIds(charId, hostShipId) {
    return posInt(Number(charId)) && posInt(Number(hostShipId));
  }

  function setOf(entry, setId) {
    return entry && typeof setId === "string" ? entry.sets.find((s) => s.id === setId) || null : null;
  }

  function nameTaken(entry, name, exceptId) {
    const lower = name.toLowerCase();
    return Boolean(entry) && entry.sets.some((s) => s.id !== exceptId && s.name.toLowerCase() === lower);
  }

  function autoName(entry) {
    for (let n = 1; ; n += 1) {
      const name = `${AUTO_NAME_PREFIX}${n}`;
      if (!nameTaken(entry, name, null)) return name;
    }
  }

  function addHost(charId, hostShipId) {
    let hosts = pilots.get(charId);
    if (!hosts) {
      if (pilots.size >= maxPilots) return null;
      hosts = new Map();
      pilots.set(charId, hosts);
    }
    if (hosts.size >= maxHostsPerPilot) {
      let oldest = null;
      for (const [id, entry] of hosts) {
        if (oldest === null || entry.usedAtMs < hosts.get(oldest).usedAtMs) oldest = id;
      }
      hosts.delete(oldest);
      bump("wingSets.store.host.evicted");
    }
    const entry = { active: null, nextId: 1, usedAtMs: now(), sets: [] };
    hosts.set(hostShipId, entry);
    return entry;
  }

  function create(charId, hostShipId, name) {
    if (!validIds(charId, hostShipId)) return { ok: false, reason: "NO_HOST" };
    const character = Number(charId);
    const host = Number(hostShipId);
    let entry = entryOf(character, host);
    const blank = name === undefined || name === null || String(name).trim() === "";
    const named = normalizeSetName(blank ? autoName(entry) : name, nameMaxChars);
    if (!named.ok) return named;
    const wanted = named.name;
    if (nameTaken(entry, wanted, null)) return { ok: false, reason: "NAME_TAKEN" };
    if (entry && entry.sets.length >= maxSetsPerHost) {
      bump("wingSets.store.full");
      return { ok: false, reason: "SETS_FULL" };
    }
    if (!entry) {
      entry = addHost(character, host);
      if (!entry) {
        bump("wingSets.store.full");
        return { ok: false, reason: "PILOTS_FULL" };
      }
    }
    const id = `w${entry.nextId}`;
    entry.nextId += 1;
    entry.sets.push({ id, name: wanted, ships: [] });
    touch(entry);
    return { ok: true, id, name: wanted, persisted: !readOnly };
  }

  function rename(charId, hostShipId, setId, name) {
    const entry = entryOf(charId, hostShipId);
    const set = setOf(entry, setId);
    if (!set) return { ok: false, reason: "SET_NOT_FOUND" };
    const named = normalizeSetName(name, nameMaxChars);
    if (!named.ok) return named;
    if (nameTaken(entry, named.name, set.id)) return { ok: false, reason: "NAME_TAKEN" };
    if (set.name !== named.name) {
      set.name = named.name;
      touch(entry);
    }
    return { ok: true, id: set.id, name: set.name, persisted: !readOnly };
  }

  function remove(charId, hostShipId, setId) {
    const entry = entryOf(charId, hostShipId);
    const set = setOf(entry, setId);
    if (!set) return { ok: false, reason: "SET_NOT_FOUND" };
    entry.sets = entry.sets.filter((s) => s !== set);
    if (entry.active === set.id) entry.active = null;
    touch(entry);
    return { ok: true, id: set.id, name: set.name, active: entry.active, persisted: !readOnly };
  }

  function assign(charId, hostShipId, setId, shipIds, on, inBay) {
    const entry = entryOf(charId, hostShipId);
    const set = setOf(entry, setId);
    if (!set) return { ok: false, reason: "SET_NOT_FOUND" };
    const ids = [...new Set((Array.isArray(shipIds) ? shipIds : []).map(Number).filter(posInt))];
    const present = (id) => !(inBay instanceof Set) || inBay.has(id);
    let changed = 0;
    let skipped = 0;
    if (on !== true) {
      const drop = new Set(ids.filter((id) => set.ships.includes(id)));
      if (drop.size > 0) {
        set.ships = set.ships.filter((id) => !drop.has(id));
        changed = drop.size;
        touch(entry);
      }
      return { ok: true, id: set.id, changed, skipped, persisted: !readOnly };
    }
    let purged = false;
    for (const id of ids) {
      if (set.ships.includes(id)) continue;
      if (!present(id)) {
        skipped += 1;
        continue;
      }
      if (set.ships.length >= maxShipsPerSet && !purged) {
        purged = true;
        const kept = set.ships.filter(present);
        if (kept.length !== set.ships.length) {
          set.ships = kept;
          touch(entry);
        }
      }
      if (set.ships.length >= maxShipsPerSet) {
        bump("wingSets.store.full");
        return { ok: false, reason: "SET_FULL", id: set.id, changed, skipped, persisted: !readOnly };
      }
      set.ships.push(id);
      changed += 1;
      touch(entry);
    }
    return { ok: true, id: set.id, changed, skipped, persisted: !readOnly };
  }

  function use(charId, hostShipId, setId) {
    const entry = entryOf(charId, hostShipId);
    if (setId === null || setId === undefined) {
      if (entry && entry.active !== null) {
        entry.active = null;
        touch(entry);
      }
      return { ok: true, active: null, persisted: !readOnly };
    }
    const set = setOf(entry, setId);
    if (!set) return { ok: false, reason: "SET_NOT_FOUND" };
    if (entry.active !== set.id) {
      entry.active = set.id;
      touch(entry);
    }
    return { ok: true, id: set.id, name: set.name, active: entry.active, persisted: !readOnly };
  }

  function flush() {
    if (!dirty) return { ok: true, written: false };
    if (readOnly) return { ok: false, reason: "READ_ONLY" };
    const written = write();
    if (!written.ok) return written;
    dirty = false;
    return { ok: true, written: true };
  }

  function stats() {
    let hosts = 0;
    for (const map of pilots.values()) hosts += map.size;
    return { pilots: pilots.size, hosts, dirty, readOnly, counters: { ...counters } };
  }

  return { filePath, load, hostOf, create, rename, remove, assign, use, flush, stats, isDirty: () => dirty,
    isReadOnly: () => readOnly };
}

module.exports = { WING_SETS_FILE_NAME, SCHEMA_VERSION, STORE_COUNTER_NAMES, RESERVED_SET_NAMES, normalizeSetName,
  createWingSetStore };
