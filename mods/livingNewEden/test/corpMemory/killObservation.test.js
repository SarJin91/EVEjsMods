"use strict";

const assert = require("node:assert");

const { wrapNpcKillStandingLoss, observeKill, observeCorpMemoryKill, corpKillFactsOf, killWrapMounted,
  setKillWrapMounted } = require("../../lib/adapter/killObservation");
const bountyVictims = require("../../lib/adapter/bountyVictims");

const OPTIONS = Object.freeze({ nowMs: 1760000000000, systemID: 30000142 });

module.exports = ({ test, skip }) => {
  test("CPM4 killObservation: bounty kind survives the bounty listener, suppressed skipped, owner fallbacks", () => {
    bountyVictims.resetBountyVictimsForTests();
    const wasMounted = killWrapMounted();
    try {
      const corp = [];
      const world = [];
      const bounty = [];
      const corpListener = { onNpcKill(k) { corp.push(k); return { ok: true }; } };
      const bountyListener = { onNpcKill(k) {
        bounty.push(k.victimId);
        bountyVictims.forgetBountyShips([k.victimId]);
        return { ok: true };
      } };
      const deps = { resolveVictimFactionID: (e) => e.warFactionID || 0, getCorpMemory: () => corpListener,
        getStandings: () => ({ onNpcKill(k) { world.push(k.victimId); return { ok: true }; } }),
        getBounty: () => bountyListener, isNavyVictim: () => false };
      const wrap = wrapNpcKillStandingLoss(() => ({ applied: true }), deps);
      assert.ok(wrap.ok);

      assert.deepStrictEqual(bountyVictims.markBountyShips([5001], { wantedId: "w-1", version: 1, role: "boss",
        cap: 8 }), { ok: true, marked: 1, evicted: 0 });
      const ship = { itemID: 5001, typeID: 621, ownerID: 98000001, corporationID: 98000001, warFactionID: 500010,
        systemID: 30000142 };
      assert.deepStrictEqual(wrap.wrapped(ship, 77, OPTIONS), { applied: true });
      assert.deepStrictEqual(bounty, [5001], "the bounty listener ran and forgot the ship");
      assert.deepStrictEqual(world, [], "world listeners skip a bounty ship as before");
      assert.deepStrictEqual(corp, [{ characterId: 77, ownerId: 98000001, ownerSource: "owner",
        victimFactionId: 500010, victimId: 5001, victimTypeId: 621, systemId: 30000142, atMs: OPTIONS.nowMs,
        kind: "bounty" }]);
      bountyVictims.markBountyShips([5002], { wantedId: "w-1", version: 1, role: "escort", cap: 8 });
      assert.strictEqual(observeKill({ applied: true }, { itemID: 5002 }, 77, OPTIONS, { ...deps,
        bountyShipOf: bountyVictims.bountyShipOf }).skipped, "BOUNTY");

      const suppressed = wrapNpcKillStandingLoss(() => ({ applied: false, suppressed: true }), deps);
      suppressed.wrapped({ itemID: 5003, ownerID: 1000125, systemID: 30000142 }, 77, OPTIONS);
      assert.strictEqual(corp.length, 1, "a suppressed kill does not reach the corp memory");

      wrap.wrapped({ itemID: 5004, warFactionID: 500011, npcEntityType: "concord", systemID: 30000142 }, 77, OPTIONS);
      assert.deepStrictEqual([corp[1].ownerId, corp[1].ownerSource, corp[1].kind], [500011, "faction", "concord"]);
      assert.deepStrictEqual(corpKillFactsOf({ itemID: 5005, corporationID: 1000126 }, deps),
        { ownerId: 1000126, ownerSource: "corporation", victimFactionId: null, kind: "npc" });
      assert.deepStrictEqual(observeCorpMemoryKill({ applied: true }, { itemID: 5006 }, 77, OPTIONS, deps),
        { skipped: "NO_OWNER" });
      assert.strictEqual(corp.length, 2);

      const { buildHooks } = require("../../loader");
      const mounted = (corpMemory) => {
        const config = { enabled: true, modules: { world: { enabled: true } }, corpMemory };
        const ctx = { logger: { log() {} }, state: { configResult: { ok: true, config } } };
        const original = () => null;
        const exportsObj = { recordNpcFactionStandingLoss: original, resolveVictimFactionID: () => 0 };
        buildHooks(ctx).find((h) => h.name === "npcKillLiberation").run(exportsObj, "factionKillStandingRuntime", null);
        return exportsObj.recordNpcFactionStandingLoss !== original;
      };
      assert.strictEqual(mounted({ enabled: true }), true, "corpMemory alone mounts the wrap");
      assert.strictEqual(mounted({ enabled: false }), false, "flag off and no other listener = no wrap");
    } finally {
      setKillWrapMounted(wasMounted);
      bountyVictims.resetBountyVictimsForTests();
    }
  });

  const CM = require("./service.test").harness;
  const driver = CM.loadDriver();
  const name = "CRR2 killObservation: a traffic kill with a presented civilian corporation records the grudge there";
  if (!driver.ok) {
    skip(name, `no SQLite driver: ${driver.detail}`);
    return;
  }
  test(name, () => {
    CM.withFile((file) => {
      const opened = CM.open(driver, file);
      try {
        const order = [];
        const ships = new Map([[555, { orgId: 77, corporationId: 98000123, origin: "civilian", factionId: 500004 }]]);
        const chainCalls = [];
        const readers = {
          presentedOf: (id) => {
            order.push("presented");
            const p = ships.get(id);
            return p ? { ok: true, found: true, entityId: id, ...p } : { ok: true, found: false };
          },
          chainOfCorp: (id) => {
            chainCalls.push(id);
            return id === 98000123 ? { ok: true, found: true, corp: { orgId: 77, origin: "civilian",
              evejsId: 98000123 }, alliance: null, factionId: 500004, relation: "MEMBER" } : { ok: true, found: false };
          },
          legacyKind: (_id, source) => (source === "faction" ? "faction" : "npc_corp"),
        };
        const clock = { t: CM.T0, now() { return this.t; } };
        const cm = CM.boot(opened, CM.cfg({ registryEnabled: true }), clock, { readers });
        const kills = [];
        assert.strictEqual(cm.addListener({ onKill: (e) => kills.push(e) }).ok, true);
        const deps = { resolveVictimFactionID: () => 500014, getCorpMemory: () => cm, getStandings: () => null,
          getBounty: () => null, isNavyVictim: () => false };
        const wrap = wrapNpcKillStandingLoss(() => {
          order.push("original");
          return { applied: true };
        }, deps);
        assert.ok(wrap.ok);
        const ship = { itemID: 555, typeID: 648, operatorKind: "lneTraffic", ownerID: 1000129, corporationID: 1000129,
          systemID: 30000142 };
        assert.deepStrictEqual(wrap.wrapped(ship, 77, OPTIONS), { applied: true });
        assert.deepStrictEqual(order, ["original", "presented"], "the traffic record is read after the vendor kill");
        assert.deepStrictEqual(chainCalls, [98000123]);
        assert.deepStrictEqual(CM.fullRows(opened).map((r) => [r.ownerId, r.characterId, r.ownerKind, r.factionId,
          r.lastKind]), [[98000123, 77, "lne_corp", 500004, "traffic"]], "no row for the profile corporation");
        assert.strictEqual(kills.length, 1);
        assert.deepStrictEqual([kills[0].ownerId, kills[0].ownerKind, kills[0].org],
          [98000123, "lne_corp", { orgId: 77, origin: "civilian" }]);
        assert.deepStrictEqual(cm.onNpcKill({ characterId: 77, ownerId: 1000129, ownerSource: "owner",
          victimFactionId: 500014, victimId: 555, victimTypeId: 648, systemId: 30000142, atMs: OPTIONS.nowMs,
          kind: "traffic" }), { ok: true, outcome: "DUPLICATE" });
        assert.strictEqual(cm.getStatus().counters.ownerPresented, 2);
        cm.stop("test");
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });
};
