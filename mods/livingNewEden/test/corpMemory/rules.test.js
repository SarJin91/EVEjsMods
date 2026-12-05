"use strict";

const assert = require("node:assert");

const { decayedHeat, tierOf, planKill, coldestKey, isForgotten } = require("../../lib/corpMemory/rules");
const { settingsOf, TIER } = require("../../lib/corpMemory/schema");

const BASE = Object.freeze({ enabled: true, heatPerKill: 10, heatMax: 100, halfLifeMs: 1000, tierWary: 10,
  tierHostile: 30, tierVendetta: 60, forgetBelow: 1, maxRows: 100, maxOwnersPerCharacter: 4, pruneEveryMs: 60000,
  pruneBatch: 10, excludeKinds: "", heatPerTheft: 5, favorPerDefense: 3, favorPerJob: 15, favorMax: 100,
  favorHalfLifeMs: 1000, favorTierGrateful: 10, favorTierTrusted: 30, favorTierHonored: 60,
  favorLossOnKillPermille: 500 });

function settings(extra = {}) {
  const r = settingsOf({ corpMemory: { ...BASE, ...extra } });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

const KILL = Object.freeze({ characterId: 7, ownerId: 1000125, ownerKind: "npc_corp", victimFactionId: 500010,
  victimId: 900001, systemId: 30000142, atMs: 5000, kind: "npc" });

module.exports = ({ test }) => {
  test("CPM1 rules: half-life decay, tiers on the thresholds, planKill new and existing, duplicate", () => {
    const s = settings();
    assert.strictEqual(decayedHeat(40, 0, 1000, 1000), 20, "one half-life halves the heat");
    assert.strictEqual(decayedHeat(40, 500, 100, 1000), 40, "a clock behind heatAt does not grow the heat");
    assert.strictEqual(decayedHeat(Number.NaN, 0, 0, 1000), 0, "bad input = 0");
    assert.deepStrictEqual([9.99, 10, 29.9, 30, 59, 60, 100].map((h) => tierOf(h, s)),
      [TIER.NONE, TIER.WARY, TIER.WARY, TIER.HOSTILE, TIER.HOSTILE, TIER.VENDETTA, TIER.VENDETTA]);

    const first = planKill(null, KILL, 2000, s);
    assert.strictEqual(first.duplicate, false);
    assert.strictEqual(first.isNew, true);
    assert.deepStrictEqual({ ...first.row }, { ownerId: 1000125, characterId: 7, ownerKind: "npc_corp",
      factionId: 500010, heat: 10, heatAt: 2000, kills: 1, thefts: 0, helps: 0, firstAt: 5000, lastKillAt: 5000,
      lastVictimId: 900001, lastTheftAt: 0, lastTheftKey: "", favor: 0, favorAt: 0, lastHelpAt: 0, lastHelpKey: "",
      lastSystemId: 30000142, lastKind: "npc", version: 1 });
    assert.deepStrictEqual([first.tierFrom, first.tierTo], [TIER.NONE, TIER.WARY]);

    assert.deepStrictEqual(planKill(first.row, KILL, 9000, s), { duplicate: true }, "same victimId and atMs");
    const second = planKill(first.row, { ...KILL, victimId: 900002, atMs: 6000, victimFactionId: null }, 3000, s);
    assert.strictEqual(second.isNew, false);
    assert.strictEqual(second.row.heat, 15, "decayed 5 + heatPerKill 10");
    assert.strictEqual(second.row.version, 2);
    assert.strictEqual(second.row.kills, 2);
    assert.strictEqual(second.row.factionId, 0, "a null faction is stored as 0");
    assert.strictEqual(second.row.firstAt, 5000);

    const hot = { ...first.row, heat: 95, heatAt: 3000 };
    assert.strictEqual(planKill(hot, { ...KILL, victimId: 3 }, 3000, s).row.heat, 100, "capped at heatMax");
    const noVictim = planKill(first.row, { ...KILL, victimId: null }, 2000, s);
    assert.strictEqual(noVictim.duplicate, false, "no victimId = no dedupe");

    const rows = [{ ownerId: 3, characterId: 7, heat: 50, heatAt: 0, lastKillAt: 10 },
      { ownerId: 2, characterId: 7, heat: 20, heatAt: 0, lastKillAt: 10 },
      { ownerId: 1, characterId: 7, heat: 20, heatAt: 0, lastKillAt: 10 }];
    assert.deepStrictEqual(coldestKey(rows, 0, s, 99), { ownerId: 1, characterId: 7 }, "tie -> smaller ownerId");
    assert.deepStrictEqual(coldestKey(rows, 0, s, 1), { ownerId: 2, characterId: 7 }, "except skips the owner");
    assert.strictEqual(isForgotten({ heat: 10, heatAt: 0 }, 4000, s), true, "10 / 16 < 1");
    assert.strictEqual(isForgotten({ heat: 10, heatAt: 0 }, 1000, s), false);

    assert.strictEqual(settingsOf({ corpMemory: { ...BASE, tierHostile: 5 } }).ok, false, "thresholds must rise");
    assert.strictEqual(settingsOf({ corpMemory: { ...BASE, excludeKinds: "npc,pirates" } }).ok, false);
    assert.deepStrictEqual([...settings({ excludeKinds: " navy , concord" }).excludeKinds], ["navy", "concord"]);
  });
};
