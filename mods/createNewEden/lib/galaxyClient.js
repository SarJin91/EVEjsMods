"use strict";

const zlib = require("node:zlib");
const { METERS_PER_LIGHT_YEAR } = require("./generator");

const REPORT_TAG = "CLIENT";
const REPORT_LINES = 64;
const REQUEST_INTERVAL_MS = 1000;
const MAX_CHARACTERS = 256;
const LINE_SEPARATOR = "|";
const LINE_RE = /^(?:data|security|places|lists|names|content|map|flat|starmap|route|autopilot|refresh):[ -~]{1,96}$/;

const POSITION_UNITS_PER_LIGHT_YEAR = 1e6;
const SECURITY_UNITS = 100;

const positionOf = ({ x, y, z }) => [x, y, z]
  .map((metres) => Math.round((metres / METERS_PER_LIGHT_YEAR) * POSITION_UNITS_PER_LIGHT_YEAR));

/** The login protocol rounds fractions, so the data has only whole numbers. */
function packGalaxy(season, shiftLy) {
  const data = {
    lightYear: METERS_PER_LIGHT_YEAR,
    positionUnits: POSITION_UNITS_PER_LIGHT_YEAR,
    shiftLy,
    systems: season.systems.map((system) => [system.id, ...positionOf(system), Math.round(system.security * SECURITY_UNITS),
      system.factionId || 0]),
    links: season.links.map(({ a, b, gateA, gateB }) => [a, b, gateA, gateB]),
    pochven: season.pochven.map((system) => [system.id, ...positionOf(system)]),
  };
  const { zarzakh } = season;
  if (zarzakh) {
    data.zarzakh = { system: [zarzakh.id, ...positionOf(zarzakh)],
      links: zarzakh.links.map(({ gate, system, systemGate }) => [zarzakh.id, system, gate, systemGate]) };
  }
  return zlib.deflateSync(Buffer.from(JSON.stringify(data)), { level: 9 }).toString("base64");
}

function textOf(value) {
  if (Buffer.isBuffer(value)) return value.toString("latin1");
  if (value !== null && typeof value === "object" && "value" in value) return textOf(value.value);
  return typeof value === "string" ? value : "";
}

function characterOf(session) {
  const id = Number(session && (session.characterID || session.charid));
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

/** @returns {{ok:true, getGalaxy:Function, reportClient:Function}|{ok:false, reason:string}} */
function createGalaxyClient({ season, settings, logger, now = () => Date.now() }) {
  const data = packGalaxy(season, settings.outsideShiftLy);
  if (data.length > settings.maxClientDataBytes) return { ok: false, reason: `DATA_TOO_LARGE: ${data.length} bytes` };
  const granted = new Map();

  function getGalaxy(session, knownHash) {
    const character = characterOf(session);
    if (character === 0) return { ok: false, reason: "NO_CHARACTER" };
    const at = now();
    const previous = granted.get(character);
    if (previous && at - previous.at < REQUEST_INTERVAL_MS) return { ok: false, reason: "RATE_LIMIT" };
    granted.delete(character);
    granted.set(character, { at, lines: REPORT_LINES });
    if (granted.size > MAX_CHARACTERS) granted.delete(granted.keys().next().value);
    const hash = season.contentHash;
    return textOf(knownHash) === hash ? { ok: true, same: true } : { ok: true, hash, data };
  }

  function reportClient(session, value) {
    const character = characterOf(session);
    const grant = granted.get(character);
    if (!grant) return { ok: false, reason: "NO_GALAXY" };
    const lines = textOf(value).split(LINE_SEPARATOR).filter((line) => LINE_RE.test(line)).slice(0, grant.lines);
    grant.lines -= lines.length;
    for (const line of lines) logger.log(`${REPORT_TAG}:${line} (character ${character})`);
    return { ok: true, logged: lines.length };
  }

  return { ok: true, getGalaxy, reportClient };
}

module.exports = { REPORT_LINES, createGalaxyClient };
