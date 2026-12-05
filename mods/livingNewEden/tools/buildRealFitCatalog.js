"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { readLibrary } = require("./realFits/library");
const { readFitSde } = require("./realFits/sde");
const { readSdeHeader } = require("./strength/sdeReader");
const strengthCatalog = require("../lib/battle/data/strengthCatalog");
const { DEFAULT_CHARGE_TYPE_IDS, resolveDefaultCharges } = require("./realFits/charges");
const { buildFitCatalog } = require("./realFits/build");

const REPO_ROOT = path.join(__dirname, "..", "..", "..");
const DEFAULT_SDE = path.join(REPO_ROOT, "_local", "sde", "eve-online-static-data-3724492-jsonl");
const DEFAULT_OUT = path.join(__dirname, "..", "lib", "realFits", "data", "fitCatalog.js");
const SERVER_PACKAGE = path.join(REPO_ROOT, "server", "package.json");
const SDE_AUTHORITY = path.join(REPO_ROOT, "server", "src", "services", "fitting", "hullBonusSkillAuthority.js");
const EXPECTED_BUILD_RE = /EXPECTED_SDE_BUILD = (\d+)/;
const MAX_FILE_BYTES = 600 * 1024;
const EXIT_REFUSED = 2;
const EXIT_TOO_LARGE = 3;

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

class UsageError extends Error {}

function positiveInt(name, text) {
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value <= 0) throw new UsageError(`${name} needs a positive integer`);
  return value;
}

function parseArgs(argv) {
  const args = { library: null, sde: DEFAULT_SDE, out: DEFAULT_OUT, check: false, summary: false,
    allowSdeMismatch: false, keepOfficer: false, maxPerHull: 8, maxCargoUnits: 200 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--check") args.check = true;
    else if (arg === "--summary") args.summary = true;
    else if (arg === "--allow-sde-mismatch") args.allowSdeMismatch = true;
    else if (arg === "--keep-officer") args.keepOfficer = true;
    else if ((arg === "--library" || arg === "--sde" || arg === "--out") && next) {
      args[arg.slice(2)] = path.resolve(next);
      i += 1;
    } else if (arg === "--max-per-hull" && next) {
      args.maxPerHull = positiveInt(arg, next);
      i += 1;
    } else if (arg === "--max-cargo-units" && next) {
      args.maxCargoUnits = positiveInt(arg, next);
      i += 1;
    } else {
      throw new UsageError(`unknown argument ${arg}`);
    }
  }
  if (!args.library) throw new UsageError("--library is required");
  return args;
}

function expectedSdeBuild() {
  if (!fs.existsSync(SDE_AUTHORITY)) return null;
  const match = EXPECTED_BUILD_RE.exec(fs.readFileSync(SDE_AUTHORITY, "utf8"));
  return match ? Number(match[1]) : null;
}

function buildMismatch(libraryBuild, sdeBuild, serverBuild) {
  if (serverBuild === null) return "expected SDE build not found in the EveJS server sources";
  if (libraryBuild !== sdeBuild || sdeBuild !== serverBuild) {
    return `SDE build mismatch: library ${libraryBuild}, --sde ${sdeBuild}, EveJS ${serverBuild}`;
  }
  return null;
}

function summaryText(catalog) {
  const h = catalog.HEADER;
  const lines = [`fits ${h.counts.fits}, hulls ${h.counts.hulls}, droppedEntries ${h.droppedEntries}`];
  lines.push(`byHullGroup ${JSON.stringify(h.counts.byHullGroup)}`);
  lines.push(`byTier ${JSON.stringify(h.counts.byTier)}`);
  lines.push(`rejected ${JSON.stringify(h.rejected)}`);
  return lines.join("\n");
}

function libraryTypeIds(library) {
  const ids = new Set(DEFAULT_CHARGE_TYPE_IDS);
  for (const record of library.records) {
    ids.add(record.shipTypeId);
    for (const [typeId] of record.fitData) ids.add(typeId);
  }
  return ids;
}

async function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    process.stderr.write(`${err.message}\nusage: node buildRealFitCatalog.js --library <file> [--sde <dir>] `
      + "[--out <file>] [--check] [--summary] [--allow-sde-mismatch] [--keep-officer] [--max-per-hull <n>] "
      + "[--max-cargo-units <n>]\n");
    return EXIT_REFUSED;
  }
  const library = readLibrary(args.library);
  if (!library.ok) {
    process.stderr.write(`real fit catalog: ${library.reason} ${library.detail}\n`);
    return EXIT_REFUSED;
  }
  if (!fs.existsSync(path.join(args.sde, "_sde.jsonl"))) {
    process.stderr.write(`real fit catalog: SDE_FILE_MISSING ${path.join(args.sde, "_sde.jsonl")}\n`);
    return EXIT_REFUSED;
  }
  const mismatch = buildMismatch(library.header.sdeBuild, readSdeHeader(args.sde).buildNumber, expectedSdeBuild());
  if (mismatch && !args.allowSdeMismatch) {
    process.stderr.write(`real fit catalog: refused, ${mismatch} (use --allow-sde-mismatch to continue)\n`);
    return EXIT_REFUSED;
  }
  if (mismatch) process.stderr.write(`real fit catalog: warning, ${mismatch}\n`);
  const sdeRead = await readFitSde(args.sde, libraryTypeIds(library));
  if (!sdeRead.ok) {
    process.stderr.write(`real fit catalog: ${sdeRead.reason} ${sdeRead.detail}\n`);
    return EXIT_REFUSED;
  }
  const defaults = resolveDefaultCharges(sdeRead.sde);
  if (!defaults.ok) {
    process.stderr.write(`real fit catalog: ${defaults.reason} ${defaults.detail}\n`);
    return EXIT_REFUSED;
  }
  const evejsVersion = JSON.parse(fs.readFileSync(SERVER_PACKAGE, "utf8")).version;
  const result = buildFitCatalog({ library, sde: sdeRead.sde, hullGroups: strengthCatalog.TYPES,
    defaults: defaults.defaults, evejsVersion },
    { maxPerHull: args.maxPerHull, maxCargoUnits: args.maxCargoUnits, keepOfficer: args.keepOfficer });
  const hash = sha256(result.source);
  if (args.summary) process.stdout.write(`${summaryText(result.catalog)}\n`);
  const bytes = Buffer.byteLength(result.source, "utf8");
  if (bytes > MAX_FILE_BYTES) {
    process.stderr.write(`real fit catalog: ${bytes} bytes over the ${MAX_FILE_BYTES} byte limit, `
      + "lower --max-per-hull\n");
    return EXIT_TOO_LARGE;
  }
  if (args.check) {
    const current = fs.existsSync(args.out) ? sha256(fs.readFileSync(args.out, "utf8")) : "(missing)";
    if (current !== hash) {
      process.stderr.write(`real fit catalog: OUT OF DATE (file ${current}, generated ${hash}) - regenerate\n`);
      return 1;
    }
    process.stdout.write(`real fit catalog: up to date (sha256 ${hash})\n`);
    return 0;
  }
  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, result.source, "utf8");
  process.stdout.write(`real fit catalog: ${result.catalog.HEADER.counts.fits} fits, `
    + `${result.catalog.HEADER.counts.hulls} hulls, ${bytes} bytes -> ${args.out} (sha256 ${hash})\n`);
  return 0;
}

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
}, (err) => {
  process.stderr.write(`real fit catalog: ${(err && err.stack) || err}\n`);
  process.exitCode = 1;
});
