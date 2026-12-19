"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { run } = require("./exec");
const { MARKETS, lineKeeper, failedProgram } = require("./newWorld");

const TOOLS_TIMEOUT_MS = 15000;
const DATABASE_SCRIPT = { dir: ["tools", "DatabaseCreator"], file: "CreateDatabase.bat", args: [] };
/** With these arguments the scripts ask nothing. Their pause after an error ends at once, because there is no input. */
const MARKET_SCRIPTS = {
  jita: { dir: ["tools", "market-seed"], file: "BuildMarketSeed.bat", args: ["jita"] },
  tranquility: { dir: ["tools", "market-seederv2"], file: "BuildMarketSeedV2.bat", args: ["yes"] },
  npc: { dir: ["tools", "market-seederv2"], file: "BuildMarketSeedV2.bat", args: ["iron-man", "yes"] },
};
const CLIENT_CONFIG = ["tools", "ClientSETUP", "scripts", "EvEJSConfig.bat"];
const MARKET_SOURCES = ["externalservices", "market-server", "crates", "market-common", "Cargo.toml"];
const COMPILER = ["VC", "Auxiliary", "Build", "vcvars64.bat"];
const COMPILER_PLACES = ["2022\\BuildTools", "2022\\Community", "2022\\Professional", "2022\\Enterprise",
  "2019\\BuildTools"];

const pathOf = (root, { dir, file }) => path.join(root, ...dir, file);
const fileThere = (file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true;
const folderThere = (dir) => fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;

function textOf(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (_err) {
    return "";
  }
}

/** Windows does not tell apart the case of names, but a copy of the environment does. */
function variable(env, name) {
  const key = Object.keys(env).find((each) => each.toUpperCase() === name.toUpperCase());
  return { key: key || name, value: key ? String(env[key] || "") : "" };
}

/** Builds the parts of a world without Docker, with the scripts of EveJS. */
function createLocalBuild({ root, env, config, exec = run }) {
  const value = (name) => variable(env, name).value.trim();

  /** The folder of Node goes last, so the programs of the player are used first when they exist. */
  const childEnv = () => {
    const { key, value: found } = variable(env, "PATH");
    return { ...env, [key]: [found, path.dirname(process.execPath)].filter(Boolean).join(path.delimiter) };
  };

  const clientProblem = () => {
    const script = textOf(pathOf(root, DATABASE_SCRIPT));
    const build = /^set "CLIENT_BUILD=(\w+)"/m.exec(script);
    const records = value("EVEJS_CLIENT_RECORDS_ROOT") || path.join(root, "_local", "client-records");
    if (build && fileThere(path.join(records, build[1], "records.json"))) return null;
    const configured = /^\s*set "EVEJS_CLIENT_PATH=(.+)"/mi.exec(textOf(path.join(root, ...CLIENT_CONFIG)));
    const folder = value("EVEJS_DATABASE_CLIENT_ROOT") || value("EVEJS_CLIENT_PATH")
      || (configured ? configured[1].replace(/%EVEJS_REPO_ROOT%/gi, () => root) : "");
    if (folder && (folder.includes("%") || folderThere(folder))) return null;
    const detail = `no records.json in ${records}, and no client folder ${folder}`.trim();
    return { reason: "CLIENT_DATA_MISSING", detail };
  };

  const hasRust = () => fileThere(path.join(value("USERPROFILE"), ".cargo", "bin", "cargo.exe"))
    || value("PATH").split(path.delimiter).some((dir) => dir && fileThere(path.join(dir, "cargo.exe")));

  const hasCompiler = async () => {
    const programs = [value("ProgramFiles(x86)"), value("ProgramFiles")].filter(Boolean)
      .map((dir) => path.join(dir, "Microsoft Visual Studio"));
    const inPlace = (dir) => COMPILER_PLACES.some((place) => fileThere(path.join(dir, place, ...COMPILER)));
    if (programs.some(inPlace)) return true;
    const finder = programs.map((dir) => path.join(dir, "Installer", "vswhere.exe")).find(fileThere);
    if (!finder) return false;
    const found = await exec(finder, ["-products", "*", "-property", "installationPath"],
      { signal: AbortSignal.timeout(TOOLS_TIMEOUT_MS) });
    return found.status === 0 && found.stdout.split(/\r?\n/).some((dir) => dir.trim()
      && fileThere(path.join(dir.trim(), ...COMPILER)));
  };

  return {
    /**
     * @returns {Promise<{problem:{reason:string, detail:string}|null, markets:string[], missing:string[]}>} markets that
     *   can be built here, and what the others need: rust, compiler, sources
     */
    async requirements() {
      const script = pathOf(root, DATABASE_SCRIPT);
      const problem = fileThere(script) ? clientProblem() : { reason: "EVEJS_FILE_MISSING", detail: `no ${script}` };
      const missing = [];
      if (!hasRust()) missing.push("rust");
      if (!await hasCompiler()) missing.push("compiler");
      if (!fileThere(path.join(root, ...MARKET_SOURCES))) missing.push("sources");
      const markets = MARKETS.filter((market) => market === "none"
        || (missing.length === 0 && fileThere(pathOf(root, MARKET_SCRIPTS[market]))));
      return { problem, markets, missing };
    },

    /** @param {"database"|"market"} step @returns {Promise<object>} */
    async run(step, { market, show, heldFile }) {
      const script = step === "database" ? DATABASE_SCRIPT : MARKET_SCRIPTS[market];
      const kept = lineKeeper(show);
      const shell = path.join(value("SystemRoot") || "C:\\Windows", "System32", "cmd.exe");
      // The name is relative to the working folder, so no character of the path needs quoting.
      const line = [`.\\${script.file}`, ...script.args].join(" ");
      const res = await exec(shell, ["/d", "/s", "/c", `"${line}"`], {
        cwd: path.join(root, ...script.dir), env: childEnv(), verbatim: true, errorLines: true, endWithTool: true,
        onLine: kept.onLine, timeoutMs: config.buildTimeoutMs[step], heldFile,
      });
      return res.status === 0 ? { ok: true } : failedProgram(res, kept);
    },
  };
}

module.exports = { createLocalBuild };
