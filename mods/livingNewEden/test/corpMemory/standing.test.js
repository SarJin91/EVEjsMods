"use strict";

const assert = require("node:assert");

const SS = require("../../lib/world/standings/schema");
const { planCorpGrudge } = require("../../lib/world/standings/standingsRules");
const { planCharacterPrune } = require("../../lib/world/standings/pruneRules");
const { STANDINGS_DATA_V1 } = require("../../lib/world/standings/data/standingsData");
const { readOwnerFactsFrom } = require("../../lib/adapter/standingRead");
const { createDockGateHook } = require("../../lib/adapter/dockGate");
const { startLoyalty } = require("../../lib/loyalty");
const { harness: H } = require("../battle/settlement.test");
const { harness: T } = require("../world/standings.test");

const CORP = 1000125;
const LNE_CORP = 98000001;
const CALDARI = 500001;
const PIRATE_CORP = 1000127;
const GURISTAS = 500010;
const CHAR = 7;
const STATION = 60003760;
const SYSTEM = 30000142;
const ALLOW = Object.freeze({ deny: false });

function loyaltyConfig(dockDenyEnabled, dockDenyPirateCorps = false) {
  return { loyalty: { dockDenyEnabled: false, dockDenyStandingMax: -5, dockDenyExemptCapsule: true },
    corpMemory: { enabled: true, dockDenyEnabled, dockDenyMinTier: "VENDETTA", dockDenyPirateCorps } };
}

function loyaltyAdapter() {
  const calls = { install: [], facts: [] };
  const factions = new Map([[CORP, CALDARI], [PIRATE_CORP, GURISTAS]]);
  return { calls, dockGateSeams: () => ({ ok: true }),
    installDockGate: (opts) => { calls.install.push(opts); return { ok: true }; },
    uninstallDockGate: () => ({ ok: true }),
    readPirateFactionIds: () => ({ ok: true, ids: new Set([GURISTAS]) }),
    readOwnerFacts: (ownerId) => {
      calls.facts.push(ownerId);
      return { ok: true, npcOwner: factions.has(ownerId), factionId: factions.get(ownerId) || null };
    } };
}

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => (driver.ok ? test(name, fn)
    : skip(name, `better-sqlite3 unavailable (${driver.detail})`));

  needsDriver("CPM7 corp grudge standing: one negative grant, the same kill DEBOUNCED, tier multiplier, "
    + "NOT_NPC_OWNER, daily cap, CORP_GRUDGE write, cm key parsed by the prune", () => H.withStore(driver,
    async (reopen) => {
      const shared = H.sharedOf();
      const rt = T.fakeRuntime();
      const env = T.bootStd(reopen(), shared, { EVEJS_LNE_CORP_MEMORY_ENABLED: "1",
        EVEJS_LNE_CORP_MEMORY_STANDING_MAX_PER_CORP_DAY: "3" }, rt);
      const npc = new Set([CORP]);
      env.adapter.readOwnerFacts = (ownerId) => ({ ok: true, npcOwner: npc.has(ownerId),
        factionId: npc.has(ownerId) ? CALDARI : null });
      const writes = [];
      const apply = env.adapter.applyStandingGrant;
      env.adapter.applyStandingGrant = (grant, data) => {
        writes.push({ key: grant.key, reason: grant.reason, rawChange: grant.rawChange, factionId: grant.factionId });
        return apply(grant, data);
      };
      const base = shared.clock.now();
      const kill = { characterId: CHAR, ownerId: CORP, ownerKind: "npc_corp", factionId: CALDARI, victimId: 9001,
        systemId: H.S.N5, atMs: base, kind: "npc", tier: "WARY" };
      const first = env.standings.onCorpGrudge(kill);
      assert.deepStrictEqual([first.outcome, first.rawChange, first.spilled], ["GRANTED", -0.002, false]);
      assert.strictEqual(env.standings.onCorpGrudge(kill).outcome, "DEBOUNCED", "the same kill = the same key");
      assert.strictEqual(env.standings.onCorpGrudge({ ...kill, victimId: 9002, tier: "VENDETTA" }).rawChange, -0.008);
      assert.strictEqual(env.standings.onCorpGrudge({ ...kill, victimId: 9003 }).outcome, "GRANTED");
      assert.strictEqual(env.standings.onCorpGrudge({ ...kill, victimId: 9004 }).outcome, "DAILY_CAP");
      assert.strictEqual(env.standings.onCorpGrudge({ ...kill, ownerId: LNE_CORP, ownerKind: "lne_corp" }).outcome,
        "NOT_NPC_OWNER");
      assert.strictEqual(env.standings.onCorpGrudge({ ...kill, ownerId: CALDARI, ownerKind: "faction" }).outcome,
        "NOT_NPC_OWNER");
      assert.strictEqual(env.standings.onCorpGrudge({ ...kill, ownerId: 1000999, victimId: 9005 }).outcome,
        "NOT_NPC_OWNER", "isNpcOwner false = no vendor write");
      const c = env.standings.getStatus().counters;
      assert.deepStrictEqual([c.corpGrudgeGranted, c.corpGrudgeDebounced, c.corpGrudgeDailyCap,
        c.corpGrudgeNotNpcOwner], [3, 1, 1, 3]);

      const day = SS.dayOf(base);
      const key = `lne:std:${CHAR}:${day}:${CORP}:${H.S.N5}:cm${base}.9001`;
      assert.ok(T.outboxRows(env).some((r) => r.k === key), JSON.stringify(T.outboxRows(env)));
      await T.passesAt(env, shared, base);
      assert.deepStrictEqual(writes.find((w) => w.key === key),
        { key, reason: "CORP_GRUDGE", rawChange: -0.002, factionId: CORP });
      assert.strictEqual(writes.length, 3);
      env.standings.stop("test");

      assert.deepStrictEqual(SS.parseGrantKey(key), { characterId: CHAR, day, factionId: CORP, systemId: H.S.N5,
        slot: `cm${base}.9001` });
      assert.deepStrictEqual([SS.isCorpGrudgeSlot(`cm${base}`), SS.isConvoySlot(`cm${base}`),
        SS.isPirateKillSlot(`cm${base}`)], [true, false, false]);
      const prune = planCharacterPrune({ now: SS.dayEndMs(day) + 2 * SS.DAY_MS, retentionMs: SS.DAY_MS,
        receiptGraceMs: 0, rows: [], receiptKeys: [key], scanComplete: true });
      assert.deepStrictEqual([prune.receiptsToDelete, prune.kept.unparsed], [[key], 0]);
      assert.strictEqual(STANDINGS_DATA_V1.msgByReason.CORP_GRUDGE, "Killing ships of this corporation (Living New Eden)");
    }));

  test("CPM8 planCorpGrudge spill and readOwnerFacts", () => {
    const cp = { rawPerKill: 0.002, waryMultiplier: 1, hostileMultiplier: 2, vendettaMultiplier: 4,
      factionSpillRaw: 0.001 };
    const kill = { characterId: CHAR, ownerId: CORP, ownerKind: "npc_corp", victimId: 9001, systemId: SYSTEM,
      atMs: 1760000000000, tier: "HOSTILE" };
    const plan = planCorpGrudge(kill, { npcOwner: true, factionId: CALDARI }, cp);
    assert.strictEqual(plan.rawChange, -0.004);
    assert.deepStrictEqual([plan.spill.factionId, plan.spill.rawChange], [CALDARI, -0.001]);
    assert.ok(plan.spill.key.includes(`:${CALDARI}:${SYSTEM}:cm`), plan.spill.key);
    assert.strictEqual(planCorpGrudge(kill, { npcOwner: true, factionId: CALDARI },
      { ...cp, factionSpillRaw: 0 }).spill, null);
    assert.deepStrictEqual(planCorpGrudge(kill, { npcOwner: false }, cp), { ok: false, reason: "NOT_NPC_OWNER" });

    const corpState = { isNpcCorporationID: (id) => id >= 1000000 && id < 2000000 };
    const runtime = { isNpcOwner: (id) => id === CORP, getOwnerFactionID: () => CALDARI };
    assert.deepStrictEqual(readOwnerFactsFrom(runtime, CORP, corpState),
      { ok: true, npcOwner: true, factionId: CALDARI });
    assert.deepStrictEqual(readOwnerFactsFrom(runtime, LNE_CORP, corpState),
      { ok: true, npcOwner: false, factionId: null });
    const anyKnown = { isNpcOwner: () => true, getOwnerFactionID: () => CALDARI };
    for (const id of [LNE_CORP, CALDARI, 99000001, 90000001]) {
      assert.deepStrictEqual(readOwnerFactsFrom(anyKnown, id, corpState),
        { ok: true, npcOwner: false, factionId: null }, `owner ${id} outside the NPC corporation range`);
    }
    assert.strictEqual(readOwnerFactsFrom(runtime, CORP, {}).reason, "SEAM_UNAVAILABLE");
    assert.strictEqual(readOwnerFactsFrom(runtime, CORP).detail, "isNpcCorporationID_missing");
    assert.strictEqual(readOwnerFactsFrom({}, CORP, corpState).reason, "SEAM_UNAVAILABLE");
    assert.strictEqual(readOwnerFactsFrom({ isNpcOwner: () => { throw new Error("boom"); } }, CORP, corpState)
      .reason, "STANDING_READ_THREW");
    const facts = readOwnerFactsFrom(anyKnown, LNE_CORP, corpState);
    assert.deepStrictEqual(planCorpGrudge({ ...kill, ownerId: LNE_CORP }, facts, cp),
      { ok: false, reason: "NOT_NPC_OWNER" });
  });

  test("CPM9 corp dock rule: VENDETTA station corporation denies, below tier / capsule / read error / flag off "
    + "dock", () => {
    let tier = "VENDETTA";
    const corpMemory = { heatOf: (characterId, ownerId) => {
      if (tier === "throw") throw new Error("boom");
      return { heat: 70, tier: ownerId === CORP ? tier : "NONE", kills: 7 };
    } };
    const adapter = loyaltyAdapter();
    const started = startLoyalty({ config: loyaltyConfig(true), ctx: { corpMemory }, adapter, logger: { log() {} } });
    assert.strictEqual(started.loyalty.getStatus().state, "running");
    assert.strictEqual(adapter.calls.install[0].stationCorporation, true);
    const q = { characterId: CHAR, stationId: STATION, systemId: SYSTEM, isCapsule: false, stationFactionId: null,
      stationCorporationId: CORP };
    const denied = started.loyalty.decide(q);
    assert.strictEqual(denied.deny, true);
    assert.ok(/refuses you docking/.test(denied.message), denied.message);
    assert.deepStrictEqual(started.loyalty.decide({ ...q, isCapsule: true }), ALLOW);
    assert.deepStrictEqual(started.loyalty.decide({ ...q, stationCorporationId: 1000999 }), ALLOW);
    tier = "HOSTILE";
    assert.deepStrictEqual(started.loyalty.decide(q), ALLOW);
    tier = "throw";
    assert.deepStrictEqual(started.loyalty.decide(q), ALLOW, "read error = fail-open");
    assert.deepStrictEqual(started.loyalty.decide({ ...q, stationCorporationId: null }), ALLOW);
    const c = started.loyalty.getStatus().counters;
    assert.deepStrictEqual([c.corpDockDenied, c.corpDockFailOpen], [1, 2]);
    started.loyalty.stop("test");

    const pirateTier = { heatOf: () => ({ heat: 90, tier: "VENDETTA", kills: 9 }) };
    const pq = { ...q, stationCorporationId: PIRATE_CORP };
    const skipAdapter = loyaltyAdapter();
    const skip = startLoyalty({ config: loyaltyConfig(true), ctx: { corpMemory: pirateTier }, adapter: skipAdapter,
      logger: { log() {} } });
    assert.deepStrictEqual(skip.loyalty.decide(pq), ALLOW, "pirate corporation station docks by default");
    assert.deepStrictEqual(skip.loyalty.decide(pq), ALLOW);
    assert.strictEqual(skip.loyalty.decide(q).deny, true, "empire corporation still denies");
    assert.deepStrictEqual(skipAdapter.calls.facts, [PIRATE_CORP, CORP], "faction of a corporation read once");
    const sc = skip.loyalty.getStatus().counters;
    assert.deepStrictEqual([sc.corpDockPirateExempt, sc.corpDockDenied, sc.corpDockFailOpen], [2, 1, 0]);
    skip.loyalty.stop("test");

    const denyAdapter = loyaltyAdapter();
    const deny = startLoyalty({ config: loyaltyConfig(true, true), ctx: { corpMemory: pirateTier },
      adapter: denyAdapter, logger: { log() {} } });
    assert.strictEqual(deny.loyalty.decide(pq).deny, true, "dockDenyPirateCorps=true denies a pirate station");
    assert.deepStrictEqual(denyAdapter.calls.facts, []);
    deny.loyalty.stop("test");

    const blindAdapter = { ...loyaltyAdapter(), readPirateFactionIds: () => ({ ok: false,
      reason: "PIRATE_SET_UNAVAILABLE" }) };
    const blind = startLoyalty({ config: loyaltyConfig(true), ctx: { corpMemory: pirateTier }, adapter: blindAdapter,
      logger: { log() {} } });
    assert.deepStrictEqual(blind.loyalty.decide(q), ALLOW, "pirate set unavailable = fail-open");
    assert.strictEqual(blind.loyalty.getStatus().counters.corpDockFailOpen, 1);
    blind.loyalty.stop("test");

    const offAdapter = loyaltyAdapter();
    const off = startLoyalty({ config: loyaltyConfig(false), ctx: { corpMemory }, adapter: offAdapter });
    assert.strictEqual(off.loyalty.getStatus().state, "off");
    assert.strictEqual(offAdapter.calls.install.length, 0, "flag off = no dock gate");

    const asked = [];
    class Beyonce {}
    Beyonce.prototype.Handle_CmdDock = function Handle_CmdDock() { return "vendor"; };
    const hook = createDockGateHook({ serviceClass: Beyonce, stationCorporation: true,
      worldData: { getStationByID: (id) => (id === STATION ? { solarSystemID: SYSTEM, corporationID: CORP } : null) },
      itemStore: { findItemById: () => null, isCapsuleTypeID: () => false }, throwUserError: () => assert.fail("deny"),
      decide: (dq) => { asked.push(dq.stationCorporationId); return ALLOW; } });
    assert.deepStrictEqual(hook.install(), { ok: true });
    assert.strictEqual(new Beyonce().Handle_CmdDock([STATION], { characterID: CHAR, shipTypeID: 587 }), "vendor");
    hook.uninstall();
    assert.deepStrictEqual(asked, [CORP]);
  });
};
