"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const { HULL_GROUPS, FLEET_ROLES, OPERATION_TYPES } = require("../../lib/fleets/schema");
const { HOSTILITY_V5, HOSTILITY_V6, createHostility } = require("../../lib/battle/data/hostility");
const { REGISTRY_DATA_V1, createFactionRegistry } = require("../../lib/strategy/registry");
const { resolveActiveFactions } = require("../../lib/strategy");
const { createSlotBindings, withDynamicEntries } = require("../../lib/strategy/dynamicEntries");
const { runFactionSeed } = require("../../lib/strategy/factionSeed");
const { createFactionRepository } = require("../../lib/strategy/factionRepository");
const { ALLIANCE_SLOT_IDS } = require("../../lib/util/allianceSlots");
const { buildStandingGrantCall } = require("../../lib/adapter/standingWrite");
const { createStandingsService } = require("../../lib/world/standings/standingsService");
const { STANDINGS_DATA_V1 } = require("../../lib/world/standings/data/standingsData");
const { createTreasuryRepository } = require("../../lib/economy/treasury/treasuryRepository");
const { createTreasuryService } = require("../../lib/economy/treasury/treasuryService");
const TS = require("../../lib/economy/treasury/schema");
const { resolveConfig } = require("../../config");
const { harness: H } = require("../battle/settlement.test");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const FLAG = "allianceFactions";
const SLOT = 590001;
const CTX = Object.freeze({ hullGroups: HULL_GROUPS, fleetRoles: FLEET_ROLES, operationTypes: OPERATION_TYPES,
  hostility: createHostility(), maxFactions: 64, maxCampaignSystems: 40, maxShipsPerFleet: 500,
  maxCompositionEntries: 32, maxResourceUnits: 1000000000 });

function build(over = {}, data = REGISTRY_DATA_V1) {
  return createFactionRegistry(data, { ...CTX, ...over });
}

function configOf(env = {}) {
  const r = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(), ...env } });
  assert.deepStrictEqual(r.errors || [], [], JSON.stringify(r.errors));
  return r;
}

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  test("AS1 registry slots: flag off 14 active; flag on 22 active, slots outside the active cap, explicit list "
    + "keeps the slots, a slot in the list or a non-alliance slot id refuses", () => {
    const off = build();
    assert.ok(off.ok, JSON.stringify(off));
    assert.strictEqual(off.registry.listActiveFactions().length, 14);
    assert.strictEqual(off.registry.isActive(SLOT), false);
    assert.deepStrictEqual([off.registry.version.factions, off.registry.version.doctrines], [21, 27]);

    const on = build({ enabledFlags: [FLAG] });
    assert.ok(on.ok, JSON.stringify(on));
    assert.strictEqual(on.registry.listActiveFactions().length, 22);
    assert.ok(ALLIANCE_SLOT_IDS.every((id) => on.registry.isActive(id)));
    assert.strictEqual(resolveActiveFactions(on.registry, "registry", 16, [FLAG]).ok, true);
    assert.strictEqual(resolveActiveFactions(on.registry, "", 14, [FLAG]).count, 14);

    const listed = resolveActiveFactions(on.registry, "500001,500010", 16, [FLAG]);
    assert.ok(listed.ok, JSON.stringify(listed));
    const explicit = build({ enabledFlags: [FLAG], activeFactionIds: listed.wanted });
    assert.ok(explicit.ok, JSON.stringify(explicit));
    assert.deepStrictEqual(explicit.registry.listActiveFactions().map((f) => f.factionId),
      [500001, 500010, ...ALLIANCE_SLOT_IDS]);
    assert.deepStrictEqual(resolveActiveFactions(on.registry, `500001,${SLOT}`, 16, [FLAG]),
      { ok: false, detail: String(SLOT) });
    assert.strictEqual(build({ enabledFlags: [FLAG], activeFactionIds: [SLOT] }).ok, false);

    const factions = REGISTRY_DATA_V1.factions.map((f) => (f.factionId === 590003
      ? { factionId: 590003, kind: "pirate", activity: "passive", origin: "test" } : f));
    const bad = build({}, { ...REGISTRY_DATA_V1, factions });
    assert.deepStrictEqual([bad.ok, bad.reason], [false, "REGISTRY_INVALID"]);
  });

  test("AS2 alliance doctrines v1 and v2 build; v2 builds stations with logistics and mining; capturesStations true refuses", () => {
    const r = build({ enabledFlags: [FLAG] });
    const v1 = r.registry.getDoctrine("alliance-territorial-v1");
    assert.deepStrictEqual([v1.kind, v1.canOccupy, v1.buildsStations, v1.capturesStations, v1.targetSecClasses],
      ["alliance", true, false, false, ["nullsec"]]);
    const v2 = r.registry.getDoctrine("alliance-territorial-v2");
    assert.deepStrictEqual([v2.kind, v2.canOccupy, v2.buildsStations, v2.capturesStations, v2.hullsRequired,
      v2.targetSecClasses], ["alliance", true, true, false, true, ["nullsec"]]);
    assert.ok(v2.operationTypes.includes("logistics"));
    assert.ok(Array.isArray(v2.templates.logistics) && v2.templates.logistics.length > 0);
    assert.ok(Array.isArray(v2.templates.mining) && v2.templates.mining.length > 0);
    assert.strictEqual(r.registry.getFaction(SLOT).doctrineId, "alliance-territorial-v2");
    const doctrines = REGISTRY_DATA_V1.doctrines.map((x) => (x.doctrineId === "alliance-territorial-v2"
      ? { ...x, capturesStations: true } : x));
    const bad = build({}, { ...REGISTRY_DATA_V1, doctrines });
    assert.strictEqual(bad.ok, false);
    assert.strictEqual(bad.reason, "REGISTRY_INVALID");
    assert.ok(/capturesStations$/.test(bad.detail), bad.detail);
  });

  test("AS3 hostility V6: slot friendly to the empire bloc, hostile to pirates, slots and 500018; V5 pairs kept", () => {
    const v6 = createHostility();
    const v6explicit = createHostility(HOSTILITY_V6);
    assert.deepStrictEqual([v6(SLOT, 500001), v6(SLOT, 500010), v6(SLOT, 590002), v6(SLOT, 500018)],
      [false, true, true, true]);
    assert.strictEqual(v6explicit(500016, SLOT), false);
    const v5 = createHostility(HOSTILITY_V5);
    const ids = [...new Set([...HOSTILITY_V5.friendlyPairs.flat(), ...HOSTILITY_V5.friendlyBlocs.flat(),
      500010, 500011, 500012, 500019, 500020, 500021, 500026, 500029])];
    for (const a of ids) {
      for (const b of ids) assert.strictEqual(v6(a, b), v5(a, b), `${a}:${b}`);
    }
  });

  test("AS4 overlay: unbound slot = base entry; bound slot reads the binding, cached until the next replace", () => {
    const base = build({ enabledFlags: [FLAG] }).registry;
    const slots = createSlotBindings();
    const reg = withDynamicEntries(base, slots);
    assert.strictEqual(reg.getFaction(SLOT), base.getFaction(SLOT));
    assert.strictEqual(reg.corporationFor(SLOT, "invasion"), null);
    assert.strictEqual(reg.getFaction(500001), base.getFaction(500001));
    assert.strictEqual(reg.corporationFor(500001), base.corporationFor(500001));
    assert.strictEqual(slots.replace(new Map([[500001, {}]])).ok, false);

    const bind = (gen) => ({ allianceId: 99000001, gen, homeSystemId: 30000142, regionId: 10000002,
      corporationId: 98000001, evejsAllianceId: 99100001, name: "Test Alliance" });
    assert.ok(slots.replace(new Map([[SLOT, bind(1)]])).ok);
    const first = reg.getFaction(SLOT);
    assert.deepStrictEqual([first.hqSystemId, first.homeRegionIds, first.ownerCorporationId, first.kind],
      [30000142, [10000002], 98000001, "alliance"]);
    assert.strictEqual(reg.getFaction(SLOT), first);
    assert.strictEqual(reg.corporationFor(SLOT, "invasion"), 98000001);
    assert.ok(slots.replace(new Map([[SLOT, bind(2)]])).ok);
    assert.notStrictEqual(reg.getFaction(SLOT), first);
    assert.strictEqual(slots.version(), 2);
  });

  needsDriver("AS5 guards: adapter refuses a slot standing, the standings handler skips it without an adapter "
    + "call, the alliance treasury opens at 0, the faction seed makes no slot rows", () => H.withStore(driver,
    async (reopen) => {
      for (const id of ALLIANCE_SLOT_IDS) {
        assert.deepStrictEqual(buildStandingGrantCall({ key: "k", characterId: 7, factionId: id, rawChange: 1,
          reason: "r" }, { eventTypeId: 1, msgByReason: { r: "m" } }),
        { ok: false, reason: "GRANT_INVALID", detail: "factionId_synthetic" });
      }
      for (const id of [590000, 590009]) {
        assert.strictEqual(buildStandingGrantCall({ key: "k", characterId: 7, factionId: id, rawChange: 1,
          reason: "r" }, { eventTypeId: 1, msgByReason: { r: "m" } }).ok, true);
      }

      const calls = { adapter: 0, failed: [] };
      const svc = createStandingsService({ store: {}, repository: {}, scheduler: {},
        journal: { markFailed: (_tx, id, detail) => calls.failed.push([id, detail]) },
        adapter: { applyStandingGrant: () => { calls.adapter += 1; return { ok: true }; } },
        clock: { now: () => 1000 }, config: configOf().config, pirateIds: new Set(), data: STANDINGS_DATA_V1 });
      const out = svc.handler({ idempotencyKey: "lne:std:7:1:590001:30000001:k1.1", createdAt: 1000, dueAt: 1000,
        payload: { characterId: 7, factionId: SLOT, journalId: 5, rawChange: 0.01, systemId: 30000001 } },
      { now: 1000 });
      assert.strictEqual(out.outcome, "SKIPPED");
      out.effect(null);
      out.onCommitted();
      assert.deepStrictEqual([calls.adapter, calls.failed, svc.getStatus().counters.skipAllianceFaction],
        [0, [[5, "ALLIANCE_FACTION"]], 1]);

      const shared = H.sharedOf();
      const env = H.boot(reopen(), shared);
      const cfg = configOf({ EVEJS_LNE_TREASURY_ENABLED: "1" }).config;
      const registry = build({ enabledFlags: [FLAG] }).registry;
      const repository = createTreasuryRepository({ journal: env.journal, clock: shared.clock });
      const treasury = createTreasuryService({ store: env.store, repository, config: cfg, clock: shared.clock,
        hullValues: { version: 1, valueOf: () => 0, all: () => ({}) }, getStrategy: () => ({ registry }) });
      const seeded = env.tx((db) => treasury.lossConsequence.apply(db, { losses: [{ factionId: SLOT,
        hullGroup: "cruiser", count: 1 }], at: shared.clock.now() }, "test:alliance:loss"));
      assert.ok(seeded.ok, JSON.stringify(seeded));
      const row = env.tx((db) => db.prepare("SELECT isk_balance, initial_isk FROM world_faction_treasury "
        + "WHERE faction_id = ?").get(SLOT));
      assert.deepStrictEqual([Number(row.isk_balance), Number(row.initial_isk)], [0, 5e10]);
      const pirate = env.tx((db) => repository.seedInTx(db, { factionId: 500010, kind: "pirate", initialIsk: 7,
        at: shared.clock.now() }, TS.seedKey(500010)));
      assert.strictEqual(pirate.treasury.balanceIsk, 7);
      const payload = env.tx((db) => db.prepare("SELECT payload FROM world_event_journal WHERE idempotency_key = ?")
        .get(TS.seedKey(500010))).payload;
      assert.deepStrictEqual(Object.keys(JSON.parse(payload)).sort(), ["factionId", "initialIsk", "kind"]);

      const strat = cfg.strategy;
      const factionRepository = createFactionRepository({ journal: env.journal,
        limits: { maxResourceUnits: strat.maxResourceUnits, maxFrontLimit: cfg.limits.maxActiveFrontsPerFaction,
          maxListLimit: strat.maxRegistryFactions } });
      const seed = runFactionSeed({ store: env.store, repository: factionRepository, registry, clock: shared.clock,
        settings: { budgetFactor: 1, maxResourceUnits: strat.maxResourceUnits,
          maxActiveFrontsPerFaction: cfg.limits.maxActiveFrontsPerFaction, maxRowsPerTransaction: 500,
          registryVersion: registry.version.factions } });
      assert.ok(seed.ok, JSON.stringify(seed));
      assert.deepStrictEqual([seed.created, seed.orphans], [14, 0]);
      const slotRows = env.tx((db) => db.prepare("SELECT count(*) AS n FROM world_factions WHERE faction_id "
        + "BETWEEN 590001 AND 590008").get()).n;
      assert.strictEqual(Number(slotRows), 0);
    }));
};
