"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { createFitCatalog } = require("../lib/realFits/catalog");
const { createFitReference } = require("../lib/realFits/reference");
const { FIT_STRENGTH_METHOD } = require("./realFits/strengthMethod");
const { buildFitStrength, serializeFitStrength } = require("./realFits/strength");

const MOD_DIR = path.join(__dirname, "..");
const DEFAULT_CATALOG = path.join(MOD_DIR, "lib", "realFits", "data", "fitCatalog.js");
const DEFAULT_REFERENCE = path.join(MOD_DIR, "lib", "realFits", "data", "fitReference.js");
const DEFAULT_STRENGTH = path.join(MOD_DIR, "lib", "battle", "data", "strengthCatalog.js");
const DEFAULT_OUT = path.join(MOD_DIR, "lib", "battle", "data", "fitStrengthTypes.js");
const SUMMARY_TOP = 10;
const EXIT_STALE = 1;
const EXIT_REFUSED = 2;
const EXIT_CRASH = 3;

const normalized = (text) => text.replace(/\r\n/g, "\n");
const sha256 = (text) => crypto.createHash("sha256").update(normalized(text)).digest("hex");

class UsageError extends Error {}

function countArg(name, text, min) {
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < min) throw new UsageError(`${name} ${text} is not an integer >= ${min}`);
  return value;
}

function parseArgs(argv) {
  const args = { catalog: DEFAULT_CATALOG, reference: DEFAULT_REFERENCE, strength: DEFAULT_STRENGTH, out: DEFAULT_OUT,
    minFits: FIT_STRENGTH_METHOD.minFits, dpsFloorPermille: FIT_STRENGTH_METHOD.dpsFloorPermille, check: false,
    summary: false };
  const files = { "--catalog": "catalog", "--reference": "reference", "--strength": "strength", "--out": "out" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--check") args.check = true;
    else if (arg === "--summary") args.summary = true;
    else if (files[arg] && next) {
      args[files[arg]] = path.resolve(next);
      i += 1;
    } else if (arg === "--min-fits" && next) {
      args.minFits = countArg(arg, next, 1);
      i += 1;
    } else if (arg === "--dps-floor-permille" && next) {
      args.dpsFloorPermille = countArg(arg, next, 0);
      i += 1;
    } else {
      throw new UsageError(`unknown argument ${arg}`);
    }
  }
  return args;
}

const fixed = (value) => (typeof value === "number" ? value.toFixed(1) : "-");

function summaryText(data, summary) {
  const h = data.HEADER;
  const lines = [`scale ${JSON.stringify(h.scale)}`, `counts ${JSON.stringify(h.counts)}`];
  const cols = ["hullGroup", "types", "fits", "v2 dps", "v2 alpha", "v2 ehp", "fit dps", "fit alpha", "fit ehp"];
  lines.push(cols.map((c, i) => c.padStart(i === 0 ? 14 : 10)).join(" "));
  for (const [name, g] of Object.entries(summary.byHullGroup)) {
    const values = [g.types, g.fits, fixed(g.v2.dps), fixed(g.v2.alpha), fixed(g.v2.ehp), fixed(g.fits1.dps),
      fixed(g.fits1.alpha), fixed(g.fits1.ehp)];
    lines.push([name.padStart(14), ...values.map((v) => String(v).padStart(10))].join(" "));
  }
  const drops = summary.dpsChange.filter((row) => row.v2 > 0)
    .map((row) => ({ ...row, ratio: row.fits / row.v2 }))
    .sort((a, b) => a.ratio - b.ratio || a.typeId - b.typeId)
    .slice(0, SUMMARY_TOP);
  for (const row of drops) {
    lines.push(`dps drop ${row.typeId} ${row.hullGroup}: v2 ${fixed(row.v2)}, fits-v1 ${fixed(row.fits)} `
      + `(${Math.round(row.ratio * 1000)} permille)`);
  }
  return lines.join("\n");
}

function refuse(text) {
  process.stderr.write(`real fit strength: ${text}\n`);
  return EXIT_REFUSED;
}

function loadModule(file, label) {
  if (!fs.existsSync(file)) return { error: `${label} missing ${file}` };
  try {
    return { data: require(file) };
  } catch (err) {
    return { error: `${label} unreadable ${file}: ${err && err.message}` };
  }
}

function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    process.stderr.write(`${err.message}\nusage: node buildRealFitStrength.js [--catalog <file>] [--reference <file>] `
      + "[--strength <file>] [--out <file>] [--min-fits <n>] [--dps-floor-permille <n>] [--check] [--summary]\n");
    return EXIT_REFUSED;
  }
  const catalogFile = loadModule(args.catalog, "fit catalog");
  if (catalogFile.error) return refuse(catalogFile.error);
  const referenceFile = loadModule(args.reference, "fit reference");
  if (referenceFile.error) return refuse(referenceFile.error);
  const strengthFile = loadModule(args.strength, "strength catalog");
  if (strengthFile.error) return refuse(strengthFile.error);

  const catalog = createFitCatalog(catalogFile.data);
  if (!catalog.ok) return refuse(`${catalog.reason} ${catalog.detail}`);
  const reference = createFitReference({ catalog: catalog.catalog, data: referenceFile.data });
  if (!reference.ok) return refuse(`${reference.reason} ${reference.detail}`);
  const method = { ...FIT_STRENGTH_METHOD, minFits: args.minFits, dpsFloorPermille: args.dpsFloorPermille };
  const built = buildFitStrength({ fitCatalog: catalog.catalog, reference: reference.reference,
    base: strengthFile.data, referenceData: referenceFile.data }, method);
  if (!built.ok) return refuse(`${built.reason} ${built.detail}`);

  const source = serializeFitStrength(built.data);
  const hash = sha256(source);
  if (args.summary) process.stdout.write(`${summaryText(built.data, built.summary)}\n`);
  if (args.check) {
    const current = fs.existsSync(args.out) ? sha256(fs.readFileSync(args.out, "utf8")) : "(missing)";
    if (current !== hash) {
      process.stderr.write(`real fit strength: OUT OF DATE (file ${current}, generated ${hash}) - regenerate\n`);
      return EXIT_STALE;
    }
    process.stdout.write(`real fit strength: up to date (sha256 ${hash})\n`);
    return 0;
  }
  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, source, "utf8");
  const counts = built.data.HEADER.counts;
  process.stdout.write(`real fit strength: ${counts.types} types from ${counts.fits} fits -> ${args.out} `
    + `(sha256 ${hash})\n`);
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`real fit strength: ${(err && err.stack) || err}\n`);
  process.exitCode = EXIT_CRASH;
}
