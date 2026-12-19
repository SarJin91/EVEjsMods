/**
 * Runs inside a container of the game image, as root, with the volumes mounted and no other file of this package.
 * Prints JSON lines: any number of {"progress":...}, then the result, which has the field "ok".
 * Archive layout: world/ (copy of the data volume) and season.json, written last, so its absence marks a partial copy.
 */

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const childProcess = require("node:child_process");

const SCHEMA = "evejs.season.v1";
const META_FILE = "season.json";
const WORLD_DIR = "world";
const GAME_DIR = "gameStore";
const DATABASE = [GAME_DIR, "gamestore.sqlite"];
/** The database creator writes it after all its tables. */
const MANIFEST = [GAME_DIR, "manifest.json"];
const MARKET = ["market", "market.sqlite"];
const MODS_DIR = "mods";
const SETTINGS_FILE = "settings.override.json";
const SETTINGS_SCHEMA = 1;
const GALAXY_MOD = "createNewEden";
const SEASON_FILE = "galaxy.json";
const FILE_MODE = 0o644;
const INCOMING = ".season-in-";
const OUTGOING = ".season-out-";
const REPLACED = ".season-old-";
/** An empty folder that a new world has from its emptying until it is finished. Nothing else may be built or deleted. */
const BUILDING = ".season-new-";
const BLOCK_BYTES = 4096;
const BOM = 0xfeff;
const PROGRESS_INTERVAL_MS = 2000;
const MAX_ERROR_CHARS = 500;

function refusal(reason, detail, extra = {}) {
  return { ok: false, reason, detail: detail || null, ...extra };
}

function errorText(err) {
  return String((err && (err.message || err.code)) || err);
}

function copyTree(from, to) {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn("cp", ["-a", "--", from, to],
      { shell: false, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr = (stderr + chunk).slice(0, MAX_ERROR_CHARS);
    });
    child.on("error", reject);
    child.on("close", (status, signal) => {
      if (status === 0) resolve();
      else reject(new Error(`cp failed: ${stderr.trim() || signal || `exit ${status}`}`));
    });
  });
}

function syncDisk() {
  const res = childProcess.spawnSync("sync", [], { encoding: "utf8", shell: false });
  if (res.status !== 0) {
    const why = res.stderr || (res.error && res.error.message) || "";
    throw new Error(`sync failed: ${why.trim().slice(0, MAX_ERROR_CHARS)}`);
  }
}

function diskOf(dir) {
  const disk = fs.statfsSync(dir);
  return { free: disk.bavail * disk.bsize, used: (disk.blocks - disk.bfree) * disk.bsize };
}

/** Reports the growth of the disk that holds dir while work runs. */
async function withProgress({ report, phase, dir, totalBytes, intervalMs = PROGRESS_INTERVAL_MS }, work) {
  const usedBefore = diskOf(dir).used;
  report({ phase, doneBytes: 0, totalBytes });
  const timer = setInterval(() => {
    try {
      const grown = diskOf(dir).used - usedBefore;
      report({ phase, doneBytes: Math.min(totalBytes, Math.max(0, grown)), totalBytes });
    } catch (_err) {
      // An unreadable disk usage only skips one report.
    }
  }, intervalMs);
  try {
    await work();
  } finally {
    clearInterval(timer);
  }
}

function byName(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Counts and a digest over path, type, owner, mode, size and mtime of everything below root. */
function measure(root, skip = []) {
  const hash = crypto.createHash("sha256");
  const out = { files: 0, dirs: 0, bytes: 0, diskBytes: 0 };
  const visit = (abs, rel) => {
    const st = fs.lstatSync(abs, { bigint: true });
    const head = `${rel}\0${st.mode}\0${st.uid}\0${st.gid}`;
    if (st.isDirectory()) {
      hash.update(`d\0${head}\n`);
      if (rel !== ".") out.dirs += 1;
      out.diskBytes += BLOCK_BYTES;
      for (const name of fs.readdirSync(abs).sort(byName)) {
        if (rel === "." && skip.includes(name)) continue;
        visit(path.join(abs, name), rel === "." ? name : `${rel}/${name}`);
      }
      return;
    }
    out.files += 1;
    if (st.isSymbolicLink()) {
      hash.update(`l\0${head}\0${fs.readlinkSync(abs)}\n`);
      return;
    }
    if (!st.isFile()) {
      hash.update(`o\0${head}\n`);
      return;
    }
    const size = Number(st.size);
    out.bytes += size;
    out.diskBytes += Math.ceil(size / BLOCK_BYTES) * BLOCK_BYTES;
    hash.update(`f\0${head}\0${size}\0${st.mtimeNs}\n`);
  };
  visit(root, ".");
  return { ...out, digest: hash.digest("hex") };
}

function sameContent(a, b) {
  return a.files === b.files && a.dirs === b.dirs && a.bytes === b.bytes && a.digest === b.digest;
}

function counts(m) {
  return `${m.files} files, ${m.bytes} bytes`;
}

/**
 * What an interrupted operation left in the world. Files of the world are only ever moved while .season-out-* exists,
 * so without it and .season-new-* the world is complete, and the other two hold nothing that belongs to it.
 * @returns {{unfinished:string[], rubbish:string[], building:string|null}} building: the stamp of a new world that is
 *   not finished, when no file of another world is left beside it
 */
function leftoversOf(world) {
  const names = fs.readdirSync(world)
    .filter((n) => [INCOMING, OUTGOING, REPLACED, BUILDING].some((prefix) => n.startsWith(prefix))).sort(byName);
  const swapOpen = names.some((n) => n.startsWith(OUTGOING));
  const marker = names.find((n) => n.startsWith(BUILDING));
  const open = swapOpen || Boolean(marker);
  return {
    unfinished: open ? names : [], rubbish: open ? [] : names,
    building: marker && !swapOpen ? marker.slice(BUILDING.length) : null,
  };
}

function hasFile(world, parts) {
  const st = fs.statSync(path.join(world, ...parts), { throwIfNoEntry: false });
  return Boolean(st) && st.isFile() && st.size > 0;
}

/** @returns {object|null} a refusal when the world is not the unfinished new world with this stamp */
function otherWorld(world, stamp) {
  return stamp && leftoversOf(world).building === stamp ? null
    : refusal("WORLD_CHANGED", `${world} does not hold the unfinished new world ${stamp}`, { worldIntact: true });
}

/** Copies the whole world, or every entry of it except the skipped ones. */
async function copyWorld(copy, from, to, skip) {
  if (skip.length === 0) {
    await copy(from, to);
    return;
  }
  fs.mkdirSync(to);
  for (const name of fs.readdirSync(from)) {
    if (!skip.includes(name)) await copy(path.join(from, name), path.join(to, name));
  }
  const root = fs.statSync(from);
  fs.chownSync(to, root.uid, root.gid);
  fs.chmodSync(to, root.mode);
}

function readJson(file) {
  try {
    const text = fs.readFileSync(file, "utf8");
    return JSON.parse(text.charCodeAt(0) === BOM ? text.slice(1) : text);
  } catch (_err) {
    return null;
  }
}

/** Commit, EveJS version and mod versions of the image. */
function imageFacts(appRoot) {
  const inputs = readJson(path.join(appRoot, "docker", "build-inputs.json"));
  const pkg = readJson(path.join(appRoot, "server", "package.json"));
  const mods = {};
  let dirs = [];
  try {
    dirs = fs.readdirSync(path.join(appRoot, "mods")).sort(byName);
  } catch (_err) {
    dirs = [];
  }
  for (const dir of dirs) {
    const manifest = readJson(path.join(appRoot, "mods", dir, "evejs-launcher.mod.json"));
    if (manifest && manifest.version) mods[dir] = String(manifest.version);
  }
  return { commit: (inputs && inputs.contextCommit) || null, evejs: (pkg && pkg.version) || null, mods };
}

function readArchive(dir) {
  const file = path.join(dir, META_FILE);
  if (!fs.existsSync(file)) return refusal("ARCHIVE_INCOMPLETE", `no ${META_FILE}`);
  const meta = readJson(file);
  if (!meta || meta.schema !== SCHEMA || !meta.content || typeof meta.content.digest !== "string") {
    return refusal("ARCHIVE_METADATA_INVALID", META_FILE);
  }
  return { ok: true, meta };
}

function verifyArchive(dir) {
  const read = readArchive(dir);
  if (!read.ok) return read;
  const worldDir = path.join(dir, WORLD_DIR);
  if (!fs.existsSync(worldDir)) return refusal("ARCHIVE_DAMAGED", `no ${WORLD_DIR}/`);
  const found = measure(worldDir);
  if (!sameContent(found, read.meta.content)) {
    return refusal("ARCHIVE_DAMAGED", `expected ${counts(read.meta.content)}, found ${counts(found)}`);
  }
  return read;
}

const sha256Of = (content) => crypto.createHash("sha256").update(content).digest("hex");

/** @returns {object|null} a refusal unless Create New Eden is in this EveJS and reads the season file */
function galaxyProblem({ appRoot, document, sha256 }) {
  const mod = path.join(appRoot, MODS_DIR, GALAXY_MOD);
  try {
    if (sha256Of(fs.readFileSync(document)) !== sha256) return refusal("GALAXY_DAMAGED", `${document} was changed`);
  } catch (err) {
    return refusal("GALAXY_DAMAGED", errorText(err));
  }
  // The launcher renames the loader of a mod that is turned off.
  if (!hasFile(mod, ["loader.js"])) return refusal("GALAXY_UNSUPPORTED", `${mod} has no loader.js`);
  try {
    const read = require(path.join(mod, "lib", "season.js")).readSeason(document);
    return read.ok ? null : refusal("GALAXY_UNSUPPORTED", `${mod} cannot read the season file: ${read.reason}`);
  } catch (err) {
    return refusal("GALAXY_UNSUPPORTED", `${mod} cannot read season files: ${errorText(err)}`);
  }
}

/** same: the world already is what the archive holds. document: the season file that a new world will get. */
function inspect({ world, archive, appRoot, document, sha256 }) {
  const leftovers = leftoversOf(world);
  const content = measure(world, leftovers.rubbish);
  const saved = archive ? verifyArchive(archive) : null;
  return {
    ok: true, content, leftovers, disk: diskOf(world), image: imageFacts(appRoot), archive: saved,
    same: Boolean(saved && saved.ok) && sameContent(content, saved.meta.content),
    ...(document ? { galaxyProblem: galaxyProblem({ appRoot, document, sha256 }) } : {}),
  };
}

/** Works also while the server writes to the world; the size is then null when a file disappeared meanwhile. */
function status({ world, appRoot }) {
  const leftovers = leftoversOf(world);
  let bytes = null;
  try {
    bytes = measure(world, leftovers.rubbish).bytes;
  } catch (_err) {
    bytes = null;
  }
  return {
    ok: true, bytes, leftovers, database: hasFile(world, DATABASE), market: hasFile(world, MARKET), disk: diskOf(world),
    image: imageFacts(appRoot),
  };
}

function describe({ archives }) {
  return {
    ok: true,
    archives: fs.readdirSync(archives).sort(byName)
      .map((volume) => ({ volume, ...readArchive(path.join(archives, volume)) })),
  };
}

function writeMeta(dir, meta) {
  const tmp = path.join(dir, `${META_FILE}.tmp`);
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeSync(fd, `${JSON.stringify(meta, null, 1)}\n`);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, path.join(dir, META_FILE));
}

async function save({ world, archive, appRoot, meta }, io = {}) {
  const copy = io.copyTree || copyTree;
  const sync = io.sync || syncDisk;
  const report = io.report || (() => {});
  if (fs.readdirSync(archive).length > 0) return refusal("ARCHIVE_NOT_EMPTY", archive);
  report({ phase: "measuring", doneBytes: 0, totalBytes: 0 });
  const { unfinished, rubbish } = leftoversOf(world);
  const before = measure(world, rubbish);
  const totalBytes = before.bytes;
  const target = path.join(archive, WORLD_DIR);
  try {
    await withProgress({ report, phase: "copying", dir: archive, totalBytes, intervalMs: io.intervalMs },
      () => copyWorld(copy, world, target, rubbish));
    sync();
  } catch (err) {
    return refusal("COPY_FAILED", errorText(err));
  }
  report({ phase: "verifying", doneBytes: totalBytes, totalBytes });
  const copied = measure(target);
  if (!sameContent(before, copied)) {
    return refusal("COPY_MISMATCH", `source ${counts(before)}, copy ${counts(copied)}`);
  }
  if (!sameContent(before, measure(world, rubbish))) {
    return refusal("WORLD_CHANGED", "the world changed during the copy");
  }
  const full = {
    schema: SCHEMA, ...meta, interrupted: unfinished.length > 0 || meta.interrupted === true,
    image: imageFacts(appRoot), content: copied,
  };
  writeMeta(archive, full);
  sync();
  return { ok: true, meta: full };
}

/**
 * Replaces the content of the world with an archive, or with nothing. The old content is deleted only after the
 * backup is proven to equal it and the new content is verified in place; until then every step is undone on error.
 * Renaming .season-out-* to .season-old-* is the commit: from then on the old content is rubbish.
 * With building the empty world gets the marker of a new world that is not finished.
 */
async function replace({ world, backup, archive, stamp, building = false }, io = {}) {
  const copy = io.copyTree || copyTree;
  const sync = io.sync || syncDisk;
  const rename = io.rename || fs.renameSync;
  const remove = io.remove || ((target) => fs.rmSync(target, { recursive: true, force: true }));
  const report = io.report || (() => {});
  const intact = { worldIntact: true };
  report({ phase: "checking", doneBytes: 0, totalBytes: 0 });
  const saved = verifyArchive(backup);
  if (!saved.ok) return refusal("BACKUP_NOT_VERIFIED", `${saved.reason} ${saved.detail}`, intact);
  const { rubbish } = leftoversOf(world);
  if (!sameContent(saved.meta.content, measure(world, rubbish))) {
    return refusal("BACKUP_DIFFERS", "the backup is not a copy of the current world", intact);
  }
  const incomingName = `${INCOMING}${stamp}`;
  const incoming = path.join(world, incomingName);
  const outgoingName = `${OUTGOING}${stamp}`;
  const outgoing = path.join(world, outgoingName);
  const replacedName = `${REPLACED}${stamp}`;
  const replaced = path.join(world, replacedName);
  const marker = path.join(world, `${BUILDING}${stamp}`);
  if ([incoming, outgoing, replaced].some((dir) => fs.existsSync(dir))) return refusal("STAMP_IN_USE", stamp, intact);

  let wanted = null;
  if (archive) {
    const source = verifyArchive(archive);
    if (!source.ok) return refusal(source.reason, source.detail, intact);
    wanted = source.meta.content;
    let problem = null;
    try {
      await withProgress(
        { report, phase: "staging", dir: world, totalBytes: wanted.bytes, intervalMs: io.intervalMs },
        () => copy(path.join(archive, WORLD_DIR), incoming),
      );
      sync();
      const staged = measure(incoming);
      if (!sameContent(staged, wanted)) {
        problem = refusal("COPY_MISMATCH", `archive ${counts(wanted)}, copy ${counts(staged)}`, intact);
      }
    } catch (err) {
      problem = refusal("COPY_FAILED", errorText(err), intact);
    }
    if (!problem && !sameContent(saved.meta.content, measure(world, [incomingName, ...rubbish]))) {
      problem = refusal("WORLD_CHANGED", "the world changed after its backup", intact);
    }
    if (problem) {
      try {
        remove(incoming);
      } catch (err) {
        problem.detail = `${problem.detail}; ${incomingName} not removed (${errorText(err)})`;
      }
      return problem;
    }
  }

  report({ phase: "swapping", doneBytes: 0, totalBytes: 0 });
  const rootBefore = fs.statSync(world);
  const moved = [];
  const move = (from, to) => {
    rename(from, to);
    moved.push([from, to]);
  };
  try {
    fs.mkdirSync(outgoing);
    for (const name of fs.readdirSync(world)) {
      if (name !== incomingName && name !== outgoingName) move(path.join(world, name), path.join(outgoing, name));
    }
    if (archive) {
      for (const name of fs.readdirSync(incoming)) move(path.join(incoming, name), path.join(world, name));
      const root = fs.statSync(incoming);
      fs.chownSync(world, root.uid, root.gid);
      fs.chmodSync(world, root.mode);
    }
    const now = measure(world, [incomingName, outgoingName]);
    if (wanted ? !sameContent(now, wanted) : now.files + now.dirs > 0) {
      throw new Error(`unexpected content after the swap: ${counts(now)}`);
    }
    if (building) fs.mkdirSync(marker);
    sync();
    rename(outgoing, replaced);
  } catch (err) {
    const failed = refusal("SWAP_FAILED", errorText(err), intact);
    try {
      if (!fs.existsSync(outgoing) && fs.existsSync(replaced)) rename(replaced, outgoing);
      if (building && fs.existsSync(marker)) fs.rmdirSync(marker);
      for (const [from, to] of moved.reverse()) rename(to, from);
      fs.chownSync(world, rootBefore.uid, rootBefore.gid);
      fs.chmodSync(world, rootBefore.mode);
      if (fs.existsSync(outgoing)) fs.rmdirSync(outgoing);
    } catch (undoErr) {
      return refusal("SWAP_UNDO_FAILED", `${errorText(err)}; undo: ${errorText(undoErr)}`, { worldIntact: false });
    }
    try {
      remove(incoming);
    } catch (removeErr) {
      failed.detail = `${failed.detail}; ${incomingName} not removed (${errorText(removeErr)})`;
    }
    return failed;
  }
  report({ phase: "cleaning", doneBytes: 0, totalBytes: 0 });
  const warnings = [];
  try {
    sync();
    remove(replaced);
    remove(incoming);
    sync();
  } catch (err) {
    warnings.push(`old files not fully removed: ${errorText(err)}`);
  }
  return { ok: true, content: wanted, warnings };
}

/**
 * Deletes a new world that is not finished and puts the archive in its place. Deleting first needs no room for both. The
 * marker is removed last, so after a failure at any point the same call does the rest.
 */
async function undoNew({ world, archive, stamp }, io = {}) {
  const copy = io.copyTree || copyTree;
  const sync = io.sync || syncDisk;
  const rename = io.rename || fs.renameSync;
  const remove = io.remove || ((target) => fs.rmSync(target, { recursive: true, force: true }));
  const report = io.report || (() => {});
  report({ phase: "checking", doneBytes: 0, totalBytes: 0 });
  const other = otherWorld(world, stamp);
  if (other) return other;
  const source = verifyArchive(archive);
  if (!source.ok) return refusal(source.reason, source.detail, { worldIntact: true });
  const wanted = source.meta.content;
  const markerName = `${BUILDING}${stamp}`;
  const incoming = path.join(world, `${INCOMING}${stamp}`);
  try {
    for (const name of fs.readdirSync(world)) {
      if (name !== markerName) remove(path.join(world, name));
    }
    await withProgress({ report, phase: "staging", dir: world, totalBytes: wanted.bytes, intervalMs: io.intervalMs },
      () => copy(path.join(archive, WORLD_DIR), incoming));
    report({ phase: "swapping", doneBytes: 0, totalBytes: 0 });
    for (const name of fs.readdirSync(incoming)) rename(path.join(incoming, name), path.join(world, name));
    const root = fs.statSync(incoming);
    fs.chownSync(world, root.uid, root.gid);
    fs.chmodSync(world, root.mode);
    remove(incoming);
    const now = measure(world, [markerName]);
    if (!sameContent(now, wanted)) return refusal("COPY_MISMATCH", `archive ${counts(wanted)}, copy ${counts(now)}`);
    sync();
    remove(path.join(world, markerName));
    sync();
  } catch (err) {
    return refusal("COPY_FAILED", errorText(err));
  }
  return { ok: true, content: wanted, warnings: [] };
}

/** Deletes a game database that was not built to its end: with any part of it there, init would not build it again. */
function resetDatabase({ world, stamp }) {
  const other = otherWorld(world, stamp);
  if (other) return other;
  const finished = hasFile(world, MANIFEST) && hasFile(world, DATABASE);
  if (!finished) fs.rmSync(path.join(world, GAME_DIR), { recursive: true, force: true });
  return { ok: true, removed: !finished };
}

/** Ends the building of a new world; it may be repeated. */
function finishNew({ world, stamp }) {
  fs.rmSync(path.join(world, `${BUILDING}${stamp}`), { recursive: true, force: true });
  return { ok: true };
}

function entryOf(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false }) || null;
}

/** Gives the new entry the owner and the rights of the one it is made after. */
function makeLike(target, model) {
  const st = fs.statSync(model);
  fs.chownSync(target, st.uid, st.gid);
  fs.chmodSync(target, st.mode);
}

/**
 * The settings of Create New Eden for a world without its galaxy: a galaxy is only turned on by the step that places it.
 * @returns {Buffer|string} the file as it was, or with galaxyEnabled false and the next revision
 */
function galaxyOff(file) {
  const read = readJson(file);
  const values = isObject(read) && read.schemaVersion === SETTINGS_SCHEMA && isObject(read.values) ? read.values : null;
  if (!values || !Object.hasOwn(values, "galaxyEnabled") || values.galaxyEnabled === false) return fs.readFileSync(file);
  const revision = Number.isSafeInteger(read.revision) && read.revision >= 0 ? read.revision : 0;
  return `${JSON.stringify({ ...read, revision: revision + 1, values: { ...values, galaxyEnabled: false } }, null, 2)}\n`;
}

/**
 * Copies the settings that the player chose for the mods from a save to a new world. Nothing else of the save is
 * copied, and settings that the new world already has stay.
 * @returns {{ok:true, copied:string[], failed:string[]}}
 */
function copySettings({ backup, world }) {
  const from = path.join(backup, WORLD_DIR, MODS_DIR);
  const to = path.join(world, MODS_DIR);
  const out = { ok: true, copied: [], failed: [] };
  const isFolder = (dir) => Boolean(entryOf(dir)) && entryOf(dir).isDirectory();
  const mods = isFolder(from) ? fs.readdirSync(from).sort(byName) : [];
  for (const mod of mods) {
    const source = path.join(from, mod, SETTINGS_FILE);
    const target = path.join(to, mod, SETTINGS_FILE);
    try {
      if (!isFolder(path.join(from, mod)) || !entryOf(source) || !entryOf(source).isFile() || entryOf(target)) continue;
      for (const [dir, model] of [[to, from], [path.join(to, mod), path.join(from, mod)]]) {
        if (entryOf(dir)) continue;
        fs.mkdirSync(dir);
        makeLike(dir, model);
      }
      const tmp = `${target}.tmp`;
      fs.writeFileSync(tmp, mod === GALAXY_MOD ? galaxyOff(source) : fs.readFileSync(source), { flush: true });
      makeLike(tmp, source);
      fs.renameSync(tmp, target);
      out.copied.push(mod);
    } catch (err) {
      out.failed.push(`${mod}: ${errorText(err)}`);
    }
  }
  return out;
}

function carrySettings({ backup, world, stamp }) {
  return otherWorld(world, stamp) || copySettings({ backup, world });
}

/** Writes the whole file or nothing. A new file belongs to the owner of its folder. */
function writeWhole(target, content) {
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, content, { flush: true, mode: FILE_MODE });
  if (entryOf(target)) makeLike(tmp, target);
  else {
    const folder = fs.statSync(path.dirname(target));
    fs.chownSync(tmp, folder.uid, folder.gid);
  }
  fs.renameSync(tmp, target);
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Gives the world the season file of its galaxy and turns the galaxy on in the settings of Create New Eden. The other
 * settings stay. It may be repeated.
 * @returns {{ok:true, warnings:object[]}|object}
 */
function writeGalaxy({ world, document, sha256 }) {
  const content = fs.readFileSync(document);
  if (sha256Of(content) !== sha256) return refusal("GALAXY_DAMAGED", `${document} was changed`);
  const mods = path.join(world, MODS_DIR);
  const dir = path.join(mods, GALAXY_MOD);
  for (const [folder, model] of [[mods, world], [dir, mods]]) {
    if (entryOf(folder)) continue;
    fs.mkdirSync(folder);
    makeLike(folder, model);
  }
  writeWhole(path.join(dir, SEASON_FILE), content);
  const settings = path.join(dir, SETTINGS_FILE);
  const read = readJson(settings);
  const old = isObject(read) && read.schemaVersion === SETTINGS_SCHEMA ? read : {};
  const revision = Number.isSafeInteger(old.revision) && old.revision >= 0 ? old.revision : 0;
  const values = { ...(isObject(old.values) ? old.values : {}), enabled: true, galaxyEnabled: true };
  const next = { ...old, schemaVersion: SETTINGS_SCHEMA, revision: revision + 1, values };
  writeWhole(settings, `${JSON.stringify(next, null, 2)}\n`);
  const made = readJson(path.join(world, ...MANIFEST));
  const { sdeBuild } = JSON.parse(content);
  return { ok: true, warnings: made && made.build && Number(made.build) !== sdeBuild ? [{
    code: "GALAXY_OTHER_DATA", detail: `the galaxy is for game data ${sdeBuild}, the new world has ${made.build}`,
  }] : [] };
}

function placeGalaxy({ world, stamp, document, sha256 }) {
  return otherWorld(world, stamp) || writeGalaxy({ world, document, sha256 });
}

const OPERATIONS = {
  inspect, status, describe, save, replace, carrySettings, placeGalaxy, undoNew, resetDatabase, finishNew,
};

async function main(argv) {
  const operation = OPERATIONS[argv[2]];
  const print = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
  // Without a listener a closed output would end the process in the middle of a swap.
  process.stdout.on("error", () => {});
  let result;
  try {
    result = operation
      ? await operation(JSON.parse(argv[3] || "{}"), { report: (progress) => print({ progress }) })
      : refusal("USAGE", argv[2]);
  } catch (err) {
    result = refusal("AGENT_ERROR", errorText(err));
  }
  print(result);
  process.exitCode = result.ok ? 0 : 1;
}

if (require.main === module) main(process.argv);

module.exports = {
  META_FILE, WORLD_DIR, INCOMING, OUTGOING, REPLACED, measure, imageFacts, verifyArchive, copySettings, writeGalaxy,
  galaxyProblem, ...OPERATIONS,
};
