"use strict";

const { createHash } = require("node:crypto");
const path = require("node:path");

const CLIENT_DATA_FORMAT = 1;
const FILE_NAME = "client-data.json";
const RECORD_SCHEMA = 1;
const CODE_PREFIX = "ct-";
const CODE_LENGTH = 8;
const FINGERPRINT_HEADER = "customTypes-client-data\nformat:";

function compareCodeUnits(left, right) {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function describe(entries, format = CLIENT_DATA_FORMAT) {
  const packs = (entries || []).map((entry) => ({
    file: String(entry.file),
    packID: entry.pack && typeof entry.pack.packID === "string" ? entry.pack.packID : null,
    sha256: typeof entry.sha256 === "string" && entry.sha256 !== "" ? entry.sha256 : null,
  })).sort((left, right) => compareCodeUnits(left.file, right.file));
  if (packs.some((pack) => pack.sha256 === null)) return { fingerprint: null, code: null, format, packs };
  const text = `${FINGERPRINT_HEADER}${format}\n${packs.map((pack) => `${pack.file}:${pack.sha256}\n`).join("")}`;
  const fingerprint = createHash("sha256").update(text, "utf8").digest("hex");
  return { fingerprint, code: CODE_PREFIX + fingerprint.slice(0, CODE_LENGTH), format, packs };
}

function packChanges(storedPacks, currentPacks) {
  const before = new Map(storedPacks.map((pack) => [String(pack && pack.packID), pack && pack.sha256]));
  const after = new Map(currentPacks.map((pack) => [String(pack.packID), pack.sha256]));
  const sorted = (values) => values.sort(compareCodeUnits);
  return {
    added: sorted([...after.keys()].filter((packID) => !before.has(packID))),
    removed: sorted([...before.keys()].filter((packID) => !after.has(packID))),
    changed: sorted([...after.keys()].filter((packID) => before.has(packID) && before.get(packID) !== after.get(packID))),
  };
}

function isRecord(value) {
  return isPlainObject(value) && value.schema === RECORD_SCHEMA && typeof value.fingerprint === "string"
    && typeof value.code === "string" && Array.isArray(value.packs);
}

function recordOf(described, changedAt, previous) {
  return {
    schema: RECORD_SCHEMA,
    fingerprint: described.fingerprint,
    code: described.code,
    format: described.format,
    packs: described.packs,
    changedAt,
    previous,
  };
}

function removeQuietly(fs, filePath) {
  try {
    fs.rmSync(filePath, { force: true });
    return true;
  } catch (_error) {
    return false;
  }
}

function reconcile(dataDir, described, { fs = require("node:fs"), now = () => new Date(), pid = process.pid } = {}) {
  const filePath = path.join(dataDir, FILE_NAME);
  let stored = null;
  let unreadable = false;
  try {
    const parsed = JSON.parse(String(fs.readFileSync(filePath, "utf8")));
    if (isRecord(parsed)) stored = parsed;
    else unreadable = true;
  } catch (error) {
    if (error instanceof SyntaxError) {
      unreadable = true;
    } else if (!error || error.code !== "ENOENT") {
      return { ok: false, reason: "READ_FAILED", detail: String(error && error.message), record: recordOf(described, null, null) };
    }
  }
  if (stored && stored.fingerprint === described.fingerprint) {
    return { ok: true, changed: false, first: false, unreadable: false, record: stored };
  }
  const first = stored === null;
  const previous = first ? null : {
    code: stored.code,
    format: stored.format,
    ...packChanges(stored.packs, described.packs),
  };
  const record = recordOf(described, first ? null : now().toISOString(), previous);
  const tmpPath = path.join(dataDir, `${FILE_NAME}.${pid}.tmp`);
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(tmpPath, `${JSON.stringify(record, null, 2)}\n`);
    fs.renameSync(tmpPath, filePath);
  } catch (error) {
    removeQuietly(fs, tmpPath);
    return { ok: false, reason: "WRITE_FAILED", detail: String(error && error.message), first, unreadable, record };
  }
  return { ok: true, changed: !first, first, unreadable, record };
}

module.exports = {
  CLIENT_DATA_FORMAT,
  CODE_LENGTH,
  CODE_PREFIX,
  FILE_NAME,
  FINGERPRINT_HEADER,
  describe,
  packChanges,
  reconcile,
};
