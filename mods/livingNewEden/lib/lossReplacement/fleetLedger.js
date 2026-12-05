"use strict";

const { CAPSULEER_FACTION_ID } = require("../strategy/data/capsuleers");
const { ACTOR, DAY_MS, MAX_ISK } = require("./schema");
const { addRowsInTx } = require("./ledgerRepository");

const isAmount = (v) => Number.isSafeInteger(v) && v >= 0;

function createFleetLedger(deps) {
  const { hullValues, bump } = deps || {};
  if (!hullValues || typeof hullValues.valueOf !== "function") throw new TypeError("createFleetLedger: hullValues");
  const getGraph = deps && typeof deps.getGraph === "function" ? deps.getGraph : () => null;
  const tally = typeof bump === "function" ? bump : () => {};
  const onCapsuleerLoss = deps && typeof deps.onCapsuleerLoss === "function" ? deps.onCapsuleerLoss : null;

  function regionOf(systemId) {
    try {
      const graph = getGraph();
      const sys = graph && typeof graph.getSystem === "function" ? graph.getSystem(systemId) : null;
      return sys && Number.isSafeInteger(sys.regionId) && sys.regionId > 0 ? sys.regionId : 0;
    } catch (_err) {
      return 0;
    }
  }

  function baseOf(ev) {
    if (!ev || typeof ev !== "object" || !isAmount(ev.at)) return null;
    return { day: Math.floor(ev.at / DAY_MS),
      actor: ev.factionId === CAPSULEER_FACTION_ID ? ACTOR.CAPSULEERS : ACTOR.FACTION,
      regionId: regionOf(ev.systemId) };
  }

  function onLoss(db, ev) {
    const base = baseOf(ev);
    if (!base || !Array.isArray(ev.losses)) return { ok: false, reason: "LOSS_REPLACEMENT_INVALID_INPUT" };
    const byHull = new Map();
    let ships = 0;
    let unvalued = 0;
    for (const entry of ev.losses) {
      if (!entry || !isAmount(entry.count) || entry.count === 0) continue;
      const row = byHull.get(entry.hullGroup) || { ...base, hull: entry.hullGroup, lost: 0, lostIsk: 0 };
      const value = hullValues.valueOf(entry.hullGroup);
      if (value === null) unvalued += 1;
      row.lost += entry.count;
      row.lostIsk = Math.min(row.lostIsk + entry.count * (value === null ? 0 : value), MAX_ISK);
      byHull.set(entry.hullGroup, row);
      ships += entry.count;
    }
    const written = addRowsInTx(db, [...byHull.values()], ev.at);
    if (!written.ok) return written;
    if (onCapsuleerLoss && ev.factionId === CAPSULEER_FACTION_ID) {
      const insured = onCapsuleerLoss(db, ev);
      if (!insured || insured.ok !== true) return insured || { ok: false, reason: "LOSS_REPLACEMENT_INSURANCE_FAILED" };
    }
    tally("fleetLosses", 1);
    if (ships > 0) tally("fleetLossShips", ships);
    if (unvalued > 0) tally("unvalued", unvalued);
    if (written.rows > 0) tally("ledgerRows", written.rows);
    return { ok: true };
  }

  function onReplenish(db, ev) {
    const base = baseOf(ev);
    if (!base || !Array.isArray(ev.add)) return { ok: false, reason: "LOSS_REPLACEMENT_INVALID_INPUT" };
    const byHull = new Map();
    for (const entry of ev.add) {
      if (!entry || !isAmount(entry.count) || entry.count === 0) continue;
      const row = byHull.get(entry.hullGroup) || { ...base, hull: entry.hullGroup, replaced: 0 };
      row.replaced += entry.count;
      byHull.set(entry.hullGroup, row);
    }
    const written = addRowsInTx(db, [...byHull.values()], ev.at);
    if (!written.ok) return written;
    tally("fleetReplenished", 1);
    if (written.rows > 0) tally("ledgerRows", written.rows);
    return { ok: true };
  }

  return Object.freeze({ onLoss, onReplenish });
}

module.exports = { createFleetLedger };
