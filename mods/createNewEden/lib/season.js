"use strict";

const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { SCHEMA_VERSION, validateGalaxy } = require("./generator/validate");

const SEASON_FILE_NAME = "galaxy.json";

const seasonFileOf = (dataDir) => path.join(dataDir, SEASON_FILE_NAME);
const isDate = (value) => typeof value === "string" && Number.isFinite(Date.parse(value));

function contentOf(doc) {
  const { generatedAt, approvedAt, contentHash, ...content } = doc;
  return { content, generatedAt, approvedAt, contentHash };
}

const hashOf = (content) => createHash("sha256").update(JSON.stringify(content)).digest("hex");

function deepFreeze(value) {
  if (value !== null && typeof value === "object") Object.values(Object.freeze(value)).forEach(deepFreeze);
  return value;
}

/**
 * Reads the approved galaxy. The caller checks it against the game data with validateGalaxy.
 * @returns {{ok:true, season:object}|{ok:false, reason:"MISSING"|"UNREADABLE"|"INVALID"|"VERSION"|"HASH"}}
 */
function readSeason(file) {
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    return { ok: false, reason: err && err.code === "ENOENT" ? "MISSING" : "UNREADABLE" };
  }
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) return { ok: false, reason: "INVALID" };
  if (doc.schemaVersion !== SCHEMA_VERSION) return { ok: false, reason: "VERSION" };
  const { content, approvedAt, contentHash } = contentOf(doc);
  if (!isDate(approvedAt)) return { ok: false, reason: "INVALID" };
  if (contentHash !== hashOf(content)) return { ok: false, reason: "HASH" };
  return { ok: true, season: deepFreeze(doc) };
}

function writeWhole(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    const handle = fs.openSync(temporary, "w");
    try {
      fs.writeFileSync(handle, text);
      fs.fsyncSync(handle);
    } finally {
      fs.closeSync(handle);
    }
    fs.renameSync(temporary, file);
  } catch (err) {
    fs.rmSync(temporary, { force: true });
    throw err;
  }
}

const contentHashOf = (galaxy) => hashOf(contentOf(galaxy).content);

/** @returns {string} the text of the season file for this galaxy */
function sealSeason(galaxy, approvedAt) {
  const { content, generatedAt = null } = contentOf(galaxy);
  return `${JSON.stringify({ ...content, generatedAt, approvedAt, contentHash: hashOf(content) })}\n`;
}

/**
 * Saves the given galaxy as it is. Nothing is calculated again, so the server plays on the galaxy that was shown.
 * @returns {{ok:true}|{ok:false, reason:"INVALID"|"EXISTS"|"WRITE_FAILED", problems?:object[], detail?:string}}
 */
function approveSeason({ file, galaxy, universe, approvedAt, replace = false }) {
  const { ok, problems } = validateGalaxy(galaxy, universe);
  if (!ok) return { ok: false, reason: "INVALID", problems };
  if (!replace && fs.existsSync(file)) return { ok: false, reason: "EXISTS" };
  try {
    writeWhole(file, sealSeason(galaxy, approvedAt));
  } catch (err) {
    return { ok: false, reason: "WRITE_FAILED", detail: String((err && err.message) || err) };
  }
  return { ok: true };
}

module.exports = { SEASON_FILE_NAME, approveSeason, contentHashOf, readSeason, sealSeason, seasonFileOf };
