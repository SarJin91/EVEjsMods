"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const rules = require("./rules");
const { createLabels } = require("./labels");
const { run, progressOf, lastResult } = require("./exec");
const { OUTGOING } = require("./volumeAgent");
const newWorld = require("./newWorld");
const { openLock } = require("./localWorld");

const PREFIX = "evejs-season-";
const NAME_LABEL = "evejs.season";
const AGENT_FILE = path.join(__dirname, "volumeAgent.js");
const AGENT_MOUNT = "/season/volumeAgent.js";
const GALAXY_MOUNT = "/season/galaxy.json";
const AGENT_CONTAINER = "evejs-world-saves-agent";
const RUN_LABEL = "evejs.world-saves.run";
const DOCKER_RUN_ERROR = 125;
const STOPPED_STATES = new Set(["exited", "created", "dead"]);
const MAX_ERROR_CHARS = 500;
const BUSY_RETRY_MS = 1000;
const MINUTE_MS = 60000;
const JITA_SYSTEM_ID = "30000142";
/** What market-tools of compose.yaml gets after "rebuild". */
const MARKET_ARGS = {
  jita: ["v1", "--preset", "jita_new_caldari"],
  tranquility: ["v2", "--order-filter", "market-scope-with-npc", "--market-solar-system-id", JITA_SYSTEM_ID],
  npc: ["v4"],
};
const withoutService = (line) => line.replace(/^[\w-]+\s*\| ?/, "");

/** Docker Desktop keeps its volumes in a disk image that grows on a Windows drive: free space there counts too. */
function dockerDesktopDisk({ env = process.env, platform = process.platform, fsApi = fs } = {}) {
  if (platform !== "win32") return { applies: false };
  let root = null;
  try {
    const settings = path.join(env.APPDATA || "", "Docker", "settings-store.json");
    root = JSON.parse(fsApi.readFileSync(settings, "utf8")).CustomWslDistroDir || null;
  } catch (_err) {
    root = null;
  }
  const image = path.join(root || path.join(env.LOCALAPPDATA || "", "Docker", "wsl"), "disk", "docker_data.vhdx");
  try {
    const drive = fsApi.statfsSync(path.dirname(image));
    return { applies: true, known: true, free: drive.bavail * drive.bsize, imageBytes: fsApi.statSync(image).size };
  } catch (_err) {
    return { applies: true, known: false };
  }
}

function refuse(reason, detail, extra = {}) {
  return { ok: false, reason, detail: detail || null, ...extra };
}

function lines(text) {
  return String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

/**
 * Saves of the Docker world: volumes evejs-season-*. Only remove deletes one, and only a save that nothing uses.
 * A failure without worldIntact was refused before the operation began; true and false tell the state of the world
 * after an operation that had begun.
 */
function createDockerStore({
  root, config, exec = run, now = Date.now, hostDisk = dockerDesktopDisk, agentFile = AGENT_FILE,
  sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
}) {
  const world = config.worldVolume;
  const composeFile = path.join(root, "compose.yaml");
  const savesDir = path.join(root, "_backup", "world-saves");
  const labels = createLabels(path.join(savesDir, "labels.json"), now);
  const journal = newWorld.createDockerJournal(path.join(savesDir, "operation-docker.json"),
    { sleep, retryMs: config.renameRetryMs });
  const lockFile = path.join(savesDir, "docker.lock");

  /** For questions, which Docker answers at once. A Docker that takes a command and hangs gives status null. */
  const read = (args) => exec("docker", args, { signal: AbortSignal.timeout(config.dockerReadTimeoutMs) });

  /** Another window may measure the world for a moment, which must not end an operation of this one. */
  const patiently = async (work, signal = null) => {
    for (let waited = 0; ; waited += BUSY_RETRY_MS) {
      const result = await work();
      if (!result || result.reason !== "OPERATION_RUNNING" || waited >= config.agentWaitMs) return result;
      if (signal && signal.aborted) return refuse("CANCELLED", "stopped on request", { worldIntact: true });
      await sleep(BUSY_RETRY_MS);
    }
  };

  /**
   * One operation at a time in this EveJS folder, also between two containers of it. Windows ends the lock together with
   * the process. A lock file that cannot be made refuses nothing: the name of the agent container still keeps others out.
   */
  const locked = (work) => async (...args) => {
    const held = await patiently(() => {
      try {
        fs.mkdirSync(savesDir, { recursive: true });
        const fd = openLock(lockFile);
        return fd === null ? refuse("OPERATION_RUNNING", `another program holds ${lockFile}`) : { fd };
      } catch (_err) {
        return { fd: null };
      }
    });
    if (held.reason) return held;
    try {
      return await work(...args);
    } finally {
      if (held.fd !== null) fs.closeSync(held.fd);
    }
  };

  const volumeMount = (source, target, readonly) => ["--mount",
    `type=volume,source=${source},target=${target}${readonly ? ",readonly" : ""}`];
  const worldReadonly = volumeMount(world, "/world", true);
  const { documents } = journal;
  /** The season file is too long for an argument of a program on Windows, so the container reads it from a mount. */
  const galaxyFor = ({ galaxy = null } = {}) => (galaxy ? {
    mounts: [["--mount", `type=bind,source=${documents.fileOf(galaxy)},target=${GALAXY_MOUNT},readonly`]],
    input: { document: GALAXY_MOUNT, sha256: galaxy.sha256 },
  } : { mounts: [], input: {} });

  const kill = async (token) => {
    const found = await read(["ps", "--no-trunc", "--filter", `label=${RUN_LABEL}=${token}`, "--format", "{{.ID}}"]);
    const ids = found.status === 0 ? lines(found.stdout) : [];
    if (ids.length === 1) await exec("docker", ["kill", ids[0]]);
  };

  /** @returns {Promise<"cleared"|"running"|"ours">} what holds the container name after a refused start */
  const clearStaleContainer = async (token) => {
    const found = await read(["container", "inspect", "--format",
      `{{.Id}} {{.State.Status}} {{index .Config.Labels "${RUN_LABEL}"}}`, AGENT_CONTAINER]);
    const [id, state, owner] = found.status === 0 ? (lines(found.stdout)[0] || "").split(/\s+/) : [];
    if (!id || owner === token) return "ours";
    if (!STOPPED_STATES.has(state)) return "running";
    const removed = await exec("docker", ["rm", id]);
    return removed.status === 0 ? "cleared" : "running";
  };

  const startAgent = async ({ operation, mounts, input, locked, report, signal }) => {
    const token = crypto.randomUUID();
    let phase = null;
    let started = false;
    let stopping = null;
    const stopCopy = () => {
      if (signal && signal.aborted && phase === "copying" && !stopping) stopping = kill(token);
    };
    const onLine = (line) => {
      started = true;
      const progress = progressOf(line);
      if (!progress) return;
      phase = progress.phase;
      report(progress);
      stopCopy();
    };
    if (signal) signal.addEventListener("abort", stopCopy);
    let res;
    try {
      res = await exec("docker", ["run", "--rm", "--pull", "never", "--network", "none", "--user", "0:0",
        ...(locked ? ["--name", AGENT_CONTAINER] : []), "--label", `${RUN_LABEL}=${token}`,
        "--entrypoint", "node", "--mount", `type=bind,source=${agentFile},target=${AGENT_MOUNT},readonly`,
        ...mounts.flat(), config.image, AGENT_MOUNT, operation, JSON.stringify(input)], { onLine });
    } finally {
      if (signal) signal.removeEventListener("abort", stopCopy);
    }
    await stopping;
    const result = lastResult(res.stdout);
    if (result && (result.ok === false || res.status === 0)) return { result };
    if (stopping) return { result: refuse("CANCELLED", "the copy was stopped") };
    return {
      result: refuse("NO_RESULT", `exit ${res.status} ${res.stderr.trim().slice(0, MAX_ERROR_CHARS)}`),
      blockedToken: locked && !started && res.status === DOCKER_RUN_ERROR ? token : null,
    };
  };

  /** Every agent that mounts the world has the same container name, so Docker lets only one of them run. */
  const agent = (operation, mounts, input, {
    locked = true, report = () => {}, signal = null, patient = true,
  } = {}) => {
    const request = { operation, mounts, input, locked, report, signal };
    const once = async () => {
      const first = await startAgent(request);
      if (!first.blockedToken) return first.result;
      const holder = await clearStaleContainer(first.blockedToken);
      if (holder === "cleared") return (await startAgent(request)).result;
      if (holder === "running") {
        return refuse("OPERATION_RUNNING", `container ${AGENT_CONTAINER} is running`, { worldIntact: true });
      }
      return first.result;
    };
    return patient ? patiently(once, signal) : once();
  };

  const worldState = (options) => agent("status", [worldReadonly], { world: "/world", appRoot: "/app" }, options);

  const volumes = async () => {
    const res = await read(["volume", "ls", "--format", "{{.Name}}"]);
    return res.status === 0 ? lines(res.stdout) : null;
  };

  const dockerUnavailable = (command = "docker volume ls") => refuse("DOCKER_UNAVAILABLE",
    `${command} failed (is Docker Desktop running?)`);

  /** @returns {Promise<object|null>} null only when Docker confirms that nothing uses the world */
  const inUse = async () => {
    const services = await read(["compose", "-f", composeFile, "ps", "-a", "--format", "{{.Service}} {{.State}}"]);
    if (services.status === null) return dockerUnavailable("docker compose ps");
    if (services.status !== 0) {
      return refuse("SERVER_STATE_UNKNOWN", "docker compose ps failed, cannot tell whether the server is stopped");
    }
    for (const line of lines(services.stdout)) {
      const [service, state] = line.split(/\s+/);
      if (config.services.includes(service) && !STOPPED_STATES.has(state)) {
        return refuse("SERVER_RUNNING", `${service} is ${state || "in an unknown state"}; first: docker compose `
          + `-f ${composeFile} stop ${config.services.join(" ")}`);
      }
    }
    const users = await read(["ps", "--filter", `volume=${world}`, "--format", "{{.Names}}"]);
    if (users.status === null) return dockerUnavailable("docker ps");
    if (users.status !== 0) {
      return refuse("SERVER_STATE_UNKNOWN", "docker ps failed, cannot tell whether the world is in use");
    }
    const names = lines(users.stdout);
    if (names.includes(AGENT_CONTAINER)) {
      return refuse("OPERATION_RUNNING", `container ${AGENT_CONTAINER} is running`);
    }
    return names.length > 0 ? refuse("WORLD_IN_USE", `running container(s) use ${world}: ${names.join(", ")}`) : null;
  };

  const unreadable = (result) => (result.reason === "OPERATION_RUNNING"
    ? refuse(result.reason, result.detail)
    : refuse("WORLD_UNREADABLE", `${result.reason} ${result.detail || ""}`.trim()));

  /**
   * A new world that is not finished, or the newest interrupted swap, with the automatic save made just before it.
   * building: the volume holds nothing but that new world, as its marker tells.
   */
  const unfinishedOf = (leftovers, existing) => {
    const found = journal.read();
    if (found.state === "unreadable") {
      return { stamp: null, save: null, problem: found.detail, leftovers: leftovers.unfinished };
    }
    const started = (stamp, phase, step) => {
      const save = `before-new-${stamp}`;
      return {
        type: "new", stamp, save: existing.includes(`${PREFIX}${save}`) ? save : null, phase, step,
        building: leftovers.building === stamp, leftovers: leftovers.unfinished,
      };
    };
    if (found.state === "open") {
      const { stamp, phase, build } = found.journal;
      // Another EveJS folder with the same volume has replaced that new world, so it can no longer be finished.
      const replaced = phase === "BUILDING" && leftovers.building !== stamp;
      return started(stamp, replaced ? "RETURNING" : phase, build.step);
    }
    if (leftovers.building) return started(leftovers.building, "ELSEWHERE", null);
    const newest = leftovers.unfinished.filter((n) => n.startsWith(OUTGOING)).pop();
    if (!newest) return null;
    const stamp = newest.slice(OUTGOING.length);
    const save = [`before-restore-${stamp}`, `before-new-${stamp}`].find((n) => existing.includes(`${PREFIX}${n}`));
    return { stamp, save: save || null, leftovers: leftovers.unfinished };
  };

  const unfinishedText = ({ type, leftovers }) => (type === "new" ? `the new world in ${world} is not finished`
    : `${world} holds the rest of an interrupted operation${leftovers.length > 0 ? ` (${leftovers.join(", ")})` : ""}`);

  /** Every check that needs no change. build: the world will be built here after it is emptied. */
  const prepare = async (command, name, build = null) => {
    const problem = command === "new" ? null : rules.nameProblem(command, name);
    if (problem) return refuse("INVALID_NAME", problem);
    const existing = await volumes();
    if (!existing) return dockerUnavailable();
    if (!existing.includes(world)) {
      return refuse("WORLD_MISSING",
        `volume ${world} does not exist; create it with: docker compose -f ${composeFile} create init`);
    }
    const stamp = rules.utcStamp(now());
    const save = command === "save" ? name : `before-${command}-${stamp}`;
    const archive = command === "restore" ? `${PREFIX}${name}` : null;
    if (existing.includes(`${PREFIX}${save}`)) return refuse("SAVE_EXISTS", `archive ${save} already exists`);
    if (archive && !existing.includes(archive)) return refuse("SAVE_MISSING", `archive ${name} does not exist`);
    const busy = await patiently(inUse);
    if (busy) return busy;
    const galaxy = galaxyFor(build || {});
    const state = await agent("inspect",
      [worldReadonly, ...(archive ? [volumeMount(archive, "/archive", true)] : []), ...galaxy.mounts],
      { world: "/world", archive: archive ? "/archive" : null, appRoot: "/app", ...galaxy.input });
    if (!state.ok) return unreadable(state);
    if (archive && !state.archive.ok) {
      return refuse("SAVE_NOT_USABLE", `archive ${name}: ${state.archive.reason} ${state.archive.detail || ""}`);
    }
    const unfinished = unfinishedOf(state.leftovers, existing);
    if (unfinished && (command === "save" || build)) {
      return refuse("UNFINISHED_OPERATION", unfinishedText(unfinished), { unfinished });
    }
    const host = hostDisk();
    const saved = archive ? state.archive.meta : null;
    const needBytes = state.content.diskBytes + (saved ? saved.content.diskBytes : 0)
      + (build ? config.newWorldBytes[build.market] : 0);
    const space = { needBytes, reserveBytes: config.freeSpaceReserveBytes, disk: state.disk, host };
    const numbers = {
      needBytes, reserveBytes: space.reserveBytes, freeBytes: Math.min(state.disk.free, rules.hostAvailable(space)),
    };
    // Going back was finished, only the note about it was left: nothing has to be copied.
    const alreadyBack = state.same && journal.read().state === "open";
    const shortage = alreadyBack ? null : rules.spaceProblem(space);
    if (shortage) return refuse("NO_SPACE", shortage, numbers);
    const warnings = [];
    const warn = (code, detail) => warnings.push({ code, detail });
    if (unfinished) {
      warn("UNFINISHED_WORLD", `${unfinishedText(unfinished)}; it will be saved as it is`);
    }
    if (state.leftovers.rubbish.length > 0) {
      warn("LEFTOVERS_SKIPPED", `${world} holds old temporary files (${state.leftovers.rubbish.join(", ")}); `
        + "they are not saved, and the next finished restore or new removes them");
    }
    if (saved && saved.interrupted) warn("SAVE_INTERRUPTED", `${name} was saved after an interrupted operation`);
    if (host.applies && !host.known) {
      warn("HOST_DISK_UNKNOWN",
        "cannot find the Docker Desktop disk image; check the free space of its Windows drive yourself");
    }
    const sizeOf = (content) => ({ files: content.files, bytes: content.bytes });
    return {
      ok: true, command, name: name || null, save, stamp, ...numbers, warnings, alreadyBack,
      differences: saved ? rules.versionDifferences(saved.image, state.image) : [],
      world: sizeOf(state.content), archive: saved ? sizeOf(saved.content) : null,
      ...(state.galaxyProblem ? { galaxyProblem: state.galaxyProblem } : {}),
    };
  };

  const cancelled = (extra = {}) => refuse("CANCELLED", "stopped on request", { worldIntact: true, ...extra });

  const copyWorld = async (name, kind, report, signal) => {
    const volume = `${PREFIX}${name}`;
    const created = await exec("docker", ["volume", "create", "--label", `${NAME_LABEL}=${name}`, volume]);
    if (created.status !== 0) {
      return refuse("VOLUME_CREATE_FAILED", `docker volume create ${volume}: ${created.stderr.trim()}`,
        { worldIntact: true });
    }
    const saved = await agent("save", [worldReadonly, volumeMount(volume, "/archive", false)], {
      world: "/world", archive: "/archive", appRoot: "/app",
      meta: { name, kind, createdAt: new Date(now()).toISOString(), interrupted: journal.read().state !== "none" },
    }, { report, signal });
    if (!saved.ok) {
      const foreign = saved.reason === "ARCHIVE_NOT_EMPTY" || saved.reason === "OPERATION_RUNNING";
      return refuse(saved.reason, saved.detail, { worldIntact: true, partialVolume: foreign ? null : volume });
    }
    const { files, bytes } = saved.meta.content;
    report({ phase: "saved", doneBytes: bytes, totalBytes: bytes, save: name, files });
    return { ok: true, save: name, files, bytes, versions: saved.meta.image };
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
    const plan = await prepare(command, name, build);
    if (!plan.ok) return plan;
    if (plan.galaxyProblem) return { ...plan.galaxyProblem, worldIntact: true };
    report({ phase: "planned", doneBytes: 0, totalBytes: plan.needBytes, plan });
    return signal && signal.aborted ? cancelled() : plan;
  };

  /** A failed write of the note after the world was replaced. */
  const noteProblem = (err) => ({ code: "JOURNAL_NOT_SAVED", detail: err.message });

  /**
   * Runs work, which puts another world in the place of a new one that is not finished. The container ends its work also
   * without this program, so from before its start until the note is gone the note allows only the way back: the next
   * step of the build would change the other world.
   */
  const leavingNewWorld = async (work) => {
    const found = journal.read();
    const note = found.state === "open" ? found.journal : null;
    try {
      if (note) await journal.write({ ...note, phase: "RETURNING" });
    } catch (err) {
      return refuse("JOURNAL_NOT_SAVED", err.message, { worldIntact: true });
    }
    const done = await work();
    try {
      if (done.ok) await journal.clear();
      else if (note && done.worldIntact === true) await journal.write(note);
    } catch (err) {
      if (done.ok) return { ...done, warnings: [...done.warnings, noteProblem(err)] };
      // The note that stays still allows the way back.
    }
    return done;
  };

  /** Empties the world and opens the note of a new one. */
  const emptyForBuild = async (note, empty) => {
    try {
      await journal.write(note);
    } catch (err) {
      return refuse("JOURNAL_NOT_SAVED", err.message, { worldIntact: true });
    }
    const emptied = await empty();
    try {
      if (emptied.ok) await journal.write({ ...note, phase: "BUILDING" });
      else if (emptied.worldIntact === true) await journal.clear();
    } catch (err) {
      if (emptied.ok) return refuse("JOURNAL_NOT_SAVED", err.message, { worldIntact: false });
      return { ...emptied, warnings: [...(emptied.warnings || []), noteProblem(err)] };
    }
    return emptied;
  };

  /** Saves the world, then replaces it with an archive or with nothing. With build the note of a new world is opened. */
  const swapWorld = async (command, name, progress, signal, build = null) => {
    const report = safely(progress);
    const plan = await begin(command, name, report, signal, build);
    if (!plan.ok) return plan;
    if (plan.alreadyBack) return leavingNewWorld(async () => ({ ok: true, save: null, warnings: [] }));
    const { save, stamp } = plan;
    const backup = await copyWorld(save, `before-${command}`, report, signal);
    if (!backup.ok) return backup;
    const labelWarnings = labels.set(save, "");
    const busy = await patiently(inUse);
    if (busy) return { ...busy, worldIntact: true, save };
    if (signal && signal.aborted) return cancelled({ save });
    const replace = async () => {
      const replaced = await agent("replace", [volumeMount(world, "/world", false),
        volumeMount(`${PREFIX}${save}`, "/backup", true),
        ...(name ? [volumeMount(`${PREFIX}${name}`, "/archive", true)] : [])],
      { world: "/world", backup: "/backup", archive: name ? "/archive" : null, stamp, building: Boolean(build) },
      { report });
      if (!replaced.ok) return refuse(replaced.reason, replaced.detail, { worldIntact: replaced.worldIntact === true });
      const old = (replaced.warnings || []).map((detail) => ({ code: "OLD_FILES_LEFT", detail }));
      return { ok: true, warnings: [...old, ...labelWarnings] };
    };
    const note = { phase: "EMPTYING", stamp, save, startedAt: new Date(now()).toISOString(), build };
    const done = await (build ? emptyForBuild(note, replace) : leavingNewWorld(replace));
    return { ...done, save };
  };

  /**
   * The way back when a copy of the unfinished new world does not fit: that world is deleted, then the old one returns to
   * the room that it took. The agent refuses when the volume holds anything but this new world.
   */
  const undoNew = async ({ stamp, save }, progress) => {
    const report = safely(progress);
    const busy = await patiently(inUse);
    if (busy) return busy;
    const mounts = (readonly) => [volumeMount(world, "/world", readonly), volumeMount(`${PREFIX}${save}`, "/archive", true)];
    const state = await agent("inspect", mounts(true), { world: "/world", archive: "/archive", appRoot: "/app" });
    if (!state.ok) return unreadable(state);
    if (!state.archive.ok) {
      return refuse("SAVE_NOT_USABLE", `archive ${save}: ${state.archive.reason} ${state.archive.detail || ""}`);
    }
    const host = hostDisk();
    const needBytes = Math.max(0, state.archive.meta.content.diskBytes - state.content.diskBytes);
    const space = { needBytes, reserveBytes: 0, disk: state.disk, host };
    const shortage = rules.spaceProblem(space);
    if (shortage) {
      return refuse("NO_SPACE", shortage,
        { needBytes, reserveBytes: 0, freeBytes: Math.min(state.disk.free, rules.hostAvailable(space)) });
    }
    return leavingNewWorld(async () => {
      const undone = await agent("undoNew", mounts(false), { world: "/world", archive: "/archive", stamp }, { report });
      return undone.ok ? { ok: true, save: null, warnings: [{ code: "NEW_WORLD_DELETED", detail: null }] }
        : refuse(undone.reason, undone.detail, { worldIntact: undone.worldIntact === true, save });
    });
  };

  const compose = (args, options) => exec("docker", ["compose", "-f", composeFile, ...args], options);

  const program = async (args, show) => {
    const kept = newWorld.lineKeeper(show, withoutService);
    const res = await compose(args, { onLine: kept.onLine, errorLines: true });
    return res.status === 0 ? { ok: true } : newWorld.failedProgram(res, kept);
  };

  const worldWritable = volumeMount(world, "/world", false);

  /** Every step first makes sure that the volume still holds this new world: other EveJS folders use the same volume. */
  const stepsFor = ({ stamp, save, build }) => ({
    async database(show) {
      const reset = await agent("resetDatabase", [worldWritable], { world: "/world", stamp });
      if (!reset.ok) return refuse(reset.reason, reset.detail);
      const made = await program(["up", "--no-build", "--exit-code-from", "init", "init"], show);
      if (!made.ok) return made;
      const state = await worldState();
      if (!state.ok) return unreadable(state);
      return state.database ? made : refuse("DATABASE_MISSING", `init ended, but ${world} has no game database`);
    },
    async market(show) {
      const state = await worldState();
      if (!state.ok) return unreadable(state);
      if (state.leftovers.building !== stamp) return refuse("WORLD_CHANGED", `${world} no longer holds this new world`);
      return program(["run", "--rm", "--no-deps", "market-tools", "rebuild", ...MARKET_ARGS[build.market]], show);
    },
    async settings() {
      const carried = await agent("carrySettings",
        [worldWritable, volumeMount(`${PREFIX}${save}`, "/backup", true)],
        { world: "/world", backup: "/backup", stamp });
      if (!carried.ok) return refuse(carried.reason, carried.detail);
      return { ok: true, warnings: newWorld.settingsWarnings(carried) };
    },
    async galaxy() {
      const { mounts, input } = galaxyFor(build);
      const placed = await agent("placeGalaxy", [worldWritable, ...mounts], { world: "/world", stamp, ...input });
      return placed.ok ? { ok: true, warnings: placed.warnings } : refuse(placed.reason, placed.detail);
    },
  });

  /** Builds the new world in the empty volume, from the step that the note names. */
  const buildWorld = async (progress, warnings) => {
    const note = journal.read().journal;
    const failed = ({ reason, detail, step }) => refuse(reason, detail, { worldIntact: false, save: note.save, step });
    const found = [...warnings];
    try {
      if (note.phase === "BUILDING") {
        const lost = note.build.galaxy && documents.problemOf(note.build.galaxy);
        if (lost) return failed({ ...lost, step: note.build.step });
        const done = await newWorld.runSteps({
          build: note.build, work: stepsFor(note), report: safely(progress),
          enter: (change) => journal.write(Object.assign(note, { build: Object.assign(note.build, change) })),
        });
        if (!done.ok) return failed(done);
        found.push(...done.warnings);
        await journal.write(Object.assign(note, { phase: "FINISHING" }));
      }
      const finished = await agent("finishNew", [worldWritable], { world: "/world", stamp: note.stamp });
      if (!finished.ok) return failed({ ...finished, step: note.build.step });
      await journal.clear();
      if (note.build.market === "none") {
        found.push({ code: "MARKET_MISSING", detail: "the service server waits for a healthy market" });
      }
      return { ok: true, save: note.save, warnings: found };
    } catch (err) {
      return refuse("JOURNAL_NOT_SAVED", err.message, { worldIntact: false, save: note.save });
    }
  };

  /** quick leaves out what needs a container: the size, the free space, the versions and an unfinished operation. */
  const status = async ({ quick = false, patient = false } = {}) => {
    const existing = await volumes();
    if (!existing) return dockerUnavailable();
    const base = {
      ok: true, location: world, exists: existing.includes(world), running: "no", runningReason: null,
      runningDetail: null,
    };
    const unmeasured = { bytes: null, freeBytes: null, versions: null, unfinished: null, market: null };
    if (!base.exists) return { ...base, ...unmeasured };
    const busy = await (patient ? patiently(inUse) : inUse());
    if (busy) {
      base.running = ["SERVER_STATE_UNKNOWN", "DOCKER_UNAVAILABLE"].includes(busy.reason) ? "unknown" : "yes";
      base.runningReason = busy.reason;
      base.runningDetail = busy.detail;
    }
    if (quick) return base;
    // A measurement uses the name of the container that the other operation needs for its next step.
    if (busy && busy.reason === "OPERATION_RUNNING") return { ...base, ...unmeasured };
    const state = await worldState({ patient });
    if (!state.ok) return unreadable(state);
    return {
      ...base, bytes: state.bytes, versions: state.image, unfinished: unfinishedOf(state.leftovers, existing),
      market: state.market,
      freeBytes: Math.min(state.disk.free, rules.hostAvailable({ disk: state.disk, host: hostDisk() })),
    };
  };

  const stopServer = async () => {
    const stopped = await compose(["stop", ...config.services]);
    if (stopped.status !== 0) return refuse("SERVER_STOP_FAILED", stopped.stderr.trim().slice(-MAX_ERROR_CHARS));
    return { ok: true, warnings: [] };
  };

  /** Starts containers that exist; creating them would also deploy a changed image or changed settings. */
  const startServer = async () => {
    const existing = await volumes();
    if (!existing) return dockerUnavailable();
    if (!existing.includes(world)) return refuse("WORLD_MISSING", `volume ${world} does not exist`);
    const found = await read(["compose", "-f", composeFile, "ps", "-a", "--format", "{{.Service}}"]);
    if (found.status !== 0) return refuse("SERVER_STATE_UNKNOWN", "docker compose ps failed");
    const missing = config.startedServices.filter((service) => !lines(found.stdout).includes(service));
    if (missing.length > 0) {
      return refuse("CONTAINERS_MISSING", `no container of ${missing.join(", ")}; create them once with: `
        + `docker compose -f ${composeFile} up -d`);
    }
    const otherUse = async () => {
      const busy = await patiently(inUse);
      return busy && busy.reason !== "SERVER_RUNNING" ? busy : null;
    };
    const busy = await otherUse();
    if (busy) return busy;
    const state = await worldState();
    if (!state.ok) return unreadable(state);
    const unfinished = unfinishedOf(state.leftovers, existing);
    if (unfinished) return refuse("UNFINISHED_OPERATION", unfinishedText(unfinished), { unfinished });
    if (!state.market) return refuse("MARKET_MISSING", `${world} has no market database, and the server waits for one`);
    const begun = await otherUse();
    if (begun) return begun;
    const timeoutMs = config.serverStartTimeoutMs;
    const started = await compose(["up", "-d", "--no-recreate", "--no-build", ...config.services], { timeoutMs });
    if (started.timedOut) return refuse("SERVER_START_TIMED_OUT", `not ready after ${timeoutMs / MINUTE_MS} minutes`);
    if (started.status !== 0) return refuse("SERVER_START_FAILED", started.stderr.trim().slice(-MAX_ERROR_CHARS));
    return { ok: true, warnings: [] };
  };

  const list = async () => {
    const existing = await volumes();
    if (!existing) return dockerUnavailable();
    const found = existing.filter((v) => v.startsWith(PREFIX)).sort();
    if (found.length === 0) return { ok: true, saves: [] };
    const described = await agent("describe", found.map((v) => volumeMount(v, `/archives/${v}`, true)),
      { archives: "/archives" }, { locked: false });
    if (!described.ok) return refuse("SAVES_UNREADABLE", `${described.reason} ${described.detail || ""}`.trim());
    const texts = labels.all();
    const saves = described.archives.map((entry) => {
      const name = entry.volume.slice(PREFIX.length);
      const auto = rules.AUTO_NAME.exec(name);
      const meta = entry.ok ? entry.meta : null;
      return {
        name,
        label: Object.hasOwn(texts, name) ? String(texts[name]) : "",
        kind: (meta && meta.kind) || (auto ? `before-${auto[1]}` : "manual"),
        createdAt: meta ? meta.createdAt : null,
        bytes: meta ? meta.content.bytes : 0,
        files: meta ? meta.content.files : 0,
        versions: meta ? meta.image : null,
        interrupted: Boolean(meta && meta.interrupted),
        usable: entry.ok,
        reason: entry.ok ? null : entry.reason,
      };
    });
    return { ok: true, saves };
  };

  /** Deletes one save for good. Every condition is checked again here, whatever the page showed. */
  const remove = async ({ name }, progress) => {
    safely(progress)({ phase: "checking" });
    if (typeof name !== "string" || !rules.NAME.test(name)) return refuse("INVALID_NAME", "not a name of a save");
    const volume = `${PREFIX}${name}`;
    const existing = await volumes();
    if (!existing) return dockerUnavailable();
    if (!existing.includes(volume)) return refuse("SAVE_MISSING", `volume ${volume} does not exist`);
    const busy = await patiently(inUse);
    if (busy && !["SERVER_RUNNING", "WORLD_IN_USE"].includes(busy.reason)) return busy;
    let leftovers = { unfinished: [] };
    if (existing.includes(world)) {
      const state = await worldState();
      if (!state.ok) return unreadable(state);
      leftovers = state.leftovers;
    }
    // An unfinished operation needs the save made before it; deleting another one may give it the room to go back.
    const unfinished = unfinishedOf(leftovers, existing);
    if (unfinished && !unfinished.save) {
      return refuse("UNFINISHED_OPERATION", unfinishedText(unfinished), { unfinished });
    }
    if (unfinished && name === unfinished.save) return refuse("SAVE_NEEDED", unfinishedText(unfinished), { unfinished });
    const listed = await list();
    if (!listed.ok) return listed;
    if (rules.isLastUsable(listed.saves, name)) return refuse("LAST_SAVE", `only ${name} can be restored`);
    const inspected = await read(["volume", "inspect", "--format", `{{index .Labels "${NAME_LABEL}"}}`, volume]);
    if (inspected.status === null) return dockerUnavailable("docker volume inspect");
    const owner = inspected.stdout.trim();
    if (inspected.status !== 0 || owner !== name) {
      return refuse("NOT_A_SAVE", `volume ${volume} has the label ${NAME_LABEL}=${owner || "(none)"}`);
    }
    const users = await read(["ps", "-a", "--filter", `volume=${volume}`, "--format", "{{.Names}}"]);
    if (users.status !== 0) return dockerUnavailable("docker ps");
    if (lines(users.stdout).length > 0) {
      return refuse("SAVE_IN_USE", `container(s) use ${volume}: ${lines(users.stdout).join(", ")}`);
    }
    safely(progress)({ phase: "deleting" });
    const removed = await exec("docker", ["volume", "rm", volume]);
    if (removed.status !== 0) return refuse("DELETE_FAILED", removed.stderr.trim().slice(-MAX_ERROR_CHARS));
    return { ok: true, warnings: labels.set(name, "") };
  };

  return {
    status, stopServer, startServer: locked(startServer), list, remove: locked(remove),
    cancelPhases: ["checking", "planned", "measuring", "copying"],

    plan: (command, name = null) => prepare(command, name),

    /** What the choice of a new world needs to know: the checks, and the space that every market takes. */
    async planNew({ galaxy = null } = {}) {
      const plan = await newWorld.withDocument({
        galaxy, documents, read: journal.read, work: (held) => prepare("new", null, { market: "none", galaxy: held }),
      });
      if (!plan.ok) return plan;
      const rest = plan.needBytes - config.newWorldBytes.none;
      const needs = Object.fromEntries(newWorld.MARKETS.map((market) => [market, rest + config.newWorldBytes[market]]));
      return { ...plan, needs, markets: newWorld.MARKETS, missing: [] };
    },

    /** @param {{market:string, keepSettings:boolean, galaxy?:{text:string, sha256:string}}} request galaxy: a season file */
    startNew: locked(({ market, keepSettings, galaxy = null }, progress, signal) => newWorld.withDocument({
      galaxy, documents, read: journal.read,
      async work(held) {
        const build = newWorld.firstBuild({ market, keepSettings, galaxy: held });
        const emptied = await swapWorld("new", null, progress, signal, build);
        return emptied.ok ? buildWorld(progress, emptied.warnings) : emptied;
      },
    })),

    save: locked(async ({ name, label = "" }, progress, signal) => {
      const problem = rules.labelProblem(label);
      if (problem) return refuse("INVALID_LABEL", problem);
      const report = safely(progress);
      const plan = await begin("save", name, report, signal);
      if (!plan.ok) return plan;
      const saved = await copyWorld(name, "manual", report, signal);
      if (!saved.ok) return saved;
      return { ...saved, warnings: labels.set(name, label) };
    }),

    restore: locked(({ name }, progress, signal) => swapWorld("restore", name, progress, signal)),

    empty: locked((progress, signal) => swapWorld("new", null, progress, signal)),

    async describe({ name, label }) {
      const problem = rules.labelProblem(label);
      if (problem) return refuse("INVALID_LABEL", problem);
      const existing = await volumes();
      if (!existing) return dockerUnavailable();
      if (!existing.includes(`${PREFIX}${name}`)) return refuse("SAVE_MISSING", `archive ${name} does not exist`);
      const warnings = labels.set(name, label);
      const unsaved = warnings.find((w) => w.code === "LABEL_NOT_SAVED");
      return unsaved ? refuse(unsaved.code, unsaved.detail) : { ok: true, warnings };
    },

    /** back restores the automatic save, retry continues a new world from the step that failed. */
    recover: locked(async (direction, progress, signal) => {
      const { journal: note = null } = journal.read();
      const forward = Boolean(note) && ["BUILDING", "FINISHING"].includes(note.phase);
      if (direction !== "back" && (direction !== "retry" || !forward)) {
        return refuse("RECOVERY_UNAVAILABLE", `cannot recover with ${direction}`);
      }
      const state = await status({ patient: true });
      if (!state.ok) return state;
      if (state.runningReason === "OPERATION_RUNNING") return refuse(state.runningReason, state.runningDetail);
      if (direction === "retry") {
        if (!state.unfinished || state.unfinished.phase !== note.phase) {
          return refuse("RECOVERY_UNAVAILABLE", `${world} no longer holds the new world ${note.stamp}`);
        }
        const busy = await patiently(inUse);
        return busy ? { ...busy, worldIntact: false, save: note.save } : buildWorld(progress, []);
      }
      if (!state.unfinished) return refuse("NOTHING_TO_RECOVER", `${world} holds no interrupted operation`);
      if (state.unfinished.problem) return refuse("OPERATION_UNREADABLE", state.unfinished.problem);
      if (!state.unfinished.save) {
        return refuse("SAVE_MISSING", `no automatic save for operation ${state.unfinished.stamp}`,
          { unfinished: state.unfinished });
      }
      const returned = await swapWorld("restore", state.unfinished.save, progress, signal);
      return returned.reason === "NO_SPACE" && state.unfinished.building
        ? undoNew(state.unfinished, progress) : returned;
    }),
  };
}

module.exports = { createDockerStore, dockerDesktopDisk, PREFIX, AGENT_CONTAINER };
