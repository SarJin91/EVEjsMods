"use strict";

const fs = require("node:fs");
const path = require("node:path");

const MANIFEST_FILE = "evejs-launcher.mod.json";
const MOD_PATH = /[\\/]mods[\\/]([^\\/]+)[\\/]/;
const MODS_DIR = path.resolve(__dirname, "../../..");
const OWNERS_FILE = path.resolve(__dirname, "../../data/pack-owners.json");

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function readManifests(modsDir = MODS_DIR) {
  let names;
  try {
    names = fs.readdirSync(modsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch (_err) {
    return [];
  }
  const manifests = [];
  for (const name of names.sort()) {
    try {
      const doc = JSON.parse(stripBom(fs.readFileSync(path.join(modsDir, name, MANIFEST_FILE), "utf8")));
      const displayName = doc && typeof doc.displayName === "string" ? doc.displayName : null;
      manifests.push({ id: name, displayName });
    } catch (_err) {
    }
  }
  return manifests;
}

function loadedModIds(cacheKeys) {
  const ids = new Set();
  for (const key of Array.isArray(cacheKeys) ? cacheKeys : []) {
    const match = typeof key === "string" ? MOD_PATH.exec(key) : null;
    if (match) ids.add(match[1]);
  }
  return ids;
}

function readOwnersText(filePath = OWNERS_FILE) {
  try {
    return { ok: true, text: fs.readFileSync(filePath, "utf8") };
  } catch (err) {
    return { ok: false, reason: "BAD_OWNERS", detail: `cannot read (${(err && err.code) || "error"})` };
  }
}

function scanMods(deps = {}) {
  const cache = deps.cache || require.cache;
  return {
    manifests: readManifests(deps.modsDir || MODS_DIR),
    loadedIds: loadedModIds(Object.keys(cache || {})),
    owners: readOwnersText(deps.ownersFile || OWNERS_FILE),
  };
}

module.exports = { MANIFEST_FILE, MODS_DIR, OWNERS_FILE, readManifests, loadedModIds, readOwnersText, scanMods };
