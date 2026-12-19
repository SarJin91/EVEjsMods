"use strict";

const OWNERS_VERSION = 1;
const MOD_ID_RE = /^[A-Za-z0-9._-]+$/;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function bad(detail) {
  return { ok: false, reason: "BAD_OWNERS", detail };
}

function parseOwners(json) {
  let doc = json;
  if (typeof json === "string") {
    try {
      doc = JSON.parse(json.charCodeAt(0) === 0xfeff ? json.slice(1) : json);
    } catch (_err) {
      return bad("not valid JSON");
    }
  }
  if (!isPlainObject(doc)) return bad("root is not an object");
  if (doc.version !== OWNERS_VERSION) return bad(`version is not ${OWNERS_VERSION}`);
  if (!isPlainObject(doc.packs)) return bad("packs is not an object");
  const owners = new Map();
  for (const [packID, entry] of Object.entries(doc.packs)) {
    const mods = isPlainObject(entry) ? entry.mods : null;
    if (!Array.isArray(mods) || mods.length === 0) return bad(`pack ${packID}: mods must be a non-empty list`);
    if (mods.some((id) => typeof id !== "string" || !MOD_ID_RE.test(id))) {
      return bad(`pack ${packID}: every mod must be a mod folder name`);
    }
    owners.set(packID, Object.freeze([...new Set(mods)]));
  }
  return { ok: true, owners };
}

function modInfoFrom(manifests, loadedIds) {
  const loaded = loadedIds instanceof Set ? loadedIds : new Set();
  const info = new Map();
  for (const manifest of Array.isArray(manifests) ? manifests : []) {
    if (!manifest || typeof manifest.id !== "string" || manifest.id === "") continue;
    const label = typeof manifest.displayName === "string" && manifest.displayName.trim() !== ""
      ? manifest.displayName.trim() : manifest.id;
    info.set(manifest.id, Object.freeze({ label, active: loaded.has(manifest.id) }));
  }
  for (const id of loaded) {
    if (!info.has(id)) info.set(id, Object.freeze({ label: id, active: true }));
  }
  return info;
}

module.exports = { MOD_ID_RE, OWNERS_VERSION, modInfoFrom, parseOwners };
