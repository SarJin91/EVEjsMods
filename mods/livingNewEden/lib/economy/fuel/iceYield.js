"use strict";

function positiveInt(value) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function isotopesFromIce({ iceTypeIds, materialsOf, fuelTypeIds, units, yieldPermille } = {}) {
  const fuel = new Set((fuelTypeIds || []).map(Number));
  const permille = positiveInt(yieldPermille);
  const total = positiveInt(units);
  let fuelQuantity = 0;
  let allQuantity = 0;
  for (const iceTypeId of [...new Set((iceTypeIds || []).map(Number))].sort((a, b) => a - b)) {
    const materials = typeof materialsOf === "function" ? materialsOf(iceTypeId) || [] : [];
    for (const material of materials) {
      const quantity = positiveInt(material && material.quantity);
      allQuantity += quantity;
      if (fuel.has(Number(material && material.typeId))) fuelQuantity += quantity;
    }
  }
  if (fuel.size === 0 || fuelQuantity === 0 || allQuantity === 0 || permille === 0 || total === 0) {
    return { iceUnits: 0, isotopes: 0 };
  }
  const iceUnits = Math.min(total, Math.floor((total * permille) / 1000));
  const isotopes = Math.floor((iceUnits * fuelQuantity) / allQuantity);
  return isotopes > 0 ? { iceUnits, isotopes } : { iceUnits: 0, isotopes: 0 };
}

function withholdIce(deliver, iceUnits) {
  const entries = Object.entries(deliver || {})
    .map(([key, value]) => [key, positiveInt(value)])
    .filter(([, value]) => value > 0)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const total = entries.reduce((sum, [, value]) => sum + value, 0);
  const take = Math.min(positiveInt(iceUnits), total);
  const keep = {};
  if (take === 0) {
    for (const [key, value] of entries) keep[key] = value;
    return keep;
  }
  const cut = new Map(entries.map(([key, value]) => [key, Math.floor((value * take) / total)]));
  let left = take - [...cut.values()].reduce((sum, value) => sum + value, 0);
  const order = [...entries].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  for (const [key, value] of order) {
    if (left === 0) break;
    if (cut.get(key) < value) {
      cut.set(key, cut.get(key) + 1);
      left -= 1;
    }
  }
  for (const [key, value] of entries) {
    const rest = value - cut.get(key);
    if (rest > 0) keep[key] = rest;
  }
  return keep;
}

module.exports = { isotopesFromIce, withholdIce };
