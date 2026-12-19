"use strict";

const research = require("./research");

const KIND = Object.freeze({ NONE: "NONE", BPC: "BPC", BPO: "BPO" });

function none(reason) {
  return { kind: KIND.NONE, reason };
}

function rollDrop({ candidates, cfg, rng, salvageFix }) {
  if (!(rng() < cfg.dropChance)) return none("NO_ROLL");
  const list = Array.isArray(candidates) ? candidates.filter((c) => c && c.entry) : [];
  if (list.length === 0) return none("NO_CANDIDATES");
  const kind = rng() < cfg.bpoShare ? KIND.BPO : KIND.BPC;
  if (kind === KIND.BPC && salvageFix !== true) return none("NO_SALVAGE_FIX");
  const field = kind === KIND.BPO ? "bpo" : "bpc";
  let lockedSkipped = 0;
  const eligible = list
    .filter((c) => {
      if (research.dropEligibility(c.row, c.entry, cfg, c.locked === true)[field] === true) return true;
      if (c.locked === true && research.dropEligibility(c.row, c.entry, cfg)[field] === true) lockedSkipped += 1;
      return false;
    })
    .sort((a, b) => a.entry.productTypeId - b.entry.productTypeId);
  const skipped = lockedSkipped > 0 ? { lockedSkipped } : {};
  if (eligible.length === 0) return { ...none("LIMIT"), ...skipped };
  const picked = eligible[Math.min(eligible.length - 1, Math.floor(rng() * eligible.length))].entry;
  if (kind === KIND.BPO) return { kind, entry: picked, ...skipped };
  return { kind, entry: picked, runs: research.bpcRunsFor(picked, cfg), ...skipped };
}

module.exports = { KIND, rollDrop };
