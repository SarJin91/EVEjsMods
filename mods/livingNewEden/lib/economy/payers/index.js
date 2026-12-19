"use strict";

const R = require("./resolve");
const { createLedgerPort } = require("./ledgerPort");
const { CAPSULEER_FACTION_ID } = require("../../strategy/data/capsuleers");

const PAYER_OFF = Object.freeze({ ok: false, reason: "PAYER_OFF" });
const NO_PAYER = Object.freeze({ ok: true, payer: Object.freeze({ kind: R.KIND_NONE, id: 0 }) });

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isFleetId = (v) => typeof v === "string" && v !== "";

function memo(make) {
  let value;
  let made = false;
  return () => {
    if (!made) {
      value = make();
      made = true;
    }
    return value;
  };
}

function createPayers(deps) {
  const d = deps || {};
  const P = d.config && d.config.payers;
  const enabled = Boolean(P) && P.enabled === true;
  const port = createLedgerPort({ journal: d.journal, getTreasury: d.getTreasury,
    getCapsuleerCorps: d.getCapsuleerCorps, getFreeCorps: d.getFreeCorps });
  const getTrips = typeof d.getCapsuleerTrips === "function" ? d.getCapsuleerTrips : () => null;
  const counters = { resolved: 0, unresolved: 0, debits: 0, noFunds: 0, refunds: 0 };

  const allowed = (payer) => enabled || Boolean(payer && payer.kind === R.KIND_FACTION);

  function resolveFleetPayerInTx(tx, subject) {
    const s = subject || {};
    if (!isId(s.factionId)) return { ok: false, reason: "PAYER_UNKNOWN" };
    if (!enabled || s.factionId !== CAPSULEER_FACTION_ID) return R.resolvePayer({ factionId: s.factionId });
    if (!isFleetId(s.fleetId)) return NO_PAYER;
    const trips = getTrips();
    if (!trips || typeof trips.findOpenByFleet !== "function") return NO_PAYER;
    const r = trips.findOpenByFleet(tx, s.fleetId);
    if (!r || r.ok !== true) return r || { ok: false, reason: "PAYER_READ_FAILED" };
    if (!r.trip) {
      counters.unresolved += 1;
      return NO_PAYER;
    }
    counters.resolved += 1;
    return R.resolvePayer({ ownerKind: R.KIND_CAPSULEER, ownerId: r.trip.corpSlot });
  }

  function debitInTx(tx, payer, move, key) {
    if (!allowed(payer)) return PAYER_OFF;
    const r = port.debitInTx(tx, payer, move, key);
    if (r.ok === true && r.duplicate !== true) counters.debits += 1;
    else if (r.ok !== true && r.reason === "NO_FUNDS") counters.noFunds += 1;
    return r;
  }

  function refundInTx(tx, payer, move, chargeKey, refundKey) {
    if (!allowed(payer)) return PAYER_OFF;
    const r = port.refundInTx(tx, payer, move, chargeKey, refundKey);
    if (r.ok === true && r.duplicate !== true) counters.refunds += 1;
    return r;
  }

  return Object.freeze({
    enabled,
    resolvePayer: R.resolvePayer,
    resolveFleetPayerInTx,
    debitInTx,
    refundInTx,
    creditInTx: (tx, payer, move, key) => (allowed(payer) ? port.creditInTx(tx, payer, move, key) : PAYER_OFF),
    readInTx: (tx, payer, at) => (allowed(payer) ? port.readInTx(tx, payer, at) : PAYER_OFF),
    readChargeInDb: (db, payer, key) => (allowed(payer) ? port.readChargeInDb(db, payer, key) : PAYER_OFF),
    getStatus: () => Object.freeze({ enabled, ...counters }),
  });
}

function startPayers(deps) {
  const d = deps || {};
  return createPayers({ config: d.config, journal: d.journal, getTreasury: d.getTreasury,
    getCapsuleerCorps: d.getCapsuleerCorps || memo(() => require("../../strategy/capsuleers/corpRepository")
      .createCorpRepository()),
    getCapsuleerTrips: d.getCapsuleerTrips || memo(() => (d.journal && d.clock
      ? require("../../strategy/capsuleers/tripRepository").createTripRepository({ journal: d.journal,
        clock: d.clock }) : null)),
    getFreeCorps: d.getFreeCorps || memo(() => require("../../freeCorps/repository").createFreeCorpRepository()) });
}

module.exports = { createPayers, startPayers, resolvePayer: R.resolvePayer, KINDS: R.KINDS };
