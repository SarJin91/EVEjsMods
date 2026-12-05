"use strict";

const { createRng, deriveSeed } = require("../../util/rng");
const { slotNameOf } = require("./gangs");

const GANKER_OWNER_KIND = "ganker";
const TICKER_MAX = 5;
const TICKER_MIN = 2;
const TICKER_FILL = "G";
const NAME_MAX = 50;

const isPosInt = (v) => Number.isSafeInteger(v) && v > 0;

function tickerOf(name, slot) {
  const digits = isPosInt(slot) ? String(slot) : "";
  const words = typeof name === "string" ? name.toUpperCase().split(/\s+/).filter((w) => w !== "") : [];
  const initials = words.map((w) => (w.match(/[A-Z]/) || [""])[0]).join("");
  const rest = words.join("").replace(/[^A-Z]/g, "");
  let letters = initials.length >= TICKER_MIN ? initials : `${initials}${rest.slice(initials.length ? 1 : 0)}`;
  letters = letters.slice(0, Math.max(0, TICKER_MAX - digits.length));
  let ticker = `${letters}${digits}`.slice(0, TICKER_MAX);
  while (ticker.length < TICKER_MIN) ticker = `${TICKER_FILL}${ticker}`;
  return ticker;
}

function gangCorpSpecOf(p) {
  if (!p || typeof p !== "object" || !isPosInt(p.slot) || !isPosInt(p.slots) || p.slot > p.slots
    || typeof p.getSystem !== "function" || typeof p.securityRating !== "number"
    || !Number.isFinite(p.securityRating) || !Array.isArray(p.stations) || !Array.isArray(p.bloodlineIds)) {
    return { ok: false, reason: "INVALID_INPUT" };
  }
  const name = slotNameOf(p.worldSeed, p.slot);
  if (typeof name !== "string" || name.length < 1 || name.length > NAME_MAX) {
    return { ok: false, reason: "INVALID_INPUT" };
  }
  if (p.stations.length === 0) return { ok: false, reason: "NO_STATION" };
  const bloodlines = p.bloodlineIds.filter(isPosInt);
  if (bloodlines.length === 0) return { ok: false, reason: "NO_BLOODLINES" };
  const station = p.stations[Math.floor(((p.slot - 1) * p.stations.length) / p.slots)];
  if (!station || !isPosInt(station.stationId) || !isPosInt(station.systemId)) {
    return { ok: false, reason: "NO_STATION" };
  }
  const sys = p.getSystem(station.systemId);
  if (!sys || !isPosInt(sys.constellationId) || !isPosInt(sys.regionId)) return { ok: false, reason: "NO_SYSTEM" };
  const rng = createRng(deriveSeed(p.worldSeed >>> 0, "hs-gank-corp", p.slot));
  const offset = rng.nextInt(0, bloodlines.length - 1);
  return { ok: true, spec: {
    ownerKind: GANKER_OWNER_KIND,
    ownerId: p.slot,
    corporation: { name, ticker: tickerOf(name, p.slot),
      description: `${name} is a gang of highsec suicide gankers. They hunt haulers and freighters.` },
    members: 1,
    stationId: station.stationId,
    stationCorporationId: isPosInt(station.corporationId) ? station.corporationId : null,
    systemId: station.systemId,
    constellationId: sys.constellationId,
    regionId: sys.regionId,
    bloodlineIds: bloodlines.slice(offset).concat(bloodlines.slice(0, offset)),
    securityRating: p.securityRating,
  } };
}

module.exports = { GANKER_OWNER_KIND, gangCorpSpecOf, tickerOf };
