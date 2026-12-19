"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { resolveDataDir } = require("../config");
const { generateGalaxy } = require("../lib/generator");
const { PARAM_SPEC } = require("../lib/generator/params");
const { validateGalaxy } = require("../lib/generator/validate");
const { renderPreview } = require("../lib/preview");
const { TEXTS } = require("../lib/preview/texts");
const { approveSeason, seasonFileOf } = require("../lib/season");
const { readUniverse } = require("../lib/universe");

const LANGUAGES = Object.keys(TEXTS);
const USAGE = `usage: node mods/createNewEden/tools/galaxy.js <command>
  generate --seed <text> --out <file.json> [--set name=value ...]
  validate <file.json>
  preview <file.json> [<file.json> ...] --out <file.html> [--language ${LANGUAGES.join("|")}]
  approve <file.json> [--season <file.json>] [--replace]    the server will play on this galaxy
  settings    lists the names for --set`;

const readGalaxy = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

function readSettings(pairs) {
  return Object.fromEntries(pairs.map((pair) => {
    const at = pair.indexOf("=");
    if (at < 1 || at === pair.length - 1) throw new Error(`--set needs name=value, not ${pair}`);
    const name = pair.slice(0, at);
    const value = pair.slice(at + 1);
    const isList = Object.hasOwn(PARAM_SPEC, name) && Array.isArray(PARAM_SPEC[name].def);
    return [name, isList ? value.split(",").map(Number) : Number(value)];
  }));
}

function printProblems(problems) {
  for (const { code, message, systems } of problems) {
    console.log(`PROBLEM ${code}: ${message}${systems ? ` Systems: ${systems.join(", ")}` : ""}`);
  }
}

function printCheck(galaxy, universe) {
  const { ok, problems } = validateGalaxy(galaxy, universe);
  printProblems(problems);
  console.log(ok ? `OK: ${galaxy.systems.length} systems, ${galaxy.links.length} connections` : "NOT OK");
  return ok;
}

const COMMANDS = Object.freeze({
  generate({ seed, out, set = [] }, _files, universe) {
    if (!seed || !out) throw new Error("--seed and --out are required");
    const result = generateGalaxy({ seed, params: readSettings(set), universe });
    if (!result.ok) throw new Error(`${result.reason}: ${result.detail}`);
    if (!printCheck(result.galaxy, universe)) {
      console.log("not written: the galaxy has problems");
      return false;
    }
    fs.writeFileSync(out, `${JSON.stringify({ ...result.galaxy, generatedAt: new Date().toISOString() })}\n`);
    console.log(`written: ${path.resolve(out)}`);
    return true;
  },
  validate(_options, [file], universe) {
    if (!file) throw new Error("a galaxy file is required");
    return printCheck(readGalaxy(file), universe);
  },
  preview({ out, language = "en" }, files, universe) {
    if (files.length === 0 || !out) throw new Error("a galaxy file and --out are required");
    if (!LANGUAGES.includes(language)) throw new Error(`--language must be ${LANGUAGES.join(" or ")}`);
    const galaxies = files.map(readGalaxy);
    if (galaxies.filter((galaxy) => !printCheck(galaxy, universe)).length > 0) return false;
    fs.writeFileSync(out, renderPreview({ galaxies, universe, language }));
    console.log(`written: ${path.resolve(out)}`);
    return true;
  },
  approve({ season, replace = false }, [file], universe) {
    if (!file) throw new Error("a galaxy file is required");
    const target = path.resolve(season || seasonFileOf(resolveDataDir(process.env)));
    const result = approveSeason({ file: target, galaxy: readGalaxy(file), universe, replace,
      approvedAt: new Date().toISOString() });
    if (result.ok) {
      console.log(`approved: ${target}\nThe server plays on this galaxy after a start with enabled and galaxyEnabled on.`);
      return true;
    }
    printProblems(result.problems || []);
    if (result.reason === "EXISTS") throw new Error(`${target} exists; --replace changes the galaxy of that world`);
    throw new Error(`not approved: ${result.reason}${result.detail ? `: ${result.detail}` : ""}`);
  },
  settings() {
    for (const [name, spec] of Object.entries(PARAM_SPEC)) {
      if (!spec.advanced) console.log(`${name} = ${spec.def} (${spec.min} to ${spec.max}): ${spec.description.en}`);
    }
    return true;
  },
});

function main(argv) {
  const { values, positionals: [command = "", ...files] } = parseArgs({ args: argv, allowPositionals: true, options: {
    seed: { type: "string" }, out: { type: "string" }, set: { type: "string", multiple: true },
    language: { type: "string" }, season: { type: "string" }, replace: { type: "boolean" } } });
  if (!Object.hasOwn(COMMANDS, command)) {
    console.log(USAGE);
    return 2;
  }
  const read = readUniverse();
  if (!read.ok) throw new Error(`data/universe.json: ${read.reason}`);
  return COMMANDS[command](values, files, read.universe) ? 0 : 1;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  console.log(`error: ${err.message}`);
  process.exitCode = 1;
}
