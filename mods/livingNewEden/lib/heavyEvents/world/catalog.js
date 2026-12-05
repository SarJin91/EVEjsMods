"use strict";

const P = require("../power/schema");
const W = require("./schema");
const { withTexts } = require("../../i18n/content");

const g = (hullGroup, count, role) => Object.freeze(role ? { hullGroup, count, role } : { hullGroup, count });
const list = (...items) => Object.freeze(items);
const pocket = (visibility, ...phases) => Object.freeze({ visibility, phases: list(...phases) });
const tier = (fleetSize, pockets, scaling) => Object.freeze({ fleetSize, pockets, scaling });

const A = P.VISIBILITY.ANOMALY;
const S = P.VISIBILITY.SIGNATURE;
const OBJ = P.ROLE.OBJECTIVE;
const HAUL = P.ROLE.HAULER;

const meta = (kind, fields, payout) => Object.freeze(withTexts({ ...fields }, {
  rewardText: `site.heavy.${kind}.reward`, ...(payout ? { payoutRewardText: `site.heavy.${kind}.payoutReward` } : {}) }));

const META = Object.freeze({
  [W.KIND.WARCAMP]: meta(W.KIND.WARCAMP, { signal: "strong", ttlPermille: 1000,
    rewardProfiles: list("power_small", "power_cache", "power_rare") }),
  [W.KIND.HIDEOUT]: meta(W.KIND.HIDEOUT, { signal: "weak", ttlPermille: 1000,
    rewardProfiles: list("power_cache", "power_rare", "power_rare") }),
  [W.KIND.STAGING]: meta(W.KIND.STAGING, { signal: "strong", ttlPermille: 1000,
    rewardProfiles: list("power_cache", "power_rare", "power_rare"), invaderLoot: true }, true),
  [W.KIND.DESERTERS]: meta(W.KIND.DESERTERS, { signal: "strong", ttlPermille: 1000,
    rewardProfiles: list("power_small", "power_cache", "power_cache") }),
  [W.KIND.SMUGGLING]: meta(W.KIND.SMUGGLING, { signal: "strong", ttlPermille: 750,
    rewardProfiles: list("power_small", "power_cache", "power_cache") }),
  [W.KIND.FRONTDEPOT]: meta(W.KIND.FRONTDEPOT, { signal: "weak", ttlPermille: 1500,
    rewardProfiles: list("power_cache", "power_cache", "power_rare") }),
  [W.KIND.WRECKEDCONVOY]: meta(W.KIND.WRECKEDCONVOY, { signal: "weak", ttlPermille: 1000,
    rewardProfiles: list("power_small", "power_cache", "power_cache") }),
  [W.KIND.FLAGWRECK]: meta(W.KIND.FLAGWRECK, { signal: "weak", ttlPermille: 1000,
    rewardProfiles: list("power_cache", "power_rare", "power_rare") }),
  [W.KIND.BREACH]: meta(W.KIND.BREACH, { signal: "normal", ttlPermille: 1000,
    rewardProfiles: list("power_cache", "power_rare", "power_rare"), invaderLoot: true }),
});

const TIERS = Object.freeze({
  [P.TYPE.MUSTER]: Object.freeze({
    [W.KIND.WARCAMP]: list(
      tier(2, list(pocket(A, list(g("destroyer", 2), g("cruiser", 2), g("frigate", 2)))), list(g("cruiser", 1))),
      tier(4, list(pocket(A, list(g("cruiser", 3), g("battlecruiser", 1), g("logistics", 1)))),
        list(g("battlecruiser", 1))),
      tier(6, list(pocket(A, list(g("battlecruiser", 2), g("battleship", 2), g("logistics", 1)))),
        list(g("battleship", 1)))),
    [W.KIND.STAGING]: list(
      tier(2, list(pocket(A, list(g("frigate", 3), g("destroyer", 2), g("cruiser", 2)))), list(g("cruiser", 1))),
      tier(4, list(pocket(A, list(g("cruiser", 3), g("battlecruiser", 2), g("destroyer", 2)))),
        list(g("battlecruiser", 1))),
      tier(6, list(pocket(A, list(g("battleship", 2), g("battlecruiser", 2), g("cruiser", 2), g("dreadnought", 1)))),
        list(g("battleship", 1)))),
  }),
  [P.TYPE.HUNT]: Object.freeze({
    [W.KIND.HIDEOUT]: list(
      tier(2, list(pocket(S, list(g("cruiser", 3), g("logistics", 1), g("battlecruiser", 1, OBJ)))),
        list(g("cruiser", 1))),
      tier(4, list(pocket(S, list(g("battlecruiser", 2), g("cruiser", 2), g("logistics", 1),
        g("battleship", 1, OBJ)))), list(g("battlecruiser", 1))),
      tier(6, list(pocket(S, list(g("battleship", 2), g("battlecruiser", 2), g("logistics", 2),
        g("dreadnought", 1, OBJ)))), list(g("battleship", 1)))),
    [W.KIND.FLAGWRECK]: list(
      tier(2, list(pocket(S, list(g("cruiser", 3), g("battlecruiser", 1), g("battleship", 1, OBJ)))),
        list(g("cruiser", 1))),
      tier(4, list(pocket(S, list(g("battlecruiser", 2), g("cruiser", 2), g("logistics", 1),
        g("battleship", 1, OBJ)))), list(g("battlecruiser", 1))),
      tier(6, list(pocket(S, list(g("battleship", 2), g("battlecruiser", 2), g("logistics", 1),
        g("dreadnought", 1, OBJ)))), list(g("battleship", 1)))),
  }),
  [P.TYPE.TRAIL]: Object.freeze({
    [W.KIND.BREACH]: list(
      tier(2, list(pocket(A, list(g("frigate", 3), g("destroyer", 1))),
        pocket(S, list(g("destroyer", 2), g("cruiser", 1))),
        pocket(S, list(g("cruiser", 2), g("battlecruiser", 1)))), list(g("destroyer", 1))),
      tier(4, list(pocket(A, list(g("destroyer", 3), g("cruiser", 2))),
        pocket(S, list(g("cruiser", 3), g("battlecruiser", 1))),
        pocket(S, list(g("battlecruiser", 2), g("battleship", 1)))), list(g("cruiser", 1))),
      tier(6, list(pocket(A, list(g("cruiser", 3), g("battlecruiser", 2))),
        pocket(S, list(g("battlecruiser", 3), g("battleship", 1))),
        pocket(S, list(g("battleship", 2), g("battlecruiser", 2), g("dreadnought", 1)))),
        list(g("battlecruiser", 1)))),
  }),
  [P.TYPE.OUTPOST]: Object.freeze({
    [W.KIND.DESERTERS]: list(
      tier(2, list(pocket(A, list(g("destroyer", 2), g("cruiser", 2)), list(g("battlecruiser", 1), g("cruiser", 1)))),
        list(g("cruiser", 1))),
      tier(4, list(pocket(A, list(g("cruiser", 3), g("logistics", 1)), list(g("battleship", 1), g("battlecruiser", 1)))),
        list(g("battlecruiser", 1))),
      tier(6, list(pocket(A, list(g("battlecruiser", 2), g("cruiser", 2), g("logistics", 1)),
        list(g("battleship", 2), g("battlecruiser", 1)))), list(g("battleship", 1)))),
  }),
  [P.TYPE.CONVOY]: Object.freeze({
    [W.KIND.SMUGGLING]: list(
      tier(2, list(pocket(A, list(g("destroyer", 2), g("cruiser", 1), g("industrial", 3, HAUL)))),
        list(g("destroyer", 1))),
      tier(4, list(pocket(A, list(g("cruiser", 2), g("tackle", 1), g("industrial", 4, HAUL)))), list(g("cruiser", 1))),
      tier(6, list(pocket(A, list(g("battlecruiser", 2), g("cruiser", 2), g("logistics", 1), g("industrial", 5, HAUL)))),
        list(g("battlecruiser", 1)))),
  }),
  [P.TYPE.CACHE]: Object.freeze({
    [W.KIND.FRONTDEPOT]: list(
      tier(2, list(pocket(S, list(g("cruiser", 3), g("tackle", 1)))), list(g("cruiser", 1))),
      tier(4, list(pocket(S, list(g("cruiser", 3), g("battlecruiser", 1), g("logistics", 1)))),
        list(g("battlecruiser", 1))),
      tier(6, list(pocket(S, list(g("battleship", 1), g("battlecruiser", 2), g("cruiser", 2), g("logistics", 1)))),
        list(g("battleship", 1)))),
    [W.KIND.WRECKEDCONVOY]: list(
      tier(2, list(pocket(S, list(g("destroyer", 2), g("cruiser", 2)))), list(g("destroyer", 1))),
      tier(4, list(pocket(S, list(g("cruiser", 3), g("logistics", 1), g("battlecruiser", 1)))), list(g("cruiser", 1))),
      tier(6, list(pocket(S, list(g("battlecruiser", 2), g("cruiser", 2), g("logistics", 1)))),
        list(g("battlecruiser", 1)))),
  }),
});

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function isWorldVariant(type, variant) {
  return typeof type === "string" && typeof variant === "string" && has(TIERS, type) && has(TIERS[type], variant);
}

function worldTierDefOf(type, tierNo, variant) {
  if (typeof type !== "string" || !has(TIERS, type)) return { ok: false, reason: "UNKNOWN_TYPE" };
  if (typeof variant !== "string" || !has(TIERS[type], variant)) return { ok: false, reason: "UNKNOWN_VARIANT" };
  const tiers = TIERS[type][variant];
  if (!Number.isSafeInteger(tierNo) || tierNo < 1 || tierNo > tiers.length) return { ok: false, reason: "UNKNOWN_TIER" };
  const meta = META[variant];
  return { ok: true, def: Object.freeze({ ...tiers[tierNo - 1], signal: meta.signal, ttlPermille: meta.ttlPermille,
    rewardProfile: meta.rewardProfiles[tierNo - 1] }) };
}

module.exports = { TIERS, META, isWorldVariant, worldTierDefOf };
