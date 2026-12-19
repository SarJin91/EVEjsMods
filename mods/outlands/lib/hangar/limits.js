"use strict";

const { nameOfSize } = require("../stations/types");

const SHIP_LIMIT_SETTINGS = Object.freeze({
  mini: "stationMiniShipLimit",
  standard: "stationStandardShipLimit",
  huge: "stationHugeShipLimit",
});
const VOLUME_LIMIT_SETTINGS = Object.freeze({
  mini: "stationMiniHangarVolumeLimit",
  standard: "stationStandardHangarVolumeLimit",
  huge: "stationHugeHangarVolumeLimit",
});

function limitsFor(settings, size) {
  if (!Object.prototype.hasOwnProperty.call(SHIP_LIMIT_SETTINGS, size)) return null;
  const ships = Number(settings && settings[SHIP_LIMIT_SETTINGS[size]]);
  const volume = Number(settings && settings[VOLUME_LIMIT_SETTINGS[size]]);
  if (!Number.isFinite(ships) || !Number.isFinite(volume)) return null;
  return { ships, volume };
}

function checkEntry({ usage, incoming, limits }) {
  if (incoming.ships > 0 && usage.ships + incoming.ships > limits.ships) {
    return { ok: false, reason: "SHIP_LIMIT", limit: limits.ships };
  }
  if (incoming.volume > 0 && usage.volume + incoming.volume > limits.volume) {
    return { ok: false, reason: "VOLUME_LIMIT", limit: limits.volume };
  }
  return { ok: true };
}

function groupDigits(value) {
  return String(Math.round(Number(value) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function messageOf(reason, size, limit) {
  const hangar = `${nameOfSize(size)} hangar`;
  if (reason === "SHIP_LIMIT") return `${hangar}: ${groupDigits(limit)} ships per pilot.`;
  return `${hangar}: ${groupDigits(limit)} m3 per pilot.`;
}

module.exports = { SHIP_LIMIT_SETTINGS, VOLUME_LIMIT_SETTINGS, limitsFor, checkEntry, messageOf };
