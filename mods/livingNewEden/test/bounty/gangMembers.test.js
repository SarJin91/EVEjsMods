"use strict";

const assert = require("node:assert");

const { createGangMembers } = require("../../lib/bounty/gangMembers");
const S = require("../../lib/bounty/schema");

const GANG_ID = 3;
const GANG_CORP = 98000200;
const OTHER_CORP = 98000300;
const LEGACY = Object.freeze({ ok: true, state: "LINKED", corporationId: GANG_CORP, name: "Old Gang Name",
  characterIds: [7300, 7100, 7200], memberNames: ["Boss One", "Ana Two", null] });

function vcOf(identity = LEGACY) {
  return { getOwnerIdentity: (kind, gangId) => (kind === S.OUTLAW_OWNER_KIND && gangId === GANG_ID ? identity
    : { ok: true, state: "PENDING" }) };
}

function registry(over = {}) {
  const corps = new Map([[GANG_CORP, { orgId: 11, kind: "corporation", origin: "outlaw", state: "ACTIVE",
    name: "Registry Gang" }], [OTHER_CORP, { orgId: 12, kind: "corporation", origin: "outlaw", state: "ACTIVE",
    name: "Other Gang" }]]);
  const pilots = new Map([[7400, { corp: 11, name: "New Member" }], [7100, { corp: 11, name: "Ana Registry" }],
    [7200, { corp: 12, name: "Moved Away" }], [7350, { corp: 11, name: "" }]]);
  const calls = [];
  const aff = {
    calls,
    importReady: () => ({ virtualCorps: true, population: false }),
    chainOf: (ref) => {
      calls.push(["chainOf", ref]);
      if (ref.evejsCorporationId !== undefined) {
        const corp = corps.get(ref.evejsCorporationId);
        return corp ? { ok: true, found: true, pilot: null, corp } : { ok: true, found: false };
      }
      const p = pilots.get(ref.characterId);
      if (!p) return { ok: true, found: false };
      const corp = [...corps.values()].find((c) => c.orgId === p.corp);
      return { ok: true, found: true, pilot: { name: p.name, evejsCharacterId: ref.characterId }, corp };
    },
    membersOf: (orgId, o) => {
      calls.push(["membersOf", orgId, o]);
      if (orgId !== 11) return { ok: true, total: 0, ids: [], characterIds: [] };
      return { ok: true, total: 3, ids: [1, 2, 3], characterIds: [7100, 7350, 7400] };
    },
    ...over,
  };
  return aff;
}

function rig(registryMembers, aff, identity) {
  const counts = {};
  const members = createGangMembers({ registryMembers, outlawKind: S.OUTLAW_OWNER_KIND,
    getVirtualCorps: () => vcOf(identity), getAffiliation: () => aff,
    bump: (name, n = 1) => { counts[name] = (counts[name] || 0) + n; } });
  return { members, counts };
}

function legacyMemberOf(idn, id) {
  if (!idn || idn.ok !== true || idn.state !== "LINKED" || !Array.isArray(idn.characterIds)) {
    return { member: null, corpName: null };
  }
  return { member: idn.characterIds.includes(id), corpName: typeof idn.name === "string" ? idn.name : null };
}

const LEGACY_ROSTER = Object.freeze({ linked: true, corpName: "Old Gang Name", characterIds: LEGACY.characterIds,
  names: LEGACY.memberNames, source: "legacy" });

module.exports = ({ test }) => {
  test("GM1 registry on: a registry member of the gang is a member, a member moved to another org is not, an unknown "
    + "character falls back to the legacy list", () => {
    const { members, counts } = rig(true, registry());
    assert.deepStrictEqual(members.memberOf(GANG_ID, 7400), { member: true, corpName: "Registry Gang" });
    assert.deepStrictEqual(members.memberOf(GANG_ID, 7200), { member: false, corpName: "Registry Gang" });
    assert.deepStrictEqual(counts, { registryMembers: 2 });
    assert.deepStrictEqual(members.memberOf(GANG_ID, 7300), { member: true, corpName: "Old Gang Name" });
    assert.deepStrictEqual(counts, { registryMembers: 2, registryMemberFallback: 1 });
    assert.deepStrictEqual(members.memberOf(9, 7400), { member: null, corpName: null });
    assert.deepStrictEqual(counts, { registryMembers: 2, registryMemberFallback: 1 }, "not linked: no counter");
  });

  test("GM2 registry on: roster ascending from membersOf with pilot names; an empty org or a refused chain falls "
    + "back to legacy", () => {
    const aff = registry();
    const { members, counts } = rig(true, aff);
    assert.deepStrictEqual(members.rosterOf(GANG_ID), { linked: true, corpName: "Registry Gang",
      characterIds: [7100, 7350, 7400], names: ["Ana Registry", null, "New Member"], source: "registry" });
    assert.ok(aff.calls.some((c) => c[0] === "membersOf" && c[1] === 11 && c[2].characters === true));
    assert.deepStrictEqual(counts, { registryMembers: 1 });
    const other = rig(true, registry(), { ...LEGACY, corporationId: OTHER_CORP });
    assert.deepStrictEqual(other.members.rosterOf(GANG_ID), { ...LEGACY_ROSTER });
    assert.deepStrictEqual(other.counts, { registryMemberFallback: 1 });
    const refused = rig(true, registry({ chainOf: () => ({ ok: false, reason: "AFFILIATION_DISABLED" }) }));
    assert.deepStrictEqual(refused.members.rosterOf(GANG_ID), { ...LEGACY_ROSTER });
    assert.deepStrictEqual(refused.members.memberOf(GANG_ID, 7400), legacyMemberOf(LEGACY, 7400));
    assert.deepStrictEqual(refused.counts, { registryMemberFallback: 2 });
    const thrown = rig(true, registry({ membersOf: () => { throw new Error("boom"); } }));
    assert.deepStrictEqual(thrown.members.rosterOf(GANG_ID), { ...LEGACY_ROSTER });
  });

  test("GM3 flag off never touches the registry; registry not imported yet -> legacy with a fallback", () => {
    let calls = 0;
    const counts = {};
    const off = createGangMembers({ registryMembers: false, outlawKind: S.OUTLAW_OWNER_KIND,
      getVirtualCorps: () => vcOf(), getAffiliation: () => {
        calls += 1;
        throw new Error("registry must not be read");
      }, bump: (name) => { counts[name] = (counts[name] || 0) + 1; } });
    for (const id of [7300, 7400, 7200]) {
      assert.deepStrictEqual(off.memberOf(GANG_ID, id), legacyMemberOf(LEGACY, id));
    }
    assert.deepStrictEqual(off.memberOf(9, 7300), legacyMemberOf({ ok: true, state: "PENDING" }, 7300));
    assert.deepStrictEqual(off.rosterOf(GANG_ID), { ...LEGACY_ROSTER });
    assert.deepStrictEqual(off.rosterOf(9), { linked: false, corpName: null, characterIds: [], names: [],
      source: "legacy" });
    assert.strictEqual(calls, 0);
    assert.deepStrictEqual(counts, {});
    const noNames = rig(false, null, { ...LEGACY, memberNames: undefined });
    assert.deepStrictEqual(noNames.members.rosterOf(GANG_ID).names, [null, null, null]);
    const pending = rig(true, registry({ importReady: () => ({ virtualCorps: false, population: false }) }));
    assert.deepStrictEqual(pending.members.memberOf(GANG_ID, 7400), legacyMemberOf(LEGACY, 7400));
    assert.deepStrictEqual(pending.members.rosterOf(GANG_ID), { ...LEGACY_ROSTER });
    assert.deepStrictEqual(pending.counts, { registryMemberFallback: 2 });
  });
};
