"use strict";

const VIEW_VERSION = 1;
const MAX_TEXT = 96;
const UNKNOWN = -1;

const int = (v) => (Number.isSafeInteger(v) ? v : UNKNOWN);
const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
const flag = (v) => (v === true ? 1 : 0);
const tri = (v) => (typeof v === "boolean" ? flag(v) : UNKNOWN);

function text(v) {
  if (typeof v !== "string") return "";
  return v.length > MAX_TEXT ? v.slice(0, MAX_TEXT) : v;
}

function nameOf(texts, typeId) {
  const names = texts && texts.names instanceof Map ? texts.names : null;
  return names && Number.isSafeInteger(typeId) ? text(names.get(typeId)) : "";
}

function limitOf(v, fallback) {
  return Number.isSafeInteger(v) && v >= 0 ? v : fallback;
}

function shipOf(ship) {
  if (!ship || typeof ship !== "object") return null;
  return { bayFree: count(ship.bayFree), bayCap: count(ship.bayCap), cargoFree: count(ship.cargoFree) };
}

function depotRow(d, texts) {
  return { depotId: int(d.depotId), itemId: int(d.itemId), typeId: int(d.typeId), typeName: nameOf(texts, d.typeId),
    ownerId: int(d.ownerCharacterId), own: flag(d.own), unitPriceIsk: count(d.unitPriceIsk),
    stockUnits: int(d.stockUnits), isotopeTypeId: int(d.isotopeTypeId), isotopeName: nameOf(texts, d.isotopeTypeId),
    state: text(d.state), distanceM: int(d.distanceM), inRange: flag(d.inRange) };
}

function mineRow(d, texts, recentSales) {
  const recent = Array.isArray(d.recent) ? d.recent.slice(0, recentSales) : [];
  return { depotId: count(d.depotId), itemId: int(d.itemId), systemId: int(d.systemId), jumps: int(d.jumps),
    active: tri(d.active), reinforced: tri(d.reinforced),
    unitPriceIsk: count(d.unitPriceIsk), state: text(d.state), stockUnits: int(d.stockUnits),
    isotopeTypeId: int(d.isotopeTypeId), isotopeName: nameOf(texts, d.isotopeTypeId),
    reservedUnits: count(d.reservedUnits), soldUnits: count(d.soldUnits), soldIsk: count(d.soldIsk),
    recent: recent.map((s) => ({ units: count(s.units), isk: count(s.isk), buyerKind: text(s.buyerKind),
      at: count(s.at) })) };
}

function mineRows(rows, limit) {
  const out = [];
  let free = limit;
  for (const d of rows) {
    if (Number.isSafeInteger(d.depotId) && d.depotId > 0) out.push(d);
    else if (free > 0) {
      out.push(d);
      free -= 1;
    }
  }
  return out;
}

function focusOf(itemId, f, texts) {
  if (!f || f.ok !== true) return null;
  const d = f.depot;
  return { itemId: int(itemId), depotId: d ? int(d.depotId) : 0, own: flag(f.own), active: flag(f.active),
    ownerId: d ? int(d.ownerCharacterId) : UNKNOWN, unitPriceIsk: d ? count(d.unitPriceIsk) : 0,
    state: d ? text(d.state) : "", stockUnits: int(f.stockUnits), isotopeTypeId: int(f.isotopeTypeId),
    isotopeName: nameOf(texts, f.isotopeTypeId), distanceM: int(f.distanceM) };
}

function buildView(serviceView, ownerView, focus, texts, opts) {
  const v = serviceView || {};
  const o = opts || {};
  const listLimit = limitOf(o.listLimit, 0);
  const recentSales = limitOf(o.recentSales, 0);
  const mineLimit = limitOf(o.mineLimit, listLimit);
  const depots = Array.isArray(v.depots) ? v.depots.slice(0, listLimit).map((d) => depotRow(d, texts)) : [];
  const own = ownerView && ownerView.ok === true && Array.isArray(ownerView.depots) ? ownerView.depots : [];
  const mineFailed = ownerView && ownerView.ok !== true ? ownerView.reason || "NO_RESULT"
    : (ownerView && ownerView.stationsError) || "";
  const mineError = text(String(mineFailed));
  const price = v.price || {};
  return {
    ok: true, v: VIEW_VERSION, rangeM: count(v.rangeM), systemId: int(v.systemId), docked: flag(o.docked),
    ship: shipOf(v.ship),
    walletIsk: null, depots, mine: mineRows(own, mineLimit).map((d) => mineRow(d, texts, recentSales)), mineError,
    focus: focus ? focusOf(focus.itemId, focus.result, texts) : null,
    price: { min: count(price.min), max: count(price.max), suggested: int(price.suggested) },
  };
}

module.exports = { VIEW_VERSION, MAX_TEXT, buildView };
