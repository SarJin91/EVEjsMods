"use strict";

const zlib = require("zlib");

const TARGET = "/services/serverHealth/serverHealthClientDelivery.js";
const EXPORT_NAME = "buildServerHealthWindowSignedFuncSource";
const WRAP_MARKER = Symbol.for("evejs.hotPathPerf.serverHealthDeflate");
const DECODE_CALL = /base64\.b64decode\('([^']*)'\)/g;
const BASE64_TEXT = /^[A-Za-z0-9+/=]+$/;
const DEFLATE_LEVEL = 9;
const MIN_SAVED_BYTES = 30;

function isTargetFile(filename) {
  return String(filename || "").replace(/\\/g, "/").toLowerCase().endsWith(`/server/src${TARGET}`.toLowerCase());
}

function refusal(reason, lines) {
  return { ok: false, reason, lines };
}

function locateWindowLine(lines) {
  if (!Array.isArray(lines)) return { ok: false, reason: "NOT_ARRAY" };
  let found = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (typeof line !== "string") continue;
    DECODE_CALL.lastIndex = 0;
    let match;
    while ((match = DECODE_CALL.exec(line)) !== null) {
      if (found) return { ok: false, reason: "AMBIGUOUS" };
      found = { index, start: match.index, end: match.index + match[0].length, x: match[1] };
    }
  }
  if (!found) return { ok: false, reason: "NO_LINE" };
  return { ok: true, ...found };
}

function encodePayload(x) {
  if (!BASE64_TEXT.test(x)) return { ok: false, reason: "NOT_BASE64" };
  const raw = Buffer.from(x, "base64");
  if (raw.toString("base64") !== x) return { ok: false, reason: "NOT_BASE64" };
  const y = zlib.deflateSync(raw, { level: DEFLATE_LEVEL }).toString("base64");
  if (y.length + MIN_SAVED_BYTES >= x.length) return { ok: false, reason: "NOT_SMALLER" };
  if (!zlib.inflateSync(Buffer.from(y, "base64")).equals(raw)) {
    throw new Error("deflated window source does not inflate to the original bytes");
  }
  return { ok: true, y };
}

function rewriteLines(lines, encode) {
  const spot = locateWindowLine(lines);
  if (!spot.ok) return refusal(spot.reason, lines);
  const encoded = encode(spot.x);
  if (!encoded.ok) return refusal(encoded.reason, lines);
  const old = lines[spot.index];
  const line = `${old.slice(0, spot.start)}__import__('zlib').decompress(base64.b64decode('${encoded.y}'))${old.slice(spot.end)}`;
  const out = lines.slice();
  out[spot.index] = line;
  return { ok: true, lines: out, savedBytes: old.length - line.length };
}

/**
 * Replaces the one window-source line with a deflated copy. Pure.
 * @param {string[]} lines
 * @returns {{ ok: true, lines: string[], savedBytes: number }
 *   | { ok: false, reason: 'NOT_ARRAY'|'NO_LINE'|'AMBIGUOUS'|'NOT_BASE64'|'NOT_SMALLER', lines: string[] }}
 */
function deflateWindowLines(lines) {
  return rewriteLines(lines, encodePayload);
}

function createCounts() {
  return { rewritten: 0, refused: 0 };
}

/**
 * Wraps the vendor builder; caches the rewritten line by the original base64 text, falls back to the vendor lines on any refusal or throw.
 * @param {() => string[]} original
 * @param {{ info: (line: string) => void }} log
 * @param {{ rewritten: number, refused: number }} [counts]
 * @returns {() => string[]}
 */
function createWrappedBuilder(original, log, counts = createCounts()) {
  let cache = null;
  let logged = false;
  const encodeCached = (x) => {
    if (cache && cache.x === x) return cache.encoded;
    const encoded = encodePayload(x);
    cache = { x, encoded };
    return encoded;
  };
  const refuse = (reason) => {
    counts.refused += 1;
    if (logged) return;
    logged = true;
    try {
      log.info(`server health window kept as base64 - ${reason}`);
    } catch (_error) {
      // A failing logger must not change what the client receives.
    }
  };
  function hotPathPerfServerHealthDeflate(...args) {
    const lines = original.apply(this, args);
    try {
      const result = rewriteLines(lines, encodeCached);
      if (!result.ok) {
        refuse(result.reason);
        return lines;
      }
      counts.rewritten += 1;
      return result.lines;
    } catch (error) {
      cache = null;
      refuse(error && error.message || String(error));
      return lines;
    }
  }
  hotPathPerfServerHealthDeflate[WRAP_MARKER] = original;
  return hotPathPerfServerHealthDeflate;
}

/**
 * One switch per process: wraps the builder on a module's exports object once and reports the counts.
 * @param {{ log: { info: (line: string) => void } }} options
 */
function createServerHealthDeflate(options) {
  const log = options.log;
  const counts = createCounts();
  let noExportLogged = false;
  function wrapExports(exportsObject) {
    const current = exportsObject && exportsObject[EXPORT_NAME];
    if (typeof current !== "function") {
      if (!noExportLogged) {
        noExportLogged = true;
        log.info(`server health window kept as base64 - no ${EXPORT_NAME} export`);
      }
      return false;
    }
    if (current[WRAP_MARKER]) return false;
    exportsObject[EXPORT_NAME] = createWrappedBuilder(current, log, counts);
    return true;
  }
  function stateText() {
    if (counts.rewritten === 0 && counts.refused === 0) return "hooked";
    return `rewritten:${counts.rewritten} refused:${counts.refused}`;
  }
  return { wrapExports, stateText, counts };
}

module.exports = {
  TARGET, EXPORT_NAME, WRAP_MARKER, MIN_SAVED_BYTES,
  isTargetFile, deflateWindowLines, createWrappedBuilder, createServerHealthDeflate,
};
