"use strict";

const TABLE = "world_corp_memory";

const TIER = Object.freeze({ NONE: "NONE", WARY: "WARY", HOSTILE: "HOSTILE", VENDETTA: "VENDETTA" });
const TIER_ORDER = Object.freeze([TIER.NONE, TIER.WARY, TIER.HOSTILE, TIER.VENDETTA]);
const VICTIM_KINDS = Object.freeze(["npc", "navy", "concord", "convoy", "traffic", "heavyEvent", "ambient",
  "situation", "bounty"]);
const OFFENSE_KINDS = Object.freeze(["theft"]);
const HELP_KINDS = Object.freeze(["defense", "job"]);
const FAVOR_TIER = Object.freeze({ NONE: "NONE", GRATEFUL: "GRATEFUL", TRUSTED: "TRUSTED", HONORED: "HONORED" });
const FAVOR_TIER_ORDER = Object.freeze([FAVOR_TIER.NONE, FAVOR_TIER.GRATEFUL, FAVOR_TIER.TRUSTED,
  FAVOR_TIER.HONORED]);
const MAX_EVENT_KEY = 256;
const OWNER_KINDS = Object.freeze(["npc_corp", "lne_corp", "faction"]);
const OWNER_SOURCES = Object.freeze(["owner", "corporation", "faction"]);
const COUNTER_NAMES = Object.freeze(["killsSeen", "recorded", "duplicate", "excluded", "invalid", "rowCap",
  "rowsCreated", "rowsEvicted", "txFailed", "casConflict", "noVictimId", "listenerThrew", "tierUps", "pruned",
  "pruneFailed", "loadTruncated", "ownerRegistry", "ownerPresented", "ownerLegacy", "ownerReadFailed",
  "offensesSeen", "offensesRecorded", "offenseDuplicate", "offenseDisabled", "helpsSeen", "helpsRecorded",
  "helpDuplicate", "helpDisabled", "helpKindOff", "favorTierUps", "favorEroded", "theftSkipNotOwn",
  "theftSkipExcluded", "theftSkipNoEvent", "theftSkipNeutral", "theftReadFailed", "theftListenerThrew",
  "suppliersRefusedGrudge", "suppliersFavored", "marketCalls", "marketModified", "marketNoStation"]);
const CORP_MEMORY_METHODS = Object.freeze(["addListener", "favorOf", "favoredOf", "favoredSuppliersOf", "getStatus",
  "grudgesOf", "haters", "heatOf", "onHelp", "onNpcKill", "onOffense", "pruneNow", "regardOf", "stop", "topFavor",
  "topGrudges", "tradeStanceOf"]);

const REACTION_NOTICE_KIND = "CORP_GRUDGE";
const REACTION_AGGREGATE = "corp_memory";
const REACTION_EVENT_TIER = "CORP_GRUDGE_TIER";
const REACTION_PAYLOAD_VERSION = 2;
const EVENT_TYPE = Object.freeze({ CORP_GRUDGE_TIER: REACTION_EVENT_TIER, CORP_FAVOR_TIER: "CORP_FAVOR_TIER" });
const MAIL_KEY_PREFIX = "cm:tier:";
const FAVOR_MAIL_KEY_PREFIX = "cm:favor:";
const FAVOR_NOTICE_KIND = "CORP_FAVOR";
const MAIL_TEMPLATES = Object.freeze({
  HOSTILE: "{corp} now counts you among its enemies. Its pilots will treat you as hostile.",
  VENDETTA: "{corp} has sworn a vendetta against you. It will not forget, and it will not forgive.",
  favorTrusted: "{faction} thanks you for your help. Its people have learned to trust your name.",
  favorHonored: "{faction} honors you as a true friend. Your deeds are told across its space.",
  invite: "{faction} would be proud to count you among its own. Consider this an open invitation to fly "
    + "under its banner.",
});
const CORP_NAME_FALLBACK = "An NPC corporation";
const FACTION_NAME_FALLBACK = "A faction";
const REACTION_COUNTER_NAMES = Object.freeze(["mailQueued", "mailDuplicate", "mailFailed", "mailNoNotices",
  "mailNameFallback", "passes", "deferredGovernor", "playersSeen", "bountyChecks", "bountyPosted",
  "bountyDuplicate", "bountySkippedOpen", "bountyNoGang", "bountyGangNotReady", "bountyDisabled",
  "bountySecClass", "bountyFailed", "passFailed", "favorMailSent", "favorMailDuplicate", "favorMailFailed",
  "inviteSent"]);

const MAX_LISTENERS = 8;
const DEFAULT_LIST_LIMIT = 16;
const MAX_LIST_LIMIT = 64;

const INT_KEYS = Object.freeze(["heatPerKill", "heatMax", "halfLifeMs", "tierWary", "tierHostile", "tierVendetta",
  "forgetBelow", "maxRows", "maxOwnersPerCharacter", "pruneEveryMs", "pruneBatch", "heatPerTheft", "favorPerDefense",
  "favorPerJob", "favorMax", "favorHalfLifeMs", "favorTierGrateful", "favorTierTrusted", "favorTierHonored",
  "favorLossOnKillPermille"]);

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

function upCorpMemoryV2(db) {
  db.exec(`
    CREATE TABLE ${TABLE}_v146 (
      owner_id        INTEGER NOT NULL CHECK (owner_id > 0),
      character_id    INTEGER NOT NULL CHECK (character_id > 0),
      owner_kind      TEXT    NOT NULL CHECK (owner_kind IN ('npc_corp','lne_corp','faction')),
      faction_id      INTEGER NOT NULL DEFAULT 0 CHECK (faction_id >= 0),
      heat            REAL    NOT NULL CHECK (heat >= 0),
      heat_at         INTEGER NOT NULL CHECK (heat_at >= 0),
      kills           INTEGER NOT NULL CHECK (kills >= 0),
      thefts          INTEGER NOT NULL DEFAULT 0 CHECK (thefts >= 0),
      helps           INTEGER NOT NULL DEFAULT 0 CHECK (helps >= 0),
      first_at        INTEGER NOT NULL CHECK (first_at >= 0),
      last_kill_at    INTEGER NOT NULL CHECK (last_kill_at >= 0),
      last_victim_id  INTEGER NOT NULL DEFAULT 0 CHECK (last_victim_id >= 0),
      last_theft_at   INTEGER NOT NULL DEFAULT 0 CHECK (last_theft_at >= 0),
      last_theft_key  TEXT    NOT NULL DEFAULT '' CHECK (length(last_theft_key) <= 256),
      favor           REAL    NOT NULL DEFAULT 0 CHECK (favor >= 0),
      favor_at        INTEGER NOT NULL DEFAULT 0 CHECK (favor_at >= 0),
      last_help_at    INTEGER NOT NULL DEFAULT 0 CHECK (last_help_at >= 0),
      last_help_key   TEXT    NOT NULL DEFAULT '' CHECK (length(last_help_key) <= 256),
      last_system_id  INTEGER NOT NULL CHECK (last_system_id > 0),
      last_kind       TEXT    NOT NULL CHECK (length(last_kind) BETWEEN 1 AND 16),
      version         INTEGER NOT NULL CHECK (version >= 1),
      CHECK (kills + thefts + helps >= 1),
      PRIMARY KEY (owner_id, character_id)
    ) STRICT, WITHOUT ROWID;
    INSERT INTO ${TABLE}_v146 (owner_id, character_id, owner_kind, faction_id, heat, heat_at, kills,
      first_at, last_kill_at, last_victim_id, last_system_id, last_kind, version)
      SELECT owner_id, character_id, owner_kind, faction_id, heat, heat_at, kills,
      first_kill_at, last_kill_at, last_victim_id, last_system_id, last_kind, version FROM ${TABLE};
    DROP TABLE ${TABLE};
    ALTER TABLE ${TABLE}_v146 RENAME TO ${TABLE};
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
    || s.pruneEveryMs < 1 || s.pruneBatch < 1 || s.forgetBelow < 0 || s.heatPerTheft < 1 || s.favorPerDefense < 0
    || s.favorPerJob < 0 || s.favorMax < 1 || s.favorHalfLifeMs < 1 || s.favorLossOnKillPermille < 0
    || s.favorLossOnKillPermille > 1000) {
    return { ok: false, detail: "a limit is out of its range" };
  }
  if (!(s.forgetBelow < s.tierWary && s.tierWary < s.tierHostile && s.tierHostile < s.tierVendetta
    && s.tierVendetta <= s.heatMax)) {
    return { ok: false, detail: "forgetBelow < tierWary < tierHostile < tierVendetta <= heatMax does not hold" };
  }
  if (!(s.forgetBelow < s.favorTierGrateful && s.favorTierGrateful < s.favorTierTrusted
    && s.favorTierTrusted < s.favorTierHonored && s.favorTierHonored <= s.favorMax)) {
    return { ok: false, detail: "forgetBelow < favorTierGrateful < favorTierTrusted < favorTierHonored <= favorMax "
      + "does not hold" };
  }
  const kinds = parseExcludeKinds(c.excludeKinds);
  if (!kinds.ok) return { ok: false, detail: kinds.detail };
  s.excludeKinds = kinds.kinds;
  s.registryEnabled = c.registryEnabled === true;
  s.theftEnabled = c.theftEnabled === true;
  s.favorEnabled = c.favorEnabled === true;
  return { ok: true, settings: Object.freeze(s) };
}

module.exports = { TABLE, TIER, TIER_ORDER, VICTIM_KINDS, OWNER_KINDS, OWNER_SOURCES, COUNTER_NAMES,
  CORP_MEMORY_METHODS, MAX_LISTENERS, DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT, upCorpMemory, upCorpMemoryV2, settingsOf,
  OFFENSE_KINDS, HELP_KINDS, FAVOR_TIER, FAVOR_TIER_ORDER, MAX_EVENT_KEY,
  parseExcludeKinds, REACTION_NOTICE_KIND, REACTION_AGGREGATE, REACTION_EVENT_TIER, REACTION_PAYLOAD_VERSION,
  MAIL_KEY_PREFIX, MAIL_TEMPLATES, CORP_NAME_FALLBACK, REACTION_COUNTER_NAMES, EVENT_TYPE, FAVOR_MAIL_KEY_PREFIX,
  FAVOR_NOTICE_KIND, FACTION_NAME_FALLBACK };
