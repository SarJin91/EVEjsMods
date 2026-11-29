"use strict";

const ORGS_TABLE = "lne_aff_orgs";
const PILOTS_TABLE = "lne_aff_pilots";

const ORG_KINDS = Object.freeze(["corporation", "alliance"]);
const ORIGINS = Object.freeze(["faction", "civilian", "free", "capsuleer", "outlaw", "population"]);
const PILOT_ORIGINS = Object.freeze(["population", "character"]);
const RELATIONS = Object.freeze(["MEMBER", "ALIGNED", "NONE"]);
const STATES = Object.freeze({ ORG: Object.freeze(["ACTIVE", "CLOSED"]), PILOT: Object.freeze(["ACTIVE", "RETIRED"]) });

const COUNTER_NAMES = Object.freeze(["created.org", "created.pilot", "existing", "assigned", "assignNoop", "bound",
  "nameTaken", "nameClash", "casConflict", "capRefused", "txFailed", "badSpec", "loadTruncated", "sync.batches",
  "sync.inserted", "sync.updated", "sync.noop", "sync.closed", "sync.retired", "sync.reopened", "sync.reopenRefused",
  "sync.purged", "sync.refPending", "sync.eveIdFixed", "sync.eveIdTaken", "sync.homeMissing", "sync.sourceRefused",
  "sync.sweepRefused", "sync.unnamed", "sync.closedSkipped", "present.passes", "present.sticky", "present.remembered",
  "present.exact", "present.faction", "present.fallback", "present.unregistered", "present.shortfall",
  "present.notReady", "present.badEntry", "present.noName", "stage.commits", "stage.discards", "stage.opFailed",
  "stage.refused", "nameReserved", "nameReserveRefused", "sync.bindOnlySkipped", "sync.bindOnlyHeld",
  "free.closedOpen", "sync.purgedClosed", "stage.empty", "sync.purgeClosedSkipped"]);

const SYNC_SOURCES = Object.freeze(["virtualCorps", "population"]);

const MEMORY_ESTIMATE = Object.freeze({ ORG_VIEW_BYTES: 240, PILOT_VIEW_BYTES: 200, MAP_ENTRY_BYTES: 40,
  SET_ENTRY_BYTES: 24, KEY_CHAR_BYTES: 2, SHARE_ENTRY_BYTES: 64 });

const AFFILIATION_METHODS = Object.freeze(["createOrg", "createPilot", "assign", "bindEve", "chainOf", "membersOf",
  "factionOfRegion", "getStatus", "stop", "importReady", "presentPilots", "presentPilot", "populationWriter",
  "freeCorpsWriter", "revision"]);

const KEY_RE = /^[a-z]{2,4}:/;
const KEY_MIN = 3;
const KEY_MAX = 96;
const NAME_MAX = 64;
const TICKER_MAX = 6;
const DEFAULT_MEMBERS_LIMIT = 64;
const MAX_MEMBERS_LIMIT = 1024;
const MAX_DETAIL_LENGTH = 160;

const INT_KEYS = Object.freeze(["maxPilots", "maxOrgs"]);
const SYNC_INT_KEYS = Object.freeze(["importBatch", "importEveryMs", "resyncEveryMs", "retiredRetentionMs",
  "sweepMaxRetirePermille"]);

function upAffiliationRegistry(db) {
  db.exec(`
    CREATE TABLE ${ORGS_TABLE} (
      org_id          INTEGER PRIMARY KEY AUTOINCREMENT,
      org_key         TEXT    NOT NULL UNIQUE CHECK (length(org_key) BETWEEN 3 AND 96),
      kind            TEXT    NOT NULL CHECK (kind IN ('corporation','alliance')),
      origin          TEXT    NOT NULL CHECK (origin IN ('faction','civilian','free','capsuleer','outlaw','population')),
      name            TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
      name_key        TEXT    CHECK (name_key IS NULL OR length(name_key) BETWEEN 1 AND 64),
      ticker          TEXT    CHECK (ticker IS NULL OR length(ticker) BETWEEN 1 AND 6),
      alliance_org_id INTEGER CHECK (alliance_org_id IS NULL OR alliance_org_id > 0),
      faction_id      INTEGER NOT NULL DEFAULT 0 CHECK (faction_id >= 0),
      relation        TEXT    NOT NULL CHECK (relation IN ('MEMBER','ALIGNED','NONE')),
      home_region_id  INTEGER NOT NULL DEFAULT 0 CHECK (home_region_id >= 0),
      home_system_id  INTEGER NOT NULL DEFAULT 0 CHECK (home_system_id >= 0),
      evejs_id        INTEGER CHECK (evejs_id IS NULL OR evejs_id > 0),
      durable         INTEGER NOT NULL CHECK (durable IN (0,1)),
      state           TEXT    NOT NULL CHECK (state IN ('ACTIVE','CLOSED')),
      created_at      INTEGER NOT NULL CHECK (created_at >= 0),
      updated_at      INTEGER NOT NULL CHECK (updated_at >= 0),
      version         INTEGER NOT NULL CHECK (version >= 1)
    ) STRICT;
    CREATE UNIQUE INDEX lne_aff_orgs_name ON ${ORGS_TABLE} (name_key) WHERE name_key IS NOT NULL;
    CREATE UNIQUE INDEX lne_aff_orgs_evejs ON ${ORGS_TABLE} (kind, evejs_id) WHERE evejs_id IS NOT NULL;

    CREATE TABLE ${PILOTS_TABLE} (
      pilot_id            INTEGER PRIMARY KEY AUTOINCREMENT,
      identity_key        TEXT    NOT NULL UNIQUE CHECK (length(identity_key) BETWEEN 3 AND 96),
      origin              TEXT    NOT NULL CHECK (origin IN ('population','character')),
      name                TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
      name_key            TEXT    CHECK (name_key IS NULL OR length(name_key) BETWEEN 1 AND 64),
      org_id              INTEGER CHECK (org_id IS NULL OR org_id > 0),
      faction_id          INTEGER NOT NULL DEFAULT 0 CHECK (faction_id >= 0),
      relation            TEXT    NOT NULL CHECK (relation IN ('MEMBER','ALIGNED','NONE')),
      home_region_id      INTEGER NOT NULL DEFAULT 0 CHECK (home_region_id >= 0),
      evejs_character_id  INTEGER CHECK (evejs_character_id IS NULL OR evejs_character_id > 0),
      durable             INTEGER NOT NULL CHECK (durable IN (0,1)),
      state               TEXT    NOT NULL CHECK (state IN ('ACTIVE','RETIRED')),
      created_at          INTEGER NOT NULL CHECK (created_at >= 0),
      updated_at          INTEGER NOT NULL CHECK (updated_at >= 0),
      version             INTEGER NOT NULL CHECK (version >= 1)
    ) STRICT;
    CREATE UNIQUE INDEX lne_aff_pilots_name ON ${PILOTS_TABLE} (name_key) WHERE name_key IS NOT NULL;
    CREATE UNIQUE INDEX lne_aff_pilots_evejs ON ${PILOTS_TABLE} (evejs_character_id)
      WHERE evejs_character_id IS NOT NULL;
    CREATE INDEX lne_aff_pilots_org ON ${PILOTS_TABLE} (org_id) WHERE org_id IS NOT NULL;
  `);
}

function nameKeyOf(name) {
  const key = String(name).normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  return key.length >= 1 && key.length <= NAME_MAX ? key : null;
}

function settingsOf(config) {
  const a = config && config.affiliation;
  if (!a || typeof a !== "object") return { ok: false, detail: "affiliation section missing" };
  if (typeof a.enabled !== "boolean") return { ok: false, detail: "enabled is not a boolean" };
  for (const key of INT_KEYS) {
    if (!Number.isSafeInteger(a[key]) || a[key] < 1) return { ok: false, detail: `${key} is not a positive integer` };
  }
  if (!Number.isSafeInteger(a.presentTtlMs) || a.presentTtlMs < 1) {
    return { ok: false, detail: "presentTtlMs is not a positive integer" };
  }
  if (!Number.isSafeInteger(a.presentMemory) || a.presentMemory < 0) {
    return { ok: false, detail: "presentMemory is not a non-negative integer" };
  }
  const base = { enabled: a.enabled, maxPilots: a.maxPilots, maxOrgs: a.maxOrgs, presentTtlMs: a.presentTtlMs,
    presentMemory: a.presentMemory };
  if (a.importEnabled === undefined || a.importEnabled === false) {
    return { ok: true, settings: Object.freeze({ ...base, importEnabled: false }) };
  }
  if (a.importEnabled !== true) return { ok: false, detail: "importEnabled is not a boolean" };
  for (const key of SYNC_INT_KEYS) {
    if (!Number.isSafeInteger(a[key]) || a[key] < 1) return { ok: false, detail: `${key} is not a positive integer` };
  }
  if (a.sweepMaxRetirePermille > 1000) return { ok: false, detail: "sweepMaxRetirePermille is above 1000" };
  if (!Number.isSafeInteger(a.closedRetentionMs) || a.closedRetentionMs < 0) {
    return { ok: false, detail: "closedRetentionMs is not a non-negative integer" };
  }
  const p = config.persistence;
  const txRows = p && Number.isSafeInteger(p.maxRowsPerTransaction) && p.maxRowsPerTransaction > 0
    ? p.maxRowsPerTransaction : a.importBatch;
  const fc = config.freeCorps;
  const sync = Object.freeze({ importBatch: Math.min(a.importBatch, txRows), importEveryMs: a.importEveryMs,
    resyncEveryMs: a.resyncEveryMs, retiredRetentionMs: a.retiredRetentionMs, closedRetentionMs: a.closedRetentionMs,
    sweepMaxRetirePermille: a.sweepMaxRetirePermille, importBatchClamped: a.importBatch > txRows ? a.importBatch : 0,
    freeBindOnly: Boolean(fc && fc.enabled === true && fc.registryWrite === true) });
  return { ok: true, settings: Object.freeze({ ...base, importEnabled: true, sync }) };
}

module.exports = { ORGS_TABLE, PILOTS_TABLE, ORG_KINDS, ORIGINS, PILOT_ORIGINS, RELATIONS, STATES, COUNTER_NAMES,
  AFFILIATION_METHODS, SYNC_SOURCES, MEMORY_ESTIMATE, KEY_RE, KEY_MIN, KEY_MAX, NAME_MAX, TICKER_MAX,
  DEFAULT_MEMBERS_LIMIT, MAX_MEMBERS_LIMIT, MAX_DETAIL_LENGTH, upAffiliationRegistry, nameKeyOf, settingsOf };
