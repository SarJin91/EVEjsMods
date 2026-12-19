"use strict";

const NAME = /^[a-z0-9][a-z0-9-]{0,47}$/;
const AUTO_NAME = /^before-(restore|new)-/;
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/;
const MAX_LABEL_CHARS = 120;
const COMMANDS = ["save", "list", "restore", "new"];

/**
 * @returns {{ok:true, opts:{command:string, name:string|null, dryRun:boolean, yes:boolean}}
 *   |{ok:false, reason:string}}
 */
function parseArgs(argv) {
  const opts = { command: null, name: null, dryRun: false, yes: false };
  const words = [];
  for (const arg of argv) {
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--yes") opts.yes = true;
    else if (arg.startsWith("-")) return { ok: false, reason: `unknown argument ${arg}` };
    else words.push(arg);
  }
  opts.command = words[0] || null;
  if (!COMMANDS.includes(opts.command)) {
    return { ok: false, reason: "command must be save <name>, list, restore <name> or new" };
  }
  const takesName = opts.command === "save" || opts.command === "restore";
  if (words.length !== (takesName ? 2 : 1)) {
    return { ok: false, reason: `${opts.command} takes ${takesName ? "exactly one name" : "no name"}` };
  }
  if (takesName) {
    opts.name = words[1];
    const problem = nameProblem(opts.command, opts.name);
    if (problem) return { ok: false, reason: problem };
  }
  return { ok: true, opts };
}

/** @returns {string|null} why the name cannot be used with the command */
function nameProblem(command, name) {
  if (typeof name !== "string" || !NAME.test(name)) return "the name may have a-z, 0-9 and -, up to 48 characters";
  if (command === "save" && AUTO_NAME.test(name)) {
    return "names starting with before-restore- and before-new- are for automatic copies";
  }
  return null;
}

/** @returns {string|null} why the text cannot be the label of a save */
function labelProblem(label) {
  if (typeof label !== "string") return "the label must be text";
  if (label.length > MAX_LABEL_CHARS) return `the label may have up to ${MAX_LABEL_CHARS} characters`;
  return /\p{Cc}/u.test(label) ? "the label may not have control characters" : null;
}

function utcStamp(ms) {
  return new Date(ms).toISOString().replace(/\D/g, "").slice(0, 14);
}

function gib(bytes) {
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
}

function versionDifferences(archived, current) {
  const out = [];
  const a = archived || { mods: {} };
  if (a.commit !== current.commit) out.push(`commit ${a.commit || "unknown"} -> ${current.commit || "unknown"}`);
  if (a.evejs !== current.evejs) out.push(`EveJS ${a.evejs || "unknown"} -> ${current.evejs || "unknown"}`);
  const before = a.mods || {};
  for (const mod of [...new Set([...Object.keys(before), ...Object.keys(current.mods)])].sort()) {
    if (before[mod] !== current.mods[mod]) {
      out.push(`mod ${mod} ${before[mod] || "absent"} -> ${current.mods[mod] || "absent"}`);
    }
  }
  return out;
}

/** The disk image also has room inside it that the Windows drive does not show as free. */
function hostAvailable({ disk, host }) {
  return host.applies && host.known ? host.free + Math.max(0, host.imageBytes - disk.used) : Infinity;
}

/** @returns {string|null} why the copy does not fit, null when it does */
function spaceProblem({ needBytes, reserveBytes, disk, host }) {
  const need = needBytes + reserveBytes;
  if (disk.free < need) return `needs ${gib(need)} with the reserve, the Docker disk has ${gib(disk.free)} free`;
  const available = hostAvailable({ disk, host });
  if (available < need) {
    return `needs ${gib(need)} with the reserve, the Windows drive of the Docker disk leaves ${gib(available)}`;
  }
  return null;
}

/** @returns {string|null} why the copy does not fit on the drive of the folder */
function driveProblem({ needBytes, reserveBytes, freeBytes, dir }) {
  const need = needBytes + reserveBytes;
  return freeBytes < need ? `needs ${gib(need)} with the reserve, the drive of ${dir} has ${gib(freeBytes)} free` : null;
}

/** @returns {string|null} why the name cannot be a folder of a new save on Windows */
function folderNameProblem(name) {
  if (name.startsWith("unfinished-")) return "names starting with unfinished- are for automatic copies";
  return WINDOWS_DEVICE.test(name) ? `${name} is a reserved name in Windows` : null;
}

/** Whether no complete save would be left without the named one. A save of an interrupted world does not count. */
function isLastUsable(saves, name) {
  return saves.some((save) => save.name === name && save.usable)
    && !saves.some((save) => save.name !== name && save.usable && !save.interrupted);
}

module.exports = {
  isLastUsable,
  NAME, AUTO_NAME, MAX_LABEL_CHARS, parseArgs, nameProblem, folderNameProblem, labelProblem, utcStamp, gib,
  versionDifferences, hostAvailable, spaceProblem, driveProblem,
};
