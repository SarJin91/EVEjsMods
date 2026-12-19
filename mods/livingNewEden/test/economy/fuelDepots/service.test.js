"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const config = require("../../../config");
const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../../lib/adapter/locator");
const { resolveSqliteDriver } = require("../../../lib/adapter/sqliteDriver");
const { openStore } = require("../../../lib/persistence/store");
const { createJournal } = require("../../../lib/persistence/journal");
const { createManualClock } = require("../../../lib/util/clock");
const { createRng } = require("../../../lib/util/rng");
const { createIdGenerator } = require("../../../lib/util/ids");
const { startScheduler } = require("../../../lib/scheduler");
const { startFuelDepots, createUnavailableFuelDepots } = require("../../../lib/economy/fuelDepots");
const S = require("../../../lib/economy/fuelDepots/schema");
const { TABLE_NAME: SCHEDULER_TABLE } = require("../../../lib/scheduler/schema");
const { JOURNAL_TABLE } = require("../../../lib/persistence/migrations");
const { seedDbFile } = require("../../_support/dbTemplate");

const MOD_DIR = path.resolve(__dirname, "..", "..", "..");
const SRC_DIR = path.join(MOD_DIR, "lib", "economy", "fuelDepots");
const START_MS = 1760000000000;
const SYS = 30002100;
const OWNER = 90000001;
const BUYER = 90000002;
const DEPOT_ITEM = 7001;
const BUYER_SHIP = 8002;
const OWNER_SHIP = 8001;
const ISOTOPE = 16274;
const STACK_A = 7101;
const STACK_B = 7102;
const PRICE = 700;
const UNITS = 500;

const SCHED = Object.freeze({
  enabled: true,
  modules: { scheduler: { enabled: true } },
  scheduler: { maxAttempts: 50, retryBaseMs: 1000, retryMaxMs: 600000, maxOpenEvents: 50000, maxPayloadBytes: 4096,
    intervalMs: 1000, sliceMs: 4, claimBatchSize: 8, catchUpLagMs: 60000, backlogCountCap: 4096,
    chainedHeadroom: 1000 },
  limits: { maxDueEventsPerPass: 64, maxSchedulerWorkMs: 50, maxCatchUpEventsPerPass: 32 },
  persistence: { journalMaxPayloadBytes: 8192 },
});

function loadDriver() {
  const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
  if (!found.ok) return { ok: false, detail: found.reason };
  return resolveSqliteDriver(found.srcDir);
}

function fuelDepotsConfig(enabled) {
  const env = { EVEJS_LNE_FUEL_DEPOTS_ENABLED: enabled ? "1" : "0" };
  return config.resolveConfig({ modDir: MOD_DIR, env }).config.fuelDepots;
}

function fakeGame(opts = {}) {
  const g = {
    wallets: new Map([[OWNER, 0], [BUYER, opts.buyerIsk === undefined ? 1000000 : opts.buyerIsk]]),
    stacks: new Map([[STACK_A, { typeId: ISOTOPE, units: 300 }], [STACK_B, { typeId: ISOTOPE, units: 300 }]]),
    hold: { [S.FLAG_FUEL_BAY]: 0, [S.FLAG_CARGO_HOLD]: 0 },
    bayCap: 1000,
    cargoCap: 1000,
    distance: new Map([[OWNER, 500], [BUYER, 900]]),
    receipts: new Set(),
    effects: new Map(),
    crashOnce: opts.crashOnce === true,
    crashed: new Set(),
    onMoveReceipt: null,
    afterMove: null,
    flushFailCharge: opts.flushFailCharge === true,
    roomFails: 0,
    throwAfterMove: new Set(),
    moveReceiptsUnreadable: false,
    synced: [],
    depotGone: false,
    depotReinforced: false,
    retired: [],
  };
  const effect = (key) => {
    g.effects.set(key, (g.effects.get(key) || 0) + 1);
    if (g.crashOnce && !g.crashed.has(key)) {
      g.crashed.add(key);
      throw new Error(`crash after ${key}`);
    }
  };
  const shipOf = (characterId) => (characterId === BUYER ? BUYER_SHIP : OWNER_SHIP);
  g.seam = {
    checkSeams: () => ({ ok: true }),
    readDepot: (itemId) => (itemId !== DEPOT_ITEM || g.depotGone ? { ok: false, reason: "NOT_FOUND" } : { ok: true,
      depot: { itemId, typeId: 33474, systemId: SYS, ownerId: OWNER, active: true, reinforced: g.depotReinforced,
        inSpace: true } }),
    retireReceipts: (keys) => {
      let removed = 0;
      for (const key of keys) {
        g.retired.push(key);
        if (g.receipts.delete(key)) removed += 1;
      }
      return { ok: true, removed };
    },
    readDepotLines: (itemId, o) => ({ ok: true, truncated: false, lines: [...g.stacks]
      .filter(([, s]) => s.units > 0 && o.typeIds.includes(s.typeId))
      .map(([id, s]) => ({ itemId: id, typeId: s.typeId, units: s.units })) }),
    listDepotsInSystem: () => ({ ok: true, depots: [], truncated: false }),
    readPilotShip: (characterId) => ({ ok: true, systemId: SYS, shipId: shipOf(characterId) }),
    measureRange: (characterId, itemId) => (itemId !== DEPOT_ITEM ? { ok: false, reason: "NOT_FOUND" }
      : { ok: true, systemId: SYS, shipId: shipOf(characterId), shipTypeId: 1, distanceMeters: g.distance.get(characterId) }),
    readShipFuelRoom: () => {
      if (g.roomFails > 0) {
        g.roomFails -= 1;
        return { ok: false, reason: "SHIP_BUSY" };
      }
      return { ok: true, fuelBayUnits: g.bayCap - g.hold[S.FLAG_FUEL_BAY],
        fuelBayCapUnits: g.bayCap, cargoUnits: g.cargoCap - g.hold[S.FLAG_CARGO_HOLD] };
    },
    readReceipt: (key) => {
      if (g.moveReceiptsUnreadable && key.includes(":move:")) return { ok: false, reason: "READ_FAILED" };
      if (g.onMoveReceipt && key.includes(":move:")) {
        const fn = g.onMoveReceipt;
        g.onMoveReceipt = null;
        fn();
      }
      return { ok: true, found: g.receipts.has(key) };
    },
    moveUnits: (spec) => {
      if (g.receipts.has(spec.receiptKey)) return { ok: true, duplicate: true, changed: [] };
      const stack = g.stacks.get(spec.fromItemId);
      if (!stack) return { ok: false, reason: "ITEM_NOT_FOUND", permanent: true };
      if (stack.units < spec.units) return { ok: false, reason: "INSUFFICIENT_ITEMS", permanent: true };
      stack.units -= spec.units;
      g.hold[spec.flagId] += spec.units;
      g.receipts.add(spec.receiptKey);
      effect(spec.receiptKey);
      if (g.afterMove) g.afterMove(spec);
      if (g.throwAfterMove.has(spec.fromItemId)) throw new Error("move threw after the move");
      return { ok: true, duplicate: false, changed: [{ itemId: spec.fromItemId, ownerId: BUYER, previousData: {} }] };
    },
    adjustWallet: async (spec) => {
      const flushFails = g.flushFailCharge && spec.key.endsWith(":charge");
      const flushFailed = { ok: false, reason: "FLUSH_FAILED", permanent: false, applied: true };
      if (g.receipts.has(spec.key)) return flushFails ? flushFailed : { ok: true, duplicate: true };
      const balance = g.wallets.get(spec.characterId);
      if (balance + spec.amountIsk < 0) {
        return { ok: false, reason: "INSUFFICIENT_FUNDS", permanent: true, refused: true };
      }
      g.wallets.set(spec.characterId, balance + spec.amountIsk);
      g.receipts.add(spec.key);
      effect(spec.key);
      return flushFails ? flushFailed : { ok: true, duplicate: false };
    },
    syncItemForCharacter: (characterId, itemId) => {
      g.synced.push([characterId, itemId]);
      return { ok: true, synced: true };
    },
  };
  return g;
}

function fakeSurvival() {
  const s = { on: true };
  s.api = { fuelOn: () => s.on, fuelTypeIds: () => (s.on ? [ISOTOPE] : []), isotopeUnitIsk: () => (s.on ? 650.4 : null) };
  return s;
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needs = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  async function withWorld(fn) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-fdep-svc-"));
    const file = path.join(tmp, "world.sqlite");
    seedDbFile(driver, file, { seed: 1 });
    const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
      busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 50, randomSeed: () => 1 });
    assert.ok(opened.ok, JSON.stringify(opened));
    const clock = createManualClock(START_MS);
    const boots = [];
    const bootOnce = (game, survival, seed, logger, extra) => {
      const journal = createJournal({ clock, maxPayloadBytes: 8192, maxRows: 500 });
      const ids = createIdGenerator({ clock, rng: createRng(seed) });
      const sr = startScheduler({ config: SCHED, persistence: { ok: true, store: opened.store }, clock, ids,
        nowMs: () => 0 });
      assert.ok(sr.ok, JSON.stringify(sr));
      const started = startFuelDepots({ config: { fuelDepots: fuelDepotsConfig(true) },
        persistence: { ok: true, store: opened.store, journal, worldSeed: opened.worldSeed }, clock, logger,
        scheduler: sr.scheduler, getSurvival: () => survival.api,
        adapter: { fuelDepotSpace: game.seam,
          readItemTypeFacts: (typeIds) => ({ ok: true, facts: new Map(typeIds.map((t) => [t, { volume: 0.03 }])) }) },
        ...(extra || {}) });
      assert.ok(started.ok, JSON.stringify(started));
      const env = { scheduler: sr.scheduler, svc: started.service, api: started.fuelDepots, clock };
      env.settle = async (until) => {
        for (let i = 0; i < 60; i += 1) {
          await env.scheduler.runPass();
          await env.svc.idle();
          if (until && until()) return;
          clock.advance(60000);
        }
      };
      env.stop = () => {
        env.api.stop();
        env.scheduler.stop("test");
      };
      boots.push(env);
      return env;
    };
    const tx = (body) => {
      const r = opened.store.transaction("test", body);
      assert.ok(r.ok, JSON.stringify(r));
      return r.value;
    };
    const saleOf = (saleId) => tx((db) => db.prepare(`SELECT * FROM ${S.SALES_TABLE} WHERE sale_id = ?`).get(saleId));
    const depotRow = (depotId) => tx((db) => db.prepare(`SELECT * FROM ${S.DEPOTS_TABLE} WHERE depot_id = ?`)
      .get(depotId));
    try {
      await fn({ bootOnce, saleOf, depotRow, clock, tx, store: opened.store });
    } finally {
      for (const b of boots) {
        try {
          b.stop();
        } catch (_err) {
        }
      }
      opened.store.close("test");
      try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch (_err) {}
    }
  }

  function openAndConfirm(env, at) {
    const open = env.api.openDepot({ characterId: OWNER, itemId: DEPOT_ITEM, unitPriceIsk: PRICE, at });
    assert.ok(open.ok, JSON.stringify(open));
    const q = env.api.quote({ characterId: BUYER, depotId: open.depotId, units: UNITS, at });
    assert.ok(q.ok, JSON.stringify(q));
    const c = env.api.confirm({ characterId: BUYER, code: q.code, at });
    assert.ok(c.ok, JSON.stringify(c));
    return { depotId: open.depotId, code: q.code, saleId: c.saleId, quote: q, confirm: c };
  }

  function buy(env, depotId, units, at) {
    const q = env.api.quote({ characterId: BUYER, depotId, units, at });
    assert.ok(q.ok, JSON.stringify(q));
    const c = env.api.confirm({ characterId: BUYER, code: q.code, at });
    assert.ok(c.ok, JSON.stringify(c));
    return c.saleId;
  }

  needs("fuel-depot-service happy path: open, quote, confirm, saga moves 500 units into the fuel bay and the ISK once",
    async () => {
      await withWorld(async ({ bootOnce, saleOf, depotRow }) => {
        const game = fakeGame();
        const env = bootOnce(game, fakeSurvival(), 11);
        const settled = [];
        assert.ok(env.api.onSaleSettled((e) => settled.push(e)).ok);
        assert.strictEqual(env.api.openDepot({ characterId: BUYER, itemId: DEPOT_ITEM, unitPriceIsk: PRICE,
          at: START_MS }).reason, "NOT_OWNER");
        game.distance.set(OWNER, 9000);
        assert.deepStrictEqual(env.api.openDepot({ characterId: OWNER, itemId: DEPOT_ITEM, unitPriceIsk: PRICE,
          at: START_MS }), { ok: false, reason: "OUT_OF_RANGE", distanceM: 9000, rangeM: 2500 });
        game.distance.set(OWNER, 500);
        const s = openAndConfirm(env, START_MS);
        assert.match(s.code, /^[0-9A-F]{12}$/);
        assert.deepStrictEqual([s.quote.units, s.quote.totalIsk, s.confirm.state, s.confirm.duplicate],
          [UNITS, UNITS * PRICE, S.RESERVED, false]);
        const again = env.api.confirm({ characterId: BUYER, code: s.code, at: START_MS });
        assert.deepStrictEqual([again.ok, again.duplicate, again.saleId], [true, true, s.saleId]);
        const view = env.api.viewForCharacter(BUYER, { at: START_MS });
        assert.deepStrictEqual([view.systemId, view.depots.length, view.depots[0].stockUnits, view.depots[0].inRange,
          view.ship.bayFree, view.price.suggested], [SYS, 1, 600 - UNITS, true, 1000, 650]);
        await env.settle(() => saleOf(s.saleId).state === S.DONE);
        assert.strictEqual(saleOf(s.saleId).state, S.DONE);
        assert.deepStrictEqual([game.wallets.get(BUYER), game.wallets.get(OWNER)], [1000000 - 350000, 350000]);
        assert.deepStrictEqual(game.hold, { [S.FLAG_FUEL_BAY]: UNITS, [S.FLAG_CARGO_HOLD]: 0 });
        assert.deepStrictEqual(settled.map((e) => [e.state, e.units, e.isk, e.buyerCharacterId, e.ownerCharacterId]),
          [[S.DONE, UNITS, 350000, BUYER, OWNER]]);
        const row = depotRow(s.depotId);
        assert.deepStrictEqual([Number(row.reserved_units), Number(row.sold_units_total)], [0, UNITS]);
        const owner = env.api.ownerView(OWNER, { recentLimit: 5 });
        assert.deepStrictEqual([owner.depots.length, owner.depots[0].soldIsk, owner.depots[0].recent.length],
          [1, 350000, 1]);
        assert.ok(game.synced.length >= 1);
      });
    });

  needs("fuel-depot-service restart: every seam effect throws once after it happened and the world restarts; "
    + "each key takes effect once", async () => {
    await withWorld(async ({ bootOnce, saleOf }) => {
      const game = fakeGame({ crashOnce: true });
      const survival = fakeSurvival();
      let env = bootOnce(game, survival, 21);
      const s = openAndConfirm(env, START_MS);
      await env.settle(() => game.crashed.size >= 1);
      env.stop();
      env = bootOnce(game, survival, 22);
      await env.settle(() => saleOf(s.saleId).state === S.DONE);
      assert.strictEqual(saleOf(s.saleId).state, S.DONE);
      assert.deepStrictEqual([game.wallets.get(BUYER), game.wallets.get(OWNER)], [1000000 - 350000, 350000]);
      assert.strictEqual(game.hold[S.FLAG_FUEL_BAY], UNITS);
      assert.ok(game.effects.size >= 3, JSON.stringify([...game.effects]));
      for (const [key, n] of game.effects) assert.strictEqual(n, 1, key);
    });
  });

  needs("fuel-depot-service insufficient funds: sale CANCELLED, reservation freed, depot stock untouched", async () => {
    await withWorld(async ({ bootOnce, saleOf, depotRow }) => {
      const game = fakeGame({ buyerIsk: 1000 });
      const env = bootOnce(game, fakeSurvival(), 31);
      const s = openAndConfirm(env, START_MS);
      assert.strictEqual(Number(depotRow(s.depotId).reserved_units), UNITS);
      await env.settle(() => saleOf(s.saleId).state === S.CANCELLED);
      assert.deepStrictEqual([saleOf(s.saleId).state, saleOf(s.saleId).fail_reason],
        [S.CANCELLED, "INSUFFICIENT_FUNDS"]);
      assert.strictEqual(Number(depotRow(s.depotId).reserved_units), 0);
      assert.deepStrictEqual([game.wallets.get(BUYER), game.stacks.get(STACK_A).units, game.hold[S.FLAG_FUEL_BAY]],
        [1000, 300, 0]);
    });
  });

  needs("fuel-depot-service stack gone before delivery: REFUNDING then CANCELLED, buyer balance as before", async () => {
    await withWorld(async ({ bootOnce, saleOf }) => {
      const game = fakeGame();
      const env = bootOnce(game, fakeSurvival(), 41);
      const states = [];
      env.api.onSaleSettled((e) => states.push(e.state));
      const s = openAndConfirm(env, START_MS);
      game.onMoveReceipt = () => game.stacks.delete(STACK_A);
      await env.settle(() => saleOf(s.saleId).state === S.CANCELLED);
      assert.deepStrictEqual([saleOf(s.saleId).state, game.wallets.get(BUYER), game.wallets.get(OWNER), states],
        [S.CANCELLED, 1000000, 0, [S.CANCELLED]]);
      assert.ok(game.receipts.has(`lne-fdep:${s.saleId}:refund`));
    });
  });

  needs("fuel-depot-service fuel off: quote refused, a charged sale still ends DONE; disabled module refuses; "
    + "no chat command in the module", async () => {
    await withWorld(async ({ bootOnce, saleOf }) => {
      const game = fakeGame();
      const survival = fakeSurvival();
      const env = bootOnce(game, survival, 51);
      const s = openAndConfirm(env, START_MS);
      await env.settle(() => saleOf(s.saleId).state === S.CHARGED);
      assert.strictEqual(saleOf(s.saleId).state, S.CHARGED);
      survival.on = false;
      assert.strictEqual(env.api.quote({ characterId: BUYER, depotId: s.depotId, units: 1, at: START_MS }).reason,
        "FUEL_OFF");
      assert.strictEqual(env.api.openDepot({ characterId: OWNER, itemId: DEPOT_ITEM, unitPriceIsk: PRICE,
        at: START_MS }).reason, "FUEL_OFF");
      await env.settle(() => saleOf(s.saleId).state === S.DONE);
      assert.deepStrictEqual([saleOf(s.saleId).state, game.hold[S.FLAG_FUEL_BAY]], [S.DONE, UNITS]);
    });
    assert.deepStrictEqual(startFuelDepots({ config: { fuelDepots: fuelDepotsConfig(false) } }),
      { ok: false, reason: "disabled_by_config" });
    const off = createUnavailableFuelDepots("FUEL_DEPOTS_DISABLED", "disabled_by_config");
    assert.strictEqual(off.quote({ characterId: BUYER, depotId: 1, units: 1 }).reason, "DISABLED");
    assert.strictEqual(off.openDepot({ characterId: OWNER, itemId: DEPOT_ITEM, unitPriceIsk: PRICE }).reason,
      "DISABLED");
    for (const name of fs.readdirSync(SRC_DIR).filter((f) => f.endsWith(".js"))) {
      assert.ok(!fs.readFileSync(path.join(SRC_DIR, name), "utf8").includes("installChatCommand"), name);
    }
  });

  needs("fuel-depot-service partial delivery: stack B gone after stack A moved; the owner is paid for 300 units, "
    + "the buyer is refunded the rest", async () => {
    await withWorld(async ({ bootOnce, saleOf, depotRow }) => {
      const game = fakeGame();
      const env = bootOnce(game, fakeSurvival(), 61);
      const settled = [];
      env.api.onSaleSettled((e) => settled.push(e));
      const s = openAndConfirm(env, START_MS);
      game.afterMove = (spec) => {
        if (spec.fromItemId === STACK_A) game.stacks.delete(STACK_B);
      };
      await env.settle(() => [S.DONE, S.CANCELLED].includes(saleOf(s.saleId).state));
      assert.deepStrictEqual([saleOf(s.saleId).state, Number(saleOf(s.saleId).delivered_units)], [S.DONE, 300]);
      assert.deepStrictEqual([game.wallets.get(BUYER), game.wallets.get(OWNER), game.hold[S.FLAG_FUEL_BAY]],
        [1000000 - 300 * PRICE, 300 * PRICE, 300]);
      assert.deepStrictEqual(settled.map((e) => [e.state, e.units, e.isk]), [[S.DONE, 300, 300 * PRICE]]);
      const row = depotRow(s.depotId);
      assert.deepStrictEqual([Number(row.reserved_units), Number(row.sold_units_total), Number(row.sold_isk_total)],
        [0, 300, 300 * PRICE]);
    });
  });

  needs("fuel-depot-service two sales of 300 from stacks of 300 and 300: each plans its own stack, both DONE",
    async () => {
      await withWorld(async ({ bootOnce, saleOf }) => {
        const game = fakeGame();
        const env = bootOnce(game, fakeSurvival(), 71);
        const open = env.api.openDepot({ characterId: OWNER, itemId: DEPOT_ITEM, unitPriceIsk: PRICE, at: START_MS });
        assert.ok(open.ok, JSON.stringify(open));
        const gap = fuelDepotsConfig(true).quoteMinIntervalMs;
        const first = buy(env, open.depotId, 300, START_MS);
        assert.deepStrictEqual(env.api.quote({ characterId: BUYER, depotId: open.depotId, units: 300,
          at: START_MS + 1 }), { ok: false, reason: "RATE_LIMIT", retryMs: gap - 1 });
        assert.strictEqual(env.svc.getStatus().quotesLimited, 1);
        const nearby = env.api.listOpenNear([SYS + 1, SYS]);
        assert.deepStrictEqual([nearby.ok, nearby.systems], [true, [{ systemId: SYS,
          depots: [{ depotId: open.depotId, unitPriceIsk: PRICE, stockUnits: 300 }] }]]);
        const second = buy(env, open.depotId, 300, START_MS + gap);
        assert.deepStrictEqual(env.api.listOpenNear([SYS]), { ok: true, truncated: false, systems: [] });
        await env.settle(() => [first, second].every((id) => [S.DONE, S.CANCELLED].includes(saleOf(id).state)));
        assert.deepStrictEqual([saleOf(first).state, saleOf(second).state], [S.DONE, S.DONE]);
        assert.deepStrictEqual([game.hold[S.FLAG_FUEL_BAY], game.wallets.get(OWNER)], [600, 600 * PRICE]);
      });
    });

  needs("fuel-depot-service charge applied but the wallet flush keeps failing: after the attempts the buyer "
    + "is refunded", async () => {
    await withWorld(async ({ bootOnce, saleOf }) => {
      const game = fakeGame({ flushFailCharge: true });
      const env = bootOnce(game, fakeSurvival(), 81);
      const s = openAndConfirm(env, START_MS);
      await env.settle(() => saleOf(s.saleId).state === S.CANCELLED);
      assert.deepStrictEqual([saleOf(s.saleId).state, game.wallets.get(BUYER), game.hold[S.FLAG_FUEL_BAY]],
        [S.CANCELLED, 1000000, 0]);
      assert.ok(game.receipts.has(`lne-fdep:${s.saleId}:refund`));
    });
  });

  needs("fuel-depot-service a fresh wallet refusal after an applied charge clears the mark: CANCELLED, no refund",
    async () => {
      await withWorld(async ({ bootOnce, saleOf }) => {
        const game = fakeGame({ flushFailCharge: true });
        const env = bootOnce(game, fakeSurvival(), 91);
        const s = openAndConfirm(env, START_MS);
        await env.settle(() => saleOf(s.saleId).fail_reason === "CHARGE_APPLIED");
        game.flushFailCharge = false;
        game.receipts.delete(`lne-fdep:${s.saleId}:charge`);
        game.wallets.set(BUYER, 1000);
        await env.settle(() => [S.DONE, S.CANCELLED].includes(saleOf(s.saleId).state));
        assert.deepStrictEqual([saleOf(s.saleId).state, game.wallets.get(BUYER), game.wallets.get(OWNER)],
          [S.CANCELLED, 1000, 0]);
        assert.ok(!game.receipts.has(`lne-fdep:${s.saleId}:refund`));
      });
    });

  needs("fuel-depot-service a move that happened and threw on the last attempt counts as delivered", async () => {
    await withWorld(async ({ bootOnce, saleOf }) => {
      const game = fakeGame();
      const env = bootOnce(game, fakeSurvival(), 101);
      const s = openAndConfirm(env, START_MS);
      await env.settle(() => saleOf(s.saleId).state === S.CHARGED);
      game.roomFails = fuelDepotsConfig(true).maxSaleAttempts - 1;
      game.throwAfterMove.add(STACK_B);
      await env.settle(() => [S.DONE, S.CANCELLED].includes(saleOf(s.saleId).state));
      assert.deepStrictEqual([saleOf(s.saleId).state, Number(saleOf(s.saleId).delivered_units)], [S.DONE, UNITS]);
      assert.deepStrictEqual([game.wallets.get(BUYER), game.wallets.get(OWNER), game.hold[S.FLAG_FUEL_BAY]],
        [1000000 - UNITS * PRICE, UNITS * PRICE, UNITS]);
      assert.ok(!game.receipts.has(`lne-fdep:${s.saleId}:refund`));
    });
  });

  needs("fuel-depot-service delivery that cannot be read is retried a bounded number of times, logged once, "
    + "then held without a refund", async () => {
    await withWorld(async ({ bootOnce, saleOf }) => {
      const game = fakeGame();
      const lines = [];
      const env = bootOnce(game, fakeSurvival(), 111, { log: (line) => lines.push(line) });
      const s = openAndConfirm(env, START_MS);
      game.moveReceiptsUnreadable = true;
      await env.settle();
      const held = saleOf(s.saleId);
      assert.deepStrictEqual([held.state, held.fail_reason], [S.CHARGED, "DELIVERY_UNKNOWN"]);
      await env.settle();
      assert.strictEqual(Number(saleOf(s.saleId).version), Number(held.version));
      assert.strictEqual(lines.filter((l) => l.includes("stuck")).length, 1, JSON.stringify(lines));
      assert.strictEqual(env.svc.getStatus().stuck, 1);
      assert.deepStrictEqual([game.wallets.get(BUYER), game.wallets.get(OWNER)], [1000000 - UNITS * PRICE, 0]);
      assert.ok(!game.receipts.has(`lne-fdep:${s.saleId}:refund`));
    });
  });

  needs("fuel-depot-service a held sale is resumed by the sweep once its receipts read again and ends DONE",
    async () => {
      await withWorld(async ({ bootOnce, saleOf }) => {
        const game = fakeGame();
        const lines = [];
        const env = bootOnce(game, fakeSurvival(), 112, { log: (line) => lines.push(line) });
        const s = openAndConfirm(env, START_MS);
        game.moveReceiptsUnreadable = true;
        await env.settle();
        const held = saleOf(s.saleId);
        assert.deepStrictEqual([held.state, held.fail_reason], [S.CHARGED, "DELIVERY_UNKNOWN"]);
        assert.strictEqual(env.svc.getStatus().resumed, 0);
        game.moveReceiptsUnreadable = false;
        await env.settle(() => saleOf(s.saleId).state === S.DONE);
        assert.deepStrictEqual([saleOf(s.saleId).state, Number(saleOf(s.saleId).delivered_units)], [S.DONE, UNITS]);
        assert.deepStrictEqual([game.wallets.get(BUYER), game.wallets.get(OWNER), game.hold[S.FLAG_FUEL_BAY]],
          [1000000 - UNITS * PRICE, UNITS * PRICE, UNITS]);
        assert.strictEqual(env.svc.getStatus().resumed, 1);
        assert.strictEqual(lines.filter((l) => l.includes("sweep resumed")).length, 1, JSON.stringify(lines));
        assert.ok(!game.receipts.has(`lne-fdep:${s.saleId}:refund`));
      });
    });

  needs("fuel-depot-service a refunding sale whose step event was wiped by a world reset or quarantined is resumed "
    + "by the sweep once and ends CANCELLED with the refund", async () => {
    for (const [mode, seed] of [["wipe", 113], ["quarantine", 115]]) await withWorld(async ({ bootOnce, saleOf, tx }) => {
      const game = fakeGame();
      let refundFails = true;
      const adjust = game.seam.adjustWallet;
      game.seam.adjustWallet = (spec) => (refundFails && spec.key.endsWith(":refund")
        ? Promise.resolve({ ok: false, reason: "FLUSH_FAILED", permanent: false }) : adjust(spec));
      const first = bootOnce(game, fakeSurvival(), seed);
      const s = openAndConfirm(first, START_MS);
      game.bayCap = 0;
      game.cargoCap = 0;
      await first.settle(() => saleOf(s.saleId).state === S.REFUNDING && Number(saleOf(s.saleId).attempts) > 0);
      assert.strictEqual(game.wallets.get(BUYER), 1000000 - UNITS * PRICE);
      first.stop();
      const sql = mode === "wipe" ? `DELETE FROM ${SCHEDULER_TABLE} WHERE event_type = ?`
        : `UPDATE ${SCHEDULER_TABLE} SET state = 'QUARANTINED', last_error = 'test', finished_at = 1, claimed_at = NULL
          WHERE event_type = ? AND state <> 'DONE'`;
      const hit = tx((db) => db.prepare(sql).run(S.SALE_EVENT_TYPE).changes);
      assert.ok(Number(hit) > 0, mode);
      refundFails = false;
      const second = bootOnce(game, fakeSurvival(), seed + 1);
      await second.settle(() => saleOf(s.saleId).state === S.CANCELLED);
      const done = saleOf(s.saleId);
      assert.deepStrictEqual([done.state, game.wallets.get(BUYER), game.wallets.get(OWNER)],
        [S.CANCELLED, 1000000, 0]);
      assert.ok(game.receipts.has(`lne-fdep:${s.saleId}:refund`));
      assert.strictEqual(second.svc.getStatus().resumed, 1);
      assert.strictEqual(second.svc.getStatus().revived, mode === "quarantine" ? 1 : 0, mode);
      await second.settle();
      assert.strictEqual(Number(saleOf(s.saleId).version), Number(done.version));
      assert.strictEqual(second.svc.getStatus().resumed, 1);
    });
  });

  needs("fuel-depot-service owner stations: registered and unregistered stations in space, current system first, "
    + "then by jumps, cut to the limit", async () => {
    await withWorld(async ({ bootOnce }) => {
      const game = fakeGame();
      const far = 30002101;
      const farther = 30002102;
      const lost = 30009999;
      const station = (itemId, systemId, extra = {}) => ({ itemId, typeId: 340560, systemId, ownerId: OWNER,
        active: true, reinforced: false, expiresAtMs: 0, inSpace: true, ...extra });
      const owned = [station(DEPOT_ITEM, SYS), station(7005, lost), station(7004, farther, { reinforced: true }),
        station(7003, far, { active: false }), station(7002, SYS)];
      const asked = [];
      game.seam.listOwnedDepots = (characterId, o) => {
        asked.push([characterId, o.maxItems]);
        return { ok: true, depots: owned, truncated: false };
      };
      const env = bootOnce(game, fakeSurvival(), 121);
      const open = env.api.openDepot({ characterId: OWNER, itemId: DEPOT_ITEM, unitPriceIsk: PRICE, at: START_MS });
      assert.ok(open.ok, JSON.stringify(open));
      const jumpsOf = (ids) => new Map(ids.filter((id) => id !== lost).map((id) => [id, { [SYS]: 0, [far]: 1,
        [farther]: 3 }[id]]));
      const all = env.api.ownerView(OWNER, { recentLimit: 0, stations: { maxItems: 50, limit: 10, jumpsOf } });
      assert.deepStrictEqual(asked, [[OWNER, 50]]);
      assert.deepStrictEqual(all.depots.map((d) => [d.itemId, d.depotId === open.depotId, d.jumps, d.state,
        d.active, d.reinforced]), [[DEPOT_ITEM, true, 0, S.OPEN, true, false], [7002, false, 0, null, true, false],
        [7003, false, 1, null, false, false], [7004, false, 3, null, true, true], [7005, false, null, null, true, false]]);
      assert.deepStrictEqual([all.truncated, all.stationsError, all.depots[1].stockUnits, all.depots[1].depotId],
        [false, null, 600, null]);
      const cut = env.api.ownerView(OWNER, { recentLimit: 0, stations: { maxItems: 50, limit: 2, jumpsOf } });
      assert.deepStrictEqual([cut.depots.map((d) => d.itemId), cut.truncated], [[DEPOT_ITEM, 7002, 7003], true]);
      const farOpen = (ids) => new Map(ids.filter((id) => id !== lost).map((id) => [id, { [SYS]: 9, [far]: 1,
        [farther]: 3 }[id]]));
      const kept = env.api.ownerView(OWNER, { recentLimit: 0, stations: { maxItems: 50, limit: 1, jumpsOf: farOpen } });
      assert.deepStrictEqual([kept.depots.map((d) => [d.itemId, d.jumps]), kept.truncated],
        [[[7003, 1], [DEPOT_ITEM, 9]], true], "an open sale stays listed however far, the limit cuts the others");
      game.seam.listOwnedDepots = () => ({ ok: false, reason: "SEAM_ERROR" });
      const failed = env.api.ownerView(OWNER, { recentLimit: 0, stations: { maxItems: 50, limit: 10, jumpsOf } });
      assert.deepStrictEqual([failed.ok, failed.stationsError, failed.depots.map((d) => d.itemId)],
        [true, "SEAM_ERROR", [DEPOT_ITEM]]);
      const plain = env.api.ownerView(OWNER, { recentLimit: 0 });
      assert.deepStrictEqual([plain.depots.length, plain.depots[0].jumps, plain.stationsError], [1, null, null]);
    });
  });

  const sweepNow = (env) => env.svc.onSweep({ dueAt: env.clock.now() }, { anchorAt: env.clock.now() });

  needs("fuel-depot-service sweep pauses a reinforced depot, reopens it, closes it GONE once its item is gone; "
    + "a charged sale from it ends CANCELLED with the refund; a purchase attempt on a gone depot closes it too",
  async () => {
    await withWorld(async ({ bootOnce, saleOf, depotRow }) => {
      const game = fakeGame();
      const env = bootOnce(game, fakeSurvival(), 131);
      const s = openAndConfirm(env, START_MS);
      await env.settle(() => saleOf(s.saleId).state === S.CHARGED);
      game.depotReinforced = true;
      sweepNow(env);
      assert.strictEqual(depotRow(s.depotId).state, S.PAUSED);
      game.depotReinforced = false;
      sweepNow(env);
      assert.strictEqual(depotRow(s.depotId).state, S.OPEN);
      game.depotGone = true;
      sweepNow(env);
      sweepNow(env);
      assert.deepStrictEqual([depotRow(s.depotId).state, depotRow(s.depotId).close_reason], [S.CLOSED, "GONE"]);
      await env.settle(() => saleOf(s.saleId).state === S.CANCELLED);
      assert.deepStrictEqual([saleOf(s.saleId).state, game.wallets.get(BUYER), game.wallets.get(OWNER),
        game.hold[S.FLAG_FUEL_BAY]], [S.CANCELLED, 1000000, 0, 0]);
      assert.ok(game.receipts.has(`lne-fdep:${s.saleId}:refund`));
      game.depotGone = false;
      const again = env.api.openDepot({ characterId: OWNER, itemId: DEPOT_ITEM, unitPriceIsk: PRICE,
        at: env.clock.now() });
      assert.ok(again.ok && again.depotId !== s.depotId, JSON.stringify(again));
      game.depotGone = true;
      const q = env.api.quote({ characterId: BUYER, depotId: again.depotId, units: 1, at: env.clock.now() });
      assert.deepStrictEqual([q.reason, depotRow(again.depotId).state, depotRow(again.depotId).close_reason],
        ["DEPOT_GONE", S.CLOSED, "GONE"]);
      const st = env.svc.getStatus();
      assert.deepStrictEqual([st.depotsPaused, st.depotsReopened, st.depotsClosed], [1, 1, 2]);
    });
  });

  needs("fuel-depot-service a reserved sale that lost its step event and is older than the quote ttl is "
    + "resumed by the sweep as expired and ends CANCELLED with the buyer's balance unchanged, once", async () => {
    await withWorld(async ({ bootOnce, saleOf, depotRow, tx, clock }) => {
      const game = fakeGame();
      const first = bootOnce(game, fakeSurvival(), 141);
      const s = openAndConfirm(first, START_MS);
      first.stop();
      tx((db) => db.prepare(`UPDATE ${SCHEDULER_TABLE} SET state = 'QUARANTINED', last_error = 'test',
        finished_at = 1, claimed_at = NULL WHERE event_type = ? AND state <> 'DONE'`).run(S.SALE_EVENT_TYPE));
      clock.advance(fuelDepotsConfig(true).quoteTtlMs + 1000);
      const second = bootOnce(game, fakeSurvival(), 142);
      const settled = [];
      second.api.onSaleSettled((e) => settled.push(e.state));
      await second.settle(() => saleOf(s.saleId).state === S.CANCELLED);
      await second.settle();
      assert.deepStrictEqual([saleOf(s.saleId).state, game.wallets.get(BUYER),
        Number(depotRow(s.depotId).reserved_units), settled], [S.CANCELLED, 1000000, 0, [S.CANCELLED]]);
      assert.ok(game.receipts.has(`lne-fdep:${s.saleId}:refund`));
      assert.strictEqual(game.hold[S.FLAG_FUEL_BAY], 0);
      const st = second.svc.getStatus();
      assert.deepStrictEqual([st.expired, st.cancelled, st.resumed, st.revived], [0, 1, 1, 1]);
    });
  });

  needs("fuel-depot-service a buyer charge whose step write was lost is refunded when the depot is gone on the next "
    + "step, and when the sweep finds the sale past its quote time", async () => {
    for (const viaSweep of [false, true]) {
      await withWorld(async ({ bootOnce, saleOf, depotRow, tx, clock }) => {
        const game = fakeGame();
        const first = bootOnce(game, fakeSurvival(), viaSweep ? 145 : 143);
        const s = openAndConfirm(first, START_MS);
        game.wallets.set(BUYER, 1000000 - UNITS * PRICE);
        game.receipts.add(`lne-fdep:${s.saleId}:charge`);
        let env = first;
        if (viaSweep) {
          first.stop();
          tx((db) => db.prepare(`DELETE FROM ${SCHEDULER_TABLE} WHERE event_type = ?`).run(S.SALE_EVENT_TYPE));
          clock.advance(fuelDepotsConfig(true).quoteTtlMs + 1000);
          env = bootOnce(game, fakeSurvival(), 146);
        } else {
          game.depotGone = true;
          sweepNow(first);
          sweepNow(first);
          assert.strictEqual(depotRow(s.depotId).state, S.CLOSED);
        }
        await env.settle(() => saleOf(s.saleId).state === S.CANCELLED);
        assert.deepStrictEqual([saleOf(s.saleId).state, game.wallets.get(BUYER), game.wallets.get(OWNER),
          game.receipts.has(`lne-fdep:${s.saleId}:refund`)], [S.CANCELLED, 1000000, 0, true],
        viaSweep ? "sweep" : "step");
      });
    }
  });

  needs("fuel-depot-service retention: a finished sale older than the retention is deleted with its move "
    + "receipts, journal entries and done events, a young one keeps them all", async () => {
    await withWorld(async ({ bootOnce, saleOf, tx }) => {
      const game = fakeGame();
      const env = bootOnce(game, fakeSurvival(), 151);
      const open = env.api.openDepot({ characterId: OWNER, itemId: DEPOT_ITEM, unitPriceIsk: PRICE, at: START_MS });
      assert.ok(open.ok, JSON.stringify(open));
      const old = buy(env, open.depotId, 300, START_MS);
      const young = buy(env, open.depotId, 300, START_MS + fuelDepotsConfig(true).quoteMinIntervalMs);
      await env.settle(() => [old, young].every((id) => saleOf(id).state === S.DONE));
      const oldKeys = JSON.parse(saleOf(old).delivery_plan).map((l) => `lne-fdep:${old}:move:${l.stackItemId}:`
        + `${l.flagId === undefined ? S.FLAG_FUEL_BAY : l.flagId}`);
      assert.ok(oldKeys.length > 0 && oldKeys.every((k) => game.receipts.has(k)), JSON.stringify(oldKeys));
      const trail = (id) => tx((db) => {
        const { fromKey, toKey } = S.saleKeyRange(id);
        const rows = (table) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}
          WHERE idempotency_key >= ? AND idempotency_key < ?`).get(fromKey, toKey).n);
        return [rows(JOURNAL_TABLE), rows(SCHEDULER_TABLE)];
      });
      const youngTrail = trail(young);
      assert.ok(trail(old).every((n) => n > 0) && youngTrail.every((n) => n > 0),
        JSON.stringify([trail(old), youngTrail]));
      const retention = fuelDepotsConfig(true).saleRetentionMs;
      tx((db) => db.prepare(`UPDATE ${S.SALES_TABLE} SET updated_at = ? WHERE sale_id = ?`)
        .run(env.clock.now() - retention - 1, old));
      sweepNow(env);
      sweepNow(env);
      assert.deepStrictEqual([saleOf(old), saleOf(young).state], [undefined, S.DONE]);
      assert.deepStrictEqual([trail(old), trail(young)], [[0, 0], youngTrail]);
      assert.deepStrictEqual(game.retired, oldKeys);
      assert.ok(oldKeys.every((k) => !game.receipts.has(k)));
      assert.ok([...game.receipts].some((k) => k.startsWith(`lne-fdep:${young}:move:`)));
      assert.deepStrictEqual([env.svc.getStatus().salesPruned, env.svc.getStatus().receiptsRetired],
        [1, oldKeys.length]);
    });
  });

  needs("fuel-depot-service a DONE sale queues one owner mail and none for the buyer; telemetry and the status "
    + "view count it", async () => {
    await withWorld(async ({ bootOnce, saleOf }) => {
      const game = fakeGame();
      const mails = [];
      const counts = new Map();
      const views = new Map();
      const notices = { getStatus: () => ({ state: "running" }),
        enqueueItemsInTx: (db, items) => {
          mails.push(...items);
          return { ok: true, inserted: items.length, duplicates: 0 };
        } };
      const env = bootOnce(game, fakeSurvival(), 161, undefined, { getNotices: () => notices,
        telemetry: { count: (name, n) => counts.set(name, (counts.get(name) || 0) + n) },
        views: { registerView: (id, def) => {
          views.set(id, def);
          return { ok: true, unregister: () => views.delete(id) };
        } } });
      const s = openAndConfirm(env, START_MS);
      await env.settle(() => saleOf(s.saleId).state === S.DONE);
      await env.settle();
      assert.deepStrictEqual(mails.map((m) => [m.eventKey, m.characterId, m.kind, m.systemId]),
        [[`fdep:sold:${s.saleId}`, OWNER, "FUEL_DEPOT_SOLD", SYS]]);
      assert.strictEqual(mails[0].line, `Your fuel station in ${SYS} sold ${UNITS} units of fuel for `
        + `${UNITS * PRICE} ISK.`);
      assert.deepStrictEqual(["fuelDepots.quotes", "fuelDepots.sales.done", "fuelDepots.units", "fuelDepots.isk"]
        .map((n) => counts.get(n)), [1, 1, UNITS, UNITS * PRICE]);
      const view = views.get("fuel-depots");
      assert.deepStrictEqual([view.title, view.getData().status.done, view.getData().status.ownerMail],
        ["Fuel depots", 1, true]);
      env.api.stop();
      assert.strictEqual(views.size, 0);
    });
  });
};
