"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { NO_HULLS, parseHullGraphics } = require("../core/hullGraphics");

const MOD_FILE = path.join(__dirname, "..", "..", "data", "hull-graphics.json");

function loadHullGraphics(readFile = fs.readFileSync) {
  let doc;
  try {
    const text = String(readFile(MOD_FILE, "utf8"));
    doc = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (err) {
    return { ok: false, sde: 0, hulls: NO_HULLS,
      problem: `${MOD_FILE} cannot be read: ${(err && err.message) || err}` };
  }
  return parseHullGraphics(doc);
}

module.exports = { MOD_FILE, loadHullGraphics };
