"use strict";

const assert = require("node:assert");

const { resolveOwner } = require("../../lib/corpMemory/owner");
const { corpKillFactsOf } = require("../../lib/adapter/killObservation");

const FREE_CORP = 98000555;
const CIVIL_CORP = 98000123;
const FACTION_CORP = 1000180;
const SDE_CORP = 1000125;

function readers(over = {}) {
  const calls = { presentedOf: 0, chainOfCorp: 0, legacyKind: 0 };
  const r = {
    presentedOf: (id) => {
      calls.presentedOf += 1;
      return over.presentedOf ? over.presentedOf(id) : { ok: true, found: false };
    },
    chainOfCorp: (id) => {
      calls.chainOfCorp += 1;
      if (over.chainOfCorp) return over.chainOfCorp(id);
      if (id === FREE_CORP) {
        return { ok: true, found: true, corp: { orgId: 41, origin: "free", evejsId: FREE_CORP }, alliance: null,
          factionId: 0, relation: "NONE" };
      }
      return { ok: true, found: false };
    },
    legacyKind: (id, source) => {
      calls.legacyKind += 1;
      if (source === "faction") return "faction";
      return id === FACTION_CORP ? "lne_corp" : "npc_corp";
    },
  };
  return { r, calls };
}

const kill = (over = {}) => ({ ownerId: SDE_CORP, ownerSource: "owner", kind: "npc", victimId: 555,
  victimFactionId: 500001, ...over });

module.exports = ({ test }) => {
  test("CRR1 resolveOwner: faction, registry hit, legacy fallback, traffic presented corporation, reader failure", () => {
    const a = readers();
    assert.deepStrictEqual(resolveOwner(kill({ ownerId: 500001, ownerSource: "faction" }), a.r), { ownerId: 500001,
      ownerKind: "faction", victimFactionId: 500001, org: null, via: "faction", readFailed: false });
    assert.deepStrictEqual(a.calls, { presentedOf: 0, chainOfCorp: 0, legacyKind: 0 }, "faction reads nothing");

    const b = readers();
    assert.deepStrictEqual(resolveOwner(kill({ ownerId: FREE_CORP }), b.r), { ownerId: FREE_CORP,
      ownerKind: "lne_corp", victimFactionId: 500001, org: { orgId: 41, origin: "free" }, via: "registry",
      readFailed: false });
    assert.strictEqual(b.calls.presentedOf, 0, "no traffic read for a non-traffic kill");

    const c = readers();
    const faction = resolveOwner(kill({ ownerId: FACTION_CORP }), c.r);
    assert.deepStrictEqual([faction.ownerKind, faction.org, faction.via], ["lne_corp", null, "legacy"]);
    const sde = resolveOwner(kill(), c.r);
    assert.deepStrictEqual([sde.ownerId, sde.ownerKind, sde.org, sde.via], [SDE_CORP, "npc_corp", null, "legacy"]);

    const shown = { ok: true, found: true, entityId: 555, orgId: 77, corporationId: CIVIL_CORP, origin: "civilian",
      factionId: 500004, relation: "MEMBER" };
    const d = readers({ presentedOf: (id) => (id === 555 ? shown : { ok: true, found: false }) });
    assert.deepStrictEqual(resolveOwner(kill({ ownerId: 1000129, kind: "traffic", victimFactionId: 500014 }), d.r), {
      ownerId: CIVIL_CORP, ownerKind: "lne_corp", victimFactionId: 500004, org: { orgId: 77, origin: "civilian" },
      via: "presented", readFailed: false });
    const noEve = readers({ presentedOf: () => ({ ...shown, corporationId: 0 }) });
    const kept = resolveOwner(kill({ ownerId: 1000129, kind: "traffic", victimFactionId: 500014 }), noEve.r);
    assert.deepStrictEqual([kept.ownerId, kept.ownerKind, kept.victimFactionId, kept.via],
      [1000129, "npc_corp", 500014, "legacy"]);
    const notRunning = readers({ presentedOf: () => ({ ok: false, reason: "NOT_RUNNING" }) });
    assert.strictEqual(resolveOwner(kill({ kind: "traffic" }), notRunning.r).readFailed, false,
      "a stopped traffic service is not a read failure");

    const e = readers({ chainOfCorp: () => {
      throw new Error("boom");
    } });
    assert.deepStrictEqual(resolveOwner(kill({ ownerId: FACTION_CORP }), e.r), { ownerId: FACTION_CORP,
      ownerKind: "lne_corp", victimFactionId: 500001, org: null, via: "legacy", readFailed: true });
    const badRef = readers({ presentedOf: () => ({ ok: false, reason: "BAD_ID" }) });
    const failedTraffic = resolveOwner(kill({ kind: "traffic" }), badRef.r);
    assert.deepStrictEqual([failedTraffic.ownerId, failedTraffic.via, failedTraffic.readFailed],
      [SDE_CORP, "legacy", true]);
    const odd = readers({ chainOfCorp: () => ({ ok: true, found: false }) });
    odd.r.legacyKind = () => "weird";
    assert.strictEqual(resolveOwner(kill(), odd.r).ownerKind, "npc_corp");
  });

  test("CM-IND1 a miner under the corporation of its fleet faction: the grudge goes to that npc corporation and "
    + "faction, not to ORE", () => {
    const factionOfCorp = { 1000005: 500001, 1000129: 500014 };
    const deps = { resolveVictimFactionID: (v) => factionOfCorp[v.corporationID] || 0 };
    const ownerOf = (corporationId) => resolveOwner({ victimId: 555, ...corpKillFactsOf({ itemID: 555,
      ownerID: corporationId, corporationID: corporationId, warFactionID: 0 }, deps) }, readers().r);
    const miner = ownerOf(1000005);
    assert.deepStrictEqual([miner.ownerId, miner.ownerKind, miner.victimFactionId], [1000005, "npc_corp", 500001]);
    assert.strictEqual(ownerOf(1000129).victimFactionId, 500014);
  });
};
