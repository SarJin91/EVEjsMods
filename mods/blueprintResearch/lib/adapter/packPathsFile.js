"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { EMPTY, parsePackPaths } = require("../core/packPaths");

const MOD_FILE = path.join(__dirname, "..", "..", "data", "pack-paths.json");
const STATE = Object.freeze({ ON: "on", OFF: "off", ERROR: "error" });

function fileOf(settings) {
  const configured = typeof settings.packPathsFile === "string" ? settings.packPathsFile.trim() : "";
  return configured === "" ? MOD_FILE : path.resolve(configured);
}

function readDoc(file, readFile) {
  const text = String(readFile(file, "utf8"));
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
}

function loadPackPaths(settings, readFile = fs.readFileSync) {
  if (settings.packPathsEnabled !== true) {
    return { state: STATE.OFF, packPaths: EMPTY, problems: [], file: null };
  }
  const file = fileOf(settings);
  let doc;
  try {
    doc = readDoc(file, readFile);
  } catch (err) {
    return { state: STATE.ERROR, packPaths: EMPTY, file,
      problems: [`${file} cannot be read: ${(err && err.message) || err}`] };
  }
  const parsed = parsePackPaths(doc);
  if (!parsed.ok) return { state: STATE.ERROR, packPaths: EMPTY, problems: [...parsed.problems], file };
  return { state: STATE.ON, packPaths: parsed, problems: [], file };
}

module.exports = { MOD_FILE, STATE, loadPackPaths };
