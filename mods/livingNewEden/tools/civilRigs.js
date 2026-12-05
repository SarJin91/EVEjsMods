"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { streamLines, readSdeHeader } = require("./strength/sdeReader");
const { CIVIL_ROLES, LARGE_FAMILY } = require("../lib/stations/civil/data/roles");
const { STRUCTURE_TYPE_IDS } = require("../lib/stations/data/structureTypes");

const REPO_ROOT = path.join(__dirname, "..", "..", "..");
const SDE_ROOT = path.join(REPO_ROOT, "_local", "sde");
const DEFAULT_OUT = path.join(__dirname, "..", "lib", "stations", "civil", "data", "rigs.js");

const RIGS_DATA_VERSION = 1;
const RIG_SLOT_FLAGS = Object.freeze([92, 93, 94]);
const ATTR_RIG_SIZE = 1547;
const ATTR_TECH_LEVEL = 422;
const DEFAULT_TECH_LEVEL = 1;
const ATTR_REQUIRED_SKILL = 182;
const CANFIT_RE = /^canFitShipGroup\d+$/;
const CONVERSION_EFFECT = "structureConversionRigBasicBonuses";
const KEY_RE = /^\{"_key": (\d+),/;
const RIG_SIZE_RE = new RegExp(`"attributeID": ${ATTR_RIG_SIZE},`);

const FAMILY_GROUPS = Object.freeze({
  astrahus: Object.freeze({ groupId: 1657, name: "Citadel" }),
  fortizar: Object.freeze({ groupId: 1657, name: "Citadel" }),
  raitaru: Object.freeze({ groupId: 1404, name: "Engineering Complex" }),
  azbel: Object.freeze({ groupId: 1404, name: "Engineering Complex" }),
  athanor: Object.freeze({ groupId: 1406, name: "Refinery" }),
  tatara: Object.freeze({ groupId: 1406, name: "Refinery" }),
});

const ROLE_EFFECTS = Object.freeze({
  industry: Object.freeze(["rigEquipmentManufactureMaterialBonus", "rigAmmoManufactureMaterialBonus",
    "rigSmallshipManufactureMaterialBonus"]),
  research: Object.freeze(["rigMEResearchTimeBonus", "rigTEResearchTimeBonus", "rigCopyTimeBonus"]),
  refinery: Object.freeze(["structureRigAsteroidOreYield", "structureRigMoonOreYield", "structureRigIceYield"]),
  citadel: Object.freeze(["structureRigMaxTargets", "structureRigNeutralizerCapacitorNeed",
    "structureRigEWCapacitorNeed"]),
});

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

function latestSdeDir() {
  if (!fs.existsSync(SDE_ROOT)) return path.join(SDE_ROOT, "(missing)");
  const dirs = fs.readdirSync(SDE_ROOT).filter((d) => /^eve-online-static-data-\d+-jsonl$/.test(d))
    .sort((a, b) => Number(a.split("-")[4]) - Number(b.split("-")[4]));
  return path.join(SDE_ROOT, dirs.length > 0 ? dirs[dirs.length - 1] : "(missing)");
}

function parseArgs(argv) {
  const args = { sde: null, out: DEFAULT_OUT, check: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check") args.check = true;
    else if ((arg === "--sde" || arg === "--out") && argv[i + 1]) {
      args[arg.slice(2)] = path.resolve(argv[i + 1]);
      i += 1;
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  if (args.sde === null) args.sde = latestSdeDir();
  return args;
}

function readJsonl(file) {
  const rows = [];
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    if (line.trim() !== "") rows.push(JSON.parse(line));
  }
  return rows;
}

async function readInputs(sdeDir) {
  const sde = readSdeHeader(sdeDir);
  const attributes = readJsonl(path.join(sdeDir, "dogmaAttributes.jsonl"));
  const canFitAttrs = new Set(attributes.filter((a) => CANFIT_RE.test(a.name)).map((a) => Number(a._key)));
  const effectNames = new Map(readJsonl(path.join(sdeDir, "dogmaEffects.jsonl"))
    .map((e) => [Number(e._key), e.name]));
  const groupNames = new Map(readJsonl(path.join(sdeDir, "groups.jsonl"))
    .map((g) => [Number(g._key), g.name && g.name.en]));
  const types = new Map();
  await streamLines(path.join(sdeDir, "typeDogma.jsonl"), (line) => {
    if (!KEY_RE.test(line) || !RIG_SIZE_RE.test(line)) return;
    const row = JSON.parse(line);
    const attrs = new Map((row.dogmaAttributes || []).map((a) => [a.attributeID, a.value]));
    const effects = (row.dogmaEffects || []).map((e) => effectNames.get(e.effectID)).filter(Boolean);
    types.set(Number(row._key), { attrs, effects });
  });
  return { sde, canFitAttrs, groupNames, types };
}

function familySizes(types) {
  const out = {};
  for (const family of Object.keys(FAMILY_GROUPS)) {
    const t = types.get(STRUCTURE_TYPE_IDS[family]);
    const size = t ? t.attrs.get(ATTR_RIG_SIZE) : undefined;
    if (!Number.isInteger(size) || size <= 0) return { ok: false, detail: `rigSize of ${family}` };
    out[family] = size;
  }
  return { ok: true, sizes: out };
}

function pickRig({ types, canFitAttrs }, groupId, rigSize, effect, taken) {
  const ids = [...types.keys()].sort((a, b) => a - b);
  for (const id of ids) {
    if (taken.has(id)) continue;
    const { attrs, effects } = types.get(id);
    const techLevel = attrs.has(ATTR_TECH_LEVEL) ? attrs.get(ATTR_TECH_LEVEL) : DEFAULT_TECH_LEVEL;
    if (attrs.get(ATTR_RIG_SIZE) !== rigSize || techLevel !== 1) continue;
    if (!attrs.has(ATTR_REQUIRED_SKILL) || !effects.includes(effect) || effects.includes(CONVERSION_EFFECT)) continue;
    const fits = [...attrs.entries()].some(([k, v]) => canFitAttrs.has(k) && v === groupId);
    if (fits) return id;
  }
  return null;
}

function buildCivilRigs(inputs) {
  const fail = (reason, detail) => ({ ok: false, reason, detail });
  for (const [family, g] of Object.entries(FAMILY_GROUPS)) {
    if (inputs.groupNames.get(g.groupId) !== g.name) return fail("GROUP_MISMATCH", `${family} ${g.groupId}`);
  }
  const sizes = familySizes(inputs.types);
  if (!sizes.ok) return fail("STRUCTURE_MISSING", sizes.detail);
  const civilRigs = {};
  const rigTypes = {};
  for (const role of CIVIL_ROLES) {
    const effects = ROLE_EFFECTS[role.role];
    if (!effects) return fail("ROLE_UNMAPPED", role.role);
    civilRigs[role.role] = {};
    for (const [size, family] of [["medium", role.family], ["large", LARGE_FAMILY[role.family]]]) {
      const g = FAMILY_GROUPS[family];
      if (!g) return fail("FAMILY_UNMAPPED", `${role.role} ${size}`);
      const taken = new Set();
      for (const effect of effects) {
        const id = pickRig(inputs, g.groupId, sizes.sizes[family], effect, taken);
        if (id === null) return fail("RIG_MISSING", `${role.role} ${size} ${effect}`);
        taken.add(id);
        rigTypes[id] = { rigSize: sizes.sizes[family], effect };
      }
      civilRigs[role.role][size] = [...taken];
    }
  }
  const source = renderSource({ sde: inputs.sde, sizes: sizes.sizes, civilRigs, rigTypes });
  return { ok: true, source, civilRigs, rigTypes };
}

function renderSource({ sde, sizes, civilRigs, rigTypes }) {
  const lines = ["\"use strict\";", "",
    `// Generated by tools/civilRigs.js from SDE build ${sde.buildNumber} (${sde.releaseDate}). Do not edit.`, "",
    `const RIGS_DATA_VERSION = ${RIGS_DATA_VERSION};`,
    `const RIGS_SDE_BUILD = ${Number(sde.buildNumber)};`,
    `const RIG_SLOT_FLAGS = Object.freeze([${RIG_SLOT_FLAGS.join(", ")}]);`, "",
    "const FAMILY_RIG_SIZE = Object.freeze({"];
  for (const family of Object.keys(FAMILY_GROUPS)) lines.push(`  ${family}: ${sizes[family]},`);
  lines.push("});", "", "const CIVIL_RIGS = Object.freeze({");
  for (const role of Object.keys(civilRigs)) {
    lines.push(`  ${role}: Object.freeze({`);
    for (const size of ["medium", "large"]) {
      lines.push(`    ${size}: Object.freeze([${civilRigs[role][size].join(", ")}]),`);
    }
    lines.push("  }),");
  }
  lines.push("});", "", "const RIG_TYPES = Object.freeze({");
  for (const id of Object.keys(rigTypes).map(Number).sort((a, b) => a - b)) {
    lines.push(`  ${id}: Object.freeze({ rigSize: ${rigTypes[id].rigSize}, effect: "${rigTypes[id].effect}" }),`);
  }
  lines.push("});", "",
    "module.exports = { RIGS_DATA_VERSION, RIGS_SDE_BUILD, RIG_SLOT_FLAGS, FAMILY_RIG_SIZE, CIVIL_RIGS, RIG_TYPES };",
    "");
  return lines.join("\n");
}

async function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`${err.message}\nusage: node civilRigs.js [--sde <dir>] [--out <file>] [--check]\n`);
    return 2;
  }
  const result = buildCivilRigs(await readInputs(args.sde));
  if (!result.ok) {
    process.stderr.write(`civil rigs: build failed ${result.reason} ${result.detail}\n`);
    return 1;
  }
  const hash = sha256(result.source);
  if (args.check) {
    const current = fs.existsSync(args.out) ? sha256(fs.readFileSync(args.out, "utf8")) : "(missing)";
    if (current !== hash) {
      process.stderr.write(`civil rigs: OUT OF DATE (file ${current}, generated ${hash}) - regenerate\n`);
      return 1;
    }
    process.stdout.write(`civil rigs: up to date (sha256 ${hash})\n`);
    return 0;
  }
  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, result.source, "utf8");
  process.stdout.write(`civil rigs: ${Object.keys(result.rigTypes).length} types -> ${args.out} (sha256 ${hash})\n`);
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  }, (err) => {
    process.stderr.write(`civil rigs: ${(err && err.stack) || err}\n`);
    process.exitCode = 1;
  });
}

module.exports = { buildCivilRigs, parseArgs, ROLE_EFFECTS, FAMILY_GROUPS, RIGS_DATA_VERSION };
