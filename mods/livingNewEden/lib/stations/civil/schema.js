"use strict";

const { STRUCTURE_TYPE_IDS } = require("../data/structureTypes");

const TABLE_NAME = "world_civil_structures";
const VIEW_ID = "civil-structures";
const AGGREGATE = "civil_structure";
const EVENT_BOOTSTRAP = "CIVIL_BOOTSTRAP";
const TELEMETRY_PREFIX = "civilStructures";

const ANCHORING = "ANCHORING";
const ONLINE = "ONLINE";
const DESTROYED = "DESTROYED";
const STATES = Object.freeze([ANCHORING, ONLINE, DESTROYED]);
const LIVE_STATES = Object.freeze([ANCHORING, ONLINE]);

const BANDS = Object.freeze(["highsec", "lowsec", "nullsec"]);
const ROLES = Object.freeze(["industry", "refinery", "research", "citadel"]);
const FAMILIES = Object.freeze(["astrahus", "raitaru", "athanor", "fortizar", "azbel", "tatara"]);
const LOST_CONTROL = "LOST_CONTROL";
const LOST_REASONS = Object.freeze([LOST_CONTROL, "LOST_NATIVE"]);
const SKIP_REASONS = Object.freeze(["BUDGET", "NO_SITE", "FACTION_CAP", "TOTAL_CAP", "SYSTEM_TAKEN"]);
const EMPIRE_KIND = "empire";
const PIRATE_KIND = "pirate";
const PIRATE_BAND = "nullsec";
const STABLE_STATE = "STABLE";

const PIRATE_RANGES = Object.freeze({ perFaction: [0, 200], maxHomeSystems: [10, 2000] });

const MAX_EXCLUDED_SYSTEMS = 64;
const MAX_NAME_LENGTH = 100;
const PERMILLE = 1000;

const INTEGER_KEYS = Object.freeze(["planMs", "maxBuildsPerPass", "maxAnchoringPerFaction", "maxTransitionsPerPass",
  "anchoringMs", "maxPerSystem", "maxTotal", "rebuildCooldownMs", "minResourceUnits", "largePermille",
  "bootstrapPermille", "bootstrapMaxPerPass"]);
const POSITIVE_KEYS = Object.freeze(["planMs", "maxTransitionsPerPass", "maxPerSystem", "bootstrapMaxPerPass"]);
const PERMILLE_KEYS = Object.freeze(["largePermille", "bootstrapPermille"]);

const civilIdOf = (factionId, seq) => `cv:${factionId}:${seq}`;
const bootstrapKeyOf = (factionId) => `civil:bootstrap:${factionId}:v1`;

function csvList(text) {
  if (Array.isArray(text)) return text.map((x) => String(x).trim()).filter((x) => x !== "");
  if (typeof text !== "string") return null;
  return text.split(",").map((x) => x.trim()).filter((x) => x !== "");
}

function civilSettingsOf(config) {
  const invalid = (detail) => ({ ok: false, reason: "CIVIL_SETTINGS_INVALID", detail });
  const C = config && config.civilStructures;
  if (!C || typeof C !== "object") return invalid("civilStructures");
  const E = C.empire;
  if (!E || typeof E !== "object") return invalid("civilStructures.empire");
  const out = { enabled: C.enabled === true };
  for (const key of INTEGER_KEYS) {
    const v = C[key];
    if (!Number.isSafeInteger(v) || v < 0) return invalid(`civilStructures.${key}`);
    if (POSITIVE_KEYS.includes(key) && v < 1) return invalid(`civilStructures.${key}`);
    if (PERMILLE_KEYS.includes(key) && v > PERMILLE) return invalid(`civilStructures.${key}`);
    out[key] = v;
  }
  const excludedText = csvList(C.excludeSystemIds);
  const excluded = excludedText === null ? null : excludedText.map(Number);
  if (excluded === null || excluded.length > MAX_EXCLUDED_SYSTEMS
    || !excluded.every((v) => Number.isSafeInteger(v) && v > 0)) {
    return invalid("civilStructures.excludeSystemIds");
  }
  const bandList = csvList(E.bands);
  const bands = bandList === null ? [] : [...new Set(bandList)];
  if (bands.length === 0 || !bands.every((b) => b === "highsec" || b === "lowsec")) {
    return invalid("civilStructures.empire.bands");
  }
  const targets = { highsec: E.highsecPerFaction, lowsec: E.lowsecPerFaction };
  for (const band of Object.keys(targets)) {
    if (!Number.isSafeInteger(targets[band]) || targets[band] < 0) {
      return invalid(`civilStructures.empire.${band}PerFaction`);
    }
  }
  const pirate = pirateSettingsOf(C.pirate);
  if (!pirate.ok) return invalid(pirate.detail);
  out.excludeSystemIds = new Set(excluded);
  out.bands = Object.freeze(bands);
  out.targets = Object.freeze(targets);
  out.pirate = pirate.settings;
  return { ok: true, settings: Object.freeze(out) };
}

function pirateSettingsOf(group) {
  if (!group || typeof group !== "object") return { ok: false, detail: "civilStructures.pirate" };
  const out = { enabled: group.enabled === true };
  for (const key of Object.keys(PIRATE_RANGES)) {
    const v = group[key];
    const [min, max] = PIRATE_RANGES[key];
    if (!Number.isSafeInteger(v) || v < min || v > max) return { ok: false, detail: `civilStructures.pirate.${key}` };
    out[key] = v;
  }
  return { ok: true, settings: Object.freeze(out) };
}

function upCivilStructures(db) {
  db.exec(`CREATE TABLE ${TABLE_NAME} (
    civil_id             TEXT    PRIMARY KEY NOT NULL CHECK (length(civil_id) BETWEEN 1 AND 64),
    owner_faction_id     INTEGER NOT NULL CHECK (owner_faction_id > 0),
    seq                  INTEGER NOT NULL CHECK (seq >= 1),
    owner_corporation_id INTEGER NOT NULL CHECK (owner_corporation_id > 0),
    system_id            INTEGER NOT NULL CHECK (system_id > 0),
    band                 TEXT    NOT NULL CHECK (length(band) BETWEEN 1 AND 16),
    role                 TEXT    NOT NULL CHECK (length(role) BETWEEN 1 AND 16),
    structure_family     TEXT    NOT NULL CHECK (length(structure_family) BETWEEN 1 AND 16),
    type_id              INTEGER NOT NULL CHECK (type_id > 0),
    name                 TEXT    CHECK (name IS NULL OR length(name) BETWEEN 1 AND ${MAX_NAME_LENGTH}),
    state                TEXT    NOT NULL CHECK (length(state) BETWEEN 1 AND 16),
    state_until_at       INTEGER CHECK (state_until_at IS NULL OR state_until_at >= 0),
    lost_reason          TEXT    CHECK (lost_reason IS NULL OR length(lost_reason) BETWEEN 1 AND 16),
    evejs_item_id        INTEGER CHECK (evejs_item_id IS NULL OR evejs_item_id > 0),
    rigs_fitted_at       INTEGER CHECK (rigs_fitted_at IS NULL OR rigs_fitted_at >= 0),
    created_at           INTEGER NOT NULL CHECK (created_at >= 0),
    updated_at           INTEGER NOT NULL CHECK (updated_at >= 0),
    version              INTEGER NOT NULL CHECK (version >= 1),
    UNIQUE (owner_faction_id, seq)
  ) STRICT;
  CREATE INDEX world_civil_structures_owner ON ${TABLE_NAME} (owner_faction_id, state);
  CREATE INDEX world_civil_structures_system ON ${TABLE_NAME} (system_id, state);
  CREATE UNIQUE INDEX world_civil_structures_item ON ${TABLE_NAME} (evejs_item_id)
    WHERE evejs_item_id IS NOT NULL;`);
}

module.exports = {
  TABLE_NAME,
  VIEW_ID,
  AGGREGATE,
  EVENT_BOOTSTRAP,
  TELEMETRY_PREFIX,
  ANCHORING,
  ONLINE,
  DESTROYED,
  STATES,
  LIVE_STATES,
  BANDS,
  ROLES,
  FAMILIES,
  LOST_CONTROL,
  LOST_REASONS,
  SKIP_REASONS,
  EMPIRE_KIND,
  PIRATE_KIND,
  PIRATE_BAND,
  STABLE_STATE,
  STRUCTURE_TYPE_IDS,
  MAX_EXCLUDED_SYSTEMS,
  PERMILLE,
  civilIdOf,
  bootstrapKeyOf,
  civilSettingsOf,
  upCivilStructures,
};
