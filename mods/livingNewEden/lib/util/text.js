"use strict";

const ch = (code) => String.fromCharCode(code);
const DISALLOWED = new RegExp(`[\\x00-\\x1f\\x7f-\\x9f${ch(0x200b)}-${ch(0x200f)}${ch(0x2028)}${ch(0x2029)}`
  + `${ch(0x202a)}-${ch(0x202e)}${ch(0x2066)}-${ch(0x2069)}${ch(0xfeff)}\\p{Cs}]`, "gu");

function cutCodePoints(text, max) {
  const s = String(text ?? "");
  if (!Number.isFinite(max) || s.length <= max) return s;
  const limit = Math.max(0, Math.floor(max));
  let out = "";
  let count = 0;
  for (const cp of s) {
    if (count >= limit) break;
    out += cp;
    count += 1;
  }
  return out;
}

function printableText(value, max) {
  return cutCodePoints(String(value ?? "").replace(DISALLOWED, "?"), max);
}

module.exports = { printableText, cutCodePoints };
