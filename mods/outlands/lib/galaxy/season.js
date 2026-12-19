"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { log: defaultLog } = require("../log");

const SEASON_FILE = "galaxy.json";
const SCHEMA_VERSION = 1;

function seasonPathOf(dataDir) {
  return path.join(dataDir, SEASON_FILE);
}

function generatorParamsOf(settings) {
  return {
    systemsPerFaction: settings.ringGalaxySystemsPerFaction,
    zoneMinJumps: settings.ringGalaxyZoneMinJumps,
    allowEnclaves: settings.ringGalaxyAllowEnclaves === true,
    coreFactions: [...settings.ringGalaxyCoreFactionIds],
    empireFactions: [...settings.ringGalaxyEmpireFactionIds],
    pirateFactions: [...settings.ringGalaxyPirateFactionIds],
  };
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function paramsHashOf(seed, params) {
  return crypto.createHash("sha256").update(canonical({ seed: String(seed), params })).digest("hex");
}

function seasonValid(doc) {
  return doc !== null && typeof doc === "object" && doc.schemaVersion === SCHEMA_VERSION
    && typeof doc.seed === "string" && typeof doc.paramsHash === "string" && Array.isArray(doc.systems);
}

function readSeason(file, fsApi = fs) {
  let text;
  try {
    text = fsApi.readFileSync(file, "utf8");
  } catch (err) {
    return { ok: false, reason: err && err.code === "ENOENT" ? "MISSING" : "UNREADABLE" };
  }
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (_err) {
    return { ok: false, reason: "INVALID" };
  }
  return seasonValid(doc) ? { ok: true, season: doc } : { ok: false, reason: "INVALID" };
}

function writeSeason(file, season, fsApi = fs) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fsApi.mkdirSync(path.dirname(file), { recursive: true });
    fsApi.writeFileSync(tmp, `${JSON.stringify(season)}\n`);
    fsApi.renameSync(tmp, file);
    return { ok: true };
  } catch (err) {
    try {
      fsApi.rmSync(tmp, { force: true });
    } catch (_cleanup) {
    }
    return { ok: false, reason: "WRITE_FAILED", error: (err && err.message) || String(err) };
  }
}

function seasonOf(galaxy, { seed, paramsHash, sdeBuild, generatedAt }) {
  return {
    schemaVersion: SCHEMA_VERSION,
    seed: String(seed),
    paramsHash,
    sdeBuild: sdeBuild === undefined ? null : sdeBuild,
    generatedAt,
    centerConstellation: galaxy.centerConstellation,
    capitals: galaxy.capitals,
    zoneWidths: galaxy.zoneWidths,
    borderGates: galaxy.borderGates,
    systems: galaxy.systems,
  };
}

/**
 * @param {{file:string, settings:object, generate:(seed:string, params:object)=>object, sdeBuild?:string|number,
 *   now?:()=>number, log?:(line:string)=>void, fsApi?:object}} deps
 * @returns {{ok:true, season:object, created:boolean, settingsDiffer:boolean}|{ok:false, reason:string}}
 */
function loadOrCreateSeason(deps) {
  const fsApi = deps.fsApi || fs;
  const log = deps.log || defaultLog;
  const seed = String(deps.settings.ringGalaxySeed);
  const params = generatorParamsOf(deps.settings);
  const paramsHash = paramsHashOf(seed, params);
  const read = readSeason(deps.file, fsApi);
  if (read.ok) {
    const settingsDiffer = read.season.seed !== seed || read.season.paramsHash !== paramsHash;
    if (settingsDiffer) log(`galaxy: kept season ${read.season.seed}, settings differ`);
    return { ok: true, season: read.season, created: false, settingsDiffer };
  }
  if (read.reason !== "MISSING") {
    log(`galaxy: season file ${deps.file} is ${read.reason.toLowerCase()} - ring galaxy off`);
    return { ok: false, reason: `SEASON_${read.reason}` };
  }
  const galaxy = deps.generate(seed, params);
  if (!galaxy || galaxy.ok !== true) return { ok: false, reason: (galaxy && galaxy.reason) || "NO_LAYOUT" };
  const now = deps.now || Date.now;
  const generatedAt = new Date(now()).toISOString();
  const season = seasonOf(galaxy, { seed, paramsHash, sdeBuild: deps.sdeBuild, generatedAt });
  const written = writeSeason(deps.file, season, fsApi);
  if (!written.ok) {
    log(`galaxy: season file ${deps.file} cannot be written (${written.error})`);
    return { ok: false, reason: written.reason };
  }
  return { ok: true, season, created: true, settingsDiffer: false };
}

module.exports = {
  SEASON_FILE, SCHEMA_VERSION, seasonPathOf, generatorParamsOf, paramsHashOf, readSeason, writeSeason,
  loadOrCreateSeason,
};
