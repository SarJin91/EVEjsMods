"use strict";

const { createRng, deriveSeed } = require("../../util/rng");
const { PREFIXES, NOUNS } = require("../../freeCorps/data/nameParts");

const ALLIANCE_SUFFIXES = Object.freeze(["Alliance", "Coalition", "Compact", "Accord", "League", "Union", "Federation",
  "Collective", "Consortium", "Pact"]);

const TICKER_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const TICKER_MAX_BASE = 4;
const TICKER_MIN_BASE = 3;
const TICKER_TAIL = 2;
const TICKER_PAD = "X";
const PATTERN_WITH_NOUN = 2;

function tickerBase(words) {
  let base = words.map((w) => w.charAt(0).toUpperCase()).join("").slice(0, TICKER_MAX_BASE);
  const first = words[0].toUpperCase();
  for (let i = 1; base.length < TICKER_MIN_BASE && i < first.length; i += 1) base += first.charAt(i);
  while (base.length < TICKER_MIN_BASE) base += TICKER_PAD;
  return base;
}

function allianceNameOf(p) {
  const rng = createRng(deriveSeed(p.worldSeed, "paname", p.allianceId, p.attempt));
  const pattern = rng.nextInt(0, PATTERN_WITH_NOUN);
  const parts = [rng.pick(PREFIXES)];
  if (pattern === PATTERN_WITH_NOUN) parts.push(rng.pick(NOUNS));
  parts.push(rng.pick(ALLIANCE_SUFFIXES));
  const name = parts.join(" ");
  const base = tickerBase(name.split(" "));
  if (p.attempt === 0) return { name, ticker: base };
  let tail = "";
  for (let i = 0; i < TICKER_TAIL; i += 1) tail += TICKER_CHARS.charAt(rng.nextInt(0, TICKER_CHARS.length - 1));
  return { name, ticker: base.slice(0, TICKER_MIN_BASE) + tail };
}

module.exports = { ALLIANCE_SUFFIXES, allianceNameOf };
