"use strict";

const assert = require("node:assert");

const RR = require("../../lib/corpMemory/reactionRules");
const { CORP_NAME_FALLBACK } = require("../../lib/corpMemory/schema");

const C1 = 90000001;
const LNE_A = 98000001;
const LNE_B = 98000002;
const NPC_A = 1000125;
const CALDARI = 500001;
const GURISTAS = 500010;
const DAY = 86400000;
const T0 = 1760000000000;

module.exports = ({ test }) => {
  test("CMR1 reaction rules: mail tier and key, hunt grudge match, grudge contacts, grudge bounty plan, "
    + "settings without the reactions section", () => {
    assert.strictEqual(RR.mailTierOf("WARY", "HOSTILE"), "HOSTILE");
    assert.strictEqual(RR.mailTierOf("WARY", "VENDETTA"), "VENDETTA");
    assert.strictEqual(RR.mailTierOf("NONE", "WARY"), null);
    assert.strictEqual(RR.mailTierOf("HOSTILE", "HOSTILE"), null);
    assert.strictEqual(RR.mailKeyOf(NPC_A, C1, "HOSTILE", 42), `cm:tier:${NPC_A}:${C1}:HOSTILE:42`);
    assert.ok(RR.mailLineOf("VENDETTA", "Ishukone Watch").startsWith("Ishukone Watch has sworn a vendetta"));
    assert.ok(RR.mailLineOf("HOSTILE", null).startsWith(CORP_NAME_FALLBACK));
    assert.ok(RR.mailLineOf("HOSTILE", "x".repeat(500)).length <= RR.MAIL_MAX_LINE);

    const fleet = { factionId: CALDARI, corporationId: LNE_A, roleCorporationId: LNE_B };
    const g = (ownerId, ownerKind, factionId) => ({ ownerId, ownerKind, factionId, tier: "HOSTILE" });
    assert.strictEqual(RR.huntGrudgeOf([g(LNE_A, "lne_corp", CALDARI)], fleet), true);
    assert.strictEqual(RR.huntGrudgeOf([g(LNE_B, "lne_corp", 0)], fleet), true);
    assert.strictEqual(RR.huntGrudgeOf([g(NPC_A, "npc_corp", CALDARI)], fleet), true);
    assert.strictEqual(RR.huntGrudgeOf([g(NPC_A, "npc_corp", GURISTAS)], fleet), false);
    assert.strictEqual(RR.huntGrudgeOf([g(98000009, "lne_corp", CALDARI)], fleet), false);
    assert.strictEqual(RR.huntGrudgeOf([], fleet), false);

    const layout = (id) => (id === LNE_B ? GURISTAS : null);
    const list = [g(LNE_A, "lne_corp", CALDARI), g(NPC_A, "npc_corp", CALDARI), g(LNE_B, "lne_corp", 0),
      g(98000003, "lne_corp", 0), g(98000004, "lne_corp", CALDARI)];
    assert.deepStrictEqual(RR.grudgeContactsOf(list, layout, { maxPerCharacter: 16 }),
      [{ contactId: LNE_A, factionId: CALDARI }, { contactId: LNE_B, factionId: GURISTAS },
        { contactId: 98000004, factionId: CALDARI }]);
    assert.deepStrictEqual(RR.grudgeContactsOf(list, layout, { maxPerCharacter: 1 }),
      [{ contactId: LNE_A, factionId: CALDARI }]);
    assert.deepStrictEqual(RR.grudgeContactsOf([g(LNE_B, "lne_corp", 0)], null, { maxPerCharacter: 4 }),
      [{ contactId: LNE_B, factionId: null }], "no layout resolver: the caller resolves the faction");

    const p = { cooldownMs: DAY, level: 3, highsecEnabled: false };
    const now = T0 + 5;
    const period = Math.floor(now / DAY);
    const at = (state) => ({ systemId: 4, state });
    const v = { factionId: GURISTAS };
    assert.deepStrictEqual(RR.planGrudgeBounty(v, { now, located: at("space"), secClass: "lowsec" }, p),
      { post: true, period, level: 3, systemId: 4 });
    assert.deepStrictEqual(RR.planGrudgeBounty(v, { now, located: at("space"), secClass: "highsec" }, p),
      { post: false, wait: "SEC_CLASS" });
    assert.strictEqual(RR.planGrudgeBounty(v, { now, located: at("space"), secClass: "highsec" },
      { ...p, highsecEnabled: true }).post, true);
    assert.deepStrictEqual(RR.planGrudgeBounty(v, { now, located: at("docked"), secClass: "lowsec" }, p),
      { post: false, wait: "NOT_IN_SPACE" });
    assert.deepStrictEqual(RR.planGrudgeBounty(v, { now, located: at("space"), secClass: "nullsec",
      doneFor: period }, p), { post: false, wait: "DONE" });
    assert.deepStrictEqual(RR.planGrudgeBounty({ factionId: 0 }, { now, located: at("space"), secClass: "lowsec" },
      p), { post: false, wait: "NO_FACTION" });

    const off = RR.reactionSettingsOf({ corpMemory: { enabled: true } });
    assert.strictEqual(off.ok, true);
    assert.deepStrictEqual([off.settings.mailEnabled, off.settings.localEnabled, off.settings.bountyEnabled,
      off.settings.huntEnabled], [false, false, false, false]);
    const bad = RR.reactionSettingsOf({ corpMemory: { reactions: { mailEnabled: "yes" } } });
    assert.strictEqual(bad.ok, false);
  });
};
