"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../../lib/adapter/locator");
const { resolveSqliteDriver } = require("../../../lib/adapter/sqliteDriver");
const { openStore } = require("../../../lib/persistence/store");
const { MIGRATIONS } = require("../../../lib/persistence/migrations");
const { TABLE_POLICY, ACTION } = require("../../../lib/persistence/worldReset");
const { createJournal } = require("../../../lib/persistence/journal");
const { createManualClock } = require("../../../lib/util/clock");
const { createFuelDepotsRepository } = require("../../../lib/economy/fuelDepots/repository");
const S = require("../../../lib/economy/fuelDepots/schema");
const { seedDbFile } = require("../../_support/dbTemplate");

const MOD_DIR = path.resolve(__dirname, "..", "..", "..");
const START_MS = 1760000000000;
const SYS = 30002100;
const OWNER = 90000001;
const BUYER = 90000002;
const FACTION = 500001;
const ISOTOPE = 16274;
const LIMITS = Object.freeze({ maxDepotsPerCharacter: 3, maxOpenDepots: 2000, maxDepotLines: 64 });

function loadDriver() {
  const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
  if (!found.ok) return { ok: false, detail: found.reason };
  return resolveSqliteDriver(found.srcDir);
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needs = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  function withRepo(fn) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-fdep-"));
    const file = path.join(tmp, "world.sqlite");
    seedDbFile(driver, file, { seed: 1 });
    const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
      busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5, randomSeed: () => 1 });
    assert.ok(opened.ok, JSON.stringify(opened));
    const clock = createManualClock(START_MS);
    const journal = createJournal({ clock, maxPayloadBytes: 8192, maxRows: 500 });
    const repo = createFuelDepotsRepository({ journal, limits: () => LIMITS });
    const tx = (body) => {
      const r = opened.store.transaction("test", body);
      assert.ok(r.ok, JSON.stringify(r));
      return r.value;
    };
    const count = (sql, ...args) => tx((db) => Number(db.prepare(sql).get(...args).n));
    try {
      fn({ repo, tx, count });
    } finally {
      opened.store.close("test");
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }

  const playerSpec = (anchorId, extra = {}) => ({ kind: "player", anchorKind: "mobile_depot", anchorId, systemId: SYS,
    ownerCharacterId: OWNER, unitPriceIsk: 500, at: START_MS, ...extra });
  const factionSpec = (anchorId, stockUnits) => ({ kind: "faction", anchorKind: "faction_pos", anchorId, systemId: SYS,
    factionId: FACTION, unitPriceIsk: 400, stockUnits, at: START_MS });
  const sale = (saleId, depotId, units, unitPriceIsk) => ({ saleId, depotId, buyerKind: "player", buyerId: BUYER,
    buyerShipId: 70000001, typeId: ISOTOPE, units, unitPriceIsk, at: START_MS + 1 });

  needs("fuel-depot-anchor one open depot per anchor; a closed depot frees its anchor; per character limit", () => {
    const at = MIGRATIONS.findIndex((m) => m.up === S.upFuelDepots);
    assert.deepStrictEqual(MIGRATIONS.slice(at, at + 2).map((m) => m.up), [S.upFuelDepots, S.upFuelDepotDeliveredUnits]);
    assert.strictEqual(TABLE_POLICY[S.DEPOTS_TABLE], ACTION.KEEP);
    assert.strictEqual(TABLE_POLICY[S.SALES_TABLE], ACTION.KEEP);
    withRepo(({ repo, tx }) => {
      const first = tx((db) => repo.openDepotInTx(db, playerSpec(1001), "test:open:1"));
      assert.strictEqual(first.ok, true, JSON.stringify(first));
      assert.strictEqual(first.depot.state, S.OPEN);
      const again = tx((db) => repo.openDepotInTx(db, playerSpec(1001), "test:open:2"));
      assert.strictEqual(again.reason, "DEPOT_EXISTS", JSON.stringify(again));
      const closed = tx((db) => repo.setStateInTx(db, { depotId: first.depot.depotId,
        expectedVersion: first.depot.version, to: S.CLOSED, reason: "GONE", at: START_MS + 5 }));
      assert.strictEqual(closed.depot.state, S.CLOSED, JSON.stringify(closed));
      const reopened = tx((db) => repo.openDepotInTx(db, playerSpec(1001), "test:open:3"));
      assert.strictEqual(reopened.ok, true, JSON.stringify(reopened));
      assert.strictEqual(reopened.depot.depotId, first.depot.depotId + 1);
      for (const id of [1002, 1003]) assert.ok(tx((db) => repo.openDepotInTx(db, playerSpec(id), `test:open:${id}`)).ok);
      const over = tx((db) => repo.openDepotInTx(db, playerSpec(1004), "test:open:1004"));
      assert.strictEqual(over.reason, "DEPOT_LIMIT", JSON.stringify(over));
    });
  });

  needs("fuel-depot-sale-duplicate the same sale id twice reserves the units once", () => withRepo(({ repo, tx }) => {
    const depot = tx((db) => repo.openDepotInTx(db, playerSpec(2001), "test:open")).depot;
    const one = tx((db) => repo.insertSaleInTx(db, sale("s-1", depot.depotId, 40, 500), "test:sale:1"));
    assert.strictEqual(one.ok && one.duplicate, false, JSON.stringify(one));
    assert.strictEqual(one.sale.state, S.RESERVED);
    assert.strictEqual(one.sale.iskTotal, 20000);
    const two = tx((db) => repo.insertSaleInTx(db, sale("s-1", depot.depotId, 40, 500), "test:sale:2"));
    assert.strictEqual(two.ok && two.duplicate, true, JSON.stringify(two));
    assert.strictEqual(tx((db) => repo.getDepotInTx(db, depot.depotId)).depot.reservedUnits, 40);
  }));

  needs("fuel-depot-stock-short a faction sale above the stock is refused and writes nothing",
    () => withRepo(({ repo, tx, count }) => {
      const depot = tx((db) => repo.openDepotInTx(db, factionSpec(3001, 30), "test:open")).depot;
      const short = tx((db) => repo.insertSaleInTx(db, sale("s-2", depot.depotId, 31, 400), "test:sale:short"));
      assert.strictEqual(short.reason, "STOCK_SHORT", JSON.stringify(short));
      const after = tx((db) => repo.getDepotInTx(db, depot.depotId)).depot;
      assert.deepStrictEqual([after.stockUnits, after.version], [30, depot.version]);
      assert.strictEqual(count(`SELECT COUNT(*) AS n FROM ${S.SALES_TABLE}`), 0);
      assert.strictEqual(count("SELECT COUNT(*) AS n FROM world_event_journal WHERE idempotency_key = ?",
        "test:sale:short"), 0);
    }));

  needs("fuel-depot-stale-version a transition with an old version is refused and changes nothing",
    () => withRepo(({ repo, tx }) => {
      const depot = tx((db) => repo.openDepotInTx(db, playerSpec(4001), "test:open")).depot;
      const s0 = tx((db) => repo.insertSaleInTx(db, sale("s-3", depot.depotId, 10, 500), "test:sale")).sale;
      const moved = tx((db) => repo.transitionSaleInTx(db, { saleId: "s-3", expectedVersion: s0.version,
        from: S.RESERVED, to: S.CHARGED, patch: { attempts: 0 }, at: START_MS + 2 }, "test:charge"));
      assert.strictEqual(moved.sale.state, S.CHARGED, JSON.stringify(moved));
      const stale = tx((db) => repo.transitionSaleInTx(db, { saleId: "s-3", expectedVersion: s0.version,
        from: S.CHARGED, to: S.DELIVERED, patch: {}, at: START_MS + 3 }, "test:deliver"));
      assert.strictEqual(stale.reason, "VERSION_CONFLICT", JSON.stringify(stale));
      const now = tx((db) => repo.getDepotInTx(db, depot.depotId)).depot;
      assert.strictEqual(now.reservedUnits, 10);
      const dueAll = tx((db) => repo.listDueSalesInTx(db, START_MS + 10, 10)).sales;
      assert.deepStrictEqual(dueAll.map((x) => [x.saleId, x.state, x.version]), [["s-3", S.CHARGED, moved.sale.version]]);
    }));

  needs("fuel-depot-sale-effects delivery frees the reservation, done adds the totals, a cancel returns units",
    () => withRepo(({ repo, tx }) => {
      const step = (saleId, from, to, key) => {
        const cur = tx((db) => repo.transitionSaleInTx(db, { saleId, expectedVersion: version.get(saleId), from, to,
          patch: {}, at: START_MS + 5 }, key));
        assert.strictEqual(cur.ok, true, JSON.stringify(cur));
        version.set(saleId, cur.sale.version);
      };
      const version = new Map();
      const depotOf = (id) => tx((db) => repo.getDepotInTx(db, id)).depot;
      const pick = (d) => [d.reservedUnits, d.stockUnits, d.soldUnitsTotal, d.soldIskTotal];
      const player = tx((db) => repo.openDepotInTx(db, playerSpec(5001), "test:open:p")).depot;
      const faction = tx((db) => repo.openDepotInTx(db, factionSpec(5002, 100), "test:open:f")).depot;
      for (const [id, depotId, units, price] of [["p-1", player.depotId, 10, 500], ["p-2", player.depotId, 7, 500],
        ["f-1", faction.depotId, 30, 400], ["f-2", faction.depotId, 20, 400]]) {
        version.set(id, tx((db) => repo.insertSaleInTx(db, sale(id, depotId, units, price), `test:sale:${id}`)).sale.version);
      }
      assert.deepStrictEqual(pick(depotOf(player.depotId)), [17, null, 0, 0]);
      assert.deepStrictEqual(pick(depotOf(faction.depotId)), [0, 50, 0, 0]);
      step("p-1", S.RESERVED, S.CHARGED, "k1");
      step("p-1", S.CHARGED, S.DELIVERED, "k2");
      assert.deepStrictEqual(pick(depotOf(player.depotId)), [7, null, 0, 0]);
      step("p-1", S.DELIVERED, S.DONE, "k3");
      assert.deepStrictEqual(pick(depotOf(player.depotId)), [7, null, 10, 5000]);
      step("p-2", S.RESERVED, S.CANCELLED, "k4");
      assert.deepStrictEqual(pick(depotOf(player.depotId)), [0, null, 10, 5000]);
      step("f-1", S.RESERVED, S.CHARGED, "k5");
      step("f-1", S.CHARGED, S.REFUNDING, "k6");
      step("f-1", S.REFUNDING, S.CANCELLED, "k7");
      assert.deepStrictEqual(pick(depotOf(faction.depotId)), [0, 80, 0, 0]);
      step("f-2", S.RESERVED, S.CHARGED, "k8");
      step("f-2", S.CHARGED, S.DELIVERED, "k9");
      step("f-2", S.DELIVERED, S.DONE, "k10");
      assert.deepStrictEqual(pick(depotOf(faction.depotId)), [0, 80, 20, 8000]);
    }));
};
