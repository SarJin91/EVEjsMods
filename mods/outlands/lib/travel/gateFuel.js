"use strict";

const KG_PER_TONNE = 1000;
const ISOTOPE_SUFFIX = " Isotopes";

function quoteGateFuel(ship, settings) {
  const groupID = Number(ship && ship.groupID);
  if ((ship && ship.capsule === true) || settings.gateFuelFreeGroupIds.includes(groupID)) {
    return { ok: true, units: 0, free: true };
  }
  const massKg = ship && ship.massKg !== null && ship.massKg !== undefined ? Number(ship.massKg) : Number.NaN;
  if (!Number.isFinite(massKg) || massKg <= 0) return { ok: false, reason: "NO_MASS" };
  const raw = Math.ceil(massKg / KG_PER_TONNE / settings.gateFuelTonnesPerUnit);
  const units = Math.min(Math.max(raw, settings.gateFuelMinUnits), settings.gateFuelMaxUnits);
  return { ok: true, units, free: units <= 0 };
}

function pickFuel(available, units, typeIds) {
  let have = 0;
  for (const typeID of typeIds) {
    const quantity = Math.max(0, Number(available.get(typeID)) || 0);
    if (quantity >= units) return { ok: true, typeID };
    have = Math.max(have, quantity);
  }
  return { ok: false, have };
}

function formatCount(value) {
  return String(Math.max(0, Math.floor(Number(value) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function listOr(items) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}

function fuelRefusalText(units, have, names) {
  const list = Array.isArray(names) ? names.filter(Boolean).map(String) : [];
  const isotopes = list.length > 0 && list.every((name) => name.endsWith(ISOTOPE_SUFFIX));
  const kinds = isotopes ? `${listOr(list.map((name) => name.slice(0, -ISOTOPE_SUFFIX.length)))}${ISOTOPE_SUFFIX}`
    : listOr(list);
  const noun = isotopes ? (units === 1 ? "isotope" : "isotopes") : (units === 1 ? "unit of fuel" : "units of fuel");
  return `Stargate jump needs ${formatCount(units)} ${noun} (${kinds}) in the fuel bay or cargo hold. `
    + `You have ${formatCount(have)}.`;
}

module.exports = { quoteGateFuel, pickFuel, fuelRefusalText };
