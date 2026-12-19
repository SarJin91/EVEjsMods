/**
 * Saves and restores the world of an EveJS server. Instructions: README.md.
 *
 *   node mods/worldSaves/worldSaves.js [ui]          the window, for a world in Docker or in a local folder
 *
 * Only for a world in Docker:
 *   node mods/worldSaves/worldSaves.js save <name> [--dry-run]
 *   node mods/worldSaves/worldSaves.js list
 *   node mods/worldSaves/worldSaves.js restore <name> --yes | --dry-run
 *   node mods/worldSaves/worldSaves.js new --yes | --dry-run
 *
 * Exit codes: 0 ok, 1 usage or tool error, 2 refused, 3 failed with the current world intact, 4 failed with the
 * current world possibly incomplete.
 */

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parseArgs, gib } = require("./lib/rules");
const { createDockerStore, AGENT_CONTAINER } = require("./lib/dockerStore");

const ROOT = path.resolve(__dirname, "..", "..");
const CONFIG_FILE = path.join(__dirname, "worldSaves.config.json");
const STORES = { docker: createDockerStore };
const TOOL_ERRORS = new Set(["DOCKER_UNAVAILABLE", "WORLD_UNREADABLE", "SAVES_UNREADABLE"]);
const PROGRESS_STEP_PERCENT = 10;
const PHASE_TEXT = {
  checking: "checking the world",
  measuring: "measuring the world",
  copying: "copying the world, this can take several minutes",
  verifying: "verifying the copy",
  staging: "copying the save next to the world, this can take several minutes",
  swapping: "swapping the worlds",
  cleaning: "removing the old files",
};

function exitCodeOf(result) {
  if (result.ok) return 0;
  if (result.worldIntact === false) return 4;
  if (result.worldIntact === true) return 3;
  return TOOL_ERRORS.has(result.reason) ? 1 : 2;
}

/** What the player should know or do after a failure. */
function adviceFor(result, { command, world }) {
  const out = [];
  if (result.unfinished) {
    out.push(result.unfinished.save
      ? `the world before that operation is ${result.unfinished.save}, bring it back with: ${command} restore `
        + `${result.unfinished.save} --yes`
      : "finish it with restore <name>");
  }
  if (result.worldIntact === true) {
    out.push(`the world is unchanged${result.save ? `, its copy is ${result.save}` : ""}`);
    if (result.partialVolume) out.push(`remove the partial copy with: docker volume rm ${result.partialVolume}`);
  }
  if (result.worldIntact === false) {
    out.push(`${world} may be incomplete, do not start the server`,
      `wait until this shows nothing: docker ps --filter name=${AGENT_CONTAINER}`,
      `the previous world is safe in ${result.save}, bring it back with: ${command} restore ${result.save} --yes`);
  }
  return out;
}

function progressPrinter(log, { world, dryRun }) {
  let phase = null;
  let step = 0;
  const plan = (p) => {
    for (const warning of p.warnings) log(`WARNING ${warning.detail}`);
    for (const difference of p.differences) log(`WARNING version differs, archive -> current image: ${difference}`);
    log(`plan - copy ${world} (${p.world.files} files, ${gib(p.world.bytes)}) to ${p.save}`
      + `${p.archive ? `, then replace ${world} with ${p.name} (${gib(p.archive.bytes)})` : ""}`
      + `${p.command === "new" ? `, then empty ${world}` : ""}`);
    if (dryRun) log("dry run - nothing created, nothing changed");
  };
  return (event) => {
    if (event.phase === "planned") plan(event.plan);
    else if (event.phase === "saved") {
      log(`saved and verified ${event.save} - ${event.files} files, ${gib(event.totalBytes)}`);
    } else if (event.phase !== phase) log(PHASE_TEXT[event.phase] || event.phase);
    if (event.phase !== phase) step = 0;
    phase = event.phase;
    const percent = event.totalBytes > 0 ? (100 * event.doneBytes) / event.totalBytes : 0;
    const reached = Math.floor(percent / PROGRESS_STEP_PERCENT);
    if ((phase === "copying" || phase === "staging") && reached > step) {
      step = reached;
      log(`  ${gib(event.doneBytes)} of ${gib(event.totalBytes)}`);
    }
  };
}

function printSaves(write, log, saves) {
  if (saves.length === 0) log("no archives");
  for (const save of saves) {
    if (!save.usable) {
      write(`${save.name}  NOT USABLE (${save.reason})`);
      continue;
    }
    const { commit, evejs, mods } = save.versions;
    write(`${save.name}  ${save.createdAt}  ${gib(save.bytes)}  ${save.files} files  commit ${commit || "unknown"}  `
      + `EveJS ${evejs || "unknown"}${save.interrupted ? "  INTERRUPTED RESTORE INSIDE" : ""}`);
    if (save.label) write(`    ${save.label}`);
    write(`    ${Object.entries(mods).map(([mod, version]) => `${mod} ${version}`).join(", ") || "no mods"}`);
  }
}

/** @returns {Promise<object>} the result of the store with exitCode */
async function run(argv, options = {}) {
  const {
    label = "world-saves", command = "node mods/worldSaves/worldSaves.js", mode = "docker", root = ROOT, signal = null,
    write = (line) => process.stdout.write(`${line}\n`), config = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")),
  } = options;
  const log = (line) => write(`${label}: ${line}`);
  const world = config.worldVolume;
  const finish = (result, exitCode = exitCodeOf(result)) => {
    if (!result.ok) {
      const text = [`${result.reason}${result.detail ? `: ${result.detail}` : ""}`,
        ...adviceFor(result, { command, world })].join("; ");
      log(`${exitCode === 2 ? "REFUSED" : "FAILED"} (exit ${exitCode}) - ${text}`);
    }
    return { ...result, exitCode };
  };

  const parsed = parseArgs(argv);
  if (!parsed.ok) return finish({ ok: false, reason: "USAGE", detail: parsed.reason }, 1);
  const { opts } = parsed;
  if (!fs.existsSync(path.join(root, "server", "index.js"))) {
    return finish({ ok: false, reason: "NOT_IN_EVEJS", detail: `${root} is not an EveJS folder` });
  }
  const store = STORES[mode]({ root, config, ...options.deps });

  if (opts.command === "list") {
    const listed = await store.list();
    if (listed.ok) printSaves(write, log, listed.saves);
    return finish(listed);
  }
  if (opts.command !== "save" && !opts.yes && !opts.dryRun) {
    return finish({ ok: false, reason: "CONFIRMATION_MISSING",
      detail: `${opts.command} replaces the current world; look at --dry-run first, then repeat with --yes` });
  }
  const progress = progressPrinter(log, { world, dryRun: opts.dryRun });
  if (opts.dryRun) {
    const plan = await store.plan(opts.command, opts.name);
    if (plan.ok) progress({ phase: "planned", plan });
    return finish(plan);
  }
  let result;
  if (opts.command === "save") result = await store.save({ name: opts.name }, progress, signal);
  else if (opts.command === "restore") result = await store.restore({ name: opts.name }, progress, signal);
  else result = await store.empty(progress, signal);
  if (!result.ok) return finish(result);

  for (const warning of result.warnings) log(`WARNING ${warning.detail}`);
  if (opts.command === "save") return finish(result);
  const composeFile = path.join(root, "compose.yaml");
  log(`done; the previous world is archive ${result.save}`);
  if (opts.command === "new") {
    log("the next steps build the new world:");
    log(`  docker compose -f ${composeFile} up init`);
    log(`  docker compose -f ${composeFile} run --rm --no-deps market-tools rebuild <v1|v2|v3|v4>`);
  }
  log(`  docker compose -f ${composeFile} up -d ${config.services.join(" ")}`);
  return finish(result);
}

/** Ctrl+C once cancels a copy; the second time it ends the tool as usual. */
function cancelOnInterrupt(label) {
  const controller = new AbortController();
  process.once("SIGINT", () => {
    process.stderr.write(`${label}: stopping the copy; a replacement that has started is finished first\n`);
    controller.abort();
  });
  return controller.signal;
}

async function main(argv, options = {}) {
  const label = options.label || "world-saves";
  try {
    const parsed = parseArgs(argv);
    const changes = parsed.ok && parsed.opts.command !== "list" && !parsed.opts.dryRun;
    const signal = changes ? cancelOnInterrupt(label) : null;
    process.exitCode = (await run(argv, { ...options, signal })).exitCode;
  } catch (err) {
    process.stderr.write(`${label}: failed - ${(err && err.stack) || err}\n`);
    process.exitCode = 1;
  }
}

async function openUi() {
  const { openWindow } = require("./lib/window");
  const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
  try {
    const { version } = read(path.join(__dirname, "evejs-launcher.mod.json"));
    process.exitCode = await openWindow({ root: ROOT, config: read(CONFIG_FILE), version });
  } catch (err) {
    process.stderr.write(`world-saves: failed - ${(err && err.stack) || err}\n`);
    process.exitCode = 1;
  }
  // A measurement in a container may still run; it only reads the world.
  process.exit();
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || (argv.length === 1 && argv[0] === "ui")) openUi();
  else main(argv);
}

module.exports = { run, main };
