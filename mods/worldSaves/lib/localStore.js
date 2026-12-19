"use strict";

const fs = require("node:fs");
const path = require("node:path");
const localWorld = require("./localWorld");
const rules = require("./rules");
const { createLabels } = require("./labels");
const { run } = require("./exec");
const { imageFacts, copySettings, galaxyProblem, writeGalaxy } = require("./volumeAgent");
const newWorld = require("./newWorld");
const { createLocalBuild } = require("./localBuild");
const { createSwap, SAVE_SCHEMA, SAVE_FILE, WORLD_DIR, STAGING } = require("./localSwap");

const { WorldError, statOf } = localWorld;
const DOCKER_TIMEOUT_MS = 15000;
const LOCK_ATTEMPTS = 4;
const LOCK_RETRY_MS = 100;
const DELETING = ".deleting-";
const LEFT_FOLDER = /^\.(staging|deleting)-[a-z0-9.-]+$/;
const DATABASE_PART = "gameStore";
const DATABASE_PLACE = "market/market.sqlite";
const FORWARD_PHASES = new Set(["SWAPPING", "BUILDING", "COMMITTED"]);
const EMPTY_WORLD = { files: [], dirs: [] };
const USED_SINCE = new Set(["PATH_TAKEN", "CONTENT_CHANGED"]);
const SHA256 = /^[0-9a-f]{64}$/;
const STOP_HINT = "stop the server (Ctrl+C in its window, or Stop in the launcher) and the market server";

const IO = {
  copy: localWorld.copyFile,
  hash: localWorld.hashFile,
  probe: localWorld.probeLocked,
  port: localWorld.probePort,
  rename: fs.renameSync,
  unlink: fs.unlinkSync,
  rmdir: fs.rmdirSync,
  remove: (dir) => fs.promises.rm(dir, { recursive: true, maxRetries: 5, retryDelay: 200 }),
  mkdir: (dir) => fs.mkdirSync(dir, { recursive: true }),
  sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  driveOf: (dir) => fs.statSync(dir, { bigint: true }).dev,
  freeBytes: (dir) => {
    const drive = fs.statfsSync(dir);
    return drive.bavail * drive.bsize;
  },
};

function refuse(reason, detail, extra = {}) {
  return { ok: false, reason, detail: detail || null, ...extra };
}

function refusalOf(err, fallback, extra = {}) {
  return refuse(err instanceof WorldError ? err.reason : fallback, String(err.message || err), extra);
}

function marketWarnings({ marketDataMissing }) {
  return marketDataMissing ? [{
    code: "MARKET_DATA_MISSING",
    detail: "another program used the market in the middle of the swap and removed the last changes of the old market",
  }] : [];
}

function existingFolder(dir) {
  let found = dir;
  while (!statOf(found) && path.dirname(found) !== found) found = path.dirname(found);
  return found;
}

function validFile(file) {
  return Boolean(file) && typeof file.path === "string" && Number.isSafeInteger(file.size) && file.size >= 0
    && (file.sha256 === null || SHA256.test(file.sha256));
}

/**
 * Saves of an EveJS without Docker: folders in _backup/world-saves. The world is never copied over; a restore moves it
 * aside with renames that a journal can undo. Only remove deletes a save. Otherwise nothing is removed but the journal,
 * descriptions of saves, and what a killed process left of writing them.
 * A failure without worldIntact was refused before the operation began; true and false tell the state of the world
 * after an operation that had begun.
 */
function createLocalStore({
  root, config, env = process.env, platform = process.platform, exec = run, now = Date.now, io: ioOverrides = {},
  execBuild = null,
}) {
  const io = { ...IO, ...ioOverrides };
  const savesDir = path.join(root, "_backup", "world-saves");
  const lockFile = path.join(savesDir, "lock.json");
  const buildLockFile = path.join(savesDir, "build.lock");
  const builder = createLocalBuild({ root, env, config, ...(execBuild ? { exec: execBuild } : {}) });
  // A save of Docker may have the same name, so its descriptions are in another file.
  const labels = createLabels(path.join(savesDir, "labels-local.json"), now);
  const swap = createSwap({ root, savesDir, io, renameRetryMs: config.renameRetryMs });
  const { documents } = swap;
  const galaxyOf = ({ galaxy }) => ({ document: documents.fileOf(galaxy), sha256: galaxy.sha256 });
  const folderOf = (name) => path.join(savesDir, name);
  const versionsHere = () => ({ ...imageFacts(root), commit: null });

  const windowsOnly = () => (platform === "win32" ? null
    : refuse("WINDOWS_ONLY", "worlds in a local folder can be saved and restored only on Windows"));

  /** One operation at a time. Windows ends the lock together with the process that holds it. */
  const locked = async (work) => {
    const unsupported = windowsOnly();
    if (unsupported) return unsupported;
    let lock = null;
    try {
      fs.mkdirSync(savesDir, { recursive: true });
      for (let attempt = 1; lock === null && attempt <= LOCK_ATTEMPTS; attempt += 1) {
        if (attempt > 1) await io.sleep(LOCK_RETRY_MS);
        lock = localWorld.openLock(lockFile);
      }
    } catch (err) {
      return refusalOf(err, "SAVES_UNREADABLE");
    }
    if (lock === null) return refuse("OPERATION_RUNNING", `another program holds ${lockFile}`);
    try {
      fs.ftruncateSync(lock);
      fs.writeSync(lock, `${JSON.stringify({ pid: process.pid, startedAt: new Date(now()).toISOString() })}\n`, 0);
      return await work();
    } catch (err) {
      return refusalOf(err, "WORLD_UNREADABLE");
    } finally {
      fs.closeSync(lock);
    }
  };

  const dockerServices = async () => {
    const res = await exec("docker",
      ["compose", "-f", path.join(root, "compose.yaml"), "ps", "--format", "{{.Service}} {{.State}}"],
      { signal: AbortSignal.timeout(DOCKER_TIMEOUT_MS) });
    if (res.status !== 0) return new Set();
    return new Set(res.stdout.split(/\r?\n/).map((line) => line.trim().split(/\s+/))
      .filter(([, state]) => state === "running").map(([service]) => service));
  };

  /** @returns {Promise<{problem:object|null, warnings:object[]}>} problem is null only when nothing uses the files */
  const inUse = async (files) => {
    for (const file of files.filter((f) => localWorld.DATABASE_FILE.test(f.path))) {
      const state = io.probe(file.abs);
      if (state === "free") continue;
      return {
        warnings: [],
        problem: state === "busy"
          ? refuse("WORLD_IN_USE", `${file.abs} is open in another program; ${STOP_HINT}`)
          : refuse("SERVER_STATE_UNKNOWN", `cannot tell whether ${file.abs} is in use`),
      };
    }
    const ports = Object.entries(config.localPorts);
    const states = await Promise.all(ports.map(([, port]) => io.port(port)));
    const warnings = [];
    let docker = null;
    for (const [i, [service, port]] of ports.entries()) {
      if (states[i] === "free") continue;
      if (states[i] !== "busy") {
        return { problem: refuse("SERVER_STATE_UNKNOWN", `cannot tell whether port ${port} is in use`), warnings };
      }
      docker = docker || await dockerServices();
      if (!docker.has(service)) {
        return { problem: refuse("SERVER_RUNNING", `port ${port} is in use; ${STOP_HINT}`), warnings };
      }
      warnings.push({
        code: "DOCKER_SERVER_RUNNING", detail: `port ${port} belongs to the Docker ${service}, which has its own world`,
      });
    }
    return { problem: null, warnings };
  };

  /** Metadata of a save whose folder holds exactly the listed files. Throws a WorldError otherwise. */
  const readSave = (name) => {
    const dir = folderOf(name);
    const file = path.join(dir, SAVE_FILE);
    if (!statOf(file)) throw new WorldError("SAVE_INCOMPLETE", `no ${SAVE_FILE}`);
    let meta = null;
    try {
      meta = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (_err) {
      meta = null;
    }
    if (!meta || meta.schema !== SAVE_SCHEMA || !meta.content || !meta.versions || !Array.isArray(meta.dirs)
      || !Array.isArray(meta.files) || !meta.files.every(validFile)) {
      throw new WorldError("SAVE_METADATA_INVALID", file);
    }
    const world = path.join(dir, WORLD_DIR);
    if (!statOf(world)) throw new WorldError("SAVE_DAMAGED", `no ${WORLD_DIR} folder`);
    const tree = localWorld.savedInventory(world);
    if (localWorld.listDigest(tree) !== localWorld.listDigest(meta)) {
      throw new WorldError("SAVE_DAMAGED", `expected ${meta.files.length} files, ${meta.content.bytes} bytes; found `
        + `${tree.files.length} files, ${tree.bytes} bytes, or other names`);
    }
    const unknown = tree.dirs.find((entry) => !localWorld.hasPlace(entry, false))
      || tree.files.map((entry) => entry.path).find((entry) => !localWorld.hasPlace(entry, true));
    if (unknown) throw new WorldError("SAVE_DAMAGED", `${unknown} is not a known part of a world`);
    return { meta, tree };
  };

  const unfinishedOf = (journal) => ({
    type: journal.type, stamp: journal.stamp, save: journal.autoSave, restoring: journal.save, phase: journal.phase,
    step: journal.build ? journal.build.step : null,
  });

  const openOperation = () => {
    const found = swap.read();
    if (found.state === "unreadable") return refuse("OPERATION_UNREADABLE", found.detail);
    if (found.state === "none") return null;
    const what = found.journal.type === "new" ? "the new world is not finished"
      : `the restore of ${found.journal.save} was interrupted`;
    return refuse("UNFINISHED_OPERATION", `${what}; go back to the previous world or finish it first`,
      { unfinished: unfinishedOf(found.journal) });
  };

  const currentLayout = () => {
    const layout = localWorld.layoutOf(root, env);
    localWorld.assertClearWorld({ root, env, layout, savesDir });
    return layout;
  };
  const hasWorld = (tree) => tree.files.some((file) => file.path === "gameStore/gamestore.sqlite");

  /** Renames work only within one drive. */
  const otherDrive = (units) => {
    const home = io.driveOf(existingFolder(savesDir));
    const other = units.map((unit) => existingFolder(path.dirname(unit.live))).find((dir) => io.driveOf(dir) !== home);
    return other ? refuse("DIFFERENT_DRIVE", `${other} and ${savesDir} must be on the same drive`) : null;
  };

  /** The scripts of EveJS always build in the standard places, so another place of the world would stay empty. */
  const newWorldProblem = async ({ dataRoot, units }, market) => {
    const standard = path.join(root, "_local");
    if (!localWorld.samePath(dataRoot, standard)) {
      return refuse("NEW_WORLD_ELSEWHERE", `the world is in ${dataRoot}, but EveJS builds new ones in ${standard}`);
    }
    const { problem, markets, missing } = await builder.requirements();
    if (problem) return refuse(problem.reason, problem.detail);
    const marketHere = units.some((unit) => localWorld.samePath(unit.live, localWorld.defaultMarketFile(root)));
    const possible = marketHere ? markets : ["none"];
    if (!possible.includes(market)) {
      return refuse("MARKET_UNAVAILABLE", marketHere ? `missing: ${missing.join(", ") || "the script"}`
        : "the settings of the market server name another place of its database");
    }
    return { ok: true, markets: possible, missing: marketHere ? missing : ["place"] };
  };

  /** Every check that needs no change. A new world needs build. */
  const prepare = async (command, name, build = null) => {
    if (command !== "save" && command !== "restore" && !build) {
      return refuse("COMMAND_UNAVAILABLE", `${command} needs Docker here; the window of World Saves can do it`);
    }
    const problem = build ? null
      : rules.nameProblem(command, name) || (command === "save" ? rules.folderNameProblem(name) : null);
    if (problem) return refuse("INVALID_NAME", problem);
    const blocked = openOperation();
    if (blocked) return blocked;
    const layout = currentLayout();
    const { units, dataRoot } = layout;
    const building = build ? await newWorldProblem(layout, build.market) : null;
    if (building && !building.ok) return building;
    const stamp = rules.utcStamp(now());
    const save = command === "save" ? name : `before-${command}-${stamp}`;
    for (const taken of command === "save" ? [save] : [save, `${STAGING}${stamp}`, `unfinished-${stamp}`]) {
      if (statOf(folderOf(taken))) return refuse("SAVE_EXISTS", `save ${taken} already exists`);
    }
    let source = null;
    if (command === "restore") {
      if (!statOf(folderOf(name))) return refuse("SAVE_MISSING", `save ${name} does not exist`);
      try {
        source = readSave(name);
      } catch (err) {
        const text = err instanceof WorldError ? `${err.reason} ${err.message}` : err.message;
        return refuse("SAVE_NOT_USABLE", `save ${name}: ${text}`);
      }
      if (source.tree.files.length === 0) return refuse("SAVE_NOT_USABLE", `save ${name} is empty`);
    }
    const world = localWorld.liveInventory(units);
    if (command === "save" && !hasWorld(world)) {
      return refuse("WORLD_MISSING", `there is no gameStore/gamestore.sqlite in ${dataRoot}`);
    }
    const use = await inUse(world.files);
    if (use.problem) return use.problem;
    const distant = command === "save" ? null : otherDrive(units);
    if (distant) return distant;
    const copied = source ? source.tree : world;
    const numbers = {
      needBytes: build ? config.newWorldBytes[build.market] : copied.bytes, reserveBytes: config.freeSpaceReserveBytes,
      freeBytes: io.freeBytes(existingFolder(savesDir)),
    };
    const shortage = rules.driveProblem({ ...numbers, dir: savesDir });
    if (shortage) return refuse("NO_SPACE", shortage, numbers);
    const versions = versionsHere();
    const sizeOf = (tree) => ({ files: tree.files.length, bytes: tree.bytes });
    const plan = {
      ok: true, command, name, save, stamp, ...numbers, warnings: use.warnings,
      differences: source ? rules.versionDifferences(source.meta.versions, versions) : [],
      world: sizeOf(world), archive: source ? sizeOf(source.tree) : null,
    };
    const unusable = build && build.galaxy ? galaxyProblem({ appRoot: root, ...galaxyOf(build) }) : null;
    if (unusable) plan.galaxyProblem = unusable;
    return { ok: true, plan, units, world, source, versions, building };
  };

  /** A progress listener that throws must not stop an operation. */
  const safely = (progress) => (event) => {
    try {
      if (progress) progress(event);
    } catch (_err) {
      // The listener only displays.
    }
  };

  const begin = async (command, name, report, signal, build = null) => {
    report({ phase: "checking", doneBytes: 0, totalBytes: 0 });
    const ready = await prepare(command, name, build);
    if (!ready.ok) return ready;
    if (ready.plan.galaxyProblem) return { ...ready.plan.galaxyProblem, worldIntact: true };
    report({ phase: "planned", doneBytes: 0, totalBytes: ready.plan.needBytes, plan: ready.plan });
    return signal && signal.aborted ? refuse("CANCELLED", "stopped on request", { worldIntact: true }) : ready;
  };

  const counter = (report, phase, totalBytes) => {
    const step = Math.max(totalBytes / 100, 1);
    let doneBytes = 0;
    let shown = 0;
    report({ phase, doneBytes, totalBytes });
    return (bytes) => {
      doneBytes = Math.min(totalBytes, doneBytes + bytes);
      if (doneBytes - shown < step) return;
      shown = doneBytes;
      report({ phase, doneBytes, totalBytes });
    };
  };

  /**
   * Copies the files into a new folder, then reads the copy again.
   * @returns {Promise<{ok:true, hashes:Map<string,string>}|object>}
   */
  const copyTree = async ({ tree, target, expected = new Map(), phase, report, signal }) => {
    const hashes = new Map();
    try {
      fs.mkdirSync(target, { recursive: true });
      for (const dir of [...tree.dirs].sort()) fs.mkdirSync(path.join(target, dir), { recursive: true });
      let onBytes = counter(report, phase, tree.bytes);
      for (const file of tree.files) {
        const digest = await io.copy(file.abs, path.join(target, file.path), { onBytes, signal });
        if (expected.get(file.path) && expected.get(file.path) !== digest) {
          return refuse("SAVE_DAMAGED", `the content of ${file.path} is not what was saved`, { worldIntact: true });
        }
        hashes.set(file.path, digest);
      }
      onBytes = counter(report, "verifying", tree.bytes);
      for (const file of tree.files) {
        if (await io.hash(path.join(target, file.path), { onBytes, signal }) !== hashes.get(file.path)) {
          return refuse("COPY_MISMATCH", `the copy of ${file.path} differs`, { worldIntact: true });
        }
      }
      if (localWorld.listDigest(localWorld.savedInventory(target)) !== localWorld.listDigest(tree)) {
        return refuse("COPY_MISMATCH", "the copy has other files", { worldIntact: true });
      }
      return { ok: true, hashes };
    } catch (err) {
      if (signal && signal.aborted) return refuse("CANCELLED", "the copy was stopped", { worldIntact: true });
      return refusalOf(err, "COPY_FAILED", { worldIntact: true });
    }
  };

  const save = ({ name, label = "" }, progress, signal) => locked(async () => {
    const problem = rules.labelProblem(label);
    if (problem) return refuse("INVALID_LABEL", problem);
    const report = safely(progress);
    const ready = await begin("save", name, report, signal);
    if (!ready.ok) return ready;
    const { world, units, versions, plan } = ready;
    const createdAt = new Date(now()).toISOString();
    const partial = { worldIntact: true, partialFolder: folderOf(name) };
    const copied = await copyTree({
      tree: world, target: path.join(folderOf(name), WORLD_DIR), phase: "copying", report, signal,
    });
    if (!copied.ok) return { ...copied, ...partial };
    try {
      const after = localWorld.liveInventory(units);
      const use = await inUse(after.files);
      if (use.problem) return { ...use.problem, ...partial };
      if (!localWorld.unchanged(world, after)) {
        return refuse("WORLD_CHANGED", "the world changed during the copy", partial);
      }
      await swap.writeSave(folderOf(name), {
        name, kind: "manual", createdAt, versions, tree: world, hashes: copied.hashes,
      });
    } catch (err) {
      return refusalOf(err, "SAVE_FAILED", partial);
    }
    const { files, bytes } = plan.world;
    report({ phase: "saved", doneBytes: bytes, totalBytes: bytes, save: name, files });
    return { ok: true, save: name, files, bytes, versions, warnings: [...plan.warnings, ...labels.set(name, label)] };
  });

  const leftOpen = (err) => ({
    code: "UNFINISHED_OPERATION", detail: `the operation must be finished before the next one: ${err.message}`,
  });

  /** The last step of a swap; the new world is complete, so a failure here is only a warning. */
  const finish = async (journal, report) => {
    report({ phase: "cleaning", doneBytes: 0, totalBytes: 0 });
    try {
      const done = await swap.finish(journal);
      const warnings = [...marketWarnings(done), ...(done.save ? labels.set(done.save, "") : [])];
      return { ok: true, save: done.save, warnings };
    } catch (err) {
      return { ok: true, save: journal.autoSave, warnings: [leftOpen(err)] };
    }
  };

  /** Puts every moved file back after a swap that threw. */
  const undo = async (journal, err) => {
    try {
      const undone = await swap.back(journal);
      return refuse("SWAP_FAILED", err.message, {
        worldIntact: true, partialFolder: undone.save ? folderOf(undone.save) : null, warnings: marketWarnings(undone),
      });
    } catch (undoErr) {
      return refuse("SWAP_UNDO_FAILED", `${err.message}; undo: ${undoErr.message}`,
        { worldIntact: journal.phase === "UNDONE", unfinished: unfinishedOf(journal) });
    }
  };

  const liveOf = (journal, saved) => journal.moves.find((move) => move.saved === saved).live;

  /** Programs of a build that a closed window left running keep this file open. */
  const buildRuns = () => Boolean(statOf(buildLockFile)) && io.probe(buildLockFile) !== "free";

  const stepsFor = (journal) => {
    const { market } = journal.build;
    const script = async (step, show, result) => {
      const held = localWorld.openLock(buildLockFile);
      if (held === null) return refuse("BUILD_RUNNING", `a program still holds ${buildLockFile}`);
      let made;
      try {
        made = await builder.run(step, { market, show, heldFile: held });
      } finally {
        fs.closeSync(held);
      }
      if (!made.ok) return made;
      const st = statOf(result);
      if (st && st.isFile() && st.size > 0n) return made;
      return refuse("DATABASE_MISSING", `the script ended, but ${result} is missing`);
    };
    return {
      database: (show) => script("database", show, path.join(liveOf(journal, DATABASE_PART), "gamestore.sqlite")),
      market: (show) => script("market", show, liveOf(journal, DATABASE_PLACE)),
      settings: async () => ({
        ok: true,
        warnings: newWorld.settingsWarnings(copySettings({
          backup: folderOf(journal.autoSave), world: path.dirname(liveOf(journal, DATABASE_PART)),
        })),
      }),
      galaxy: async () => writeGalaxy({
        world: path.dirname(liveOf(journal, DATABASE_PART)), ...galaxyOf(journal.build),
      }),
    };
  };

  /** Builds the new world in the empty places, from the step that the journal names. */
  const buildWorld = async (journal, report, warnings) => {
    const save = () => (statOf(folderOf(journal.autoSave)) ? journal.autoSave : null);
    try {
      const done = await newWorld.runSteps({
        build: journal.build, work: stepsFor(journal), report, enter: (change) => swap.enterBuilding(journal, change),
      });
      if (!done.ok) {
        return refuse(done.reason, done.detail,
          { worldIntact: false, save: save(), step: done.step, unfinished: unfinishedOf(journal) });
      }
      await swap.enterCommitted(journal);
      const ended = await finish(journal, report);
      return { ...ended, warnings: [...warnings, ...done.warnings, ...ended.warnings] };
    } catch (err) {
      return refusalOf(err, "BUILD_FAILED", { worldIntact: false, save: save(), unfinished: unfinishedOf(journal) });
    }
  };

  /** Moves the current world to an automatic save and builds a new one in its place. */
  const replaceWithNew = async (build, progress, signal) => {
    const report = safely(progress);
    const ready = await begin("new", null, report, signal, build);
    if (!ready.ok) return ready;
    const { units, versions, plan } = ready;
    report({ phase: "swapping", doneBytes: 0, totalBytes: 0 });
    let journal;
    try {
      journal = await swap.open({
        type: "new", stamp: plan.stamp, name: null, versions, savedVersions: versions, units, now: now(), build,
        content: localWorld.listDigest(EMPTY_WORLD),
      });
    } catch (err) {
      return refusalOf(err, "SWAP_FAILED", { worldIntact: true });
    }
    try {
      await swap.forward(journal);
      await swap.enterBuilding(journal);
    } catch (err) {
      return undo(journal, err);
    }
    return buildWorld(journal, report, plan.warnings);
  };

  /** @param {{market:string, keepSettings:boolean, galaxy?:{text:string, sha256:string}}} request galaxy: a season file */
  const startNew = ({ market, keepSettings, galaxy = null }, progress, signal) => locked(() => newWorld.withDocument({
    galaxy, documents, read: swap.read,
    work: (held) => replaceWithNew(newWorld.firstBuild({ market, keepSettings, galaxy: held }), progress, signal),
  }));

  const restore = ({ name }, progress, signal) => locked(async () => {
    const report = safely(progress);
    const ready = await begin("restore", name, report, signal);
    if (!ready.ok) return ready;
    const { source, units, versions, plan } = ready;
    const staging = folderOf(`${STAGING}${plan.stamp}`);
    const left = { worldIntact: true, partialFolder: staging };
    const copied = await copyTree({
      tree: source.tree, target: path.join(staging, WORLD_DIR), phase: "staging", report, signal,
      expected: new Map(source.meta.files.map((file) => [file.path, file.sha256])),
    });
    if (!copied.ok) return { ...copied, ...left };
    let journal;
    try {
      const use = await inUse(localWorld.liveInventory(units).files);
      if (use.problem) return { ...use.problem, ...left };
      if (signal && signal.aborted) return refuse("CANCELLED", "stopped on request", left);
      report({ phase: "swapping", doneBytes: 0, totalBytes: 0 });
      journal = await swap.open({
        stamp: plan.stamp, name, versions, savedVersions: source.meta.versions, units, now: now(),
        content: localWorld.listDigest(source.tree),
      });
    } catch (err) {
      return refusalOf(err, "SWAP_FAILED", left);
    }
    try {
      await swap.forward(journal);
      await swap.enterCommitted(journal);
    } catch (err) {
      return undo(journal, err);
    }
    const done = await finish(journal, report);
    return { ...done, warnings: [...plan.warnings, ...done.warnings] };
  });

  /** back returns to the world before an unfinished operation, retry finishes the operation. */
  const recover = (direction, progress) => locked(async () => {
    if (direction !== "back" && direction !== "retry") {
      return refuse("RECOVERY_UNAVAILABLE", `cannot recover with ${direction}`);
    }
    const found = swap.read();
    if (found.state === "unreadable") return refuse("OPERATION_UNREADABLE", found.detail);
    if (found.state === "none") return refuse("NOTHING_TO_RECOVER", "there is no interrupted operation");
    const { journal } = found;
    const unfinished = unfinishedOf(journal);
    if (direction === "retry" && !FORWARD_PHASES.has(journal.phase)) {
      return refuse("RECOVERY_UNAVAILABLE", "the way back has begun, finish it with back", { unfinished });
    }
    if (journal.phase === "BUILDING" && buildRuns()) {
      return refuse("BUILD_RUNNING", `a program still holds ${buildLockFile}`, { unfinished });
    }
    const needed = direction === "retry" && journal.phase !== "COMMITTED" && journal.build && journal.build.galaxy;
    const lost = needed ? documents.problemOf(needed) : null;
    if (lost) return { ...lost, worldIntact: false, save: journal.autoSave, unfinished };
    const use = await inUse(swap.filesOf(journal));
    if (use.problem) return { ...use.problem, unfinished };
    const report = safely(progress);
    report({ phase: "swapping", doneBytes: 0, totalBytes: 0 });
    try {
      if (direction === "back") {
        const undone = await swap.back(journal);
        return { ok: true, save: undone.save, warnings: [...use.warnings, ...marketWarnings(undone)] };
      }
      if (journal.phase === "SWAPPING") {
        await swap.forward(journal);
        if (journal.type === "new") await swap.enterBuilding(journal);
        else await swap.enterCommitted(journal);
      } else if (journal.phase === "BUILDING") {
        await swap.setStepAside(journal);
      }
      if (journal.phase === "BUILDING") return await buildWorld(journal, report, use.warnings);
    } catch (err) {
      const state = { worldIntact: journal.phase === "UNDONE", unfinished };
      if (direction === "retry" && USED_SINCE.has(err.reason)) {
        return refuse(err.reason, `${err.message}; the world was used after the interruption, so go back to the `
          + "previous world first, then restore the save again", state);
      }
      return refusalOf(err, "RECOVERY_FAILED", state);
    }
    const done = await finish(journal, report);
    return { ...done, warnings: [...use.warnings, ...done.warnings] };
  });

  const unknownFolders = (dataRoot) => (statOf(dataRoot) ? fs.readdirSync(dataRoot, { withFileTypes: true }) : [])
    .filter((entry) => entry.isDirectory() && !localWorld.PARTS.includes(entry.name)).map((entry) => entry.name);

  const runningState = async (world) => {
    const state = (running, runningReason, runningDetail) => ({ running, runningReason, runningDetail });
    const unsupported = windowsOnly();
    if (unsupported) return state("unknown", unsupported.reason, unsupported.detail);
    if (statOf(lockFile) && io.probe(lockFile) !== "free") {
      return state("unknown", "OPERATION_RUNNING", "another operation is running");
    }
    const { problem, warnings } = await inUse(world.files);
    if (!problem) return state("no", null, warnings.map((w) => w.detail).join("; ") || null);
    return state(problem.reason === "SERVER_STATE_UNKNOWN" ? "unknown" : "yes", problem.reason, problem.detail);
  };

  const status = async () => {
    try {
      const operation = swap.read();
      let unfinished = null;
      if (operation.state === "open") unfinished = unfinishedOf(operation.journal);
      if (operation.state === "unreadable") unfinished = { stamp: null, save: null, problem: operation.detail };
      const { dataRoot, units } = unfinished ? localWorld.layoutOf(root, env) : currentLayout();
      const world = localWorld.liveInventory(units);
      return {
        ok: true, location: dataRoot, exists: hasWorld(world), ...await runningState(world), bytes: world.bytes,
        freeBytes: io.freeBytes(existingFolder(savesDir)), versions: versionsHere(), unfinished,
        unknownFolders: unknownFolders(dataRoot),
      };
    } catch (err) {
      return refusalOf(err, "WORLD_UNREADABLE");
    }
  };

  const kindOf = (name) => {
    const auto = rules.AUTO_NAME.exec(name);
    if (auto) return `before-${auto[1]}`;
    return name.startsWith("unfinished-") || LEFT_FOLDER.test(name) ? "unfinished" : "manual";
  };

  /** An incomplete folder may hold the only copy of the world while an operation is open. */
  const unusableReason = (name, reason, operation) => {
    if (operation.state === "unreadable") return "OPERATION_UNREADABLE";
    const { journal } = operation;
    if (name.startsWith(DELETING)) return "DELETE_UNFINISHED";
    if (journal && (name === journal.autoSave || name.endsWith(`-${journal.stamp}`))) return "UNFINISHED_OPERATION";
    return name.startsWith(STAGING) ? "LEFTOVER_COPY" : reason;
  };

  const list = async () => {
    try {
      if (!statOf(savesDir)) return { ok: true, saves: [] };
      const operation = swap.read();
      const texts = labels.all();
      const names = fs.readdirSync(savesDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()
        && (rules.NAME.test(entry.name) || LEFT_FOLDER.test(entry.name))).map((entry) => entry.name).sort();
      const saves = names.map((name) => {
        const info = {
          name, label: Object.hasOwn(texts, name) ? String(texts[name]) : "", kind: kindOf(name), createdAt: null,
          bytes: 0, files: 0, versions: null, interrupted: false, usable: false, reason: null, folder: folderOf(name),
        };
        try {
          if (name.startsWith(DELETING)) throw new WorldError("DELETE_UNFINISHED", name);
          const { meta, tree } = readSave(name);
          return {
            ...info, kind: meta.kind, createdAt: meta.createdAt, bytes: tree.bytes, files: tree.files.length,
            versions: meta.versions, usable: true,
          };
        } catch (err) {
          return { ...info, reason: unusableReason(name, err.reason || "SAVE_UNREADABLE", operation) };
        }
      });
      return { ok: true, saves };
    } catch (err) {
      return refusalOf(err, "SAVES_UNREADABLE");
    }
  };

  /** @returns {object|null} a refusal unless the name is a real folder right inside the folder of saves */
  const folderProblem = (name) => {
    if (typeof name !== "string" || (!rules.NAME.test(name) && !LEFT_FOLDER.test(name))) {
      return refuse("INVALID_NAME", "this is not the name of a save");
    }
    const folder = folderOf(name);
    const st = statOf(folder);
    if (!st) return refuse("SAVE_MISSING", `save ${name} does not exist`);
    const real = st.isDirectory() ? fs.realpathSync(folder) : null;
    if (!real || path.dirname(real) !== fs.realpathSync(savesDir) || path.basename(real) !== name) {
      return refuse("NOT_A_SAVE", `${folder} is a link or a file, not the folder of a save`);
    }
    return null;
  };

  /** Deletes one save for good. The folder gets another name first, so a half deleted save never looks complete. */
  const remove = ({ name }, progress) => locked(async () => {
    const problem = folderProblem(name);
    if (problem) return problem;
    const blocked = openOperation();
    if (blocked) return blocked;
    const listed = await list();
    if (!listed.ok) return listed;
    if (rules.isLastUsable(listed.saves, name)) return refuse("LAST_SAVE", `only ${name} can be restored`);
    safely(progress)({ phase: "deleting", doneBytes: 0, totalBytes: 0 });
    const leaving = name.startsWith(DELETING) ? folderOf(name) : folderOf(`${DELETING}${name}`);
    try {
      if (leaving !== folderOf(name)) {
        if (statOf(leaving)) return refuse("DELETE_FAILED", `${leaving} is in the way; finish deleting it first`);
        io.rename(folderOf(name), leaving);
      }
      await io.remove(leaving);
    } catch (err) {
      return refuse("DELETE_FAILED", err.message);
    }
    return { ok: true, warnings: labels.set(name, "") };
  });

  const planned = async (work) => {
    const unsupported = windowsOnly();
    if (unsupported) return unsupported;
    if (statOf(lockFile) && io.probe(lockFile) !== "free") {
      return refuse("OPERATION_RUNNING", `another program holds ${lockFile}`);
    }
    try {
      return await work();
    } catch (err) {
      return refusalOf(err, "WORLD_UNREADABLE");
    }
  };

  return {
    status, list, save, restore, recover, startNew, remove,
    cancelPhases: ["checking", "planned", "copying", "staging", "verifying"],

    plan: (command, name = null) => planned(async () => {
      const ready = await prepare(command, name);
      return ready.ok ? ready.plan : ready;
    }),

    /** What the choice of a new world needs to know: the checks, and which markets can be built here. */
    planNew: ({ galaxy = null } = {}) => planned(async () => {
      const ready = await newWorld.withDocument({
        galaxy, documents, read: swap.read, work: (held) => prepare("new", null, { market: "none", galaxy: held }),
      });
      if (!ready.ok) return ready;
      const { markets, missing } = ready.building;
      return { ...ready.plan, needs: config.newWorldBytes, markets, missing };
    }),

    async describe({ name, label }) {
      const problem = rules.labelProblem(label);
      if (problem) return refuse("INVALID_LABEL", problem);
      if (!rules.NAME.test(name) || !statOf(folderOf(name))) {
        return refuse("SAVE_MISSING", `save ${name} does not exist`);
      }
      const warnings = labels.set(name, label);
      const unsaved = warnings.find((w) => w.code === "LABEL_NOT_SAVED");
      return unsaved ? refuse(unsaved.code, unsaved.detail) : { ok: true, warnings };
    },
  };
}

module.exports = { createLocalStore };
