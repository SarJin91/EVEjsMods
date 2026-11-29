"use strict";

const TABLE = "world_corp_memory";

const TIER = Object.freeze({ NONE: "NONE", WARY: "WARY", HOSTILE: "HOSTILE", VENDETTA: "VENDETTA" });
const TIER_ORDER = Object.freeze([TIER.NONE, TIER.WARY, TIER.HOSTILE, TIER.VENDETTA]);
const VICTIM_KINDS = Object.freeze(["npc", "navy", "concord", "convoy", "traffic", "heavyEvent", "ambient",
  "situation", "bounty"]);
const OWNER_KINDS = Object.freeze(["npc_corp", "lne_corp", "faction"]);
const OWNER_SOURCES = Object.freeze(["owner", "corporation", "faction"]);
const COUNTER_NAMES = Object.freeze(["killsSeen", "recorded", "duplicate", "excluded", "invalid", "rowCap",
  "rowsCreated", "rowsEvicted", "txFailed", "casConflict", "noVictimId", "listenerThrew", "tierUps", "pruned",
  "pruneFailed", "loadTruncated", "ownerRegistry", "ownerPresented", "ownerLegacy", "ownerReadFailed"]);
const CORP_MEMORY_METHODS = Object.freeze(["addListener", "getStatus", "grudgesOf", "haters", "heatOf", "onNpcKill",
  "pruneNow", "stop"]);

const MAX_LISTENERS = 8;
const DEFAULT_LIST_LIMIT = 16;
const MAX_LIST_LIMIT = 64;

const INT_KEYS = Object.freeze(["heatPerKill", "heatMax", "halfLifeMs", "tierWary", "tierHostile", "tierVendetta",
  "forgetBelow", "maxRows", "maxOwnersPerCharacter", "pruneEveryMs", "pruneBatch"]);

function upCorpMemory(db) {
  db.exec(`
    CREATE TABLE ${TABLE} (
      owner_id        INTEGER NOT NULL CHECK (owner_id > 0),
      character_id    INTEGER NOT NULL CHECK (character_id > 0),
      owner_kind      TEXT    NOT NULL CHECK (owner_kind IN ('npc_corp','lne_corp','faction')),
      faction_id      INTEGER NOT NULL DEFAULT 0 CHECK (faction_id >= 0),
      heat            REAL    NOT NULL CHECK (heat >= 0),
      heat_at         INTEGER NOT NULL CHECK (heat_at >= 0),
      kills           INTEGER NOT NULL CHECK (kills >= 1),
      first_kill_at   INTEGER NOT NULL CHECK (first_kill_at >= 0),
      last_kill_at    INTEGER NOT NULL CHECK (last_kill_at >= 0),
      last_victim_id  INTEGER NOT NULL DEFAULT 0 CHECK (last_victim_id >= 0),
      last_system_id  INTEGER NOT NULL CHECK (last_system_id > 0),
      last_kind       TEXT    NOT NULL,
      version         INTEGER NOT NULL CHECK (version >= 1),
      PRIMARY KEY (owner_id, character_id)
    ) WITHOUT ROWID;
  `);
}

function parseExcludeKinds(text) {
  const out = new Set();
  const raw = typeof text === "string" ? text.trim() : "";
  if (raw === "") return { ok: true, kinds: out };
  for (const part of raw.split(",")) {
    const token = part.trim();
    if (token === "") continue;
    if (!VICTIM_KINDS.includes(token)) return { ok: false, detail: `excludeKinds token ${token}` };
    out.add(token);
  }
  return { ok: true, kinds: out };
}

function settingsOf(config) {
  const c = config && config.corpMemory;
  if (!c || typeof c !== "object") return { ok: false, detail: "corpMemory section missing" };
  const s = {};
  for (const key of INT_KEYS) {
    if (!Number.isSafeInteger(c[key])) return { ok: false, detail: `${key} is not an integer` };
    s[key] = c[key];
  }
  if (s.heatPerKill < 1 || s.heatMax < 1 || s.halfLifeMs < 1 || s.maxRows < 1 || s.maxOwnersPerCharacter < 1
    || s.pruneEveryMs < 1 || s.pruneBatch < 1 || s.forgetBelow < 0) {
    return { ok: false, detail: "a limit is below its minimum" };
  }
  if (!(s.forgetBelow < s.tierWary && s.tierWary < s.tierHostile && s.tierHostile < s.tierVendetta
    && s.tierVendetta <= s.heatMax)) {
    return { ok: false, detail: "forgetBelow < tierWary < tierHostile < tierVendetta <= heatMax does not hold" };
  }
  const kinds = parseExcludeKinds(c.excludeKinds);
  if (!kinds.ok) return { ok: false, detail: kinds.detail };
  s.excludeKinds = kinds.kinds;
  s.registryEnabled = c.registryEnabled === true;
  return { ok: true, settings: Object.freeze(s) };
}

module.exports = { TABLE, TIER, TIER_ORDER, VICTIM_KINDS, OWNER_KINDS, OWNER_SOURCES, COUNTER_NAMES,
  CORP_MEMORY_METHODS, MAX_LISTENERS, DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT, upCorpMemory, settingsOf,
  parseExcludeKinds };
