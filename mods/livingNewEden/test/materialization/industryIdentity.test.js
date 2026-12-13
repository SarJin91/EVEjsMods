"use strict";

const assert = require("node:assert");

const { createIndustryIdentity } = require("../../lib/materialization/industryIdentity");

const ROLE_BY_PROFILE = Object.freeze({ ore_mining_venture: "mining", ore_mining_badger_hauler: "logistics" });

module.exports = ({ test }) => {
  test("II1 industry identity: role corporation, ownerId wins, fallback without role, off / missing / throw keep "
    + "the spec", () => {
    const asked = [];
    const bumps = [];
    const corps = { "500001:mining": 1000005, "500001:logistics": 1000002, "500002:null": 1000051 };
    const make = (over = {}) => createIndustryIdentity({ enabled: true, trackCap: 512,
      corporationFor: (factionId, role) => {
        asked.push([factionId, role]);
        const id = corps[`${factionId}:${role}`];
        return id === undefined ? null : id;
      },
      industryRoleOf: (profileId) => ROLE_BY_PROFILE[profileId] || null,
      bump: (name) => bumps.push(name), ...over });
    const ii = make();
    const miner = { profileId: "ore_mining_venture", anchorDescriptor: { kind: "stargate", itemID: 1 } };
    const hauler = { profileId: "ore_mining_badger_hauler" };

    assert.deepStrictEqual(ii.withIndustryIdentity(miner, 500001),
      { ...miner, industryIdentity: { corporationId: 1000005, trackCap: 512 } });
    assert.strictEqual(miner.industryIdentity, undefined, "the input spec is not mutated");
    assert.deepStrictEqual(ii.withIndustryIdentity(hauler, 500001).industryIdentity,
      { corporationId: 1000002, trackCap: 512 });
    assert.deepStrictEqual(ii.withIndustryIdentity(miner, 500002).industryIdentity,
      { corporationId: 1000051, trackCap: 512 }, "no role corporation -> the faction corporation");
    assert.deepStrictEqual(asked.slice(-2), [[500002, "mining"], [500002, null]]);

    const owned = { ...miner, ownerId: 98000011 };
    const before = asked.length;
    assert.deepStrictEqual(ii.withIndustryIdentity(owned, 500001).industryIdentity,
      { corporationId: 98000011, trackCap: 512 });
    assert.strictEqual(asked.length, before, "ownerId wins without asking the registry");

    const navy = { profileId: "caldari_navy_cruiser" };
    assert.strictEqual(ii.withIndustryIdentity(navy, 500001), navy);

    assert.strictEqual(ii.withIndustryIdentity(miner, 500099), miner);
    assert.deepStrictEqual(bumps, ["industryCorporationMissing"]);

    assert.strictEqual(make({ enabled: false }).withIndustryIdentity(miner, 500001), miner);
    assert.strictEqual(make({ industryRoleOf: undefined }).withIndustryIdentity(miner, 500001), miner);
    assert.strictEqual(make({ corporationFor: () => { throw new Error("registry down"); } })
      .withIndustryIdentity(miner, 500001), miner);
    assert.strictEqual(make({ industryRoleOf: () => { throw new Error("seam down"); } })
      .withIndustryIdentity(miner, 500001), miner);
  });
};
