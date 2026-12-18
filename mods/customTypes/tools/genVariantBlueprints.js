"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const officer = require("./genOfficerBlueprints.js");
const { serializePack } = require("./genPiBlueprints.js");

const GENERATOR = "mods/customTypes/tools/genVariantBlueprints.js";
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const DEFAULT_SDE = path.join("_local", "sde", "eve-online-static-data-3724492-jsonl");
const MAX_SKILL_LEVEL = 5;
const MAX_DESCRIPTION_LENGTH = 2000;
const BLUEPRINT_CATEGORY_ID = 9;
const SHIP_CATEGORY_ID = 6;
const ITEM_CATEGORY_IDS = Object.freeze([7, 8, 18]);
const META_OFFICER = 5;
const SCALED_ACTIVITIES = Object.freeze(["copying", "research_material", "research_time"]);
const FIT_LIST_FIELDS = Object.freeze([4, 5, 6]);
const CANDIDATE_SOURCES = Object.freeze(["realFits", "sde"]);
const MAX_LISTED_PROBLEMS = 10;

const REASONS = Object.freeze(["VANILLA_BLUEPRINT", "NO_PARENT_BLUEPRINT", "NO_ICON", "SHIP_EXCLUDED",
  "UNSUPPORTED_CATEGORY", "OFFICER", "CLAIMED_BY_PACK", "UNSUPPORTED_META", "NAME_COLLISION", "NOT_PUBLISHED"]);

const isPositiveInteger = (value) => Number.isSafeInteger(value) && value > 0;
const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isPositiveNumber = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;
const normalName = (name) => String(name).trim().toLowerCase();
const byTypeID = (a, b) => a.typeID - b.typeID;
const clone = (value) => JSON.parse(JSON.stringify(value));
const scaleUp = (quantity, factor) => Math.max(1, Math.ceil(Number((quantity * factor).toFixed(6))));
const scaleTime = (time, factor) => Math.round(time * factor);

function parseBlueprintRecordsJsonl(text) {
  const blueprints = new Map();
  const problem = officer.eachJsonLine(text, (row) => {
    if (!isPlainObject(row.activities)) return null;
    blueprints.set(row._key, {
      maxProductionLimit: Number.isSafeInteger(row.maxProductionLimit) ? row.maxProductionLimit : 0,
      activities: row.activities,
    });
    return null;
  });
  return problem ? { ok: false, reason: problem } : { ok: true, blueprints };
}

function parseTypeMaterialsJsonl(text) {
  const typeMaterials = new Map();
  const problem = officer.eachJsonLine(text, (row) => {
    const materials = new Map();
    for (const material of Array.isArray(row.materials) ? row.materials : []) {
      if (!isPlainObject(material) || !isPositiveInteger(material.materialTypeID) || !isPositiveInteger(material.quantity)) {
        return `type ${row._key}: bad material ${JSON.stringify(material)}`;
      }
      materials.set(material.materialTypeID, (materials.get(material.materialTypeID) || 0) + material.quantity);
    }
    typeMaterials.set(row._key, materials);
    return null;
  });
  return problem ? { ok: false, reason: problem } : { ok: true, typeMaterials };
}

function realFitsCandidates(fits) {
  const ids = new Set();
  for (const fit of Array.isArray(fits) ? fits : []) {
    if (!Array.isArray(fit)) continue;
    for (const field of FIT_LIST_FIELDS) {
      const list = Array.isArray(fit[field]) ? fit[field] : [];
      for (let index = 0; index < list.length; index += 2) if (isPositiveInteger(list[index])) ids.add(list[index]);
    }
  }
  return [...ids].sort((a, b) => a - b);
}

function sdeCandidates(sde) {
  const ids = [];
  for (const type of sde.types.values()) {
    if (type.published && ITEM_CATEGORY_IDS.includes(sde.groupCategory.get(type.groupID))) ids.push(type.typeID);
  }
  return ids.sort((a, b) => a - b);
}

function reprocessingProblems(pack, sde, spec) {
  const problems = [];
  const blueprints = isPlainObject(pack) && Array.isArray(pack.blueprints) ? pack.blueprints : [];
  for (const blueprint of blueprints) {
    const manufacturing = isPlainObject(blueprint) && isPlainObject(blueprint.activities)
      ? blueprint.activities.manufacturing : null;
    if (!isPlainObject(manufacturing) || !Array.isArray(manufacturing.products) || !Array.isArray(manufacturing.materials)) {
      problems.push(`blueprint ${blueprint && blueprint.blueprintTypeID}: no manufacturing`);
      continue;
    }
    const product = sde.types.get(blueprint.productTypeID);
    const perRun = manufacturing.products[0] ? manufacturing.products[0].quantity : 0;
    const inputs = new Map();
    for (const material of manufacturing.materials) {
      inputs.set(material.typeID, (inputs.get(material.typeID) || 0) + material.quantity);
    }
    for (const [typeID, quantity] of sde.typeMaterials.get(blueprint.productTypeID) || []) {
      const reprocessed = quantity * perRun / (product ? product.portionSize : 1);
      const input = inputs.get(typeID) || 0;
      if (input * spec.maxReprocessingYield < reprocessed - 1e-9) {
        problems.push(`blueprint ${blueprint.blueprintTypeID}: material ${typeID} input ${input} x `
          + `${spec.maxReprocessingYield} below ${reprocessed} reprocessed`);
      }
    }
  }
  return problems;
}

function claimedProducts(packs, ownPackID) {
  const claimed = new Set();
  for (const pack of Array.isArray(packs) ? packs : []) {
    if (!isPlainObject(pack) || pack.packID === ownPackID || !Array.isArray(pack.blueprints)) continue;
    for (const blueprint of pack.blueprints) {
      if (isPlainObject(blueprint) && isPositiveInteger(blueprint.productTypeID)) claimed.add(blueprint.productTypeID);
    }
  }
  return claimed;
}

function packTypeNames(packs, ownPackID) {
  const names = new Set();
  for (const pack of Array.isArray(packs) ? packs : []) {
    if (!isPlainObject(pack) || pack.packID === ownPackID || !Array.isArray(pack.types)) continue;
    for (const type of pack.types) {
      const name = isPlainObject(type) && isPlainObject(type.overrides) ? type.overrides.name : null;
      if (typeof name === "string" && name.trim() !== "") names.add(normalName(name));
    }
  }
  return names;
}

function checkMetaTable(spec, key, check, label) {
  if (!isPlainObject(spec[key]) || Object.keys(spec[key]).length === 0) return `spec.${key} missing`;
  for (const [meta, value] of Object.entries(spec[key])) {
    if (!/^[1-9]\d*$/u.test(meta)) return `spec.${key}: bad metaGroupID ${meta}`;
    if (!check(value)) return `spec.${key}.${meta} must be ${label}`;
  }
  return null;
}

function checkSpec(spec, types) {
  if (!isPlainObject(spec)) return "spec is not an object";
  if (spec.specVersion !== 1) return "spec.specVersion must be 1";
  if (typeof spec.packID !== "string" || spec.packID.trim() === "") return "spec.packID missing";
  for (const key of ["packVersion", "typeIDMin", "typeIDMax", "sourceTypeID"]) {
    if (!isPositiveInteger(spec[key])) return `spec.${key} must be a positive integer`;
  }
  if (spec.typeIDMin > spec.typeIDMax) return "spec.typeIDMin above spec.typeIDMax";
  if (!types.has(spec.sourceTypeID)) return `spec.sourceTypeID ${spec.sourceTypeID} not found`;
  if (typeof spec.nameSuffix !== "string" || spec.nameSuffix.trim() === "") return "spec.nameSuffix missing";
  if (!isPositiveNumber(spec.maxReprocessingYield) || spec.maxReprocessingYield > 1) {
    return "spec.maxReprocessingYield must be a number in (0, 1]";
  }
  const tableProblem = checkMetaTable(spec, "materialFactor", isPositiveNumber, "a number > 0")
    || checkMetaTable(spec, "timeFactor", isPositiveNumber, "a number > 0")
    || checkMetaTable(spec, "parentUnits", (value) => Number.isSafeInteger(value) && value >= 0, "an integer >= 0");
  if (tableProblem) return tableProblem;
  const metas = Object.keys(spec.materialFactor).sort().join(",");
  for (const key of ["timeFactor", "parentUnits"]) {
    if (Object.keys(spec[key]).sort().join(",") !== metas) return `spec.${key} must name the metaGroupIDs of spec.materialFactor`;
  }
  if (!isPlainObject(spec.extraSkillsByMeta)) return "spec.extraSkillsByMeta missing";
  for (const [meta, skills] of Object.entries(spec.extraSkillsByMeta)) {
    if (!Object.prototype.hasOwnProperty.call(spec.materialFactor, meta)) {
      return `spec.extraSkillsByMeta.${meta}: metaGroupID not in spec.materialFactor`;
    }
    if (!Array.isArray(skills)) return `spec.extraSkillsByMeta.${meta} is not a list`;
    for (const skill of skills) {
      if (!Array.isArray(skill) || skill.length !== 2 || !isPositiveInteger(skill[0]) || !types.has(skill[0])
        || !Number.isSafeInteger(skill[1]) || skill[1] < 1 || skill[1] > MAX_SKILL_LEVEL) {
        return `spec.extraSkillsByMeta.${meta}: entry ${JSON.stringify(skill)} is not [skill typeID, level 1-${MAX_SKILL_LEVEL}]`;
      }
    }
  }
  if (!CANDIDATE_SOURCES.includes(spec.candidateSource)) {
    return `spec.candidateSource must be one of ${CANDIDATE_SOURCES.join(", ")}`;
  }
  if (spec.candidateSource === "realFits" && (typeof spec.fitCatalog !== "string" || spec.fitCatalog.trim() === "")) {
    return "spec.fitCatalog missing";
  }
  if (!isPlainObject(spec.allocations)) return "spec.allocations missing";
  const seen = new Map();
  for (const [key, typeID] of Object.entries(spec.allocations)) {
    if (!/^[1-9]\d*$/u.test(key)) return `spec.allocations: bad product typeID ${key}`;
    if (!Number.isSafeInteger(typeID) || typeID < spec.typeIDMin || typeID > spec.typeIDMax) {
      return `spec.allocations: product ${key} -> ${JSON.stringify(typeID)} outside ${spec.typeIDMin}-${spec.typeIDMax}`;
    }
    if (seen.has(typeID)) return `spec.allocations: ${typeID} allocated to products ${seen.get(typeID)} and ${key}`;
    if (types.has(typeID)) return `spec.allocations: ${typeID} (product ${key}) already exists in the SDE`;
    seen.set(typeID, key);
  }
  return null;
}

function mergeSkills(parentSkills, extraSkills) {
  const levels = new Map();
  for (const skill of Array.isArray(parentSkills) ? parentSkills : []) {
    if (isPlainObject(skill) && isPositiveInteger(skill.typeID)) levels.set(skill.typeID, skill.level);
  }
  for (const [typeID, level] of extraSkills) levels.set(typeID, Math.max(levels.get(typeID) || 0, level));
  return [...levels].map(([typeID, level]) => ({ level, typeID })).sort(byTypeID);
}

function recipeOf(candidate, parent, parentBlueprint, spec, productMaterials) {
  const meta = String(candidate.metaGroupID);
  const factor = spec.materialFactor[meta];
  const timeFactor = spec.timeFactor[meta];
  const source = parentBlueprint.activities.manufacturing;
  const quantityPerRun = source.products[0].quantity;
  const parentUnits = spec.parentUnits[meta] * quantityPerRun;
  const materials = new Map();
  for (const material of source.materials || []) {
    materials.set(material.typeID, (materials.get(material.typeID) || 0) + scaleUp(material.quantity, factor));
  }
  for (const [typeID, quantity] of productMaterials || []) {
    const floor = scaleUp(quantity * quantityPerRun / candidate.portionSize, 1 / spec.maxReprocessingYield);
    materials.set(typeID, Math.max(materials.get(typeID) || 0, floor));
  }
  if (parentUnits > 0) materials.set(parent.typeID, (materials.get(parent.typeID) || 0) + parentUnits);
  const activities = {};
  for (const key of SCALED_ACTIVITIES) {
    const activity = parentBlueprint.activities[key];
    if (!isPlainObject(activity)) continue;
    activities[key] = { ...clone(activity), time: scaleTime(activity.time, timeFactor) };
  }
  activities.manufacturing = {
    materials: [...materials].map(([typeID, quantity]) => ({ quantity, typeID })).sort(byTypeID),
    products: [{ quantity: source.products[0].quantity, typeID: candidate.typeID }],
    skills: mergeSkills(source.skills, spec.extraSkillsByMeta[meta] || []),
    time: Math.max(1, scaleTime(source.time, timeFactor)),
  };
  const ordered = {};
  for (const key of Object.keys(activities).sort()) ordered[key] = activities[key];
  return { activities: ordered, factor };
}

function parentBlueprintOf(candidate, sde) {
  const { types, groupCategory, blueprintByProduct, blueprints } = sde;
  const parent = candidate.variationParentTypeID ? types.get(candidate.variationParentTypeID) : null;
  if (!parent) return null;
  const blueprintTypeID = blueprintByProduct.get(parent.typeID);
  const blueprintType = blueprintTypeID === undefined ? null : types.get(blueprintTypeID);
  const record = blueprintTypeID === undefined ? null : blueprints.get(blueprintTypeID);
  if (!blueprintType || !record || groupCategory.get(blueprintType.groupID) !== BLUEPRINT_CATEGORY_ID) return null;
  const manufacturing = record.activities.manufacturing;
  const product = isPlainObject(manufacturing) && Array.isArray(manufacturing.products) ? manufacturing.products[0] : null;
  if (!product || product.typeID !== parent.typeID || !isPositiveInteger(product.quantity)
    || !Number.isSafeInteger(manufacturing.time) || !isPositiveInteger(record.maxProductionLimit)) return null;
  return { parent, blueprintType, record };
}

function buildVariantBlueprintPack(sde, spec, options = {}) {
  if (!isPlainObject(sde) || !(sde.types instanceof Map) || !(sde.groupCategory instanceof Map)
    || !(sde.blueprintByProduct instanceof Map) || !(sde.blueprints instanceof Map) || !(sde.dogma instanceof Map)
    || !(sde.typeMaterials instanceof Map)) {
    return { ok: false,
      reason: "sde must hold the Maps types, groupCategory, blueprintByProduct, blueprints, dogma, typeMaterials" };
  }
  const { types, groupCategory, blueprintByProduct, dogma, typeMaterials } = sde;
  const specProblem = checkSpec(spec, types);
  if (specProblem) return { ok: false, reason: specProblem };
  if (!dogma.has(spec.sourceTypeID)) return { ok: false, reason: `spec.sourceTypeID ${spec.sourceTypeID} has no typeDogma record` };
  const candidates = [...new Set(Array.isArray(options.candidates) ? options.candidates : [])].sort((a, b) => a - b);
  const claimed = options.claimed instanceof Set ? options.claimed : new Set();
  const allocate = Boolean(options.allocate);

  const takenNames = new Set();
  for (const type of types.values()) if (type.name) takenNames.add(normalName(type.name));
  for (const name of options.packNames instanceof Set ? options.packNames : []) takenNames.add(normalName(name));
  const packNames = new Set();
  const excluded = Object.fromEntries(REASONS.map((reason) => [reason, []]));
  const recipes = [];
  for (const typeID of candidates) {
    const candidate = types.get(typeID);
    if (!candidate) return { ok: false, reason: `candidate ${typeID} not found in the SDE` };
    const exclude = (reason) => excluded[reason].push(typeID);
    if (blueprintByProduct.has(typeID)) { exclude("VANILLA_BLUEPRINT"); continue; }
    const parentBlueprint = parentBlueprintOf(candidate, sde);
    if (!parentBlueprint) { exclude("NO_PARENT_BLUEPRINT"); continue; }
    if (!candidate.iconID) { exclude("NO_ICON"); continue; }
    const categoryID = groupCategory.get(candidate.groupID);
    if (categoryID === SHIP_CATEGORY_ID) { exclude("SHIP_EXCLUDED"); continue; }
    if (!ITEM_CATEGORY_IDS.includes(categoryID)) { exclude("UNSUPPORTED_CATEGORY"); continue; }
    if (candidate.metaGroupID === META_OFFICER) { exclude("OFFICER"); continue; }
    if (claimed.has(typeID)) { exclude("CLAIMED_BY_PACK"); continue; }
    if (!Object.prototype.hasOwnProperty.call(spec.materialFactor, String(candidate.metaGroupID))) {
      exclude("UNSUPPORTED_META");
      continue;
    }
    const name = candidate.name + spec.nameSuffix;
    const key = normalName(name);
    if (!candidate.name || takenNames.has(key) || packNames.has(key)) { exclude("NAME_COLLISION"); continue; }
    if (!candidate.published) { exclude("NOT_PUBLISHED"); continue; }
    packNames.add(key);
    recipes.push({ candidate, name, ...parentBlueprint });
  }

  const allocations = new Map(Object.entries(spec.allocations).map(([key, typeID]) => [Number(key), typeID]));
  const reserved = officer.reservedOwnersOf(options.reserved);
  const collision = officer.pinnedAllocationCollision(allocations, reserved);
  if (collision) return { ok: false, reason: collision };
  const used = new Set([...allocations.values(), ...reserved.keys()]);
  let cursor = spec.typeIDMin;
  let newAllocations = 0;
  for (const { candidate } of recipes) {
    if (allocations.has(candidate.typeID)) continue;
    if (!allocate) return { ok: false, reason: `product ${candidate.typeID} has no allocation (run --allocate)` };
    while (cursor <= spec.typeIDMax && (used.has(cursor) || types.has(cursor))) cursor += 1;
    if (cursor > spec.typeIDMax) {
      return { ok: false, reason: `product ${candidate.typeID}: typeID range ${spec.typeIDMin}-${spec.typeIDMax} exhausted` };
    }
    allocations.set(candidate.typeID, cursor);
    used.add(cursor);
    newAllocations += 1;
  }

  const entries = [];
  for (const { candidate, name, parent, blueprintType, record } of recipes) {
    const blueprintTypeID = allocations.get(candidate.typeID);
    const { activities, factor } = recipeOf(candidate, parent, record, spec, typeMaterials.get(candidate.typeID));
    const description = `Blueprint for ${candidate.name}. Researched with !bpr.`;
    if (description.length > MAX_DESCRIPTION_LENGTH) {
      return { ok: false, reason: `product ${candidate.typeID}: description longer than ${MAX_DESCRIPTION_LENGTH} characters` };
    }
    entries.push({
      type: {
        typeID: blueprintTypeID,
        sourceTypeID: spec.sourceTypeID,
        overrides: {
          name,
          groupID: blueprintType.groupID,
          iconID: candidate.iconID,
          basePrice: Math.round(blueprintType.basePrice * factor * 100) / 100,
          published: true,
          marketGroupID: null,
          description,
        },
      },
      blueprint: { blueprintTypeID, productTypeID: candidate.typeID, maxProductionLimit: record.maxProductionLimit, activities },
    });
  }
  entries.sort((a, b) => a.type.typeID - b.type.typeID);

  const excludedCount = Object.values(excluded).reduce((sum, list) => sum + list.length, 0);
  const inputs = isPlainObject(options.inputs) ? options.inputs : {};
  const sha = (value) => (typeof value === "string" && value !== "" ? value : "unknown");
  const candidateInput = spec.candidateSource === "realFits" ? `fit catalog ${sha(inputs.fitCatalogSha1)}`
    : "candidates from the SDE";
  const source = `generated by ${GENERATOR} - do not edit by hand (README). spec ${sha(inputs.specSha1)}, `
    + `${candidateInput}, types.jsonl ${sha(inputs.typesSha1)}, groups.jsonl ${sha(inputs.groupsSha1)}, `
    + `blueprints.jsonl ${sha(inputs.blueprintsSha1)}, typeDogma.jsonl ${sha(inputs.typeDogmaSha1)}, `
    + `typeMaterials.jsonl ${sha(inputs.typeMaterialsSha1)}; `
    + `${candidates.length} candidates, ${entries.length} blueprints, ${excludedCount} excluded`;
  const pack = { packID: spec.packID, version: spec.packVersion, source,
    types: entries.map((entry) => entry.type), blueprints: entries.map((entry) => entry.blueprint) };
  const allocationObject = {};
  for (const [productID, typeID] of [...allocations].sort((a, b) => a[0] - b[0])) allocationObject[String(productID)] = typeID;
  return {
    ok: true,
    pack,
    allocations: allocationObject,
    newAllocations,
    report: { candidates: candidates.length, generated: entries.length, excluded },
  };
}

const normalize = (text) => String(text).replace(/\r\n/gu, "\n");

function isUpToDate(currentText, packText) {
  return typeof currentText === "string" && normalize(currentText) === normalize(packText);
}

const sha1 = (text) => crypto.createHash("sha1").update(normalize(text)).digest("hex");

const USAGE = "usage: node mods/customTypes/tools/genVariantBlueprints.js --spec <realfits|extra|file> [--sde <SDE jsonl dir>] "
  + "[--out <file>] [--check] [--allocate] [--report]";

function specPath(value) {
  if (/^[a-z][a-z0-9-]*$/u.test(value)) return path.join(__dirname, `variant-blueprints.${value}.spec.json`);
  return path.resolve(value);
}

function parseArgs(argv) {
  const args = { spec: null, sde: path.join(REPO_ROOT, DEFAULT_SDE), out: null, check: false, allocate: false, report: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`${flag} needs a value`);
      return argv[index];
    };
    if (flag === "--spec") args.spec = specPath(value());
    else if (flag === "--sde") args.sde = path.resolve(value());
    else if (flag === "--out") args.out = path.resolve(value());
    else if (flag === "--check") args.check = true;
    else if (flag === "--allocate") args.allocate = true;
    else if (flag === "--report") args.report = true;
    else throw new Error(`unknown argument ${flag}`);
  }
  if (!args.spec) throw new Error("--spec is required");
  if (args.check && args.allocate) throw new Error("--check writes nothing: it cannot be combined with --allocate");
  return args;
}

function printReport(report) {
  console.log(`report: ${report.candidates} candidates, ${report.generated} blueprints`);
  console.log(`  excluded by reason: ${REASONS.map((reason) => `${reason} ${report.excluded[reason].length}`).join(", ")}`);
}

function loadFits(file) {
  const resolved = require.resolve(file);
  delete require.cache[resolved];
  const catalog = require(resolved);
  return catalog && Array.isArray(catalog.FITS) ? catalog.FITS : null;
}

function writeAtomic(file, text) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, file);
}

function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    return 2;
  }
  if (!fs.existsSync(args.spec)) {
    console.error(`spec not found at ${args.spec}\n${USAGE}`);
    return 2;
  }
  const files = Object.fromEntries(["types", "groups", "blueprints", "typeDogma", "typeMaterials"]
    .map((name) => [name, path.join(args.sde, `${name}.jsonl`)]));
  if (!Object.values(files).every((file) => fs.existsSync(file))) {
    console.error(`SDE not found at ${args.sde}`);
    return 2;
  }
  const specText = fs.readFileSync(args.spec, "utf8");
  let spec;
  try {
    spec = JSON.parse(specText);
  } catch (error) {
    console.log(`refused: spec ${error.message}`);
    return 1;
  }
  const fromFits = isPlainObject(spec) && spec.candidateSource === "realFits";
  if (!isPlainObject(spec) || (fromFits && typeof spec.fitCatalog !== "string") || typeof spec.packID !== "string") {
    console.log("refused: spec has no fitCatalog or packID");
    return 1;
  }
  const catalogFile = fromFits ? path.resolve(REPO_ROOT, spec.fitCatalog) : null;
  if (fromFits && !fs.existsSync(catalogFile)) {
    console.error(`fit catalog not found at ${catalogFile}`);
    return 2;
  }
  const fits = fromFits ? loadFits(catalogFile) : null;
  if (fromFits && !fits) {
    console.log(`refused: ${catalogFile} exports no FITS list`);
    return 1;
  }
  const out = args.out || path.join(__dirname, "..", "data", `${spec.packID}.json`);
  const dataDir = path.dirname(out);
  const packs = fs.existsSync(dataDir) ? fs.readdirSync(dataDir).filter((name) => name.endsWith(".json")).sort()
    .map((name) => path.join(dataDir, name)).filter((file) => path.resolve(file) !== path.resolve(out)) : [];
  let otherPacks;
  try {
    otherPacks = packs.map((file) => JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (error) {
    console.log(`refused: pack in ${dataDir} unreadable (${error.message})`);
    return 1;
  }

  const text = Object.fromEntries(Object.entries(files).map(([name, file]) => [name, fs.readFileSync(file, "utf8")]));
  const parsedTypes = officer.parseTypesJsonl(text.types);
  const parsedGroups = officer.parseGroupsJsonl(text.groups);
  const parsedByProduct = officer.parseBlueprintsJsonl(text.blueprints);
  const parsedRecords = parseBlueprintRecordsJsonl(text.blueprints);
  const parsedDogma = officer.parseTypeDogmaJsonl(text.typeDogma, new Set([spec.sourceTypeID]));
  const parsedMaterials = parseTypeMaterialsJsonl(text.typeMaterials);
  for (const [name, parsed] of [["types", parsedTypes], ["groups", parsedGroups], ["blueprints", parsedByProduct],
    ["blueprints", parsedRecords], ["typeDogma", parsedDogma], ["typeMaterials", parsedMaterials]]) {
    if (!parsed.ok) {
      console.log(`refused: ${name}.jsonl ${parsed.reason}`);
      return 1;
    }
  }
  const sde = { types: parsedTypes.types, groupCategory: parsedGroups.groupCategory,
    blueprintByProduct: parsedByProduct.blueprintByProduct, blueprints: parsedRecords.blueprints, dogma: parsedDogma.dogma,
    typeMaterials: parsedMaterials.typeMaterials };
  const options = { candidates: fromFits ? realFitsCandidates(fits) : sdeCandidates(sde), claimed: claimedProducts(otherPacks, spec.packID),
    packNames: packTypeNames(otherPacks, spec.packID), reserved: officer.reservedTypeOwners(otherPacks, spec.packID) };

  let built = buildVariantBlueprintPack(sde, spec, { ...options, allocate: args.allocate });
  if (!built.ok) {
    console.log(`refused: ${built.reason}`);
    return 1;
  }
  let newSpecText = null;
  const { newAllocations } = built;
  if (newAllocations > 0) {
    const rendered = officer.renderSpecWithAllocations(specText, built.allocations);
    if (!rendered.ok) {
      console.log(`refused: ${rendered.reason}`);
      return 1;
    }
    newSpecText = rendered.text;
    spec = JSON.parse(newSpecText);
  }
  const bare = officer.renderSpecWithAllocations(specText, {});
  if (!bare.ok) {
    console.log(`refused: ${bare.reason}`);
    return 1;
  }
  built = buildVariantBlueprintPack(sde, spec, { ...options, allocate: false, inputs: {
    specSha1: sha1(bare.text), fitCatalogSha1: fromFits ? sha1(fs.readFileSync(catalogFile, "utf8")) : null, typesSha1: sha1(text.types),
    groupsSha1: sha1(text.groups), blueprintsSha1: sha1(text.blueprints), typeDogmaSha1: sha1(text.typeDogma),
    typeMaterialsSha1: sha1(text.typeMaterials) } });
  if (!built.ok) {
    console.log(`refused: ${built.reason}`);
    return 1;
  }
  if (args.report) printReport(built.report);
  const packText = serializePack(built.pack);
  const ids = built.pack.types.map((entry) => entry.typeID);
  const range = ids.length > 0 ? `typeID ${ids[0]}-${ids[ids.length - 1]}` : "no types";
  const head = `${spec.packID}: ${built.report.generated} blueprints of ${built.report.candidates} candidates, `
    + `${range}, ${Buffer.byteLength(packText)} bytes`;
  if (args.check) {
    const shippedText = fs.existsSync(out) ? fs.readFileSync(out, "utf8") : null;
    if (shippedText !== null) {
      let shipped;
      try {
        shipped = JSON.parse(shippedText);
      } catch (error) {
        console.log(`${head}, ${out} unreadable (${error.message})`);
        return 1;
      }
      const problems = reprocessingProblems(shipped, sde, spec);
      if (problems.length > 0) {
        for (const problem of problems.slice(0, MAX_LISTED_PROBLEMS)) console.log(`  ${problem}`);
        console.log(`${head}, ${out}: ${problems.length} materials reprocess to more than they cost`);
        return 1;
      }
    }
    if (isUpToDate(shippedText, packText)) {
      console.log(`${head}, up to date ${out}`);
      return 0;
    }
    console.log(`${head}, ${out} differs`);
    return 1;
  }
  if (newSpecText !== null) {
    writeAtomic(args.spec, newSpecText);
    console.log(`${newAllocations} new allocations, wrote ${args.spec}`);
  }
  const current = fs.existsSync(out) ? fs.readFileSync(out, "utf8") : null;
  if (current === packText) {
    console.log(`${head}, unchanged ${out}`);
    return 0;
  }
  writeAtomic(out, packText);
  console.log(`${head}, wrote ${out}`);
  return 0;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = {
  buildVariantBlueprintPack, realFitsCandidates, sdeCandidates, reprocessingProblems, claimedProducts, packTypeNames, parseBlueprintRecordsJsonl,
  parseTypeMaterialsJsonl, isUpToDate, main, REASONS,
};
