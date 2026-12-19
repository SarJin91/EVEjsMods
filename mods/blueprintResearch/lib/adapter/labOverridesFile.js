"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parseLabOverrides } = require("../core/lab");

const MOD_FILE = path.join(__dirname, "..", "..", "data", "lab-overrides.json");
const STATE = Object.freeze({ ON: "on", OFF: "off", ERROR: "error" });
const EMPTY = Object.freeze({});

function fileOf(settings) {
  const configured = typeof settings.labOverridesFile === "string" ? settings.labOverridesFile.trim() : "";
  return configured === "" ? MOD_FILE : path.resolve(configured);
}

function readDoc(file, readFile) {
  const text = String(readFile(file, "utf8"));
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
}

function loadLabOverrides(settings, readFile = fs.readFileSync) {
  if (settings.labEnabled !== true) return { state: STATE.OFF, overrides: EMPTY, problems: [], file: null };
  const file = fileOf(settings);
  let doc;
  try {
    doc = readDoc(file, readFile);
  } catch (err) {
    return { state: STATE.ERROR, overrides: EMPTY, file,
      problems: [`${file} cannot be read: ${(err && err.message) || err}`] };
  }
  const parsed = parseLabOverrides(doc);
  if (!parsed.ok) return { state: STATE.ERROR, overrides: EMPTY, problems: [...parsed.problems], file };
  return { state: STATE.ON, overrides: parsed.overrides, problems: [], file };
}

module.exports = { MOD_FILE, STATE, loadLabOverrides };
