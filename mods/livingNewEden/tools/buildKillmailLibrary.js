"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { readFitSde } = require("./realFits/sde");
const { readSdeHeader, streamLines } = require("./strength/sdeReader");
const { resolveDefaultCharges } = require("./realFits/charges");
const { TOOL_NAME, createKillmailLibrary } = require("./realFits/killmailLibrary");
const strengthCatalog = require("../lib/battle/data/strengthCatalog");

const REPO_ROOT = path.join(__dirname, "..", "..", "..");
const DEFAULT_SDE = path.join(REPO_ROOT, "_local", "sde", "eve-online-static-data-3724492-jsonl");
const ARCHIVE_SUFFIX = ".tar.bz2";
const MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024;
const MAX_CARGO_UNITS = 200;
const DEFAULT_PER_HULL = 8;
const DEFAULT_MIN_FILLED_PERMILLE = 850;
const TYPE_KEY_RE = /^\{"_key": (\d+),/;
const TAR_BLOCK = 512;
const TAR_SIZE = Object.freeze({ from: 124, to: 136 });
const TAR_KIND_OFFSET = 156;
const TAR_REGULAR_FILE = "0";
const EXIT_REFUSED = 2;
const USAGE = "usage: node buildKillmailLibrary.js --killmails <folder with killmails-*.tar.bz2> --out <file> "
  + "[--sde <folder>] [--per-hull <n>] [--min-filled-permille <n>]";

function parseArgs(argv) {
  const args = { killmails: null, out: null, sde: DEFAULT_SDE, perHull: DEFAULT_PER_HULL,
    minFilledPermille: DEFAULT_MIN_FILLED_PERMILLE };
  const paths = { "--killmails": "killmails", "--out": "out", "--sde": "sde" };
  const numbers = { "--per-hull": "perHull", "--min-filled-permille": "minFilledPermille" };
  for (let i = 0; i < argv.length; i += 2) {
    const [name, value] = [argv[i], argv[i + 1]];
    if (paths[name] && value) args[paths[name]] = path.resolve(value);
    else if (numbers[name] && /^\d+$/.test(value || "")) args[numbers[name]] = Number(value);
    else return null;
  }
  return args.killmails && args.out && args.perHull > 0 ? args : null;
}

function* tarFiles(buffer) {
  for (let offset = 0; offset + TAR_BLOCK <= buffer.length;) {
    if (buffer[offset] === 0) return;
    const size = parseInt(buffer.toString("latin1", offset + TAR_SIZE.from, offset + TAR_SIZE.to), 8) || 0;
    const start = offset + TAR_BLOCK;
    const kind = String.fromCharCode(buffer[offset + TAR_KIND_OFFSET] || TAR_REGULAR_FILE.charCodeAt(0));
    if (kind === TAR_REGULAR_FILE && size > 0) yield buffer.toString("utf8", start, start + size);
    offset = start + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
  }
}

function unpack(file) {
  const result = spawnSync("bzip2", ["-dc", file], { maxBuffer: MAX_ARCHIVE_BYTES });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`bzip2 failed for ${file}: ${result.stderr}`);
  return result.stdout;
}

async function allTypeIds(sdeDir) {
  const ids = new Set();
  await streamLines(path.join(sdeDir, "types.jsonl"), (line) => {
    const key = TYPE_KEY_RE.exec(line);
    if (key) ids.add(Number(key[1]));
  });
  return ids;
}

function refuse(text) {
  process.stderr.write(`killmail library: ${text}\n`);
  return EXIT_REFUSED;
}

async function main(argv) {
  const args = parseArgs(argv);
  if (!args) return refuse(USAGE);
  if (!fs.existsSync(path.join(args.sde, "types.jsonl"))) return refuse(`SDE_FILE_MISSING ${args.sde}`);
  const archives = fs.readdirSync(args.killmails).filter((name) => name.endsWith(ARCHIVE_SUFFIX)).sort();
  if (archives.length === 0) return refuse(`no ${ARCHIVE_SUFFIX} files in ${args.killmails}`);
  const read = await readFitSde(args.sde, await allTypeIds(args.sde));
  if (!read.ok) return refuse(`${read.reason} ${read.detail}`);
  const defaults = resolveDefaultCharges(read.sde);
  if (!defaults.ok) return refuse(`${defaults.reason} ${defaults.detail}`);
  const library = createKillmailLibrary({ sde: read.sde, perHull: args.perHull,
    minFilledPermille: args.minFilledPermille, validation: { hullGroups: strengthCatalog.TYPES,
      defaults: defaults.defaults, maxCargoUnits: MAX_CARGO_UNITS } });
  for (const name of archives) {
    for (const text of tarFiles(unpack(path.join(args.killmails, name)))) library.add(JSON.parse(text));
  }
  const header = readSdeHeader(args.sde);
  const stats = library.stats();
  const records = library.records();
  const out = { tool: TOOL_NAME, generatedAt: stats.newestTime, sdeBuild: header.buildNumber,
    sdeReleaseDate: header.releaseDate, records };
  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(out), "utf8");
  process.stdout.write(`killmail library: ${archives.length} archives, ${JSON.stringify(stats)}, `
    + `${records.length} fits -> ${args.out}\n`);
  return 0;
}

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
}, (err) => {
  process.stderr.write(`killmail library: ${(err && err.stack) || err}\n`);
  process.exitCode = 1;
});
