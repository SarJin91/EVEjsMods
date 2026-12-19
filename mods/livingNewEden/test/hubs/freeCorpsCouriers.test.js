"use strict";

const assert = require("node:assert");
const path = require("node:path");

const config = require("../_support/configCache");
const { createManualClock } = require("../../lib/util/clock");
const { planCourier, courierHubOf, rewardOf } = require("../../lib/freeCorps/couriers");
const { chooseChannel } = require("../../lib/freeCorps/marketChannel");
const { createMarketSteps } = require("../../lib/freeCorps/marketSteps");
const contractModule = require("../../lib/freeCorps/contractRepository");
const outboxModule = require("../../lib/freeCorps/outboxRepository");
const { createFreeCorpRepository } = require("../../lib/freeCorps/repository");
const { createContractPump } = require("../../lib/freeCorps/contractPump");
const { CONTRACT_OPEN_STATES } = require("../../lib/freeCorps/schema");
const { loadDriver, withStore, withStoreAsync } = require("../notices/storeHelper");
const H = require("../freeCorps/hunting.test").harness;
const CR = require("../freeCorps/couriers.test").harness;

const MOD_DIR = path.resolve(__dirname, "..", "..");
const L3 = 30000013;
const HUB_STATION = 60000013;
const TAKE_MS = 3600000;
const TRANSIT_MS = 600000;

function fakeHubs({ hub = null, risk = { ok: true, riskPermille: 0, jumps: 3 }, eligible = null } = {}) {
  const calls = { hubOf: [], routeRisk: [], marketEligible: [] };
  return { calls,
    hubOf: (systemId) => {
      calls.hubOf.push(systemId);
      return hub || { ok: false, reason: "HUBS_NOT_READY" };
    },
    routeRisk: (from, to) => {
      calls.routeRisk.push([from, to]);
      return typeof risk === "function" ? risk() : risk;
    },
    marketEligible: (systemId, maxJumps) => {
      calls.marketEligible.push([systemId, maxJumps]);
      return eligible || { ok: false, reason: "HUBS_NOT_READY" };
    } };
}

function pumpOf(opened, { clock, vendor, S, hubs, contracts, mode = "RUN", counters = {} }) {
  return { counters, pump: createContractPump({ store: opened.store,
    outbox: outboxModule.createFreeCorpOutboxRepository(),
    contracts: contracts || contractModule.createFreeCorpContractRepository(), corps: createFreeCorpRepository(), clock,
    nowMs: () => 0, adapter: () => vendor.adapter, seams: () => ({ ok: true }), goods: () => CR.GOODS.goods,
    courierSeams: () => ({ ok: true }), getGovernor: () => null, workClass: "MAINTENANCE", isRunning: () => true,
    bump: (name, n = 1) => { counters[name] = (counters[name] || 0) + n; }, metric: () => {}, log: () => {},
    setTimer: () => ({ cancel() {}, hasRef: () => false }), S, getHubs: () => hubs,
    retention: { ventureRetentionMs: 7 * 86400000, pruneBatch: 50 }, mode, courierMode: "RUN" }) };
}

const npcCourier = (over = {}) => ({ npcHaulEnabled: true, npcTakeAfterMs: TAKE_MS, npcTransitMsPerJump: TRANSIT_MS,
  ...over });

async function takenCr(opened, { hubs, courier = {}, contracts } = {}) {
  const { S, c: c0, isk0, earned0 } = CR.plannedCr(opened, { courier: npcCourier(courier) });
  const clock = createManualClock(H.T0 + 1000);
  const vendor = CR.courierVendor();
  const { pump, counters } = pumpOf(opened, { clock, vendor, S, hubs, contracts });
  assert.strictEqual((await pump.runNow()).issued, "issued");
  const open = CR.rowOf(opened, "fcc:3:1");
  const takeAt = open.opened_at + TAKE_MS;
  clock.set(takeAt);
  await pump.runNow();
  return { S, c0, isk0, earned0, clock, vendor, pump, counters, takeAt };
}

function flaky(method, times) {
  const repo = contractModule.createFreeCorpContractRepository();
  const left = { n: times };
  return { ...repo, [method]: (...args) => {
    if (left.n > 0) {
      left.n -= 1;
      throw new Error(`crash in ${method}`);
    }
    return repo[method](...args);
  } };
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("THR21 courier to the nearest hub: hub station picked deterministically, reward from the hub jumps; "
    + "home hub, far hub, hubs not ready or flag off keep the venture destination", () => {
    const CS = { ...CR.cfgCr().freeCorps.contracts.courier, hubDestinationEnabled: true, maxHubJumps: 15 };
    const corp = { corp_id: 3, seed: 703, sec_band: "lowsec", home_station_id: CR.HOME, home_system_id: H.L1 };
    const venture = { venture_id: "fcv:3:1", seq: 1, kind: "HAUL", sec_band: "lowsec", jumps: 1,
      target_station_id: CR.DEST, target_system_id: H.L2 };
    const stations = [{ stationId: 60000033 }, { stationId: HUB_STATION }, { stationId: CR.HOME }];
    const hubAt = (jumps) => () => ({ ok: true, hubSystemId: L3, tier: "PRIMARY", jumps });
    const pick = (over = {}) => courierHubOf({ corp, venture, CS, hubOf: hubAt(4), stationsOf: () => stations,
      ...over });
    const hub = pick();
    assert.deepStrictEqual(pick(), hub, "same input, same station");
    assert.ok([60000033, HUB_STATION].includes(hub.stationId) && hub.systemId === L3 && hub.jumps === 4,
      JSON.stringify(hub));
    assert.strictEqual(pick({ hubOf: hubAt(0) }), null, "hub = home system");
    assert.strictEqual(pick({ hubOf: hubAt(16) }), null, "above maxHubJumps");
    assert.strictEqual(pick({ hubOf: () => ({ ok: false, reason: "HUBS_NOT_READY" }) }), null);
    assert.strictEqual(pick({ stationsOf: () => [{ stationId: CR.HOME }] }), null, "no other station");
    let asked = 0;
    assert.strictEqual(courierHubOf({ corp, venture, CS: { ...CS, hubDestinationEnabled: false },
      hubOf: () => { asked += 1; return hubAt(4)(); }, stationsOf: () => stations }), null);
    assert.strictEqual(asked, 0, "flag off = no facade call");

    const S = CR.cfgCr().freeCorps.contracts;
    const identity = H.linked(5, 98000003);
    const input = { corp, venture, identity, goods: CR.GOODS.goods, S, payout: 40000000, now: H.T0 };
    const plain = planCourier(input);
    assert.deepStrictEqual(planCourier({ ...input, hub: null }), plain, "no hub = the plan of before");
    assert.strictEqual("toHub" in plain, false);
    const toHub = planCourier({ ...input, hub: { stationId: HUB_STATION, systemId: L3, jumps: 4 } });
    assert.ok(toHub.ok && toHub.toHub === true, JSON.stringify(toHub));
    assert.deepStrictEqual([toHub.row.dest_station_id, toHub.row.dest_system_id, toHub.row.reward_isk,
      toHub.row.station_id], [HUB_STATION, L3, rewardOf(4, S.courier), CR.HOME]);
    assert.deepStrictEqual({ ...toHub.row, dest_station_id: 0, dest_system_id: 0, reward_isk: 0 },
      { ...plain.row, dest_station_id: 0, dest_system_id: 0, reward_isk: 0 }, "only the destination differs");

    const passWith = (hubs, courier) => {
      let row = null;
      let counters = null;
      withStore(driver, (opened) => {
        CR.seedVenture(opened, { corpId: 3, kind: "HAUL", archetype: "hauler" });
        const vendor = CR.courierVendor();
        const env = H.boot(opened, { cfg: CR.cfgCr({ courier }), stationSystems: [H.L1, H.L2, L3],
          extra: { contractGoods: () => CR.GOODS, contractAdapter: () => vendor.adapter,
            freeCorpsContractSeams: () => ({ ok: true }), freeCorpsCourierSeams: () => ({ ok: true }),
            addContractAcceptedListener: () => ({ ok: false, reason: "TEST" }), getHubs: () => hubs } });
        env.vc.identities.set(3, H.linked(5, 98000003));
        counters = H.pass(env).counters;
        env.fc.stop();
        row = CR.rowOf(opened, "fcc:3:1");
      });
      return { row, counters };
    };
    const on = { hubDestinationEnabled: true };
    const hubs = fakeHubs({ hub: { ok: true, hubSystemId: L3, tier: "PRIMARY", jumps: 4 } });
    const a = passWith(hubs, on);
    assert.deepStrictEqual([a.row.dest_station_id, a.row.dest_system_id, a.row.reward_isk, a.counters.ctCourierHub],
      [HUB_STATION, L3, rewardOf(4, CR.cfgCr().freeCorps.contracts.courier), 1]);
    assert.deepStrictEqual(hubs.calls.hubOf, [H.L1]);
    const b = passWith(fakeHubs(), on);
    assert.deepStrictEqual([b.row.dest_station_id, b.row.dest_system_id, b.counters.ctCourierHub || 0],
      [CR.DEST, H.L2, 0], "hubs not ready = the venture destination");
    const offHubs = fakeHubs({ hub: { ok: true, hubSystemId: L3, tier: "PRIMARY", jumps: 4 } });
    const c = passWith(offHubs, {});
    assert.deepStrictEqual([c.row.dest_station_id, offHubs.calls.hubOf.length], [CR.DEST, 0], "flag off");
  });

  test("THR22 market orders only in a hub: marketEligible false or hubs not ready keeps the contract channel "
    + "(fcMarketHubContract); flag off = channel of before without a facade call", () => {
    const fc = H.cfgOf().freeCorps;
    const M0 = { ...fc, marketOrdersEnabled: true, marketSharePermille: 1000, marketMaxLotIsk: 1000000000 };
    const base = { contractKey: "fcc:2:1", kind: "WTS", lotIsk: 1000000, priceIsk: 1000000, quantity: 100,
      corpIsk: 1000000000, openForCorp: 0, openAtStation: 0, seamOk: true, durationOk: true, cleanup: false };
    const hubOnly = { ...M0, marketHubOnly: true };
    assert.deepStrictEqual(chooseChannel({ ...base, M: hubOnly, hubOk: () => false }),
      { channel: "CONTRACT", reason: "HUB" });
    assert.strictEqual(chooseChannel({ ...base, M: hubOnly, hubOk: () => true }).channel, "MARKET");
    assert.strictEqual(chooseChannel({ ...base, M: hubOnly }).reason, "HUB", "unknown = contract");
    assert.deepStrictEqual(chooseChannel({ ...base, M: M0, hubOk: () => false }), chooseChannel({ ...base, M: M0 }),
      "flag off ignores the hub");

    const claim = (M, hubs) => {
      const counters = {};
      const steps = createMarketSteps({ S: { pollMs: 600000 }, store: null,
        contracts: { countOpenMarketInTx: () => ({ ok: true, total: 0, forCorp: 0, atStation: 0 }) },
        corps: { getInTx: () => ({ ok: true, row: { isk: 1000000000 } }) }, outbox: null,
        bump: (name, n = 1) => { counters[name] = (counters[name] || 0) + n; },
        safe: (fn, fb) => { try { return fn(); } catch (_e) { return fb; } }, safeAsync: null, must: (r) => r,
        throwCas: () => {}, write: () => true, rescheduleTx: () => () => {}, returnPlanOf: null, grantKeyOf: null,
        backoffMs: null, reasonOf: null, MODE: { RUN: "RUN", CLEANUP: "CLEANUP" }, mode: "RUN", SETTLE_CONFLICT: null,
        fees: null, ttlOf: () => 0, market: M, marketSeams: () => ({ ok: true }), hubs: () => hubs });
      steps.beginRun({ tradeMarketDurationAllowed: () => true });
      const out = { tallies: [] };
      const channel = steps.claimChannelInTx({}, { contract_key: "fcc:2:1", kind: "WTS", lot_isk: 1000000,
        corp_id: 2, station_id: CR.HOME, system_id: H.L1 }, { priceIsk: 1000000, quantity: 100 }, out);
      return { channel, tallies: out.tallies };
    };
    const M = { ...hubOnly, marketHubMaxJumps: 2 };
    const far = fakeHubs({ eligible: { ok: true, eligible: false, hubSystemId: L3, jumps: 5 } });
    assert.deepStrictEqual(claim(M, far), { channel: null, tallies: ["fcMarketHubContract"] });
    assert.deepStrictEqual(far.calls.marketEligible, [[H.L1, 2]]);
    const near = fakeHubs({ eligible: { ok: true, eligible: true, hubSystemId: L3, jumps: 1 } });
    assert.deepStrictEqual(claim(M, near), { channel: "MARKET", tallies: [] });
    assert.deepStrictEqual(claim(M, fakeHubs()), { channel: null, tallies: ["fcMarketHubContract"] },
      "HUBS_NOT_READY = contract in this pass");
    assert.deepStrictEqual(claim(M, null).channel, null, "no facade = contract");
    const off = fakeHubs({ eligible: { ok: true, eligible: false } });
    assert.deepStrictEqual(claim(M0, off), { channel: "MARKET", tallies: [] });
    assert.strictEqual(off.calls.marketEligible.length, 0, "flag off = no facade call");
  });

  needsDriver("THR23 NPC take-over: an OPEN courier past npcTakeAfterMs is deleted and becomes NPC_HAUL with a "
    + "transit deadline; a crash after the delete (vendor DELETED) also ends in NPC_HAUL", async () => {
    assert.ok(CONTRACT_OPEN_STATES.includes("NPC_HAUL"));
    await withStoreAsync(driver, async (opened) => {
      const { S, c: c0 } = CR.plannedCr(opened, { courier: npcCourier() });
      const hubs = fakeHubs();
      const clock = createManualClock(H.T0 + 1000);
      const vendor = CR.courierVendor();
      const { pump, counters } = pumpOf(opened, { clock, vendor, S, hubs });
      await pump.runNow();
      const open = CR.rowOf(opened, "fcc:3:1");
      const takeAt = open.opened_at + TAKE_MS;
      clock.set(takeAt - 1);
      await pump.runNow();
      const early = CR.rowOf(opened, "fcc:3:1");
      assert.deepStrictEqual([early.state, early.next_check_at, vendor.deletes], ["OPEN", takeAt, []],
        "not before the take-over time, next check at it");
      clock.set(takeAt);
      await pump.runNow();
      const n = CR.rowOf(opened, "fcc:3:1");
      assert.deepStrictEqual([n.state, n.open, n.deadline_at, n.next_check_at, n.vendor_contract_id, vendor.deletes],
        ["NPC_HAUL", 1, takeAt + 3 * TRANSIT_MS, takeAt + 3 * TRANSIT_MS, 9001, [9001]]);
      assert.deepStrictEqual(hubs.calls.routeRisk, [[H.L1, c0.dest_system_id]]);
      assert.strictEqual(counters.ctCourierNpcTaken, 1);
      clock.set(takeAt + 1000);
      await pump.runNow();
      assert.deepStrictEqual([CR.rowOf(opened, "fcc:3:1").state, vendor.deletes.length], ["NPC_HAUL", 1]);
    });
    await withStoreAsync(driver, async (opened) => {
      const contracts = flaky("npcHaulInTx", 1);
      const { vendor, pump, takeAt, counters } = await takenCr(opened, { hubs: fakeHubs({ risk: { ok: false,
        reason: "ROUTES_OFF" } }), contracts });
      const crashed = CR.rowOf(opened, "fcc:3:1");
      assert.deepStrictEqual([crashed.state, vendor.contracts.get(9001).phase, counters.ctCourierNpcTaken || 0],
        ["OPEN", "DELETED", 0], "deleted, the write crashed");
      await pump.runNow();
      const n = CR.rowOf(opened, "fcc:3:1");
      assert.deepStrictEqual([n.state, n.deadline_at, vendor.deletes], ["NPC_HAUL", takeAt + TRANSIT_MS, [9001]],
        "DELETED past the take-over time = NPC_HAUL, no second delete; no route = 1 jump");
    });
  });

  needsDriver("THR24 NPC haul settlement: delivered = void + reward sunk, lost = void + reward back to the "
    + "corporation; a replayed return does not double ISK; cleanup settles at once as delivered", async () => {
    await withStoreAsync(driver, async (opened) => {
      const contracts = flaky("closeInTx", 1);
      const { c0, isk0, earned0, clock, vendor, pump, counters } = await takenCr(opened, { hubs: fakeHubs(),
        contracts });
      const R = c0.reward_isk;
      clock.set(CR.rowOf(opened, "fcc:3:1").deadline_at);
      await pump.runNow();
      const r = CR.rowOf(opened, "fcc:3:1");
      assert.deepStrictEqual([r.state, r.end_reason, r.refund_isk], ["RETURNING", "NPC_DELIVERED", R]);
      await pump.runNow();
      assert.strictEqual(CR.rowOf(opened, "fcc:3:1").state, "RETURNING", "close crashed");
      await pump.runNow();
      const c = CR.rowOf(opened, "fcc:3:1");
      assert.deepStrictEqual([c.state, c.open, c.end_reason], ["CLOSED", 0, "NPC_DELIVERED"]);
      assert.deepStrictEqual([CR.corpOf(opened, 3).isk, CR.corpOf(opened, 3).isk_earned, vendor.wallet.get(CR.CEO3)],
        [isk0 - R, earned0, 0], "reward is a sink, the CEO wallet back to 0");
      assert.deepStrictEqual(vendor.funds.filter((k) => k.endsWith(":defund")),
        ["lne:fc:ct:fcv:3:1:defund", "lne:fc:ct:fcv:3:1:defund"], "the replay is a duplicate");
      assert.strictEqual(vendor.hangar.size, 0, "goods gone");
      assert.deepStrictEqual([counters.ctCourierNpcDelivered, counters.ctCourierNpcRewardIsk,
        counters.ctCourierRefundIsk || 0], [1, R, 0]);
      await pump.runNow();
      assert.strictEqual(CR.corpOf(opened, 3).isk, isk0 - R);
    });
    await withStoreAsync(driver, async (opened) => {
      const contracts = flaky("closeInTx", 1);
      const hubs = fakeHubs({ risk: { ok: true, riskPermille: 1000, jumps: 2 } });
      const { c0, isk0, earned0, clock, vendor, pump, counters } = await takenCr(opened, { hubs, contracts,
        courier: { npcLossMaxPermille: 1000 } });
      const R = c0.reward_isk;
      clock.set(CR.rowOf(opened, "fcc:3:1").deadline_at);
      await CR.runs(pump, 3);
      const c = CR.rowOf(opened, "fcc:3:1");
      assert.deepStrictEqual([c.state, c.end_reason, c.refund_isk], ["CLOSED", "NPC_LOST", R]);
      assert.deepStrictEqual([CR.corpOf(opened, 3).isk, CR.corpOf(opened, 3).isk_earned, vendor.wallet.get(CR.CEO3)],
        [isk0, earned0, 0], "reward back once, no collateral");
      assert.strictEqual(vendor.hangar.size, 0, "goods lost");
      assert.deepStrictEqual([counters.ctCourierNpcLost, counters.ctCourierRefundIsk, counters.ctCourierNpcRewardIsk
        || 0], [1, R, 0]);
      await pump.runNow();
      assert.strictEqual(CR.corpOf(opened, 3).isk, isk0);
    });
    await withStoreAsync(driver, async (opened) => {
      const hubs = fakeHubs({ risk: { ok: true, riskPermille: 1000, jumps: 2 } });
      const { S, isk0, c0, vendor } = await takenCr(opened, { hubs, courier: { npcLossMaxPermille: 1000 } });
      const n = CR.rowOf(opened, "fcc:3:1");
      const clock = createManualClock(n.updated_at + 1);
      const { pump } = pumpOf(opened, { clock, vendor, S, hubs, mode: "CLEANUP" });
      await CR.runs(pump, 2);
      const c = CR.rowOf(opened, "fcc:3:1");
      assert.deepStrictEqual([c.state, c.end_reason], ["CLOSED", "NPC_DELIVERED"], "before the deadline, no roll");
      assert.strictEqual(CR.corpOf(opened, 3).isk, isk0 - c0.reward_isk);
    });
  });

  test("THR25 config: courier hub and NPC haul defaults off, W411 take-over never before the TTL, W412 flags "
    + "without hubs.enabled", () => {
    const resolve = (env) => config.resolveConfig({ modDir: MOD_DIR, env });
    const def = resolve({});
    const cr = def.config.freeCorps.contracts.courier;
    assert.deepStrictEqual([cr.hubDestinationEnabled, cr.maxHubJumps, cr.npcHaulEnabled, cr.npcTakeAfterMs,
      cr.npcTransitMsPerJump, cr.npcLossMaxPermille, def.config.freeCorps.marketHubOnly,
      def.config.freeCorps.marketHubMaxJumps], [false, 15, false, 21600000, 600000, 300, false, 0]);
    const W = (r, code) => r.warnings.filter((w) => w.endsWith(`(${code})`));
    assert.deepStrictEqual([W(def, "W411"), W(def, "W412")], [[], []]);
    const npc = { EVEJS_LNE_FREE_CORPS_CONTRACTS_COURIER_NPC_HAUL_ENABLED: "1" };
    assert.strictEqual(W(resolve(npc), "W411").length, 0, "default take-over below the default TTL");
    assert.strictEqual(W(resolve({ ...npc, EVEJS_LNE_FREE_CORPS_CONTRACTS_COURIER_NPC_TAKE_AFTER_MS: "259200000" }),
      "W411").length, 1);
    const flags = { ...npc, EVEJS_LNE_FREE_CORPS_CONTRACTS_COURIER_HUB_DESTINATION_ENABLED: "1",
      EVEJS_LNE_FREE_CORPS_MARKET_HUB_ONLY: "1" };
    const w412 = W(resolve(flags), "W412");
    assert.strictEqual(w412.length, 1);
    assert.ok(["hubDestinationEnabled", "npcHaulEnabled", "marketHubOnly"].every((k) => w412[0].includes(k)), w412[0]);
    assert.strictEqual(W(resolve({ ...flags, EVEJS_LNE_HUBS_ENABLED: "1" }), "W412").length, 0);
  });
};
