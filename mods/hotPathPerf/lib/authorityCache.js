"use strict";

const crypto = require("crypto");
const fs = require("fs");
const Module = require("module");
const path = require("path");
const v8 = require("v8");
const { isDeepStrictEqual } = require("util");

const SCHEMA = "hotPathPerf.authority-cache.v1";
const MARKER = "__hotPathPerfAuthorityCache";
const SENTINEL = Symbol("hotPathPerf.authorityCache.sentinel");
const MOON_OVERLAY_MARKER = Symbol.for("evejs.moonOreAnomalies.contentOverlay");
const MOON_APPLY_NAME = "applyDungeonContentPacksWithMoon";
const MANIFEST_FILE = "authority-cache.json";
const PAYLOAD_FILE_RE = /^authority-[0-9a-f]{16}\.v8$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const TMP_FILE_RE = /^(?:authority-cache\.json|authority-[0-9a-f]{16}\.v8)\.(\d+)\.tmp$/;
const DATA_TABLES = Object.freeze(["dungeonAuthority", "dungeonClientContent", "npcProfiles"]);
const SOURCE_DIRS = Object.freeze(["contentPacks"]);
const SOURCE_EXTENSIONS = Object.freeze([".js", ".json"]);
const SOURCE_FILES = Object.freeze([
  "../package.json",
  "services/dungeon/dungeonAuthorityPayload.js",
  "services/_shared/staticJsonTableReader.js",
  "common/clone.js",
  "common/numbers.js",
  "config/securityMissionAnomic.js",
  "config/productionMissionPolicy.js",
  "config/productionMissionPolicy.json",
  "services/agent/careerAgentMissions.js",
  "services/agent/careerAgentChains.json",
  "services/dungeon/fracturedLegacyRuntime.js",
  "services/agent/bloodStainedStars.js",
  "services/agent/bloodStainedStars.data.json",
  "services/agent/bloodStainedStarsRemaining.data.json",
  "services/agent/bloodStainedStarsRemoteActions.json",
  "services/incursion/incursionAdmission.js",
  "services/incursion/incursionSiteAdmission.js",
  "services/incursion/incursionEncounterModel.js",
  "services/incursion/incursionSiteModel.js",
  "services/incursion/incursionLifecycleContract.js",
  "services/rewards/groupRewardCatalog.js",
  "services/rewards/groupRewardCatalog.json",
]);
const MS_PER_MINUTE = 60 * 1000;
const RECEIPT_FIELDS = Object.freeze(["id", "version", "packSha256", "payloadSha256"]);
const CHUNK_BYTES = 8 * 1024 * 1024;
const BYTES_PER_MB = 1024 * 1024;
const REASON_MAX = 160;

function isObject(value) {
  return Boolean(value) && typeof value === "object";
}

function fit(text) {
  const s = String(text);
  return s.length > REASON_MAX ? s.slice(0, REASON_MAX) : s;
}

function reasonOf(error) {
  if (error && typeof error.code === "string" && error.code) return error.code;
  return fit(error && error.message || error).replace(/\s+/g, "_");
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function updateWithFile(hash, file) {
  const fd = fs.openSync(file, "r");
  try {
    const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
    for (;;) {
      const read = fs.readSync(fd, chunk, 0, CHUNK_BYTES, null);
      if (read <= 0) break;
      hash.update(read === CHUNK_BYTES ? chunk : chunk.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash;
}

function fingerprintFile(file, mode) {
  try {
    if (mode === "stat") {
      const st = fs.statSync(file);
      return `stat:${st.size}:${st.mtimeMs}:${st.ino}`;
    }
    return `sha256:${updateWithFile(crypto.createHash("sha256"), file).digest("hex")}`;
  } catch (error) {
    if (error && error.code === "ENOENT") return "missing";
    throw error;
  }
}

function listSourceFiles(srcRoot) {
  const out = new Set(SOURCE_FILES);
  const walk = (rel) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(srcRoot, rel), { withFileTypes: true });
    } catch (_error) {
      out.add(`${rel}/`);
      return;
    }
    for (const entry of entries) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (SOURCE_EXTENSIONS.includes(path.extname(entry.name))) out.add(child);
    }
  };
  for (const dir of SOURCE_DIRS) walk(dir);
  return [...out].sort();
}

function hashSources(srcRoot) {
  const hash = crypto.createHash("sha256");
  for (const rel of listSourceFiles(srcRoot)) {
    hash.update(`${rel}\u0000`);
    try {
      updateWithFile(hash, path.join(srcRoot, rel));
    } catch (_error) {
      hash.update("missing");
    }
    hash.update("\u0000");
  }
  return hash.digest("hex");
}

function buildStaticKey(input) {
  const tables = {};
  for (const name of DATA_TABLES) tables[name] = fingerprintFile(input.tablePathOf(name), input.hashMode);
  const key = {
    schema: SCHEMA,
    modVersion: String(input.modVersion),
    nodeMajor: String(input.nodeVersion || "").split(".")[0],
    hashMode: input.hashMode,
    tables,
    sources: hashSources(input.srcRoot),
    compatibility: input.compatibility,
    ...input.keyPart,
  };
  return { key, hash: sha256(JSON.stringify(key)) };
}

function packKeyOf(loadedPacks) {
  if (!Array.isArray(loadedPacks)) return { ok: false, reason: "packs-shape" };
  const receipts = [];
  for (const entry of loadedPacks) {
    const validation = isObject(entry) ? entry.validation : null;
    const pack = isObject(entry) ? entry.pack : null;
    if (!isObject(validation) || !isObject(pack) || !isObject(pack.manifest) || pack.manifest.id !== validation.id) {
      return { ok: false, reason: "pack-receipt" };
    }
    const receipt = {};
    for (const field of RECEIPT_FIELDS) {
      if (typeof validation[field] !== "string" || validation[field] === "") return { ok: false, reason: "pack-receipt" };
      receipt[field] = validation[field];
    }
    receipts.push(receipt);
  }
  return { ok: true, receipts, hash: sha256(JSON.stringify(receipts)) };
}

function securityTemplateIDsOf(payload, security) {
  const ids = [];
  const templates = isObject(payload) && isObject(payload.templatesByID) ? payload.templatesByID : {};
  for (const [templateID, template] of Object.entries(templates)) {
    if (security.isInstalledSecurityMissionBinding(template)) ids.push(templateID);
  }
  return ids;
}

function restoreSecurity(payload, templateIDs, security) {
  const templates = payload.templatesByID;
  for (const templateID of templateIDs) {
    const template = Object.prototype.hasOwnProperty.call(templates, templateID) ? templates[templateID] : null;
    if (!isObject(template)) return { ok: false, reason: "security-missing" };
    try {
      security.markInstalledSecurityMissionBinding(template);
    } catch (_error) {
      return { ok: false, reason: "security-invalid" };
    }
    if (!security.isInstalledSecurityMissionBinding(template)) return { ok: false, reason: "security-unmarked" };
  }
  return { ok: true };
}

function unlinkQuiet(file) {
  try {
    fs.unlinkSync(file);
  } catch (_error) {
    return false;
  }
  return true;
}

function writeAtomic(file, buffer) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    const fd = fs.openSync(tmp, "w");
    try {
      let offset = 0;
      while (offset < buffer.length) offset += fs.writeSync(fd, buffer, offset, buffer.length - offset);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (error) {
    unlinkQuiet(tmp);
    throw error;
  }
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error && error.code === "ESRCH");
  }
}

function isOrphanTmp(name, mtimeMs, nowMs, maxAgeMs, pidAlive) {
  const match = TMP_FILE_RE.exec(name);
  if (!match) return false;
  const pid = Number(match[1]);
  if (pid === process.pid) return true;
  if (nowMs - mtimeMs >= maxAgeMs) return true;
  return !pidAlive(pid);
}

function isValidManifest(m) {
  return isObject(m) && m.schema === SCHEMA && typeof m.staticHash === "string" && HEX64_RE.test(m.staticHash) &&
    typeof m.packHash === "string" && HEX64_RE.test(m.packHash) && typeof m.file === "string" && PAYLOAD_FILE_RE.test(m.file) &&
    Number.isSafeInteger(m.bytes) && m.bytes > 0 && typeof m.sha256 === "string" && HEX64_RE.test(m.sha256) &&
    Array.isArray(m.securityTemplateIDs) && m.securityTemplateIDs.every((id) => typeof id === "string");
}

function createStore(dir, options = {}) {
  const manifestPath = path.join(dir, MANIFEST_FILE);
  const tmpMaxAgeMs = Math.max(1, Number(options.tmpMaxAgeMs) || 0);
  const pidAlive = typeof options.pidAlive === "function" ? options.pidAlive : isPidAlive;
  const now = typeof options.now === "function" ? options.now : Date.now;

  function mtimeOf(full) {
    try {
      return fs.statSync(full).mtimeMs;
    } catch (_error) {
      return 0;
    }
  }

  function sweepTmp(names) {
    let removed = 0;
    const nowMs = now();
    for (const name of names) {
      const full = path.join(dir, name);
      if (isOrphanTmp(name, mtimeOf(full), nowMs, tmpMaxAgeMs, pidAlive) && unlinkQuiet(full)) removed += 1;
    }
    return removed;
  }

  function listDir() {
    try {
      return fs.readdirSync(dir);
    } catch (_error) {
      return null;
    }
  }

  function sweep() {
    const names = listDir();
    return names ? sweepTmp(names) : 0;
  }

  function readManifest() {
    let raw;
    try {
      raw = fs.readFileSync(manifestPath, "utf8");
    } catch (_error) {
      return { ok: false, reason: "no-manifest" };
    }
    let manifest;
    try {
      manifest = JSON.parse(raw);
    } catch (_error) {
      return { ok: false, reason: "manifest-invalid" };
    }
    return isValidManifest(manifest) ? { ok: true, manifest } : { ok: false, reason: "manifest-invalid" };
  }

  function readPayload(manifest) {
    let buffer;
    try {
      buffer = fs.readFileSync(path.join(dir, manifest.file));
    } catch (_error) {
      return { ok: false, reason: "no-file" };
    }
    if (buffer.length !== manifest.bytes) return { ok: false, reason: "truncated" };
    if (sha256(buffer) !== manifest.sha256) return { ok: false, reason: "checksum" };
    let payload;
    try {
      payload = v8.deserialize(buffer);
    } catch (_error) {
      return { ok: false, reason: "deserialize" };
    }
    if (!isObject(payload) || !isObject(payload.templatesByID)) return { ok: false, reason: "shape" };
    return { ok: true, payload, bytes: buffer.length };
  }

  function cleanup(keepFiles, current) {
    const names = listDir();
    if (!names) return;
    sweepTmp(names);
    const older = [];
    for (const name of names) {
      const full = path.join(dir, name);
      if (name !== current && PAYLOAD_FILE_RE.test(name)) older.push({ full, mtimeMs: mtimeOf(full) });
    }
    older.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const entry of older.slice(Math.max(0, keepFiles - 1))) unlinkQuiet(entry.full);
  }

  function write(entry) {
    fs.mkdirSync(dir, { recursive: true });
    const file = `authority-${sha256(`${entry.staticHash}:${entry.packHash}`).slice(0, 16)}.v8`;
    writeAtomic(path.join(dir, file), entry.buffer);
    const manifest = {
      schema: SCHEMA,
      staticHash: entry.staticHash,
      packHash: entry.packHash,
      file,
      bytes: entry.buffer.length,
      sha256: sha256(entry.buffer),
      securityTemplateIDs: entry.securityTemplateIDs,
      staticKey: entry.staticKey,
      packs: entry.packs,
      writtenAt: new Date(entry.nowMs).toISOString(),
    };
    writeAtomic(manifestPath, Buffer.from(JSON.stringify(manifest, null, 1)));
    cleanup(entry.keepFiles, file);
    return { file, bytes: entry.buffer.length };
  }

  function remove() {
    const read = readManifest();
    unlinkQuiet(manifestPath);
    if (read.ok) unlinkQuiet(path.join(dir, read.manifest.file));
  }

  return { dir, readManifest, readPayload, write, remove, sweep };
}

function markWrapped(wrapper, original) {
  Object.defineProperty(wrapper, MARKER, { value: original });
  Object.defineProperty(wrapper, "name", { value: original.name });
  return wrapper;
}

function createAuthorityCache(options = {}) {
  const config = options.config || {};
  const log = options.log || (() => {});
  const clock = typeof options.clock === "function" ? options.clock : Date.now;
  const tmpMaxAgeMs = Math.max(1, Number(config.authorityCacheTmpMaxAgeMin) || 0) * MS_PER_MINUTE;
  const store = options.store || createStore(options.dir, { tmpMaxAgeMs });
  const mainThread = options.isMainThread !== false;
  const onBoundary = typeof options.onBoundary === "function" ? options.onBoundary : null;
  const keyPartOf = typeof options.keyPartOf === "function" ? options.keyPartOf : () => null;
  const modVersion = String(options.modVersion || "");
  const nodeVersion = options.nodeVersion || process.version;
  const verify = config.authorityCacheVerify === true;
  const hashMode = config.authorityCacheHashMode === "stat" ? "stat" : "sha256";
  const keepFiles = Math.max(1, Math.floor(Number(config.authorityCacheKeepFiles) || 1));
  const maxBytes = Math.max(1, Number(config.authorityCacheMaxMb) || 0) * BYTES_PER_MB;
  const sentinels = new WeakSet();
  let disabledReason = null;
  let readWrapped = false;
  let applyWrapped = false;
  let manager = null;
  let security = null;
  let srcRoot = null;
  let tablePathOf = null;
  let vendorRead = null;
  let ourApply = null;
  let consumed = false;
  let pending = null;
  let staticInfo = null;
  let outcome = null;

  const elapsed = (t0) => Math.max(0, Math.round(clock() - t0));
  const boundary = (name) => {
    if (!onBoundary) return;
    try {
      onBoundary(name);
    } catch (_error) {
    }
  };

  function disable(reason, detail) {
    if (disabledReason) return;
    disabledReason = String(reason);
    pending = null;
    log(`WARN authorityCache disabled: ${disabledReason}${detail ? ` (${fit(detail)})` : ""}`);
  }

  function report(kind, reason, readMs, bytes, extra = "") {
    outcome = kind;
    log(`authorityCache ${kind} reason=${reason} readMs=${readMs} bytes=${bytes}${extra}`);
  }

  function chainOk() {
    const current = manager.applyDungeonContentPacks;
    if (current === ourApply) return true;
    return manager[MOON_OVERLAY_MARKER] === true && typeof current === "function" && current.name === MOON_APPLY_NAME;
  }

  function computeStatic() {
    let compatibility;
    try {
      compatibility = JSON.stringify(manager.contentPackCompatibility());
    } catch (error) {
      compatibility = `unavailable:${reasonOf(error)}`;
    }
    return buildStaticKey({ tablePathOf, hashMode, modVersion, nodeVersion, srcRoot, compatibility, keyPart: keyPartOf() });
  }

  function persist(result, info, loadedPacks, reason, keyMs) {
    if (!info) {
      report("miss", reason, keyMs, 0, " write=skip");
      return;
    }
    const t0 = clock();
    try {
      const packs = packKeyOf(loadedPacks);
      if (!packs.ok) {
        report("miss", reason, keyMs, 0, ` write=skip:${packs.reason}`);
        return;
      }
      const applied = isObject(result) && isObject(result.meta) ? result.meta.installedContentPacks : null;
      if (!isDeepStrictEqual(applied, packs.receipts)) {
        report("miss", reason, keyMs, 0, " write=skip:receipts-differ");
        return;
      }
      const securityTemplateIDs = securityTemplateIDsOf(result, security);
      const buffer = v8.serialize(result);
      if (buffer.length > maxBytes) {
        report("miss", reason, keyMs, buffer.length, " write=skip:too-large");
        return;
      }
      store.write({
        staticHash: info.hash, packHash: packs.hash, staticKey: info.key, packs: packs.receipts,
        buffer, securityTemplateIDs, keepFiles, nowMs: Date.now(),
      });
      report("miss", reason, keyMs, buffer.length, ` writeMs=${elapsed(t0)} security=${securityTemplateIDs.length}`);
    } catch (error) {
      report("miss", reason, keyMs, 0, ` write=failed:${reasonOf(error)}`);
    }
  }

  function applyFromSentinel(self, original, args) {
    const rest = Array.prototype.slice.call(args, 1);
    const loadedPacks = args[1];
    const t0 = clock();
    const info = staticInfo;
    const packs = packKeyOf(loadedPacks);
    const read = store.readManifest();
    let reason;
    if (!packs.ok) reason = packs.reason;
    else if (!read.ok) reason = read.reason;
    else if (read.manifest.staticHash !== info.hash) reason = "manifest-changed";
    else if (read.manifest.packHash !== packs.hash) reason = "pack-key";
    else {
      const loaded = store.readPayload(read.manifest);
      const restored = loaded.ok ? restoreSecurity(loaded.payload, read.manifest.securityTemplateIDs, security) : loaded;
      if (restored.ok) {
        const readMs = info.keyMs + elapsed(t0);
        if (!verify) {
          report("hit", "key", readMs, loaded.bytes);
          return loaded.payload;
        }
        const vendor = original.call(self, vendorRead(), ...rest);
        const match = isDeepStrictEqual(vendor, loaded.payload);
        log(`authorityCache verify ${match ? "match" : "mismatch"} readMs=${readMs} bytes=${loaded.bytes}`);
        if (match) {
          report("hit", "key", readMs, loaded.bytes, " verify=match");
          return loaded.payload;
        }
        store.remove();
        report("miss", "verify-mismatch", readMs, loaded.bytes, " write=skip");
        return vendor;
      }
      reason = restored.reason;
    }
    const keyMs = info.keyMs + elapsed(t0);
    const result = original.call(self, vendorRead(), ...rest);
    persist(result, packs.ok ? info : null, loadedPacks, reason, keyMs);
    return result;
  }

  function wrapRead(original) {
    return markWrapped(function hotPathPerfAuthorityRead(...args) {
      boundary("authorityStart");
      if (args.length !== 0 || consumed || disabledReason || !applyWrapped || !mainThread) return original.apply(this, args);
      consumed = true;
      const t0 = clock();
      if (typeof store.sweep === "function") {
        const swept = store.sweep();
        if (swept > 0) log(`authorityCache removed ${swept} orphan tmp file(s)`);
      }
      let reason = null;
      let info = null;
      if (!chainOk()) {
        reason = "wrapper-chain";
      } else {
        try {
          info = computeStatic();
        } catch (error) {
          reason = `static-key:${reasonOf(error)}`;
        }
      }
      if (info) {
        const read = store.readManifest();
        if (read.ok && read.manifest.staticHash === info.hash) {
          staticInfo = { ...info, keyMs: elapsed(t0) };
          const sentinel = Object.freeze({ [SENTINEL]: info.hash });
          sentinels.add(sentinel);
          return sentinel;
        }
        reason = read.ok ? "static-key" : read.reason;
      }
      const keyMs = elapsed(t0);
      const base = original.apply(this, args);
      pending = { base, reason, keyMs, info };
      return base;
    }, original);
  }

  function wrapApply(original) {
    return markWrapped(function hotPathPerfAuthorityApply(basePayload) {
      try {
        if (isObject(basePayload) && sentinels.has(basePayload)) return applyFromSentinel(this, original, arguments);
        const scope = pending;
        if (!scope || scope.base !== basePayload) return original.apply(this, arguments);
        pending = null;
        const result = original.apply(this, arguments);
        persist(result, scope.info, arguments[1], scope.reason, scope.keyMs);
        return result;
      } finally {
        boundary("authorityEnd");
      }
    }, original);
  }

  function patchPayload(exportsValue, filename, overrides = {}) {
    if (disabledReason || readWrapped) return readWrapped;
    const original = isObject(exportsValue) ? exportsValue.readCoreDungeonAuthorityPayload : null;
    if (typeof original !== "function") {
      disable("drift", "DRIFT: dungeonAuthorityPayload.readCoreDungeonAuthorityPayload");
      return false;
    }
    if (original[MARKER]) {
      readWrapped = true;
      return true;
    }
    srcRoot = path.resolve(path.dirname(String(filename)), "..", "..");
    const requireNear = Module.createRequire(String(filename));
    tablePathOf = typeof overrides.tablePathOf === "function"
      ? overrides.tablePathOf
      : (name) => requireNear("../_shared/staticJsonTableReader").staticJsonTablePath(name);
    vendorRead = original;
    exportsValue.readCoreDungeonAuthorityPayload = wrapRead(original);
    readWrapped = true;
    return true;
  }

  function patchManager(exportsValue, filename, overrides = {}) {
    if (disabledReason || applyWrapped) return applyWrapped;
    if (!readWrapped) {
      disable("order", "contentPackManager loaded before dungeonAuthorityPayload");
      return false;
    }
    if (!isObject(exportsValue)) {
      disable("drift", "DRIFT: contentPackManager exports");
      return false;
    }
    if (exportsValue[MOON_OVERLAY_MARKER]) {
      disable("drift", "DRIFT: moonOreAnomalies overlay installed before the cache wrap; "
        + "load hotPathPerf before moonoreanomalies");
      return false;
    }
    const missing = [];
    if (typeof exportsValue.applyDungeonContentPacks !== "function") missing.push("applyDungeonContentPacks");
    if (typeof exportsValue.contentPackCompatibility !== "function") missing.push("contentPackCompatibility");
    let sec = overrides.security || null;
    if (!sec) {
      try {
        sec = Module.createRequire(String(filename))("./securityMissionBinding");
      } catch (_error) {
        sec = null;
      }
    }
    if (!isObject(sec) || typeof sec.markInstalledSecurityMissionBinding !== "function") missing.push("markInstalledSecurityMissionBinding");
    if (!isObject(sec) || typeof sec.isInstalledSecurityMissionBinding !== "function") missing.push("isInstalledSecurityMissionBinding");
    if (missing.length > 0) {
      disable("drift", `DRIFT: ${missing.join(", ")}`);
      return false;
    }
    security = sec;
    manager = exportsValue;
    const original = exportsValue.applyDungeonContentPacks;
    ourApply = original[MARKER] ? original : wrapApply(original);
    exportsValue.applyDungeonContentPacks = ourApply;
    applyWrapped = true;
    return true;
  }

  function status() {
    return { disabledReason, readWrapped, applyWrapped, verify, hashMode, consumed, outcome };
  }

  return { patchPayload, patchManager, disable, status };
}

module.exports = {
  createAuthorityCache, createStore, buildStaticKey, packKeyOf, restoreSecurity, securityTemplateIDsOf, listSourceFiles,
  fingerprintFile, isOrphanTmp, writeAtomic, SCHEMA, MARKER, SENTINEL, MOON_OVERLAY_MARKER, MANIFEST_FILE, DATA_TABLES, SOURCE_FILES, RECEIPT_FIELDS,
};
