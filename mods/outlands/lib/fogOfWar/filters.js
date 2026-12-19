"use strict";

const { positiveInt } = require("./knowledge");

const RULES = Object.freeze({
  GetHistory: Object.freeze({ kind: "rowsBySystem", column: "solarSystemID" }),
  GetIndustryJobsOverLast24Hours: Object.freeze({ kind: "rowsBySystem", column: "solarSystemID" }),
  GetBeaconCount: Object.freeze({ kind: "dictBySystemKey" }),
  GetSolarsystemItems: Object.freeze({ kind: "systemItems", groupColumn: "groupID", systemArg: 0 }),
});

const SOV_SOURCES = Object.freeze(["listCurrentSovData", "listRecentSovActivity"]);
const INCURSION_SOURCES = Object.freeze(["listActiveIncursions"]);

const RECORD_RULES = Object.freeze({
  GetCurrentSovData: Object.freeze({ kind: "sovRows", sources: SOV_SOURCES }),
  GetRecentSovActivity: Object.freeze({ kind: "sovRows", sources: SOV_SOURCES }),
  GetSystemsInIncursions: Object.freeze({ kind: "incursions", sources: INCURSION_SOURCES }),
  GetIncursionGlobalReport: Object.freeze({ kind: "incursions", sources: INCURSION_SOURCES }),
});

function lookup(table, method) {
  return typeof method === "string" && Object.prototype.hasOwnProperty.call(table, method) ? table[method] : null;
}

function ruleFor(method) {
  return lookup(RULES, method);
}

function recordRuleFor(method) {
  return lookup(RECORD_RULES, method);
}

function unmatched(list) {
  return { list, removed: 0, unmatched: true };
}

function keepWhere(list, keep) {
  const kept = list.filter((item) => !Array.isArray(item) || keep(item));
  const removed = list.length - kept.length;
  return { list: removed === 0 ? list : kept, removed, unmatched: false };
}

function columnOf(header, name) {
  return Array.isArray(header) ? header.indexOf(name) : -1;
}

function rowsetResult(rule, header, rows, ctx) {
  if (!rule || !Array.isArray(rows)) return unmatched(rows);
  const known = ctx.known;
  if (rule.kind === "rowsBySystem") {
    const at = columnOf(header, rule.column);
    if (at < 0) return unmatched(rows);
    return keepWhere(rows, (row) => known.has(Number(row[at])));
  }
  if (rule.kind === "systemItems") {
    const at = columnOf(header, rule.groupColumn);
    if (at < 0) return unmatched(rows);
    const args = Array.isArray(ctx.args) ? ctx.args : [];
    const system = positiveInt(Math.trunc(Number(args[rule.systemArg])));
    if (system > 0 && known.has(system)) return { list: rows, removed: 0, unmatched: false };
    const keepGroups = ctx.keepGroupIds;
    return keepWhere(rows, (row) => keepGroups.has(Number(row[at])));
  }
  return unmatched(rows);
}

function filterRowset(rule, header, rows, ctx) {
  const result = rowsetResult(rule, header, rows, ctx);
  return { rows: result.list, removed: result.removed, unmatched: result.unmatched };
}

function filterDict(rule, entries, ctx) {
  if (!rule || rule.kind !== "dictBySystemKey" || !Array.isArray(entries)) {
    return { entries, removed: 0, unmatched: true };
  }
  const result = keepWhere(entries, (entry) => ctx.known.has(Number(entry[0])));
  return { entries: result.list, removed: result.removed, unmatched: false };
}

function systemIdOf(entry) {
  if (typeof entry === "number") return positiveInt(entry);
  return entry !== null && typeof entry === "object" ? positiveInt(entry.locationID || entry.solarSystemID) : 0;
}

function incursionSystems(incursion) {
  if (incursion === null || typeof incursion !== "object") return [];
  const out = [];
  const staging = positiveInt(incursion.stagingSolarSystemID || incursion.solarSystemID);
  if (staging > 0) out.push(staging);
  for (const key of ["systems", "systemRows"]) {
    const list = incursion[key];
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const id = systemIdOf(entry);
      if (id > 0) out.push(id);
    }
  }
  return out;
}

function sovRecordKept(record, known) {
  const system = record !== null && typeof record === "object" ? positiveInt(record.solarSystemID) : 0;
  return system === 0 || known.has(system);
}

function filterRecords(rule, records, ctx) {
  if (!rule || !Array.isArray(records)) return { records, removed: 0, unmatched: true };
  const known = ctx.known;
  let keep = null;
  if (rule.kind === "sovRows") keep = (record) => sovRecordKept(record, known);
  if (rule.kind === "incursions") keep = (incursion) => incursionSystems(incursion).some((id) => known.has(id));
  if (keep === null) return { records, removed: 0, unmatched: true };
  const kept = records.filter(keep);
  const removed = records.length - kept.length;
  return { records: removed === 0 ? records : kept, removed, unmatched: false };
}

module.exports = { RULES, RECORD_RULES, ruleFor, recordRuleFor, filterRowset, filterDict, filterRecords,
  incursionSystems };
