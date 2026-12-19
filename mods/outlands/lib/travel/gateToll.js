"use strict";

const KG_PER_TONNE = 1000;
const KEY_PREFIX = "outlands-gate";

function quoteGateToll(ship, settings) {
  if (ship && ship.capsule === true) return { ok: true, fee: 0 };
  const massKg = ship && ship.massKg !== null && ship.massKg !== undefined ? Number(ship.massKg) : Number.NaN;
  if (!Number.isFinite(massKg) || massKg <= 0) return { ok: false, reason: "MASS_UNKNOWN" };
  const raw = Math.ceil((massKg / KG_PER_TONNE) * settings.gateTollIskPerTonne);
  return { ok: true, fee: Math.min(Math.max(raw, settings.gateTollMinIsk), settings.gateTollMaxIsk) };
}

function formatIsk(value) {
  const amount = Number(value) || 0;
  const cents = Math.round(Math.abs(amount) * 100);
  const whole = String(Math.floor(cents / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = cents % 100 === 0 ? "" : `.${String(cents % 100).padStart(2, "0")}`;
  return `${amount < 0 ? "-" : ""}${whole}${fraction}`;
}

function tollKey(charID, sourceGateID, attemptMs) {
  return `${KEY_PREFIX}:${charID}:${sourceGateID}:${attemptMs}`;
}

module.exports = { quoteGateToll, formatIsk, tollKey };
