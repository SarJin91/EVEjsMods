"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const config = require("../../config");
const { createJournal } = require("../../lib/persistence/journal");
const { createManualClock } = require("../../lib/util/clock");
const { startTreasury, createUnavailableTreasury } = require("../../lib/economy/treasury");
const { createTreasuryRepository } = require("../../lib/economy/treasury/treasuryRepository");
const { createCustomsOfficesService } = require("../../lib/customsOffices/service");
const { normalizeCustomsConfig } = require("../../lib/customsOffices/policy");
const { createTaxIncome, normalizeIncomeConfig, creditKeyOf, ROWS_PER_CREDIT } =
  require("../../lib/customsOffices/taxIncome");
const { installCustomsTaxIncome, checkTaxIncomeAnchors, TAX_ANCHORS } = require("../../lib/adapter/customsTaxIncome");
const { harness: H } = require("../battle/settlement.test");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SERVER_SRC = path.resolve(MOD_DIR, "..", "..", "server", "src");

const T0 = 1_760_000_000_000;
const CHAR = 90000001;
const INTERBUS = 1000148;
const PLAYER_CORP = 98000001;
const UNKNOWN_NPC = 1000999;
const GURISTAS = Object.freeze({ factionId: 500010, ownerCorporationId: 1000127, kind: "pirate" });
const ANGELS = Object.freeze({ factionId: 500011, ownerCorporationId: 1000124, kind: "pirate" });
const INCOME = Object.freeze({ enabled: true, share: 0.5, flushMs: 5000, maxPerFlush: 200, maxQueue: 2000 });
const LEGS = Object.freeze([{ amount: 100.4 }, { amount: 50.3 }, { amount: 50.3 }]);
const ISK = 100;

function fakeTelemetry() {
  const counts = new Map();
  return { counts, count: (name, v) => counts.set(name, (counts.get(name) || 0) + v), observe() {}, gauge() {} };
}

function fakeSettlement() {
  const pending = new Map();
  const calls = { settle: [], durable: [], reads: 0 };
  let next = { success: true };
  const ex = {
    getPendingPlanetaryCustomsSettlement(characterID) {
      calls.reads += 1;
      const p = pending.get(Number(characterID));
      return p ? JSON.parse(JSON.stringify(p)) : null;
    },
    async settlePlanetaryCustomsSettlement(characterID, options) {
      calls.settle.push([characterID, options]);
      return finish(characterID);
    },
    async handleDurablePlanetaryCustomsSettlement(job) {
      calls.durable.push(job);
      return finish(job.payload.characterID);
    },
  };
  function finish(characterID) {
    const p = pending.get(Number(characterID));
    if (!p) return { success: true, alreadySettled: true, data: null };
    if (next.success === true && next.rejected !== true) return { ...next, data: { operationID: p.operationID } };
    return { ...next };
  }
  const put = (owner, seq = 1, legs = LEGS) => pending.set(CHAR, { operationID: `${CHAR}:${seq}`, characterID: CHAR,
    planetID: 40000001, customsOfficeOwnerID: owner, walletLegs: legs.map((l) => ({ ...l })) });
  return { ex, pending, calls, put, setNext: (r) => { next = r; } };
}

function bootTreasury(opened, clock) {
  const cfg = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_TREASURY_ENABLED: "1",
    EVEJS_LNE_TRADE_CONTRACTS_ENABLED: "0" } }).config;
  const journal = createJournal({ clock, maxPayloadBytes: 16384, maxRows: 500 });
  const t = startTreasury({ config: cfg, persistence: { ok: true, store: opened.store, journal }, clock });
  assert.ok(t.ok, JSON.stringify(t));
  const repo = createTreasuryRepository({ journal, clock });
  const tx = (fn) => {
    const r = opened.store.transaction("test", fn);
    assert.ok(r.ok, JSON.stringify(r));
    return r;
  };
  tx((db) => assert.ok(repo.seedInTx(db, { factionId: GURISTAS.factionId, kind: "pirate", initialIsk: 1000, at: T0 },
    "test:seed:guristas").ok));
  const row = () => tx((db) => db.prepare("SELECT isk_balance, income_total FROM world_faction_treasury "
    + "WHERE faction_id = ?").get(GURISTAS.factionId)).value;
  return { treasury: t.treasury, tx, row };
}

function makeService(store, vendor, getTreasury, extra) {
  const telemetry = fakeTelemetry();
  const log = [];
  const svc = createCustomsOfficesService({ cfg: normalizeCustomsConfig({ enabled: true }), incomeCfg: INCOME,
    factions: [GURISTAS, ANGELS], store, now: () => T0, setTimer: () => ({}), telemetry,
    logger: { log: (line) => log.push(line) },
    worldRepository: { listSystems: () => ({ ok: true, systems: [], nextAfterSystemId: null }) },
    installTaxIncome: (sink) => installCustomsTaxIncome(vendor.ex, sink, { telemetry }), getTreasury, ...extra });
  svc.start();
  return { svc, telemetry, log };
}

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  test("CTI1 a clean settlement at an LNE office queues one entry: sum of wallet legs x share, vendor result kept",
    async () => {
      const vendor = fakeSettlement();
      const tax = createTaxIncome({ cfg: normalizeIncomeConfig({ income: INCOME }), now: () => T0,
        factionOfCorporation: (id) => (id === GURISTAS.ownerCorporationId ? GURISTAS.factionId : null) });
      const sink = { isActive: () => true, noteSettled: tax.noteSettled };
      assert.strictEqual(installCustomsTaxIncome(vendor.ex, sink, {}).ok, true);
      vendor.put(GURISTAS.ownerCorporationId);
      const res = await vendor.ex.settlePlanetaryCustomsSettlement(CHAR, { notify: false });
      assert.deepStrictEqual(res, { success: true, data: { operationID: `${CHAR}:1` } });
      assert.deepStrictEqual(vendor.calls.settle, [[CHAR, { notify: false }]]);
      const flushed = tax.flushInTx({}, { creditIncomeInTx: (_tx, spec, key) => {
        assert.deepStrictEqual([spec, key],
          [{ factionId: GURISTAS.factionId, isk: ISK, at: T0 }, creditKeyOf(`${CHAR}:1`)]);
        return { ok: true, duplicate: false };
      } });
      assert.deepStrictEqual([flushed.taken, flushed.credited, tax.getStatus().queued], [1, 1, 1]);
      assert.strictEqual(normalizeIncomeConfig({}).enabled, false);
    });

  test("CTI2 rejected, failed, already settled, InterBus, player, unknown NPC owner and inactive sink queue nothing",
    async () => {
      const vendor = fakeSettlement();
      const telemetry = fakeTelemetry();
      let active = true;
      const tax = createTaxIncome({ cfg: INCOME, now: () => T0,
        factionOfCorporation: (id) => (id === GURISTAS.ownerCorporationId ? GURISTAS.factionId : null), telemetry });
      installCustomsTaxIncome(vendor.ex, { isActive: () => active, noteSettled: tax.noteSettled }, { telemetry });
      const cases = [
        [GURISTAS.ownerCorporationId, { success: true, rejected: true, errorMsg: "X" }],
        [GURISTAS.ownerCorporationId, { success: false, errorMsg: "X" }],
        [INTERBUS, { success: true }],
        [PLAYER_CORP, { success: true }],
        [UNKNOWN_NPC, { success: true }],
      ];
      for (const [owner, next] of cases) {
        vendor.put(owner);
        vendor.setNext(next);
        const r = await vendor.ex.settlePlanetaryCustomsSettlement(CHAR);
        assert.strictEqual(r.success, next.success);
      }
      vendor.pending.clear();
      vendor.setNext({ success: true });
      assert.strictEqual((await vendor.ex.settlePlanetaryCustomsSettlement(CHAR)).alreadySettled, true);
      active = false;
      vendor.put(GURISTAS.ownerCorporationId);
      const reads = vendor.calls.reads;
      await vendor.ex.handleDurablePlanetaryCustomsSettlement({ payload: { characterID: CHAR } });
      assert.strictEqual(vendor.calls.reads, reads);
      const st = tax.getStatus();
      assert.deepStrictEqual([st.pending, st.queued, st.notLneOwner], [0, 0, 3]);
      assert.strictEqual(telemetry.counts.get("customsOffices.income.notLneOwner"), 3);
    });

  needsDriver("CTI3 two flushes with the same key credit the treasury once; treasury off drops with a counter",
    () => H.withStore(driver, async (reopen) => {
      const clock = createManualClock(T0);
      const opened = reopen();
      const h = bootTreasury(opened, clock);
      const telemetry = fakeTelemetry();
      const tax = createTaxIncome({ cfg: INCOME, now: () => T0, telemetry,
        factionOfCorporation: (id) => (id === GURISTAS.ownerCorporationId ? GURISTAS.factionId : null) });
      const settled = { operationId: `${CHAR}:7`, characterId: CHAR, ownerCorporationId: GURISTAS.ownerCorporationId,
        planetId: 1, iskPaid: 201 };
      const flush = (treasury) => {
        let out = null;
        const r = h.tx((db) => {
          out = tax.flushInTx(db, treasury, 500);
          return out;
        });
        tax.markFlushed(out);
        return { out, rows: r.rows };
      };
      tax.noteSettled(settled);
      const first = flush(h.treasury);
      assert.deepStrictEqual([first.out.credited, first.out.duplicates], [1, 0]);
      assert.ok(first.rows > 0 && first.rows <= ROWS_PER_CREDIT, `rows per credit ${first.rows}`);
      tax.noteSettled(settled);
      const second = flush(h.treasury);
      assert.deepStrictEqual([second.out.credited, second.out.duplicates], [0, 1]);
      assert.deepStrictEqual(h.row(), { isk_balance: 1000 + ISK, income_total: ISK });
      assert.deepStrictEqual(h.tx((db) => h.treasury.creditIncomeInTx(db, { factionId: GURISTAS.factionId, isk: ISK,
        at: T0 }, creditKeyOf(settled.operationId))).value, { ok: true, duplicate: true });
      tax.noteSettled({ ...settled, operationId: `${CHAR}:8` });
      const off = flush(createUnavailableTreasury("TREASURY_DISABLED"));
      assert.deepStrictEqual([off.out.treasuryOff, tax.pending(), h.row().income_total], [1, 0, ISK]);
      const st = tax.getStatus();
      assert.deepStrictEqual([st.credited, st.duplicates, st.treasuryOff, st.iskByFaction],
        [1, 1, 1, [{ factionId: GURISTAS.factionId, isk: ISK }]]);
      assert.deepStrictEqual([telemetry.counts.get("customsOffices.income.isk"),
        telemetry.counts.get("customsOffices.income.duplicate")], [ISK, 1]);
    }));

  needsDriver("CTI4 the window path and the durable job for one operation give one credit through the service",
    () => H.withStore(driver, async (reopen) => {
      const clock = createManualClock(T0);
      const opened = reopen();
      const h = bootTreasury(opened, clock);
      const vendor = fakeSettlement();
      const { svc } = makeService(opened.store, vendor, () => h.treasury);
      assert.deepStrictEqual([svc.getStatus().income.installed, svc.getStatus().income.reason], [true, null]);
      vendor.put(GURISTAS.ownerCorporationId, 3);
      await vendor.ex.settlePlanetaryCustomsSettlement(CHAR);
      await vendor.ex.handleDurablePlanetaryCustomsSettlement({ payload: { characterID: CHAR }, attempt: 1 });
      assert.strictEqual(svc.getStatus().income.pending, 2);
      assert.deepStrictEqual(svc.flushIncome(), { ok: true, written: 2 });
      assert.deepStrictEqual(h.row(), { isk_balance: 1000 + ISK, income_total: ISK });
      vendor.put(GURISTAS.ownerCorporationId, 4);
      await vendor.ex.handleDurablePlanetaryCustomsSettlement({ payload: { characterID: CHAR }, attempt: 2 });
      svc.stop();
      const st = svc.getStatus().income;
      assert.deepStrictEqual([st.installed, st.pending, st.credited, st.duplicates], [false, 0, 2, 1]);
      assert.deepStrictEqual(h.row(), { isk_balance: 1000 + 2 * ISK, income_total: 2 * ISK });
    }));

  test("CTI5 vendor anchors: each present once; a drifted anchor gives DRIFT and the rest of the module runs", () => {
    const texts = new Map();
    for (const a of TAX_ANCHORS) texts.set(a.file, `${texts.get(a.file) || ""}\r\n${a.text}\r\n`);
    assert.deepStrictEqual(checkTaxIncomeAnchors((file) => texts.get(file)), { ok: true });
    const drifted = new Map(texts);
    const victim = TAX_ANCHORS[5];
    drifted.set(victim.file, drifted.get(victim.file).replace(victim.text, victim.text.replace("(", " (")));
    const drift = checkTaxIncomeAnchors((file) => drifted.get(file));
    assert.deepStrictEqual([drift.ok, drift.reason], [false, "DRIFT"]);
    assert.ok(drift.detail.includes(victim.file));

    const vendor = fakeSettlement();
    const original = vendor.ex.settlePlanetaryCustomsSettlement;
    const { svc } = makeService({ transaction: () => ({ ok: false, reason: "TX_FAILED" }) }, vendor, () => null,
      { installOverlay: () => ({ ok: true, uninstall() {} }), installTaxIncome: () => drift });
    const st = svc.getStatus();
    assert.deepStrictEqual([st.overlayInstalled, st.income.installed, st.income.reason, st.active],
      [true, false, "DRIFT", true]);
    assert.strictEqual(vendor.ex.settlePlanetaryCustomsSettlement, original);
    svc.stop();

    const sink = { isActive: () => true, noteSettled() {} };
    const first = installCustomsTaxIncome(vendor.ex, sink, {});
    assert.deepStrictEqual(installCustomsTaxIncome(vendor.ex, sink, {}), { ok: false, reason: "ALREADY_INSTALLED" });
    first.uninstall();
    assert.strictEqual(vendor.ex.settlePlanetaryCustomsSettlement, original);

    if (!fs.existsSync(SERVER_SRC)) return skip("CTI5 tax income vendor facts", "server/src not found");
    const real = checkTaxIncomeAnchors((file) => fs.readFileSync(path.join(SERVER_SRC, file), "utf8"));
    assert.deepStrictEqual(real, { ok: true });
    return undefined;
  });
};
