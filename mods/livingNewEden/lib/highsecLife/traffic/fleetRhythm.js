"use strict";

const PERMILLE = 1000;

function clampPermille(value) {
  return Math.min(PERMILLE, Math.max(0, value));
}

/**
 * @param {() => (object|null)} getRhythm  lazy getter of the rhythm facade
 * @param {{ fallback: () => void }} [sink] called once per failed or invalid read
 * @returns {((systemId: number, atMs: number) => (number|null)) | null}
 */
function fleetActivityOf(getRhythm, sink) {
  if (typeof getRhythm !== "function") return null;
  const fallback = () => {
    if (sink && typeof sink.fallback === "function") {
      try {
        sink.fallback();
      } catch (_err) {
      }
    }
    return null;
  };
  return (systemId, atMs) => {
    let value;
    try {
      const r = getRhythm();
      if (!r || r.available !== true || typeof r.activityPermille !== "function") return null;
      value = r.activityPermille(systemId, atMs);
    } catch (_err) {
      return fallback();
    }
    if (typeof value !== "number" || !Number.isFinite(value)) return fallback();
    return clampPermille(Math.round(value));
  };
}

/**
 * @param {number} spawnPermille  integer 0..1000
 * @param {number|null} rhythmPermille
 * @returns {number}
 */
function spawnThresholdOf(spawnPermille, rhythmPermille) {
  if (rhythmPermille === null || rhythmPermille === undefined) return spawnPermille;
  const p = Number.isFinite(rhythmPermille) ? clampPermille(rhythmPermille) : PERMILLE;
  return Math.max(0, Math.floor(spawnPermille * p / PERMILLE));
}

module.exports = { fleetActivityOf, spawnThresholdOf };
