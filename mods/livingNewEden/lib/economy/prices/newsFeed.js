"use strict";

const repository = require("./repository");
const { BASE_PERMILLE } = require("./model");
const { NEWS_KINDS } = require("./schema");

const [PRICE_SPIKE, PRICE_CRASH] = NEWS_KINDS;

const factKeyOf = (regionId, commodity, day, kind) => `price:${regionId}:${commodity}:${day}:${kind}`;
const isPositive = (v) => Number.isSafeInteger(v) && v > 0;

function candidateOf(move, open, close, thresholdPermille) {
  if (!move || !isPositive(open) || !isPositive(close) || !isPositive(thresholdPermille)) return null;
  const deltaPermille = Math.trunc(((close - open) * BASE_PERMILLE) / open);
  if (Math.abs(deltaPermille) < thresholdPermille) return null;
  return Object.freeze({ regionId: move.regionId, commodity: move.commodity, day: move.day,
    kind: deltaPermille > 0 ? PRICE_SPIKE : PRICE_CRASH, fromPermille: open, toPermille: close, deltaPermille });
}

function compareCandidates(a, b) {
  const d = Math.abs(b.deltaPermille) - Math.abs(a.deltaPermille);
  if (d !== 0) return d;
  if (a.regionId !== b.regionId) return a.regionId - b.regionId;
  if (a.commodity < b.commodity) return -1;
  return a.commodity > b.commodity ? 1 : 0;
}

function pickFacts(candidates) {
  return (Array.isArray(candidates) ? candidates : []).filter(Boolean).slice().sort(compareCandidates);
}

function writeFactsInTx(tx, candidates, opts) {
  const { day, at, cooldownDays, maxFacts } = opts || {};
  let inserted = 0;
  let cooldown = 0;
  let cut = 0;
  for (const c of pickFacts(candidates)) {
    const factKey = factKeyOf(c.regionId, c.commodity, c.day, c.kind);
    const last = repository.newsLastDayInTx(tx, c.regionId, c.commodity);
    if (!last.ok) return last;
    if (last.day !== null && last.day >= c.day) {
      const has = repository.newsExistsInTx(tx, factKey);
      if (!has.ok) return has;
      if (has.exists) continue;
    }
    if (cooldownDays > 0 && last.day !== null && day - last.day < cooldownDays) {
      cooldown += 1;
      continue;
    }
    if (inserted >= maxFacts) {
      cut += 1;
      continue;
    }
    const r = repository.insertNewsInTx(tx, { factKey,
      regionId: c.regionId, commodity: c.commodity, day: c.day, kind: c.kind, fromPermille: c.fromPermille,
      toPermille: c.toPermille, deltaPermille: c.deltaPermille, at });
    if (!r.ok) return r;
    if (r.inserted) inserted += 1;
  }
  return { ok: true, inserted, cooldown, cut };
}

module.exports = { candidateOf, pickFacts, writeFactsInTx, factKeyOf, PRICE_SPIKE, PRICE_CRASH };
