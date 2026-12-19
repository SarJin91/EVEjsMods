"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { VERSION, parseHullGraphics } = require("../lib/core/hullGraphics");
const { MOD_FILE } = require("../lib/adapter/hullGraphicsFile");

const USAGE = "usage: node mods/blueprintResearch/tools/hullGraphics.js --graphics <graphics.jsonl> "
  + "--types <itemTypes data.json> [--out <file>]";
const FLAGS = Object.freeze({ "--graphics": "graphics", "--types": "types", "--out": "out" });
const SHIP_CATEGORY_ID = 6;
const ENTITY_CATEGORY_ID = 11;
const MODEL_CATEGORY_IDS = Object.freeze(new Set([SHIP_CATEGORY_ID, ENTITY_CATEGORY_ID]));

function parseArgs(argv) {
  const args = { graphics: "", types: "", out: MOD_FILE };
  for (let index = 0; index < argv.length; index += 2) {
    const key = FLAGS[argv[index]];
    const value = argv[index + 1];
    if (!key || !value) return { error: `bad argument ${argv[index]}` };
    args[key] = path.resolve(value);
  }
  return args.graphics === "" || args.types === "" ? { error: "--graphics and --types are required" } : args;
}

function readText(file) {
  const text = fs.readFileSync(file, "utf8");
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function readJsonl(file) {
  return readText(file).split(/\r?\n/).filter((line) => line.trim() !== "").map((line) => JSON.parse(line));
}

function buildHullGraphics(graphics, typeTable) {
  const used = new Set();
  for (const type of typeTable.types) {
    if (MODEL_CATEGORY_IDS.has(Number(type.categoryID))) used.add(Number(type.graphicID));
  }
  const rows = graphics
    .filter((row) => used.has(row._key) && typeof row.sofHullName === "string" && row.sofHullName.trim() !== "")
    .map((row) => [row._key, row.sofHullName.trim()])
    .sort((a, b) => a[0] - b[0]);
  return { version: VERSION, sde: Number(typeTable.source && typeTable.source.buildNumber) || 0,
    hulls: Object.fromEntries(rows) };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) {
    console.log(`${args.error}\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  const doc = buildHullGraphics(readJsonl(args.graphics), JSON.parse(readText(args.types)));
  const parsed = parseHullGraphics(doc);
  if (!parsed.ok) throw new Error(`nothing written: ${parsed.problem}`);
  fs.writeFileSync(args.out, `${JSON.stringify(doc, null, 1)}\n`);
  console.log(`written: ${args.out} (${fs.statSync(args.out).size} bytes, ${parsed.hulls.size} graphics, `
    + `SDE ${parsed.sde})`);
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.log(`hull graphics failed - ${(err && err.message) || err}`);
    process.exitCode = 1;
  }
}

module.exports = { buildHullGraphics };
