"use strict";

const path = require("node:path");
const { deriveSeed } = require("../util/rng");

const RNG_STREAM_PORTRAIT = "portrait";
const POOL_EXTENSION = ".jpg";
const PORTRAIT_EXT = "jpg";
const PORTRAIT_COUNTER_NAMES = Object.freeze(["portraitWritten", "portraitSkipped", "portraitFailed"]);
const MAX_DETAIL = 120;

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const detailOf = (err) => String((err && (err.code || err.message)) || err || "").slice(0, MAX_DETAIL);
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function loadPool({ dir, maxFiles, maxBytes, fs }) {
  if (typeof dir !== "string" || dir === "") return { ok: true, off: true, files: Object.freeze([]), skipped: 0 };
  if (!fs || typeof fs.readdirSync !== "function" || typeof fs.statSync !== "function") {
    return { ok: false, reason: "POOL_INVALID", detail: "fs" };
  }
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1 || !Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    return { ok: false, reason: "POOL_INVALID", detail: "limits" };
  }
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    return { ok: false, reason: "POOL_UNREADABLE", detail: detailOf(err) };
  }
  const jpgs = (Array.isArray(names) ? names : []).map(String)
    .filter((n) => n.toLowerCase().endsWith(POOL_EXTENSION) && n.length > POOL_EXTENSION.length).sort(byName);
  const files = [];
  let skipped = 0;
  for (const name of jpgs) {
    if (files.length >= maxFiles) break;
    const file = path.join(dir, name);
    let st = null;
    try {
      st = fs.statSync(file);
    } catch (_err) {
      st = null;
    }
    if (st && st.isFile() && st.size > 0 && st.size <= maxBytes) files.push(file);
    else skipped += 1;
  }
  return { ok: true, off: false, files: Object.freeze(files), skipped };
}

function createPortraitStep({ pool, seams, worldSeed, maxPerPass, maxBytes, readFile, bump }) {
  const files = Array.isArray(pool) ? pool : [];
  const count = typeof bump === "function" ? bump : () => {};
  const active = files.length > 0 && Number.isSafeInteger(maxPerPass) && maxPerPass > 0 && Number.isInteger(worldSeed)
    && seams && typeof seams.hasPortrait === "function" && typeof seams.storePortrait === "function"
    && typeof readFile === "function";
  const seed = Number.isInteger(worldSeed) ? worldSeed >>> 0 : 0;
  const settled = new Set();

  const fileOf = (characterId) => files[deriveSeed(seed, RNG_STREAM_PORTRAIT, characterId) % files.length];

  function write(characterId) {
    let bytes;
    try {
      bytes = readFile(fileOf(characterId));
    } catch (err) {
      return { ok: false, reason: "POOL_READ_FAILED", detail: detailOf(err) };
    }
    if (!Buffer.isBuffer(bytes) || bytes.length === 0 || (Number.isSafeInteger(maxBytes) && bytes.length > maxBytes)) {
      return { ok: false, reason: "POOL_FILE_INVALID" };
    }
    return seams.storePortrait(characterId, bytes, PORTRAIT_EXT);
  }

  function step(characterIds) {
    if (!active) return { ok: true, off: true, written: 0, skipped: 0, failed: 0 };
    let written = 0;
    let skipped = 0;
    let failed = 0;
    for (const characterId of Array.isArray(characterIds) ? characterIds : []) {
      if (written + failed >= maxPerPass) break;
      if (!isId(characterId) || settled.has(characterId)) continue;
      const has = seams.hasPortrait(characterId);
      if (!has || has.ok !== true) {
        failed += 1;
        settled.add(characterId);
        continue;
      }
      if (has.has === true) {
        skipped += 1;
        settled.add(characterId);
        continue;
      }
      const res = write(characterId);
      settled.add(characterId);
      if (res && res.ok === true) written += 1;
      else failed += 1;
    }
    count("portraitWritten", written);
    count("portraitSkipped", skipped);
    count("portraitFailed", failed);
    return { ok: true, off: false, written, skipped, failed };
  }

  return Object.freeze({ step, fileOf, active: Boolean(active) });
}

module.exports = { loadPool, createPortraitStep, PORTRAIT_COUNTER_NAMES, RNG_STREAM_PORTRAIT };
