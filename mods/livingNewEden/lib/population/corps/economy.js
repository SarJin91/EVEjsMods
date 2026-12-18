"use strict";

const { BANDS, INTENT, STATE, MEMORY_ESTIMATE } = require("../schema");
const { EARN, earningOf } = require("../earnings");
const { hullClassOf } = require("../data/hullPools");
const { ECON_HULL_CLASSES } = require("./schema");

const ORE_FIELDS = Object.freeze(["oreHs", "oreLs", "oreNs"]);
const ORE_COUNTERS = Object.freeze(["corps.econ.oreHighsec", "corps.econ.oreLowsec", "corps.econ.oreNullsec"]);
const A_RAT = 0;
const A_EXPLORE = 1;
const A_TRADE = 2;
const A_ORE = 3;
const A_POD = A_ORE + BANDS.length;
const A_RESHIP = A_POD + 1;
const A_FUEL = A_RESHIP + ECON_HULL_CLASSES;
const ACC_SIZE = A_FUEL + 1;

const count = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);

function hullsListOf(list) {
  const out = new Array(ECON_HULL_CLASSES).fill(0);
  if (Array.isArray(list) && list.length === ECON_HULL_CLASSES) {
    for (let k = 0; k < ECON_HULL_CLASSES; k += 1) out[k] = count(list[k]);
  }
  return out;
}

function economyFieldsOf(row) {
  const r = row && typeof row === "object" ? row : {};
  return { isk: count(r.isk), iskEarned: count(r.iskEarned), iskSpent: count(r.iskSpent), oreHs: count(r.oreHs),
    oreLs: count(r.oreLs), oreNs: count(r.oreNs), minerals: count(r.minerals), hulls: hullsListOf(r.hulls) };
}

function createCorpEconomy(deps) {
  const E = deps.E;
  const bump = typeof deps.bump === "function" ? deps.bump : () => {};
  const getTable = typeof deps.getTable === "function" ? deps.getTable : () => null;
  const reshipNow = deps.reshipNow === true;
  const onPurchase = typeof deps.onPurchase === "function" ? deps.onPurchase : null;
  const survival = deps.survival && typeof deps.survival.unitsPerJumpForType === "function"
    && typeof deps.survival.isotopeUnitIsk === "function" ? deps.survival : null;
  const acc = new Map();

  const taxed = (isk) => Math.floor((isk * E.corpTaxPermille) / 1000);

  function bandIdx(systemId) {
    const table = getTable();
    const i = table && typeof table.bandOf === "function" ? BANDS.indexOf(table.bandOf(systemId)) : -1;
    return i >= 0 ? i : 0;
  }

  function slot(corpId) {
    let a = acc.get(corpId);
    if (!a) {
      a = new Float64Array(ACC_SIZE);
      acc.set(corpId, a);
    }
    return a;
  }

  function note(corpId, p, next, jumped, hops = 1) {
    if (survival !== null && jumped === true && hops > 0) {
      const units = survival.unitsPerJumpForType(p.shipTypeId);
      if (units > 0) slot(corpId)[A_FUEL] += units * hops;
    }
    const kind = earningOf(p, next, jumped);
    if (kind === EARN.ACTIVITY) {
      const b = bandIdx(p.systemId);
      if (p.intent === INTENT.MINE) {
        if (E.orePerActivity[b] > 0) slot(corpId)[A_ORE + b] += E.orePerActivity[b];
      } else {
        const isk = taxed(E.iskPerActivity[b]);
        if (isk > 0) slot(corpId)[p.intent === INTENT.RAT ? A_RAT : A_EXPLORE] += isk;
      }
    } else if (kind === EARN.TRADE) {
      const isk = taxed(E.iskPerTrade);
      if (isk > 0) slot(corpId)[A_TRADE] += isk;
    } else if (kind === EARN.POD) {
      slot(corpId)[A_POD] += 1;
    }
    if (!reshipNow && p.state === STATE.POD && next.intent === INTENT.RESHIP) {
      const cls = hullClassOf(next.shipTypeId !== undefined ? next.shipTypeId : p.shipTypeId);
      if (cls >= 1 && cls <= ECON_HULL_CLASSES) slot(corpId)[A_RESHIP + cls - 1] += 1;
    }
  }

  function reship(rec, k, n, costs) {
    const fromStock = Math.min(n, rec.hulls[k]);
    rec.hulls[k] -= fromStock;
    bump("corps.econ.reshipHull", fromStock);
    const rest = n - fromStock;
    const cost = costs[k];
    const paid = cost > 0 ? Math.min(rest, Math.floor(rec.isk / cost)) : rest;
    rec.isk -= paid * cost;
    rec.iskSpent += paid * cost;
    bump("corps.econ.reshipIsk", paid * cost);
    bump("corps.econ.reshipUnpaid", rest - paid);
    if (onPurchase !== null && paid > 0 && cost > 0) onPurchase(rec, k, paid, cost);
  }

  function settle(rec, hullIskCost) {
    const a = acc.get(rec.corpId);
    if (!a) return false;
    const costs = Array.isArray(hullIskCost) ? hullIskCost : E.hullIskCost;
    acc.delete(rec.corpId);
    const isk = a[A_RAT] + a[A_EXPLORE] + a[A_TRADE];
    rec.isk += isk;
    rec.iskEarned += isk;
    bump("corps.econ.rat", a[A_RAT]);
    bump("corps.econ.explore", a[A_EXPLORE]);
    bump("corps.econ.trade", a[A_TRADE]);
    for (let b = 0; b < BANDS.length; b += 1) {
      rec[ORE_FIELDS[b]] += a[A_ORE + b];
      bump(ORE_COUNTERS[b], a[A_ORE + b]);
    }
    bump("corps.econ.hullLost", a[A_POD]);
    for (let k = 0; k < ECON_HULL_CLASSES; k += 1) if (a[A_RESHIP + k] > 0) reship(rec, k, a[A_RESHIP + k], costs);
    if (a[A_FUEL] > 0) payFuel(rec, a[A_FUEL]);
    return true;
  }

  function payFuel(rec, units) {
    const unitIsk = survival !== null ? survival.isotopeUnitIsk() : null;
    if (!(unitIsk > 0)) {
      bump("corps.econ.fuelNoPrice");
      return;
    }
    const cost = Math.ceil(units * unitIsk);
    const paid = Math.min(rec.isk, cost);
    rec.isk -= paid;
    rec.iskSpent += paid;
    bump("corps.econ.fuel", paid);
    bump("corps.econ.fuelUnpaid", cost - paid);
  }

  function upkeep(rec, members, permille = 1000) {
    const base = E.upkeepIskPerMember * Math.max(0, members);
    const cost = permille === 1000 ? base : Math.floor((base * permille) / 1000);
    const paid = Math.min(rec.isk, cost);
    rec.isk -= paid;
    rec.iskSpent += paid;
    bump("corps.econ.upkeep", paid);
    bump("corps.econ.upkeepUnpaid", cost - paid);
    return cost - paid;
  }

  function totalsOf(recs) {
    const t = { corps: 0, isk: 0, iskEarned: 0, iskSpent: 0, oreHs: 0, oreLs: 0, oreNs: 0, minerals: 0, hulls: 0 };
    for (const rec of recs) {
      t.corps += 1;
      t.isk += rec.isk;
      t.iskEarned += rec.iskEarned;
      t.iskSpent += rec.iskSpent;
      for (const f of ORE_FIELDS) t[f] += rec[f];
      t.minerals += rec.minerals;
      for (const n of rec.hulls) t.hulls += n;
    }
    return t;
  }

  function hasReships(corpId) {
    const a = acc.get(corpId);
    if (!a) return false;
    for (let k = 0; k < ECON_HULL_CLASSES; k += 1) if (a[A_RESHIP + k] > 0) return true;
    return false;
  }

  return Object.freeze({ note, settle, upkeep, totalsOf, hasReships,
    drop: (corpId) => acc.delete(corpId),
    pendingIds: () => [...acc.keys()],
    pending: () => acc.size,
    clear: () => acc.clear(),
    approxBytes: () => acc.size * (MEMORY_ESTIMATE.MAP_ENTRY_BYTES + ACC_SIZE * Float64Array.BYTES_PER_ELEMENT) });
}

module.exports = { createCorpEconomy, economyFieldsOf };
