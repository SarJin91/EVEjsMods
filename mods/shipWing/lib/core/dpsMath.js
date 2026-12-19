"use strict";

const DAMAGE_KEYS = Object.freeze([["em", "em"], ["th", "thermal"], ["ki", "kinetic"], ["ex", "explosive"]]);
const MS_PER_SECOND = 1000;
const WIRE_SCALE = 10;

function zeroDps() {
  return { em: 0, th: 0, ki: 0, ex: 0 };
}

function finiteOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function shotDps(snapshot) {
  const out = zeroDps();
  const raw = snapshot && typeof snapshot === "object" ? snapshot.rawShotDamage : null;
  const durationMs = finiteOr(snapshot && snapshot.durationMs, 0);
  if (!raw || typeof raw !== "object" || durationMs <= 0) return out;
  const seconds = durationMs / MS_PER_SECOND;
  for (const [key, field] of DAMAGE_KEYS) out[key] = Math.max(0, finiteOr(raw[field], 0)) / seconds;
  return out;
}

function sumDps(list) {
  const out = zeroDps();
  for (const dps of Array.isArray(list) ? list : []) {
    if (!dps || typeof dps !== "object") continue;
    for (const [key] of DAMAGE_KEYS) out[key] += finiteOr(dps[key], 0);
  }
  return out;
}

function toWire10(dps) {
  return Math.max(0, Math.round(finiteOr(dps, 0) * WIRE_SCALE));
}

module.exports = { DAMAGE_KEYS, zeroDps, shotDps, sumDps, toWire10 };
