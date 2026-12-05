"use strict";

const TABLE = "world_pop_identities";
const OWNER_KIND = "population";
const BINDING_KIND = Object.freeze({ CORP: "corp", ALLIANCE: "alliance" });
const BINDING_STATE = Object.freeze({ PENDING: "PENDING", LINKED: "LINKED", REFUSED: "REFUSED",
  RELEASED: "RELEASED" });
const REASON_MAX = 64;

const IDENTITY_DEFAULTS = Object.freeze({ enabled: false, minMembers: 150, maxIdentities: 40, characters: 5,
  intervalMs: 60000, recheckMs: 30000, maxOpsPerTick: 4, retentionMs: 604800000, fallbackFactionId: 500001 });

const DDL = `
CREATE TABLE ${TABLE} (
  binding_id     INTEGER PRIMARY KEY AUTOINCREMENT,
  kind           TEXT    NOT NULL CHECK (kind IN ('corp', 'alliance')),
  pop_id         INTEGER NOT NULL CHECK (pop_id > 0),
  pop_founded_at INTEGER NOT NULL CHECK (pop_founded_at >= 0),
  state          TEXT    NOT NULL CHECK (state IN ('PENDING', 'LINKED', 'REFUSED', 'RELEASED')),
  evejs_id       INTEGER CHECK (evejs_id IS NULL OR evejs_id > 0),
  reason         TEXT    CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 64),
  drained        INTEGER NOT NULL DEFAULT 0 CHECK (drained IN (0, 1)),
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  version        INTEGER NOT NULL CHECK (version >= 1)
) STRICT;
CREATE UNIQUE INDEX world_pop_identities_live ON ${TABLE} (kind, pop_id)
  WHERE state IN ('PENDING', 'LINKED');
CREATE INDEX world_pop_identities_reuse ON ${TABLE} (binding_id)
  WHERE state = 'RELEASED' AND drained = 0;
`;

function upPopulationIdentities(db) {
  db.exec(DDL);
}

function identitySettingsOf(C) {
  const raw = C && C.identity && typeof C.identity === "object" ? C.identity : {};
  const out = {};
  for (const [k, def] of Object.entries(IDENTITY_DEFAULTS)) {
    const v = raw[k];
    out[k] = typeof def === "boolean" ? v === true : Number.isSafeInteger(v) ? v : def;
  }
  return Object.freeze(out);
}

module.exports = { TABLE, OWNER_KIND, BINDING_KIND, BINDING_STATE, REASON_MAX, IDENTITY_DEFAULTS,
  upPopulationIdentities, identitySettingsOf };
