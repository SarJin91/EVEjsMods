"use strict";

const CONSUMER = "stationGuests";
const PATHS = Object.freeze({ station: "services/station/stationService", guests: "services/_shared/guestLists" });
const CLASS_EXPORT = "StationService";
const METHOD = "Handle_GetGuests";
const MARK = Symbol.for("livingNewEden.stationGuests.wrapped");
const MAX_DETAIL = 120;
const ERROR_METRIC = "population.stationGuestErrors";

const counters = { calls: 0, appended: 0, skippedPresent: 0, skippedUnknown: 0, errors: 0 };
let provider = null;
let describe = null;
let wireList = null;
let telemetry = null;

const isPositiveInt = (v) => Number.isSafeInteger(v) && v > 0;
const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL);

function stationIdOf(session) {
  const id = Number((session && (session.stationid || session.stationID)) || 0);
  return isPositiveInt(id) ? id : 0;
}

function isGuestList(result) {
  return Boolean(result) && typeof result === "object" && result.type === "list" && Array.isArray(result.items);
}

function presentIdsOf(items) {
  const out = new Set();
  for (const item of items) {
    const tuple = item && Array.isArray(item.items) ? item.items : null;
    if (tuple && isPositiveInt(tuple[0])) out.add(tuple[0]);
  }
  return out;
}

function extraGuests(stationId, present) {
  const ids = provider(stationId);
  if (!Array.isArray(ids)) return [];
  const out = [];
  for (const id of ids) {
    if (!isPositiveInt(id)) {
      counters.skippedUnknown += 1;
      continue;
    }
    if (present.has(id)) {
      counters.skippedPresent += 1;
      continue;
    }
    const d = describe(id);
    if (!d || d.ok !== true || !isPositiveInt(d.corporationId)) {
      counters.skippedUnknown += 1;
      continue;
    }
    present.add(id);
    out.push(wireList([id, d.corporationId, isPositiveInt(d.allianceId) ? d.allianceId : null, null]));
  }
  return out;
}

function countError() {
  if (!telemetry || typeof telemetry.count !== "function") return false;
  try {
    return telemetry.count(ERROR_METRIC, 1) !== false;
  } catch (_err) {
    return false;
  }
}

function wrapGetGuests(original) {
  const wrapped = function stationGuestsGetGuests(args, session) {
    const result = original.apply(this, arguments);
    if (provider === null || describe === null || wireList === null) return result;
    try {
      const stationId = stationIdOf(session);
      if (stationId === 0 || !isGuestList(result)) return result;
      counters.calls += 1;
      const extra = extraGuests(stationId, presentIdsOf(result.items));
      if (extra.length === 0) return result;
      counters.appended += extra.length;
      return { ...result, items: [...result.items, ...extra] };
    } catch (_err) {
      counters.errors += 1;
      countError();
      return result;
    }
  };
  Object.defineProperty(wrapped, MARK, { value: true });
  return wrapped;
}

function installStationGuests(deps) {
  const spec = deps || {};
  if (typeof spec.guestsFor !== "function" || typeof spec.describeCharacter !== "function"
    || typeof spec.requireGame !== "function") {
    return { ok: false, reason: "BAD_INPUT" };
  }
  let proto;
  let buildGuestWireList;
  try {
    const station = spec.requireGame(PATHS.station);
    const guests = spec.requireGame(PATHS.guests);
    const cls = station && station.ok === true && station.exports ? station.exports[CLASS_EXPORT] : null;
    proto = cls && cls.prototype;
    buildGuestWireList = guests && guests.ok === true && guests.exports ? guests.exports.buildGuestWireList : null;
  } catch (err) {
    return { ok: false, reason: "SEAM_UNAVAILABLE", detail: messageOf(err) };
  }
  if (!proto || typeof proto[METHOD] !== "function") {
    return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${PATHS.station}.${CLASS_EXPORT}.${METHOD}` };
  }
  if (typeof buildGuestWireList !== "function") {
    return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${PATHS.guests}.buildGuestWireList` };
  }
  const attach = () => {
    provider = spec.guestsFor;
    describe = spec.describeCharacter;
    wireList = buildGuestWireList;
    telemetry = spec.telemetry || null;
  };
  if (proto[METHOD][MARK] === true) {
    attach();
    return { ok: true, alreadyInstalled: true };
  }
  const desc = Object.getOwnPropertyDescriptor(proto, METHOD);
  if (Object.isFrozen(proto) || !desc || (!desc.writable && typeof desc.set !== "function")) {
    return { ok: false, reason: "NOT_WRITABLE" };
  }
  try {
    proto[METHOD] = wrapGetGuests(proto[METHOD]);
  } catch (err) {
    return { ok: false, reason: "NOT_WRITABLE", detail: messageOf(err) };
  }
  attach();
  return { ok: true, alreadyInstalled: false };
}

function clearStationGuests() {
  provider = null;
  describe = null;
  wireList = null;
  telemetry = null;
  return { ok: true };
}

function getState() {
  return { attached: provider !== null, ...counters };
}

function _resetForTest() {
  clearStationGuests();
  for (const k of Object.keys(counters)) counters[k] = 0;
}

module.exports = { CONSUMER, PATHS, ERROR_METRIC, CLASS_EXPORT, METHOD, MARK, installStationGuests,
  clearStationGuests, getState, wrapGetGuests, _resetForTest };
