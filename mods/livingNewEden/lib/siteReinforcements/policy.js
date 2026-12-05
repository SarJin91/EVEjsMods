"use strict";

const { REASON, BANDS, COMMANDER, dayOf, waveKey } = require("./schema");

const HIGHSEC = "highsec";

function bandOf(standing, p) {
  let band = 0;
  for (const n of BANDS) if (standing <= p[`band${n}MaxStanding`]) band = n;
  return band;
}

function countFor(band, p, roll2) {
  const min = p[`band${band}MinCount`];
  const max = p[`band${band}MaxCount`];
  const r = Number.isSafeInteger(roll2) && roll2 >= 0 ? roll2 : 0;
  return min + (r % (max - min + 1));
}

function skip(reason) {
  return { spawn: false, reason };
}

/**
 * @param {{characterId:number, factionId:number, systemId:number, instanceId:number|null, atMs:number}} kill
 * @param {{site:{ok:boolean, combatAnomaly:boolean, excluded:boolean, factionId:number|null},
 *   secClass:"highsec"|"lowsec"|"nullsec"|null, standing:number|null,
 *   killsInSite:number, wavesInSite:number, lastWaveAt:number|null}} facts
 * @param {object} p  frozen settings
 * @param {number} rollPermille  0..999
 * @param {number} [roll2]  second draw of the same stream, picks the group size
 */
function decideWave(kill, facts, p, rollPermille, roll2 = 0) {
  if (!kill || !(Number.isSafeInteger(kill.instanceId) && kill.instanceId > 0)) return skip(REASON.NOT_SITE_KILL);
  const site = facts && facts.site;
  if (!site || site.ok !== true || site.combatAnomaly !== true) return skip(REASON.NOT_COMBAT_ANOMALY);
  if (site.excluded === true) return skip(REASON.EXCLUDED_SITE);
  if (!p.factionIds.includes(kill.factionId)) return skip(REASON.FACTION_OFF);
  if (site.factionId !== null && site.factionId !== undefined && site.factionId !== kill.factionId) {
    return skip(REASON.FACTION_MISMATCH);
  }
  const secClass = facts.secClass;
  const highsec = secClass === HIGHSEC;
  if (typeof secClass !== "string" || !p.secClasses.includes(secClass) || (highsec && p.highsecMaxBand === 0)) {
    return skip(REASON.SEC_CLASS);
  }
  const standing = facts.standing;
  if (typeof standing !== "number" || !Number.isFinite(standing)) return skip(REASON.STANDING_UNKNOWN);
  const raw = bandOf(standing, p);
  if (raw === 0) return skip(REASON.STANDING_OK);
  if (!(facts.killsInSite >= p.triggerKills)) return skip(REASON.TOO_FEW_KILLS);
  const waveIndex = Number.isSafeInteger(facts.wavesInSite) && facts.wavesInSite >= 0 ? facts.wavesInSite : 0;
  if (waveIndex >= p.maxWavesPerSite) return skip(REASON.SITE_WAVES_MAX);
  if (Number.isFinite(facts.lastWaveAt) && kill.atMs - facts.lastWaveAt < p.waveGapMs) return skip(REASON.WAVE_GAP);
  const band = highsec ? Math.min(raw, p.highsecMaxBand) : raw;
  if (!(rollPermille < p[`band${band}Permille`])) return skip(REASON.CHANCE_MISS);
  const day = dayOf(kill.atMs);
  return {
    spawn: true,
    band,
    count: countFor(band, p, roll2),
    specialKind: band === 3 && p.band3Commander === true && !highsec ? COMMANDER : null,
    waveIndex,
    day,
    key: waveKey(day, kill.systemId, kill.instanceId, kill.characterId, waveIndex),
  };
}

module.exports = { decideWave, bandOf, countFor };
