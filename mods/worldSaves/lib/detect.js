"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { layoutOf } = require("./localWorld");
const { writeSynced } = require("./labels");

const MODES = ["docker", "local"];
const CHOICE_SCHEMA = "evejs.world-saves-window.v1";
const RUNTIME_MODES = { docker: "docker", native: "local" };

/**
 * Chooses the world that the window manages.
 * @param {{docker:"yes"|"no"|"unavailable", local:boolean, remembered?:string|null,
 *   running?:{docker?:boolean, local?:boolean}, launcher?:string|null}} facts
 * @returns {{mode:string|null, ask:boolean, preferred:string|null}}
 */
function chooseMode({ docker, local, remembered = null, running = {}, launcher = null }) {
  const choice = (mode, ask = false, preferred = null) => ({ mode, ask, preferred });
  // The chosen world may be behind a Docker that is not started yet; another world must not take its place silently.
  if (docker === "unavailable" && remembered === "docker") return choice("docker");
  if (docker === "yes" && !local) return choice("docker");
  if (docker !== "yes") return choice(local ? "local" : null);
  if (MODES.includes(remembered)) return choice(remembered);
  const active = MODES.filter((mode) => running[mode]);
  if (active.length === 1) return choice(active[0]);
  return choice(null, true, MODES.includes(launcher) ? launcher : "docker");
}

/** @returns {Promise<"yes"|"no"|"unavailable">} */
async function findDockerWorld({ exec, config }) {
  const res = await exec("docker", ["volume", "ls", "--format", "{{.Name}}"],
    { signal: AbortSignal.timeout(config.window.detectTimeoutMs) });
  if (res.status !== 0) return "unavailable";
  return res.stdout.split(/\r?\n/).some((line) => line.trim() === config.worldVolume) ? "yes" : "no";
}

/** A world that is in the middle of a swap has no database in its place, but it is there. */
function findLocalWorld({ root, env }) {
  if (fs.existsSync(path.join(root, "_backup", "world-saves", "operation.json"))) return true;
  try {
    return fs.existsSync(path.join(layoutOf(root, env).dataRoot, "gameStore", "gamestore.sqlite"));
  } catch (_err) {
    // The store refuses such settings and says what is wrong with them.
    return true;
  }
}

/** The runtime that EveJS Launcher uses. @returns {string|null} a mode */
function launcherMode(env) {
  try {
    const file = path.join(env.APPDATA || "", "EveJS-Launcher", "config.json");
    return RUNTIME_MODES[JSON.parse(fs.readFileSync(file, "utf8")).runtime_backend] || null;
  } catch (_err) {
    return null;
  }
}

/** The choices of the player, kept beside the saves. Losing them is harmless. */
function createChoices(root) {
  const file = path.join(root, "_backup", "world-saves", "window.json");
  const read = () => {
    try {
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      return data && data.schema === CHOICE_SCHEMA ? data : {};
    } catch (_err) {
      return {};
    }
  };
  return {
    read,
    /** @returns {boolean} whether the choice will be remembered */
    write(change) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.renameSync(writeSynced(file, { ...read(), ...change, schema: CHOICE_SCHEMA }), file);
        return true;
      } catch (_err) {
        return false;
      }
    },
  };
}

module.exports = { MODES, chooseMode, findDockerWorld, findLocalWorld, launcherMode, createChoices };
