"use strict";

const ENTRY_FIELDS = Object.freeze(["itemID", "typeID", "stationID"]);

const ARGUMENT_POSITIONS = Object.freeze({
  Handle_PlaceBuyOrder: Object.freeze([
    /\bstationID = normalizePositiveInteger\(args && args\[0\], 0\)/,
    /\btypeID = normalizePositiveInteger\(args && args\[1\], 0\)/,
    /\bdurationDays = normalizeInteger\(args && args\[6\], 0\)/,
  ]),
  Handle_PlaceMultiSellOrder: Object.freeze([/\bitemList = marshalListToPlainArray\(args && args\[0\]\)/,
    /\bfor \(const rawEntry of itemList\)/, /\bentry = marshalObjectToPlainObject\(rawEntry\)/]),
  Handle_PlacePlexSellOrder: Object.freeze([/\bentry = marshalObjectToPlainObject\(args && args\[0\]\)/]),
});

function readBuyOrderArgs(args, readers) {
  const stationID = readers.normalizePositiveInteger(args && args[0], 0);
  const typeID = readers.normalizePositiveInteger(args && args[1], 0);
  const durationDays = readers.normalizeInteger(args && args[6], 0);
  if (!stationID || !typeID) return { ok: false };
  return { ok: true, stationID, typeID, durationDays };
}

function readSellEntry(raw, readers) {
  const fields = { itemID: 0, typeID: 0, stationID: 0 };
  try {
    const entry = readers.marshalObjectToPlainObject(raw);
    for (const name of ENTRY_FIELDS) fields[name] = readers.normalizePositiveInteger(entry && entry[name], 0);
  } catch (_unreadable) {
    for (const name of ENTRY_FIELDS) fields[name] = 0;
  }
  return { complete: ENTRY_FIELDS.every((name) => fields[name] > 0), fields };
}

function sortEntries(rawEntries, readers) {
  const entries = [];
  const unreadable = [];
  for (const raw of rawEntries) {
    const read = readSellEntry(raw, readers);
    (read.complete ? entries : unreadable).push(read.fields);
  }
  return { ok: true, entries, unreadable };
}

function readSellEntries(args, readers) {
  const list = readers.marshalListToPlainArray(args && args[0]);
  if (list.length === 0) return { ok: false };
  return sortEntries(list, readers);
}

function sellEntryCount(args, readers) {
  try {
    return readers.marshalListToPlainArray(args && args[0]).length;
  } catch (_unreadable) {
    return 0;
  }
}

function readSingleSellEntry(args, readers) {
  if (!Array.isArray(args) || args.length === 0) return { ok: false };
  return sortEntries([args[0]], readers);
}

function argumentDrift(handlerSources, names = Object.keys(ARGUMENT_POSITIONS)) {
  const drifted = [];
  for (const name of names) {
    const patterns = ARGUMENT_POSITIONS[name] || [];
    const source = handlerSources && typeof handlerSources[name] === "string" ? handlerSources[name] : "";
    if (!patterns.every((pattern) => pattern.test(source))) drifted.push(name);
  }
  return drifted;
}

module.exports = { ARGUMENT_POSITIONS, readBuyOrderArgs, readSellEntries, readSingleSellEntry, sellEntryCount,
  argumentDrift };
