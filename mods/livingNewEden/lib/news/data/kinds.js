"use strict";

const { KIND } = require("../schema");
const { langMap } = require("../../i18n/content");

const PLACEHOLDERS = Object.freeze(["system", "region", "a", "b", "hull", "n", "m", "item", "pct"]);

const BATTLE_WEIGHT = Object.freeze({ base: 20, cap: 60 });
const CAPITAL_WEIGHT = Object.freeze({
  [KIND.CAPITAL_STARTED]: Object.freeze({ titan: 90, supercarrier: 70, other: 40 }),
  [KIND.CAPITAL_DELIVERED]: Object.freeze({ titan: 95, supercarrier: 75, other: 45 }),
});

const HULLS = Object.freeze(["titan", "supercarrier", "dreadnought", "carrier", "force_auxiliary"]);
const HULL_LABELS = Object.freeze(Object.fromEntries(HULLS.map((h) => [h, langMap(`news.hull.${h}`)])));

const UNKNOWN = Object.freeze(Object.fromEntries(PLACEHOLDERS.map((p) => [p, langMap(`news.unknown.${p}`)])));

const KIND_WEIGHT = Object.freeze({
  SYSTEM_CAPTURED: 80, ATTACK_REPELLED: 60, SYSTEM_RELEASED: 50, ATTACK_STARTED: 40, SIEGE_STARTED: 55,
  SIEGE_ENDED: 65, STRUCTURE_SIEGE_STARTED: 70, STRUCTURE_SIEGE_ENDED: 70, PLAYER_SOV_SIEGE: 70,
  PLAYER_SOV_REINFORCED: 70, PLAYER_SOV_LOST: 70, HEAVY_EVENT_STARTED: 45, BATTLE: BATTLE_WEIGHT.base,
  CAPITAL_STARTED: CAPITAL_WEIGHT[KIND.CAPITAL_STARTED].other,
  CAPITAL_DELIVERED: CAPITAL_WEIGHT[KIND.CAPITAL_DELIVERED].other, TREASURY_CRISIS: 75, TREASURY_RECOVERED: 35,
  INVASION_STARTED: 85, INVASION_ENDED: 50, TRUCE_AGREED: 60, STATION_RETURNED: 55, BOUNTY_CLAIMED: 30,
  SITUATION_RESOLVED: 25, FAME_LEGEND: 20, FAME_PUBLIC_ENEMY: 30, FAME_BOUNTY: 30, SEASON_STARTED: 95,
  SEASON_STAGE: 70, SEASON_FINALE: 90, SEASON_ENDED: 95, GM_THREAD_STARTED: 45, GM_THREAD_ENDED: 35,
  WORLD_BOSS_EMERGED: 75, WORLD_BOSS_DEFEATED: 85, WORLD_BOSS_SLAIN: 90, WORLD_BOSS_WITHDREW: 40,
  NATIVE_INCURSION_DEFEATED: 70, NATIVE_INCURSION_HELD: 50, FACTION_INCURSION_DEFEATED: 70,
  FACTION_INCURSION_HELD: 50, GANKS_CYCLE: 25, GANK_FREIGHTER: 30, POP_ALLIANCE_FOUNDED: 35,
  POP_ALLIANCE_DISSOLVED: 40, POP_ALLIANCE_WAR: 60, POP_ALLIANCE_PEACE: 45, POP_CORP_CLAIM_WON: 50,
  POP_CORP_CLAIM_LOST: 45, POP_CORP_HULLS_UP: 25, POP_CORP_HULLS_DOWN: 30, POP_CORP_BANKRUPT: 40, CORP_VENDETTA: 30,
  FACTION_HONORED: 20, PRICE_SPIKE: 30, PRICE_CRASH: 30,
});

const entry = (kind, weight) => Object.freeze({ weight, label: langMap(`news.kind.${kind}.label`),
  template: langMap(`news.kind.${kind}.template`) });

const KIND_DATA = Object.freeze(Object.fromEntries(Object.entries(KIND_WEIGHT)
  .map(([name, weight]) => [KIND[name], entry(KIND[name], weight)])));

function weightOf(kind, data) {
  const d = data || {};
  if (kind === KIND.BATTLE) {
    const destroyed = Number.isSafeInteger(d.destroyed) && d.destroyed > 0 ? d.destroyed : 0;
    return BATTLE_WEIGHT.base + Math.min(BATTLE_WEIGHT.cap, destroyed);
  }
  const capital = CAPITAL_WEIGHT[kind];
  if (capital) return capital[d.hullClass] !== undefined ? capital[d.hullClass] : capital.other;
  const e = KIND_DATA[kind];
  return e ? e.weight : 0;
}

module.exports = { KIND_DATA, PLACEHOLDERS, HULL_LABELS, UNKNOWN, BATTLE_WEIGHT, CAPITAL_WEIGHT, weightOf };
