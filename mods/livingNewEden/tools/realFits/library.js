"use strict";

const fs = require("node:fs");
const crypto = require("node:crypto");

const isPositiveInt = (v) => Number.isSafeInteger(v) && v > 0;

function normalizeEntry(entry) {
  if (!Array.isArray(entry) || entry.length !== 3) return null;
  const [typeId, flagId, qty] = entry;
  if (!isPositiveInt(typeId) || !isPositiveInt(flagId) || !isPositiveInt(qty)) return null;
  return [typeId, flagId, qty];
}

function normalizeRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (!isPositiveInt(raw.shipTypeID) || !Array.isArray(raw.fitData) || raw.fitData.length === 0) return null;
  const fitData = [];
  for (const entry of raw.fitData) {
    const normalized = normalizeEntry(entry);
    if (!normalized) return null;
    fitData.push(normalized);
  }
  const source = raw.source && typeof raw.source === "object" ? raw.source : {};
  return {
    shipTypeId: raw.shipTypeID,
    groupName: typeof raw.groupName === "string" ? raw.groupName : "",
    killmailId: isPositiveInt(source.killmail_id) ? source.killmail_id : 0,
    killmailTime: typeof source.killmail_time === "string" ? source.killmail_time : "",
    fitData,
  };
}

function normalizeLibrary(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.records)) {
    return { ok: false, reason: "LIBRARY_INVALID", detail: "records array missing" };
  }
  if (!isPositiveInt(raw.sdeBuild)) return { ok: false, reason: "LIBRARY_INVALID", detail: "sdeBuild missing" };
  const records = [];
  let okCount = 0;
  let invalid = 0;
  for (const row of raw.records) {
    if (!row || row.status !== "ok") continue;
    okCount += 1;
    const record = normalizeRecord(row);
    if (record) records.push(record);
    else invalid += 1;
  }
  return {
    ok: true,
    header: {
      tool: typeof raw.tool === "string" ? raw.tool : "",
      generatedAt: typeof raw.generatedAt === "string" ? raw.generatedAt : "",
      sdeBuild: raw.sdeBuild,
      sdeReleaseDate: typeof raw.sdeReleaseDate === "string" ? raw.sdeReleaseDate : "",
    },
    records,
    stats: { records: raw.records.length, ok: okCount, invalid },
  };
}

function readLibrary(file) {
  const buffer = fs.readFileSync(file);
  const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
  let raw;
  try {
    raw = JSON.parse(buffer.toString("utf8"));
  } catch (err) {
    return { ok: false, reason: "LIBRARY_INVALID", detail: `not JSON: ${err.message}` };
  }
  const result = normalizeLibrary(raw);
  return result.ok ? { ...result, sha256 } : result;
}

module.exports = { readLibrary, normalizeLibrary, normalizeRecord };
