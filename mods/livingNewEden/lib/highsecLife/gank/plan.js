"use strict";

const { createRng, deriveSeed } = require("../../util/rng");
const { GANK_HULLS, FALLBACK_EMPIRE } = require("./data");
const { rhythmPermille } = require("../density");

const PERMILLE = 1000;
const HOUR_MS = 3600000;
const HOURS_PER_DAY = 24;
const ROLL = Object.freeze({ QUIET: "QUIET", GANK: "GANK" });

function bucketOf(now, bucketMs) {
  return Math.floor(now / bucketMs);
}

function curveAt(hourCurvePermille, at) {
  const hour = Math.floor(at / HOUR_MS) % HOURS_PER_DAY;
  return Array.isArray(hourCurvePermille) && Number.isSafeInteger(hourCurvePermille[hour])
    ? hourCurvePermille[hour] : PERMILLE;
}

function planGank(systemId, bucket, worldSeed, hourCurvePermille, G, hourOf, chanceBonusPermille = 0) {
  const rng = createRng(deriveSeed(worldSeed >>> 0, "hs-gank", systemId, bucket));
  const at = bucket * G.bucketMs + rng.nextInt(0, G.bucketMs - 1);
  const fromRhythm = rhythmPermille(hourOf, systemId, bucket * G.bucketMs);
  const curve = fromRhythm !== null ? fromRhythm : curveAt(hourCurvePermille, at);
  const bonus = Number.isSafeInteger(chanceBonusPermille) && chanceBonusPermille > 0 ? chanceBonusPermille : 0;
  const base = G.chancePermille * curve;
  const chance = bonus === 0 ? Math.floor(base / PERMILLE)
    : Math.min(PERMILLE, Math.floor((base * (PERMILLE + bonus)) / (PERMILLE * PERMILLE)));
  const hit = rng.nextInt(0, PERMILLE - 1) < chance;
  const victimKind = rng.nextInt(0, PERMILLE - 1) < G.freighterPermille ? "freighter" : "industrial";
  const gankers = victimKind === "freighter"
    ? rng.nextInt(G.gankersFreighterMin, G.gankersFreighterMax)
    : rng.nextInt(G.gankersHaulerMin, G.gankersHaulerMax);
  if (!hit) return { roll: ROLL.QUIET, at };
  return { roll: ROLL.GANK, at, victimKind, gankers };
}

function hullsOf(factionId) {
  return GANK_HULLS[factionId] || GANK_HULLS[FALLBACK_EMPIRE];
}

module.exports = { ROLL, bucketOf, planGank, hullsOf };
