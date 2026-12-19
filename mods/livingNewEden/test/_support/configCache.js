"use strict";

const real = require("../../config");

const MAX_ENTRIES = 64;
const cache = new Map();

function keyOf(value) {
  if (value === undefined) return "u";
  if (value === null) return "n";
  const type = typeof value;
  if (type === "string") return `s${JSON.stringify(value)}`;
  if (type === "number") return Object.is(value, -0) ? "d-0" : `d${String(value)}`;
  if (type === "boolean") return value ? "t" : "f";
  if (type !== "object") return null;
  if (Array.isArray(value)) {
    const parts = [];
    for (const item of value) {
      const part = keyOf(item);
      if (part === null) return null;
      parts.push(part);
    }
    return `[${parts.join(",")}]`;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return null;
  const parts = [];
  for (const name of Object.keys(value)) {
    const part = keyOf(value[name]);
    if (part === null) return null;
    parts.push(`${JSON.stringify(name)}:${part}`);
  }
  return `{${parts.join(",")}}`;
}

function copyOf(result) {
  return { ...result, warnings: [...result.warnings], errors: [...result.errors],
    preset: structuredClone(result.preset) };
}

function resolveConfig(input) {
  const key = keyOf(input);
  if (key === null) return real.resolveConfig(input);
  let result = cache.get(key);
  if (result === undefined) {
    result = real.resolveConfig(input);
    Object.freeze(result.sources);
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value);
  } else {
    cache.delete(key);
  }
  cache.set(key, result);
  return copyOf(result);
}

module.exports = { ...real, resolveConfig };
