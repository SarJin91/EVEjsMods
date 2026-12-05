"use strict";

const assert = require("node:assert");

const { observeKill, setSiteReinforcements, getSiteReinforcements, wrapNpcKillStandingLoss } =
  require("../../lib/adapter/killObservation");

function recorder(seen, name) {
  return { onNpcKill(kill) { seen.push([name, kill]); return { ok: true }; } };
}

function depsWith(seen, withSite) {
  return {
    resolveVictimFactionID: () => 500011,
    getStandings: () => recorder(seen, "standings"),
    getSeasons: () => recorder(seen, "seasons"),
    getSiteReinforcements: withSite ? () => recorder(seen, "siteReinforcements") : () => null,
  };
}

module.exports = ({ test }) => {
  test("KOS1 site kill: only siteReinforcements gets siteInstanceId, other listeners see the unchanged kill", () => {
    const victim = { itemID: 4001, systemID: 30002510, dungeonSiteInstanceID: 7001 };
    const opts = { nowMs: 1700000000000, systemID: 30002510 };
    const base = { characterId: 42, victimFactionId: 500011, systemId: 30002510, atMs: 1700000000000, victimId: 4001,
      rewardable: true };

    const before = [];
    observeKill(null, victim, 42, opts, depsWith(before, false));
    const after = [];
    const r = observeKill(null, victim, 42, opts, depsWith(after, true));
    assert.deepStrictEqual(before, [["standings", base], ["seasons", base]]);
    assert.deepStrictEqual(after, [["standings", base], ["seasons", base],
      ["siteReinforcements", { ...base, siteInstanceId: 7001 }]]);
    assert.deepStrictEqual(Object.keys(r.results), ["standings", "seasons", "siteReinforcements"]);

    const outside = [];
    const ro = observeKill(null, { itemID: 4002, systemID: 30002510 }, 42, opts, depsWith(outside, true));
    assert.deepStrictEqual(outside.map(([n]) => n), ["standings", "seasons"]);
    assert.ok(!Object.prototype.hasOwnProperty.call(ro.results, "siteReinforcements"));
    const zero = [];
    observeKill(null, { itemID: 4003, dungeonSiteInstanceID: 0 }, 42, opts, depsWith(zero, true));
    assert.deepStrictEqual(zero.map(([n]) => n), ["standings", "seasons"]);

    const ambient = [];
    const ra = observeKill(null, victim, 42, opts, { ...depsWith(ambient, true), isAmbientVictim: () => true });
    assert.deepStrictEqual([ra.skipped, ambient.length], ["AMBIENT", 0]);

    const viaWrap = [];
    setSiteReinforcements(recorder(viaWrap, "siteReinforcements"));
    assert.ok(getSiteReinforcements());
    const wrap = wrapNpcKillStandingLoss(() => ({ applied: true }), { resolveVictimFactionID: () => 500011,
      getLiberation: () => null, getStandings: () => null, getPlayerActivity: () => null, getFrontJobs: () => null,
      getSeasons: () => null });
    assert.deepStrictEqual(wrap.wrapped(victim, 42, opts), { applied: true });
    assert.deepStrictEqual(viaWrap, [["siteReinforcements", { ...base, siteInstanceId: 7001 }]]);
    setSiteReinforcements(null);
    assert.strictEqual(getSiteReinforcements(), null);
  });
};
