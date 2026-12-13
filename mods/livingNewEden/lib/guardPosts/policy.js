"use strict";

const S = require("./schema");
const { HULL_GROUPS, CAPITAL_HULL_GROUPS } = require("../fleets/schema");
const { shipsOf, compositionOf, capitalPriceOf, priceOfGroups, needsFleet } = require("../strategy/ai/guardPostSpec");

const SPEC_VERSION = 1;
const HOUR_MS = 3600000;
const PCT = 100;
const SETTLED_FLEET_STATES = Object.freeze(["IDLE", "MATERIALIZED"]);
const GONE_FLEET_STATES = Object.freeze(["DESTROYED"]);

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function validGroups(list, capital) {
  return Array.isArray(list) && new Set(list).size === list.length
    && list.every((g) => (capital ? CAPITAL_HULL_GROUPS.includes(g) : HULL_GROUPS.includes(g)));
}

function normalizeSpec(raw) {
  if (!isPlain(raw) || !isPlain(raw.template)) return null;
  const groups = Object.keys(raw.template).sort();
  if (groups.length === 0 || groups.some((g) => !HULL_GROUPS.includes(g) || CAPITAL_HULL_GROUPS.includes(g)
    || !isId(raw.template[g]))) return null;
  const capitals = Array.isArray(raw.capitals) ? raw.capitals : [];
  const prepaid = Array.isArray(raw.prepaid) ? raw.prepaid : [];
  if (!validGroups(capitals, true) || !validGroups(prepaid, true) || prepaid.some((g) => !capitals.includes(g))) {
    return null;
  }
  if (!isCount(raw.orbitMarginMeters) || !isCount(raw.leashMeters)) return null;
  const prepaidIsk = raw.prepaidIsk === undefined ? 0 : raw.prepaidIsk;
  if (!isCount(prepaidIsk) || (prepaid.length === 0 && prepaidIsk > 0)) return null;
  return Object.freeze({ v: SPEC_VERSION, template: Object.freeze(Object.fromEntries(groups.map((g) => [g,
    raw.template[g]]))), capitals: Object.freeze([...capitals].sort()), prepaid: Object.freeze([...prepaid].sort()),
  prepaidIsk, orbitMarginMeters: raw.orbitMarginMeters, leashMeters: raw.leashMeters });
}

function encodeSpec(spec) {
  const n = normalizeSpec(spec);
  if (n === null) return null;
  const text = JSON.stringify(n);
  return text.length <= S.MAX_SPEC_BYTES ? text : null;
}

function decodeSpec(text) {
  if (typeof text !== "string") return null;
  try {
    return normalizeSpec(JSON.parse(text));
  } catch (_err) {
    return null;
  }
}

function isWeak(spec, shipCount, lossPct) {
  const total = shipsOf(spec);
  const left = isCount(shipCount) ? shipCount : 0;
  return (total - Math.min(total, left)) * PCT > total * lossPct;
}

function refillMsOf(C) {
  return C.refillHours * HOUR_MS;
}

function decideReconcile(post, fleet, spec, C, now) {
  if (!S.OPEN_STATES.includes(post.state) || post.fleetId === null) return null;
  const refillAfter = isTime(post.refillAfter) ? post.refillAfter : now + refillMsOf(C);
  if (!fleet || GONE_FLEET_STATES.includes(fleet.state) || !(fleet.shipCount > 0)) {
    return { to: S.UNDERSTRENGTH, fleetId: null, refillAfter, released: post.fleetId };
  }
  const weak = isWeak(spec, fleet.shipCount, C.refillLossPct);
  if (weak) {
    if (post.state === S.UNDERSTRENGTH && isTime(post.refillAfter)) return null;
    return { to: S.UNDERSTRENGTH, fleetId: post.fleetId, refillAfter, released: null };
  }
  if (post.state !== S.HELD && fleet.systemId === post.systemId && SETTLED_FLEET_STATES.includes(fleet.state)) {
    return { to: S.HELD, fleetId: post.fleetId, refillAfter: null, released: null };
  }
  return null;
}

module.exports = { SPEC_VERSION, SETTLED_FLEET_STATES, normalizeSpec, encodeSpec, decodeSpec, shipsOf, compositionOf,
  capitalPriceOf, priceOfGroups, isWeak, refillMsOf, needsFleet, decideReconcile };
