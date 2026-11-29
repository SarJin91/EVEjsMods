"use strict";

const assert = require("node:assert");

const { buildStandingHostility, factionOfCandidate, factionOfRegistryCandidate, rankHostiles, engagementKindOf } =
  require("../../lib/npcHostility/rules");
const { createHostility } = require("../../lib/battle/data/hostility");

const CALDARI = 500001;
const GALLENTE = 500004;
const GURISTAS = 500010;
const ANGEL = 500011;
const SERPENTIS = 500020;
const BLOOD = 500012;

const ROWS = Object.freeze([
  { fromId: CALDARI, toId: GURISTAS, standing: -9 },
  { fromId: GURISTAS, toId: CALDARI, standing: -9 },
  { fromId: CALDARI, toId: SERPENTIS, standing: -1 },
  { fromId: CALDARI, toId: GALLENTE, standing: -5 },
  { fromId: GALLENTE, toId: CALDARI, standing: -5 },
  { fromId: ANGEL, toId: SERPENTIS, standing: 8 },
  { fromId: SERPENTIS, toId: ANGEL, standing: 8 },
]);

const P = Object.freeze({ hostileBelowStanding: 0, vetoFriendlyTable: true });

module.exports = ({ test }) => {
  test("NH1 standing hostility: min of both directions, threshold, friendly table veto, faction resolution", () => {
    const friendly = createHostility();
    const h = buildStandingHostility(ROWS, friendly, P);
    assert.strictEqual(h(CALDARI, GURISTAS), true, "Caldari x Guristas -9");
    assert.strictEqual(h(GURISTAS, CALDARI), true, "symmetric");
    assert.strictEqual(h(CALDARI, SERPENTIS), true, "min(-1, missing 0) below 0");
    assert.strictEqual(buildStandingHostility(ROWS, friendly, { ...P, hostileBelowStanding: -5 })(CALDARI, SERPENTIS),
      false, "-1 is not below -5");
    assert.strictEqual(h(CALDARI, GALLENTE), false, "empire bloc vetoes -5");
    assert.strictEqual(buildStandingHostility(ROWS, friendly, { ...P, vetoFriendlyTable: false })(CALDARI, GALLENTE),
      true, "without the veto -5 is hostile");
    assert.strictEqual(h(ANGEL, SERPENTIS), false, "+8");
    assert.strictEqual(h(0, GURISTAS), false, "faction 0");
    assert.strictEqual(h(CALDARI, CALDARI), false, "same faction");
    assert.strictEqual(h(CALDARI, BLOOD), false, "no row is neutral");

    const chain = (byChar, byCorp) => ({ chainOf(ref) {
      if (ref.characterId !== undefined) return byChar ? { ok: true, found: true, factionId: byChar } : { ok: true, found: false };
      return byCorp ? { ok: true, found: true, factionId: byCorp } : { ok: true, found: false };
    } });
    const c = { ownerId: 9000001, corporationId: 1000127, vendorFactionId: GURISTAS };
    assert.deepStrictEqual(factionOfCandidate(c, chain(SERPENTIS, null)), { factionId: SERPENTIS, source: "pilot" });
    assert.deepStrictEqual(factionOfCandidate(c, chain(null, ANGEL)), { factionId: ANGEL, source: "corporation" });
    assert.deepStrictEqual(factionOfCandidate(c, chain(null, null)), { factionId: GURISTAS, source: "vendor" });
    assert.deepStrictEqual(factionOfCandidate(c, { chainOf: () => ({ ok: false, reason: "AFFILIATION_DISABLED" }) }),
      { factionId: GURISTAS, source: "vendor" }, "a refusing registry leaves the vendor");
    assert.deepStrictEqual(factionOfCandidate({ ...c, vendorFactionId: 0 }, null), { factionId: 0, source: "none" });

    const ranked = rankHostiles([
      { entityId: 5, distanceMeters: 900, factionId: GURISTAS },
      { entityId: 4, distanceMeters: 100, factionId: GALLENTE },
      { entityId: 3, distanceMeters: 900, factionId: GURISTAS },
      { entityId: 2, distanceMeters: 50, factionId: 0 },
    ], CALDARI, h, 8);
    assert.deepStrictEqual(ranked.map((r) => r.entityId), [3, 5], "hostile only, by distance then id");
    assert.deepStrictEqual(rankHostiles([{ entityId: 3, distanceMeters: 1, factionId: GURISTAS },
      { entityId: 4, distanceMeters: 2, factionId: GURISTAS }], CALDARI, h, 1).map((r) => r.entityId), [3]);
    assert.deepStrictEqual([engagementKindOf("lneBounty"), engagementKindOf(null), engagementKindOf(" ")],
      ["lneBounty", "lneHostility", "lneHostility"]);
  });

  test("NH13 faction order pilot > owner tag > corporation > vendor, attackers of our ships ranked first", () => {
    const chain = (byChar, byCorp) => ({ chainOf(ref) {
      if (ref.characterId !== undefined) return byChar ? { ok: true, found: true, factionId: byChar } : { ok: true, found: false };
      return byCorp ? { ok: true, found: true, factionId: byCorp } : { ok: true, found: false };
    } });
    const c = { ownerId: 9000001, corporationId: 1000127, vendorFactionId: CALDARI };
    assert.deepStrictEqual(factionOfCandidate(c, chain(SERPENTIS, ANGEL), GURISTAS),
      { factionId: SERPENTIS, source: "pilot" }, "a registry pilot beats the tag");
    assert.deepStrictEqual(factionOfCandidate(c, chain(null, ANGEL), GURISTAS), { factionId: GURISTAS, source: "tag" },
      "the tag beats the registry corporation");
    assert.deepStrictEqual(factionOfCandidate(c, null, GURISTAS), { factionId: GURISTAS, source: "tag" },
      "the tag beats the vendor");
    assert.deepStrictEqual(factionOfCandidate(c, chain(null, null), 0), { factionId: CALDARI, source: "vendor" });
    assert.deepStrictEqual(factionOfCandidate({ ownerId: 0, corporationId: 0, vendorFactionId: 0 }, null, 0),
      { factionId: 0, source: "none" });

    const h = buildStandingHostility(ROWS, createHostility(), P);
    const ranked = rankHostiles([
      { entityId: 7, distanceMeters: 50, factionId: GURISTAS },
      { entityId: 8, distanceMeters: 900, factionId: BLOOD, attackingId: 101 },
      { entityId: 9, distanceMeters: 10, factionId: 0 },
    ], CALDARI, h, 8);
    assert.deepStrictEqual(ranked.map((r) => [r.entityId, r.attackingId]), [[8, 101], [7, 0]],
      "an attacker of our ship passes with a neutral faction and comes first");
  });

  test("NH23 registry faction of a traffic ship: pilot > tag > presented, relation filter, vendor never counts", () => {
    const registry = (factionId, relation) => ({ chainOf(ref) {
      if (ref.characterId === undefined) return { ok: true, found: true, factionId: ANGEL, relation: "MEMBER" };
      return factionId ? { ok: true, found: true, factionId, relation } : { ok: true, found: false };
    } });
    const presented = (r) => () => r;
    const MEMBER = ["MEMBER"];
    const c = { entityId: 701, ownerId: 9000001, corporationId: 1000127, vendorFactionId: GURISTAS };
    const caldariMember = presented({ ok: true, found: true, factionId: CALDARI, relation: "MEMBER" });
    assert.deepStrictEqual(factionOfRegistryCandidate(c, registry(SERPENTIS, "MEMBER"), 0, caldariMember, MEMBER),
      { factionId: SERPENTIS, source: "pilot" });
    assert.deepStrictEqual(factionOfRegistryCandidate(c, registry(SERPENTIS, "ALIGNED"), 0, caldariMember, MEMBER),
      { factionId: CALDARI, source: "presented" }, "an aligned pilot falls through to presented");
    assert.deepStrictEqual(factionOfRegistryCandidate(c, null, 0, caldariMember, MEMBER),
      { factionId: CALDARI, source: "presented" });
    const none = { factionId: 0, source: "none" };
    for (const r of [{ ok: true, found: true, factionId: CALDARI, relation: "ALIGNED" },
      { ok: true, found: true, factionId: CALDARI, relation: "NONE" }, { ok: true, found: false },
      { ok: false, reason: "NOT_RUNNING" }, null]) {
      assert.deepStrictEqual(factionOfRegistryCandidate(c, registry(null), 0, presented(r), MEMBER), none,
        JSON.stringify(r));
    }
    const throws = () => {
      throw new Error("boom");
    };
    assert.deepStrictEqual(factionOfRegistryCandidate(c, { chainOf: throws }, 0, throws, MEMBER), none);
    assert.deepStrictEqual(factionOfRegistryCandidate(c, registry(null), 0, presented(null), MEMBER), none,
      "the vendor faction and the registry corporation are ignored");
    assert.deepStrictEqual(factionOfRegistryCandidate(c, registry(null), GURISTAS, presented(null), MEMBER),
      { factionId: GURISTAS, source: "tag" });
    assert.deepStrictEqual(factionOfRegistryCandidate(c, registry(null), 0,
      presented({ ok: true, found: true, factionId: CALDARI, relation: "ALIGNED" }), ["MEMBER", "ALIGNED"]),
    { factionId: CALDARI, source: "presented" }, "the relation list is configurable");
  });
};
