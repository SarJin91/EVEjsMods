"use strict";

const KEY_PATTERN = /^p\.[a-z0-9_.]{1,40}$/;
const CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;

function scalarText(value) {
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function validateReport(pairs, limits) {
  const maxPairs = Number(limits && limits.maxPairs) || 0;
  const maxValueChars = Number(limits && limits.maxValueChars) || 0;
  const keyPattern = limits && limits.keyPattern instanceof RegExp ? limits.keyPattern : KEY_PATTERN;
  if (!Array.isArray(pairs) || pairs.length === 0) return { ok: false, reason: "BAD_INPUT" };
  if (pairs.length > maxPairs) return { ok: false, reason: "TOO_MANY" };
  const out = [];
  for (const pair of pairs) {
    if (!Array.isArray(pair) || pair.length !== 2) return { ok: false, reason: "BAD_INPUT" };
    const [key, raw] = pair;
    if (typeof key !== "string" || !keyPattern.test(key)) return { ok: false, reason: "BAD_INPUT" };
    const value = scalarText(raw);
    if (value === null || value.length > maxValueChars || CONTROL_CHARS.test(value)) {
      return { ok: false, reason: "BAD_INPUT" };
    }
    out.push([key, value]);
  }
  return { ok: true, pairs: out };
}

module.exports = { KEY_PATTERN, validateReport };
