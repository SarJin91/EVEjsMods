"use strict";

const { ALLIANCE_SLOT_FACTION_IDS } = require("./data/allianceLiveProfiles");

const SLOT_SET = new Set(ALLIANCE_SLOT_FACTION_IDS);

function fallbackName(index) {
  return `Alliance faction ${index + 1}`;
}

function createFactionNameOverlay() {
  let source = null;

  class FactionNames extends Map {
    get(id) {
      const key = Number(id);
      if (source !== null && SLOT_SET.has(key)) {
        try {
          const name = source(key);
          if (typeof name === "string" && name.trim() !== "") return name;
        } catch {
          return super.get(id);
        }
      }
      return super.get(id);
    }
  }

  function wrap(base) {
    const out = new FactionNames(base instanceof Map ? base : []);
    ALLIANCE_SLOT_FACTION_IDS.forEach((slot, index) => {
      if (!Map.prototype.has.call(out, slot)) out.set(slot, fallbackName(index));
    });
    return out;
  }

  function setSlotNameSource(fn) {
    source = typeof fn === "function" ? fn : null;
    return { ok: true };
  }

  return { wrap, setSlotNameSource };
}

module.exports = { createFactionNameOverlay };
