"use strict";

const { parsePermilleList, parseIntList, BANDS, ARCHETYPE_NAMES } = require("../schema");
const { HULL_CLASS_NAMES } = require("../data/hullPools");

const CORPS_TABLE = "world_npc_corps";

const FOCUS_NAMES = Object.freeze(["MINING", "TRADE", "PVE", "EXPLORE"]);
const CORP_STATE_NAMES = Object.freeze(["ACTIVE", "DISSOLVED"]);

function codes(names) {
  return Object.freeze(Object.fromEntries(names.map((n, i) => [n, i + 1])));
}
const FOCUS = codes(FOCUS_NAMES);
const CORP_STATE = codes(CORP_STATE_NAMES);

const CORP_NAME_ID_OFFSET = 1000000;

const NAME_ARCHETYPE_OF_FOCUS = Object.freeze({ [FOCUS.MINING]: "miner", [FOCUS.TRADE]: "hauler", [FOCUS.PVE]: "ratter",
  [FOCUS.EXPLORE]: "explorer" });

const CORP_REC_BYTES = 200;
const EXTRA_ENTRY_BYTES = 8;

const nameOf = (names, code) => (Number.isInteger(code) && code >= 1 && code <= names.length ? names[code - 1] : null);

const SIZE_TIER_NAMES = Object.freeze(["small", "medium", "large", "mega"]);
const SIZE_TIER_MEMBERS_MAX = 5000;
const SIZE_TIER_DEFAULTS = Object.freeze({ tierPermille: Object.freeze([700, 230, 60, 10]),
  tierMax: Object.freeze([30, 150, 600, 1500]), growthPermille: 100, recruitRegionHops: 1 });

function parseSizeTierPermille(text) {
  return parsePermilleList(text, SIZE_TIER_NAMES.length);
}

function parseSizeTierMax(text) {
  const list = parseIntList(text, SIZE_TIER_NAMES.length, SIZE_TIER_MEMBERS_MAX);
  if (!list) return null;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i] < 1 || (i > 0 && list[i] <= list[i - 1])) return null;
  }
  return list;
}

const intOr = (v, def) => (Number.isSafeInteger(v) && v >= 0 ? v : def);

function sizeTiersOf(C) {
  const T = C.sizeTiers && typeof C.sizeTiers === "object" ? C.sizeTiers : {};
  const D = SIZE_TIER_DEFAULTS;
  return Object.freeze({ enabled: T.enabled === true && C.enabled === true,
    tierPermille: parseSizeTierPermille(T.tierPermille) || D.tierPermille,
    tierMax: parseSizeTierMax(T.tierMax) || D.tierMax,
    growthPermille: intOr(T.growthPermille, D.growthPermille),
    recruitRegionHops: intOr(T.recruitRegionHops, D.recruitRegionHops) });
}

const HOME_SEC_CLASSES_DEFAULT = Object.freeze(["highsec", "lowsec"]);
const HOME_DEFAULTS = Object.freeze({ relocateMaxJumps: 10, relocationsPerPass: 2 });

function parseHomeSecClasses(text) {
  if (typeof text !== "string") return null;
  const parts = text.split(",").map((s) => s.trim());
  if (parts.length < 1 || parts.some((p) => !BANDS.includes(p)) || new Set(parts).size !== parts.length) return null;
  return Object.freeze(BANDS.filter((b) => parts.includes(b)));
}

function homeOf(C) {
  const H = C.home && typeof C.home === "object" ? C.home : {};
  return Object.freeze({ enabled: H.enabled === true && C.enabled === true,
    secClasses: parseHomeSecClasses(H.secClasses) || HOME_SEC_CLASSES_DEFAULT,
    relocateMaxJumps: intOr(H.relocateMaxJumps, HOME_DEFAULTS.relocateMaxJumps),
    relocationsPerPass: intOr(H.relocationsPerPass, HOME_DEFAULTS.relocationsPerPass) });
}

const OPS_STATE_NAMES = Object.freeze(["NONE", "STAGING", "DEPLOYED", "HOLDING", "COOLDOWN"]);
const OPS_STATE = Object.freeze(Object.fromEntries(OPS_STATE_NAMES.map((n, i) => [n, i])));
const OPS_CLASS_NAMES = Object.freeze(["UNKNOWN", "FREE", "PIRATE", "EXCLUDED"]);
const OPS_CLASS = Object.freeze(Object.fromEntries(OPS_CLASS_NAMES.map((n, i) => [n, i])));
const isOpsOpen = (state) => state >= OPS_STATE.STAGING && state <= OPS_STATE.HOLDING;

const OPS_DEPLOY_ARCHETYPES_DEFAULT = Object.freeze(["RATTER"]);
const OPS_DEFAULTS = Object.freeze({ minMembers: 20, maxJumps: 10, minBorderJumps: 3, scanMaxSystems: 3000,
  candidatesMax: 48, cacheMax: 256, picksPerPass: 1, freeWeight: 1000, pirateWeight: 1500, jumpPenalty: 50,
  crowdPenalty: 300, deployPermille: 500, presenceJumps: 1, minPresence: 3, stagingMaxReviews: 12, claimReviews: 6,
  holdGraceReviews: 3, cooldownMs: 21600000, maxDurationMs: 43200000 });

function parseDeployArchetypes(text) {
  if (typeof text !== "string") return null;
  const parts = text.split(",").map((s) => s.trim());
  if (parts.length < 1 || parts.some((p) => !ARCHETYPE_NAMES.includes(p)) || new Set(parts).size !== parts.length) {
    return null;
  }
  return Object.freeze(ARCHETYPE_NAMES.filter((a) => parts.includes(a)));
}

const OPS_ACTOR_BASE = 1900000000;
const FIGHT_DEFAULTS = Object.freeze({ killsPerMemberPermille: 200, killsMaxPerReview: 10, lossPermilleContested: 20,
  lossPermillePirate: 50, lossesMaxPerReview: 5, reportsPerPass: 2, outboxMax: 256 });

function fightOf(O, opsEnabled) {
  const F = O.fight && typeof O.fight === "object" ? O.fight : {};
  const out = { enabled: F.enabled === true && opsEnabled === true };
  for (const [k, def] of Object.entries(FIGHT_DEFAULTS)) out[k] = intOr(F[k], def);
  return Object.freeze(out);
}

function opsOf(C) {
  const O = C.ops && typeof C.ops === "object" ? C.ops : {};
  const out = { enabled: O.enabled === true && C.enabled === true,
    deployArchetypes: parseDeployArchetypes(O.deployArchetypes) || OPS_DEPLOY_ARCHETYPES_DEFAULT };
  for (const [k, def] of Object.entries(OPS_DEFAULTS)) out[k] = intOr(O[k], def);
  out.fight = fightOf(O, out.enabled);
  return Object.freeze(out);
}

const ECON_HULL_CLASSES = HULL_CLASS_NAMES.length;
const ECON_ISK_MAX = 9999999999;
const ECON_BAND_MAX = 1000000000;
const ECON_DEFAULTS = Object.freeze({ orePerActivity: Object.freeze([4000, 6000, 9000]),
  iskPerActivity: Object.freeze([300000, 600000, 1200000]), iskPerTrade: 400000, corpTaxPermille: 100,
  upkeepIskPerMember: 5000,
  hullIskCost: Object.freeze([500000, 1500000, 10000000, 50000000, 180000000, 1000000, 25000000, 900000000, 2000000,
    120000000, 1500000000, 1000000]) });

function parseEconBands(text) {
  return parseIntList(text, BANDS.length, ECON_BAND_MAX);
}

function parseHullIskCost(text) {
  return parseIntList(text, ECON_HULL_CLASSES, ECON_ISK_MAX);
}

function economyOf(C) {
  const E = C.economy && typeof C.economy === "object" ? C.economy : {};
  const D = ECON_DEFAULTS;
  return Object.freeze({ enabled: E.enabled === true && C.enabled === true,
    orePerActivity: parseEconBands(E.orePerActivity) || D.orePerActivity,
    iskPerActivity: parseEconBands(E.iskPerActivity) || D.iskPerActivity,
    iskPerTrade: intOr(E.iskPerTrade, D.iskPerTrade),
    corpTaxPermille: Math.min(1000, intOr(E.corpTaxPermille, D.corpTaxPermille)),
    upkeepIskPerMember: intOr(E.upkeepIskPerMember, D.upkeepIskPerMember),
    hullIskCost: parseHullIskCost(E.hullIskCost) || D.hullIskCost });
}

const GOAL_NAMES = Object.freeze(["GROW", "REARM", "STOCKPILE", "WAR"]);
const GOAL = codes(GOAL_NAMES);
const FACTION_DEFAULTS = Object.freeze({ refineYieldPermille: 700, buildsPerReview: 2,
  hullMineralCost: Object.freeze([25000, 75000, 500000, 2500000, 9000000, 50000, 1250000, 45000000, 100000, 6000000,
    75000000, 50000]),
  oreSellIsk: Object.freeze([8, 10, 14]), mineralSellIsk: 10, marketTaxPermille: 50, rearmBelowPermille: 100,
  rearmDonePermille: 250, stockpileAboveIsk: 500000000, growRecruitPermille: 1500,
  combatClasses: Object.freeze(["FRIGATE", "DESTROYER", "CRUISER", "BATTLECRUISER", "BATTLESHIP"]),
  warStockPermille: 500, warUpkeepPermille: 1500, stockpileExitPermille: 500 });

function parseCombatClasses(text) {
  if (typeof text !== "string") return null;
  if (text.trim() === "") return Object.freeze([]);
  const parts = text.split(",").map((s) => s.trim());
  if (parts.some((p) => !HULL_CLASS_NAMES.includes(p)) || new Set(parts).size !== parts.length) return null;
  return Object.freeze(HULL_CLASS_NAMES.filter((c) => parts.includes(c)));
}

function combatMaskOf(names) {
  return Object.freeze(HULL_CLASS_NAMES.map((c) => names.includes(c)));
}

function smallFactionOf(C, economy) {
  const F = C.smallFaction && typeof C.smallFaction === "object" ? C.smallFaction : {};
  const D = FACTION_DEFAULTS;
  const below = intOr(F.rearmBelowPermille, D.rearmBelowPermille);
  const done = Math.max(below, intOr(F.rearmDonePermille, D.rearmDonePermille));
  const combatClasses = parseCombatClasses(F.combatClasses) || D.combatClasses;
  return Object.freeze({ enabled: F.enabled === true && economy.enabled === true,
    refineYieldPermille: Math.min(1000, intOr(F.refineYieldPermille, D.refineYieldPermille)),
    buildsPerReview: intOr(F.buildsPerReview, D.buildsPerReview),
    hullMineralCost: parseHullIskCost(F.hullMineralCost) || D.hullMineralCost,
    oreSellIsk: parseEconBands(F.oreSellIsk) || D.oreSellIsk,
    mineralSellIsk: intOr(F.mineralSellIsk, D.mineralSellIsk),
    marketTaxPermille: Math.min(1000, intOr(F.marketTaxPermille, D.marketTaxPermille)),
    rearmBelowPermille: below,
    rearmDonePermille: done,
    stockpileAboveIsk: intOr(F.stockpileAboveIsk, D.stockpileAboveIsk),
    growRecruitPermille: intOr(F.growRecruitPermille, D.growRecruitPermille),
    combatClasses, combatMask: combatMaskOf(combatClasses),
    warStockPermille: Math.max(done, intOr(F.warStockPermille, D.warStockPermille)),
    warUpkeepPermille: intOr(F.warUpkeepPermille, D.warUpkeepPermille),
    stockpileExitPermille: Math.min(1000, intOr(F.stockpileExitPermille, D.stockpileExitPermille)) });
}

function corpsSettingsOf(P) {
  const C = P && P.corps && typeof P.corps === "object" ? P.corps : {};
  const economy = economyOf(C);
  return Object.freeze({ ...C, enabled: C.enabled === true, sizeTiers: sizeTiersOf(C), home: homeOf(C),
    ops: opsOf(C), economy, smallFaction: smallFactionOf(C, economy) });
}

const DDL = `
CREATE TABLE world_npc_corps (
  corp_id        INTEGER PRIMARY KEY CHECK (corp_id > 0),
  name           TEXT    NOT NULL COLLATE NOCASE UNIQUE CHECK (length(name) BETWEEN 1 AND 50),
  ticker         TEXT    NOT NULL CHECK (length(ticker) BETWEEN 2 AND 5),
  focus          INTEGER NOT NULL CHECK (focus BETWEEN 1 AND 4),
  state          INTEGER NOT NULL CHECK (state IN (1, 2)),
  home_id        INTEGER NOT NULL CHECK (home_id > 0),
  region_id      INTEGER NOT NULL CHECK (region_id >= 0),
  profile        INTEGER NOT NULL CHECK (profile >= 0),
  ceo_pilot_id   INTEGER NOT NULL CHECK (ceo_pilot_id >= 0),
  members        INTEGER NOT NULL CHECK (members >= 0),
  seq            INTEGER NOT NULL CHECK (seq >= 0),
  founded_at     INTEGER NOT NULL CHECK (founded_at >= 0),
  next_at        INTEGER NOT NULL CHECK (next_at >= 0),
  low_since      INTEGER NOT NULL DEFAULT 0 CHECK (low_since >= 0),
  ended_at       INTEGER NOT NULL DEFAULT 0 CHECK (ended_at >= 0),
  version        INTEGER NOT NULL CHECK (version >= 1)
) STRICT;
ALTER TABLE world_npc_pilots ADD COLUMN corp_id INTEGER NOT NULL DEFAULT 0;
`;

function upPopulationCorps(db) {
  db.exec(DDL);
}

const OPS_DDL = `
ALTER TABLE world_npc_corps ADD COLUMN ops_system_id INTEGER NOT NULL DEFAULT 0 CHECK (ops_system_id >= 0);
ALTER TABLE world_npc_corps ADD COLUMN ops_state INTEGER NOT NULL DEFAULT 0 CHECK (ops_state BETWEEN 0 AND 4);
ALTER TABLE world_npc_corps ADD COLUMN ops_since INTEGER NOT NULL DEFAULT 0 CHECK (ops_since >= 0);
ALTER TABLE world_npc_corps ADD COLUMN ops_progress INTEGER NOT NULL DEFAULT 0;
`;

function upPopulationCorpsOps(db) {
  db.exec(OPS_DDL);
}

const ECONOMY_DDL = `
ALTER TABLE world_npc_corps ADD COLUMN isk INTEGER NOT NULL DEFAULT 0 CHECK (isk >= 0);
ALTER TABLE world_npc_corps ADD COLUMN isk_earned INTEGER NOT NULL DEFAULT 0 CHECK (isk_earned >= 0);
ALTER TABLE world_npc_corps ADD COLUMN isk_spent INTEGER NOT NULL DEFAULT 0 CHECK (isk_spent >= 0);
ALTER TABLE world_npc_corps ADD COLUMN ore_hs INTEGER NOT NULL DEFAULT 0 CHECK (ore_hs >= 0);
ALTER TABLE world_npc_corps ADD COLUMN ore_ls INTEGER NOT NULL DEFAULT 0 CHECK (ore_ls >= 0);
ALTER TABLE world_npc_corps ADD COLUMN ore_ns INTEGER NOT NULL DEFAULT 0 CHECK (ore_ns >= 0);
ALTER TABLE world_npc_corps ADD COLUMN minerals INTEGER NOT NULL DEFAULT 0 CHECK (minerals >= 0);
ALTER TABLE world_npc_corps ADD COLUMN hulls TEXT NOT NULL DEFAULT '${new Array(ECON_HULL_CLASSES).fill(0).join(",")}'
  CHECK (length(hulls) - length(replace(hulls, ',', '')) = ${ECON_HULL_CLASSES - 1});
`;

function upPopulationCorpsEconomy(db) {
  db.exec(ECONOMY_DDL);
}

const GOAL_DDL = `
ALTER TABLE world_npc_corps ADD COLUMN goal INTEGER NOT NULL DEFAULT 1 CHECK (goal BETWEEN 1 AND ${GOAL_NAMES.length});
ALTER TABLE world_npc_corps ADD COLUMN goal_since INTEGER NOT NULL DEFAULT 0 CHECK (goal_since >= 0);
`;

function upPopulationCorpsGoal(db) {
  db.exec(GOAL_DDL);
}

const LOSS_COVER_DDL = `
ALTER TABLE world_npc_corps ADD COLUMN ins_until INTEGER NOT NULL DEFAULT 0 CHECK (ins_until >= 0);
ALTER TABLE world_npc_corps ADD COLUMN ins_premiums INTEGER NOT NULL DEFAULT 0 CHECK (ins_premiums >= 0);
ALTER TABLE world_npc_corps ADD COLUMN ins_payouts INTEGER NOT NULL DEFAULT 0 CHECK (ins_payouts >= 0);
ALTER TABLE world_npc_corps ADD COLUMN broke_reviews INTEGER NOT NULL DEFAULT 0 CHECK (broke_reviews >= 0);
ALTER TABLE world_npc_corps ADD COLUMN end_reason INTEGER NOT NULL DEFAULT 0 CHECK (end_reason BETWEEN 0 AND 3);
`;

function upPopulationCorpsLossCover(db) {
  db.exec(LOSS_COVER_DDL);
}

module.exports = { GOAL_NAMES, GOAL, FACTION_DEFAULTS, upPopulationCorpsGoal, upPopulationCorpsLossCover, CORPS_TABLE, FOCUS_NAMES, FOCUS, CORP_STATE_NAMES, CORP_STATE, CORP_NAME_ID_OFFSET,
  NAME_ARCHETYPE_OF_FOCUS, CORP_REC_BYTES, EXTRA_ENTRY_BYTES, nameOf, corpsSettingsOf, upPopulationCorps,
  SIZE_TIER_NAMES, SIZE_TIER_MEMBERS_MAX, parseSizeTierPermille, parseSizeTierMax, parseHomeSecClasses,
  OPS_STATE_NAMES, OPS_STATE, OPS_CLASS_NAMES, OPS_CLASS, isOpsOpen, OPS_DEFAULTS, parseDeployArchetypes,
  upPopulationCorpsOps, OPS_ACTOR_BASE, FIGHT_DEFAULTS, ECON_HULL_CLASSES, ECON_DEFAULTS, parseEconBands,
  parseHullIskCost, parseCombatClasses, upPopulationCorpsEconomy };
