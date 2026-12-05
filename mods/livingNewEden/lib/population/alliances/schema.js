"use strict";

const ALLIANCES_TABLE = "world_npc_alliances";
const RELATIONS_TABLE = "world_npc_alliance_relations";

const ALLIANCE_STATE = Object.freeze({ ACTIVE: 1, DISSOLVED: 2 });
const RELATION = Object.freeze({ NEUTRAL: 0, NAP: 1, WAR: 2 });
const RELATION_NAMES = Object.freeze(["NEUTRAL", "NAP", "WAR"]);

const ALLIANCE_REC_BYTES = 2048;
const RELATION_ENTRY_BYTES = 96;

const ESCROW_HULL_CLASSES = 5;
const FACTION_ITEM_ROWS = 28;

function parseEscrowHulls(text) {
  const out = new Array(ESCROW_HULL_CLASSES).fill(0);
  const parts = typeof text === "string" ? text.split(",") : Array.isArray(text) ? text : [];
  if (parts.length !== ESCROW_HULL_CLASSES) return out;
  for (let k = 0; k < ESCROW_HULL_CLASSES; k += 1) {
    const n = Math.floor(Number(parts[k]));
    out[k] = Number.isSafeInteger(n) && n > 0 ? n : 0;
  }
  return out;
}

const escrowHullsText = (hulls) => parseEscrowHulls(hulls).join(",");

const ALLIANCE_DEFAULTS = Object.freeze({ maxAlliances: 20, corpsPerAllianceMax: 40, minCorps: 2,
  founderMinMembers: 20, foundingIntervalMs: 3600000, foundScanPerPass: 64, reviewMs: 3600000,
  maxAlliancesPerPass: 2, scanPerReview: 256, recruitsPerReview: 2, leavePermille: 20, joinMaxDistance: 40,
  leaveMinDistance: 60, nearRegionHops: 1, dissolveAfterMs: 86400000, retentionMs: 604800000,
  flushRowsPerSlice: 20, taxPermille: 100, upkeepIskPerCorp: 20000, relationsMax: 6, warsMax: 2,
  relationDwellMs: 86400000, relationChangesPerReview: 1, napMaxDistance: 30, napPermille: 100,
  warMinDistance: 70, warPermille: 50, warSizeRatioPermille: 3000, warMinMs: 21600000, warMaxMs: 259200000,
  peacePermille: 100, maxNameAttempts: 8 });

const PERMILLE_KEYS = Object.freeze(["leavePermille", "taxPermille", "napPermille", "warPermille", "peacePermille"]);
const POSITIVE_KEYS = Object.freeze(["corpsPerAllianceMax", "minCorps", "founderMinMembers", "foundingIntervalMs",
  "foundScanPerPass", "reviewMs", "maxAlliancesPerPass", "scanPerReview", "flushRowsPerSlice", "maxNameAttempts"]);
const WAR_SIZE_RATIO_MIN = 1000;

const intOr = (v, def) => (Number.isSafeInteger(v) && v >= 0 ? v : def);

function alliancesSettingsOf(P) {
  const A = P && P.alliances && typeof P.alliances === "object" ? P.alliances : {};
  const out = { enabled: A.enabled === true };
  for (const [k, def] of Object.entries(ALLIANCE_DEFAULTS)) out[k] = intOr(A[k], def);
  for (const k of PERMILLE_KEYS) out[k] = Math.min(1000, out[k]);
  for (const k of POSITIVE_KEYS) if (out[k] < 1) out[k] = ALLIANCE_DEFAULTS[k];
  out.warsMax = Math.min(out.warsMax, out.relationsMax);
  out.leaveMinDistance = Math.max(out.leaveMinDistance, out.joinMaxDistance);
  out.warSizeRatioPermille = Math.max(WAR_SIZE_RATIO_MIN, out.warSizeRatioPermille);
  out.identity = Object.freeze({ enabled: Boolean(A.identity) && A.identity.enabled === true });
  return Object.freeze(out);
}

const DDL = `
CREATE TABLE world_npc_alliances (
  alliance_id      INTEGER PRIMARY KEY CHECK (alliance_id > 0),
  name             TEXT    NOT NULL COLLATE NOCASE UNIQUE CHECK (length(name) BETWEEN 1 AND 50),
  ticker           TEXT    NOT NULL CHECK (length(ticker) BETWEEN 2 AND 5),
  state            INTEGER NOT NULL CHECK (state IN (1, 2)),
  executor_corp_id INTEGER NOT NULL CHECK (executor_corp_id >= 0),
  profile          INTEGER NOT NULL CHECK (profile >= 0),
  corps            INTEGER NOT NULL CHECK (corps >= 0),
  pilots           INTEGER NOT NULL CHECK (pilots >= 0),
  seq              INTEGER NOT NULL CHECK (seq >= 0),
  founded_at       INTEGER NOT NULL CHECK (founded_at >= 0),
  next_at          INTEGER NOT NULL CHECK (next_at >= 0),
  low_since        INTEGER NOT NULL DEFAULT 0 CHECK (low_since >= 0),
  ended_at         INTEGER NOT NULL DEFAULT 0 CHECK (ended_at >= 0),
  rel_changed_at   INTEGER NOT NULL DEFAULT 0 CHECK (rel_changed_at >= 0),
  isk              INTEGER NOT NULL DEFAULT 0 CHECK (isk >= 0),
  isk_received     INTEGER NOT NULL DEFAULT 0 CHECK (isk_received >= 0),
  isk_spent        INTEGER NOT NULL DEFAULT 0 CHECK (isk_spent >= 0),
  version          INTEGER NOT NULL CHECK (version >= 1)
) STRICT;
CREATE TABLE world_npc_alliance_relations (
  a       INTEGER NOT NULL CHECK (a > 0),
  b       INTEGER NOT NULL CHECK (b > a),
  state   INTEGER NOT NULL CHECK (state IN (1, 2)),
  since   INTEGER NOT NULL CHECK (since >= 0),
  version INTEGER NOT NULL CHECK (version >= 1),
  PRIMARY KEY (a, b)
) STRICT, WITHOUT ROWID;
ALTER TABLE world_npc_corps ADD COLUMN alliance_id INTEGER NOT NULL DEFAULT 0 CHECK (alliance_id >= 0);
ALTER TABLE world_npc_corps ADD COLUMN isk_to_alliance INTEGER NOT NULL DEFAULT 0 CHECK (isk_to_alliance >= 0);
`;

function upPopulationAlliances(db) {
  db.exec(DDL);
}

module.exports = { ALLIANCES_TABLE, RELATIONS_TABLE, ALLIANCE_STATE, RELATION, RELATION_NAMES, ALLIANCE_REC_BYTES,
  RELATION_ENTRY_BYTES, ALLIANCE_DEFAULTS, alliancesSettingsOf, upPopulationAlliances, ESCROW_HULL_CLASSES,
  FACTION_ITEM_ROWS, parseEscrowHulls, escrowHullsText };
