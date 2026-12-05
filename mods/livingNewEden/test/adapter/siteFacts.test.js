"use strict";

const assert = require("node:assert");

const { readCombatSiteFactsFrom } = require("../../lib/adapter/siteFacts");

function universeSummary(extra = {}) {
  return { instanceID: 7001, templateID: "universe:combat:42", solarSystemID: 30002510, siteFamily: "combat",
    siteKind: "anomaly", siteOrigin: "universe_dungeon", factionID: 500011, instanceScope: "public",
    ownership: { visibilityScope: "public" }, runtimeFlags: { universeSeeded: true }, metadata: {}, ...extra };
}

function runtimeOf(summaries) {
  const calls = [];
  return { calls, getInstanceSummary: (id) => { calls.push(id); return summaries[id] || null; } };
}

module.exports = ({ test }) => {
  test("SF1 site facts: a universe combat anomaly, a mission, a private site, an lne_event site, no instance", () => {
    const rt = runtimeOf({
      1: universeSummary(),
      2: universeSummary({ runtimeFlags: { universeSeeded: false, missionRuntime: true }, siteOrigin: "mission" }),
      3: universeSummary({ instanceScope: "private" }),
      4: universeSummary({ siteOrigin: "lne_event", factionID: 0 }),
    });
    assert.deepStrictEqual(readCombatSiteFactsFrom(rt, 1), { ok: true, combatAnomaly: true, excluded: false,
      factionId: 500011, systemId: 30002510, reason: null });
    const mission = readCombatSiteFactsFrom(rt, 2);
    assert.deepStrictEqual([mission.combatAnomaly, mission.excluded, mission.reason], [false, true, "NOT_UNIVERSE"]);
    const priv = readCombatSiteFactsFrom(rt, 3);
    assert.deepStrictEqual([priv.combatAnomaly, priv.excluded], [true, true]);
    const event = readCombatSiteFactsFrom(rt, 4);
    assert.deepStrictEqual([event.combatAnomaly, event.excluded, event.reason, event.factionId],
      [false, false, "LNE_EVENT", null]);
    assert.deepStrictEqual(readCombatSiteFactsFrom(rt, 5), { ok: false, reason: "NO_INSTANCE" });
    assert.deepStrictEqual(rt.calls, [1, 2, 3, 4, 5]);
    assert.deepStrictEqual(readCombatSiteFactsFrom(rt, 0), { ok: false, reason: "INVALID_INPUT" });
    assert.strictEqual(readCombatSiteFactsFrom({}, 1).reason, "SEAM_UNAVAILABLE");
    const threw = readCombatSiteFactsFrom({ getInstanceSummary: () => { throw new Error("cache boom"); } }, 1);
    assert.deepStrictEqual(threw, { ok: false, reason: "SEAM_UNAVAILABLE", detail: "cache boom" });
  });
};
