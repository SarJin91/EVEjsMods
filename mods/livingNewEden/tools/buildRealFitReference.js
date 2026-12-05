"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { readSdeHeader } = require("./strength/sdeReader");
const { createFitCatalog } = require("../lib/realFits/catalog");
const { loadDogmaEngine } = require("./realFits/dogmaEngine");
const { readDogmaSde } = require("./realFits/dogmaSde");
const { createStaticData } = require("./realFits/staticData");
const { computeFitReference, resolveAttributeIds } = require("./realFits/reference");
const { resolveReferenceWeaponGroups } = require("./realFits/weaponGroups");
const { buildReferenceData, serializeReference } = require("./realFits/serializeReference");

const REPO_ROOT = path.join(__dirname, "..", "..", "..");
const DEFAULT_SDE = path.join(REPO_ROOT, "_local", "sde", "eve-online-static-data-3724492-jsonl");
const DEFAULT_CATALOG = path.join(__dirname, "..", "lib", "realFits", "data", "fitCatalog.js");
const DEFAULT_OUT = path.join(__dirname, "..", "lib", "realFits", "data", "fitReference.js");
const DEFAULT_EVEJS_ROOT = path.join(REPO_ROOT, "server", "src");
const SDE_AUTHORITY = Object.freeze(["services", "fitting", "hullBonusSkillAuthority.js"]);
const EXPECTED_BUILD_RE = /EXPECTED_SDE_BUILD = (\d+)/;
const MAX_FILE_BYTES = 350 * 1024;
const SUMMARY_TOP = 10;
const EXIT_REFUSED = 2;
const EXIT_TOO_LARGE = 3;

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

class UsageError extends Error {}

function parseArgs(argv) {
  const args = { sde: DEFAULT_SDE, catalog: DEFAULT_CATALOG, out: DEFAULT_OUT, evejsRoot: DEFAULT_EVEJS_ROOT,
    check: false, summary: false, allowSdeMismatch: false };
  const valued = { "--sde": "sde", "--catalog": "catalog", "--out": "out", "--evejs-root": "evejsRoot" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--check") args.check = true;
    else if (arg === "--summary") args.summary = true;
    else if (arg === "--allow-sde-mismatch") args.allowSdeMismatch = true;
    else if (valued[arg] && next) {
      args[valued[arg]] = path.resolve(next);
      i += 1;
    } else {
      throw new UsageError(`unknown argument ${arg}`);
    }
  }
  return args;
}

function expectedSdeBuild(evejsRoot) {
  const file = path.join(evejsRoot, ...SDE_AUTHORITY);
  if (!fs.existsSync(file)) return null;
  const match = EXPECTED_BUILD_RE.exec(fs.readFileSync(file, "utf8"));
  return match ? Number(match[1]) : null;
}

function buildMismatch(catalogBuild, sdeBuild, serverBuild) {
  if (serverBuild === null) return "expected SDE build not found in the EveJS server sources";
  if (catalogBuild !== sdeBuild || sdeBuild !== serverBuild) {
    return `SDE build mismatch: fit catalog ${catalogBuild}, --sde ${sdeBuild}, EveJS ${serverBuild}`;
  }
  return null;
}

function evejsVersionOf(evejsRoot) {
  const file = path.join(evejsRoot, "..", "package.json");
  return fs.existsSync(file) ? String(JSON.parse(fs.readFileSync(file, "utf8")).version || "") : "";
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function summaryText(data, results, catalog, elapsedMs) {
  const h = data.HEADER;
  const lines = [`fits ${h.counts.fits}, refs ${h.counts.refs}, skillSets ${h.counts.skillSets}, ${elapsedMs} ms`];
  lines.push(`rejected ${JSON.stringify(h.rejected)}`);
  const rows = [];
  for (const [fitKey, result] of results) {
    if (!result.ok) continue;
    const v = result.ref.dps.reduce((sum, x) => sum + x, 0);
    rows.push({ fitKey, hullGroup: catalog.get(fitKey).hullGroup, v, none: result.ref.dpsNoSkills });
  }
  const byGroup = new Map();
  for (const row of rows) {
    if (!byGroup.has(row.hullGroup)) byGroup.set(row.hullGroup, []);
    byGroup.get(row.hullGroup).push(row);
  }
  for (const group of [...byGroup.keys()].sort()) {
    const list = byGroup.get(group);
    lines.push(`median dps ${group}: all-V ${median(list.map((r) => r.v)).toFixed(1)}, `
      + `no skills ${median(list.map((r) => r.none)).toFixed(1)} (${list.length} fits)`);
  }
  rows.sort((a, b) => (b.v - b.none) - (a.v - a.none) || (a.fitKey < b.fitKey ? -1 : 1));
  for (const row of rows.slice(0, SUMMARY_TOP)) {
    lines.push(`top ${row.fitKey} ${row.hullGroup}: all-V ${row.v.toFixed(1)}, no skills ${row.none.toFixed(1)}`);
  }
  return lines.join("\n");
}

function refuse(text) {
  process.stderr.write(`real fit reference: ${text}\n`);
  return EXIT_REFUSED;
}

async function main(argv) {
  const startedAt = Date.now();
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    process.stderr.write(`${err.message}\nusage: node buildRealFitReference.js [--sde <dir>] [--catalog <file>] `
      + "[--out <file>] [--evejs-root <dir>] [--check] [--summary] [--allow-sde-mismatch]\n");
    return EXIT_REFUSED;
  }
  if (!fs.existsSync(args.catalog)) return refuse(`fit catalog missing ${args.catalog}`);
  const catalogData = require(args.catalog);
  const loaded = createFitCatalog(catalogData);
  if (!loaded.ok) return refuse(`${loaded.reason} ${loaded.detail}`);
  const catalog = loaded.catalog;
  if (!fs.existsSync(path.join(args.sde, "_sde.jsonl"))) {
    return refuse(`SDE_FILE_MISSING ${path.join(args.sde, "_sde.jsonl")}`);
  }
  const sdeBuild = readSdeHeader(args.sde).buildNumber;
  const mismatch = buildMismatch(catalog.header.sdeBuild, sdeBuild, expectedSdeBuild(args.evejsRoot));
  if (mismatch && !args.allowSdeMismatch) return refuse(`refused, ${mismatch} (use --allow-sde-mismatch to continue)`);
  if (mismatch) process.stderr.write(`real fit reference: warning, ${mismatch}\n`);

  const engine = loadDogmaEngine({ evejsRoot: args.evejsRoot });
  if (!engine.ok) return refuse(`${engine.reason} ${engine.detail}`);
  const fitKeys = catalogData.FITS.map((row) => row[0]);
  const typeIds = new Set();
  for (const fitKey of fitKeys) {
    const fit = catalog.get(fitKey);
    typeIds.add(fit.shipTypeId);
    for (const m of fit.modules) typeIds.add(m.typeId);
    for (const c of fit.charges) typeIds.add(c.typeId);
  }
  const sde = await readDogmaSde(args.sde, typeIds);
  if (!sde.ok) return refuse(`${sde.reason} ${sde.detail}`);
  const weaponGroups = resolveReferenceWeaponGroups(sde.groups);
  if (!weaponGroups.ok) return refuse(`${weaponGroups.reason} ${weaponGroups.detail}`);
  const attrs = resolveAttributeIds(sde.attributeIdsByName);
  if (!attrs.ok) return refuse(`${attrs.reason} ${attrs.detail}`);
  const staticData = createStaticData({ types: sde.types, typeDogma: sde.typeDogma, effects: sde.effects,
    attributes: sde.attributes, migratedEffects: engine.migratedEffects });

  const results = new Map();
  for (const fitKey of fitKeys) {
    results.set(fitKey, computeFitReference({ fit: catalog.get(fitKey), engine, staticData,
      allSkillTypeIds: sde.skillTypeIds, attr: attrs.attr, weaponGroups }));
  }
  const data = buildReferenceData({ fitKeys, results, sdeBuild, evejsVersion: evejsVersionOf(args.evejsRoot),
    graphSha256: engine.graphSha256, catalogFingerprint: catalog.fingerprint() });
  const source = serializeReference(data);
  const hash = sha256(source);
  if (args.summary) process.stdout.write(`${summaryText(data, results, catalog, Date.now() - startedAt)}\n`);
  const bytes = Buffer.byteLength(source, "utf8");
  if (bytes > MAX_FILE_BYTES) {
    process.stderr.write(`real fit reference: ${bytes} bytes over the ${MAX_FILE_BYTES} byte limit\n`);
    return EXIT_TOO_LARGE;
  }
  if (args.check) {
    const current = fs.existsSync(args.out) ? sha256(fs.readFileSync(args.out, "utf8")) : "(missing)";
    if (current !== hash) {
      process.stderr.write(`real fit reference: OUT OF DATE (file ${current}, generated ${hash}) - regenerate\n`);
      return 1;
    }
    process.stdout.write(`real fit reference: up to date (sha256 ${hash})\n`);
    return 0;
  }
  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, source, "utf8");
  process.stdout.write(`real fit reference: ${data.HEADER.counts.refs} of ${data.HEADER.counts.fits} fits, `
    + `${data.HEADER.counts.skillSets} skill sets, ${bytes} bytes -> ${args.out} (sha256 ${hash})\n`);
  return 0;
}

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
}, (err) => {
  process.stderr.write(`real fit reference: ${(err && err.stack) || err}\n`);
  process.exitCode = 1;
});
