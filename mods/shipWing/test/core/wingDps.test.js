"use strict";

const assert = require("node:assert");
const { createWingDps } = require("../../lib/core/wingDps");

const OWNER = 90000001;
const SYSTEM = 31000005;
const CONFIG = Object.freeze({ dpsPanelEnabled: true, dpsBudgetMs: 15, dpsCacheTtlMs: 60000,
  dpsCacheMaxEntries: 256, dpsRetryMs: 500, dpsMinIntervalMs: 0 });

function ships(list) {
  return list.map(([shipItemId, state, mode]) => ({ shipItemId, name: `Ship ${shipItemId}`, typeName: "Vexor",
    state, drones: mode ? { mode } : null }));
}

function fixture(rows, opts = {}) {
  const clock = { ms: 1000, now() { return this.ms; } };
  const calls = { weapons: 0, drones: 0, droneSystems: [] };
  const access = {
    cacheKey: (owner, ship, systemId, outIds) => `${owner}:${ship}:${systemId}:${outIds.join(",")}`,
    weaponDps: () => {
      calls.weapons += 1;
      if (typeof opts.onWeapons === "function") opts.onWeapons(clock);
      return { ok: true, weapons: [{ dps: { em: 0, th: 0, ki: 10, ex: 0 }, noAmmo: false },
        { dps: { em: 0, th: 0, ki: 0, ex: 0 }, noAmmo: true }], skipped: 1 };
    },
    droneDps: (owner, ship, outIds, systemId) => {
      calls.drones += 1;
      calls.droneSystems.push(systemId);
      return { ok: true, dps: { em: 0, th: 4, ki: 0, ex: 0 }, n: 2, max: 5 };
    },
  };
  const dps = createWingDps({
    access,
    listWing: () => ({ systemId: SYSTEM, ships: ships(rows) }),
    droneModeOf: (ship) => (ship.drones ? ship.drones.mode : "auto"),
    outDrones: () => [],
    config: () => ({ ...CONFIG, ...(opts.config || {}) }),
    clock,
  });
  return { dps, calls, clock };
}

module.exports = ({ test }) => {
  test("WD1 the second dpsOf with the same keys takes every ship from the cache: no weapon or drone call", () => {
    const f = fixture([[1001, "IN_BAY"], [1002, "ACTIVE", "auto"]]);
    const first = f.dps.dpsOf(OWNER);
    assert.deepStrictEqual([first.ok, first.pending, f.calls.weapons, f.calls.drones], [true, 0, 2, 2]);
    assert.deepStrictEqual(f.calls.droneSystems, [SYSTEM, SYSTEM]);
    f.calls.weapons = 0;
    f.calls.drones = 0;
    f.clock.ms += 10;
    const second = f.dps.dpsOf(OWNER);
    assert.deepStrictEqual([f.calls.weapons, f.calls.drones], [0, 0]);
    assert.deepStrictEqual(second.ships, first.ships);
    assert.strictEqual(f.dps.stats().counters["dps.cache.hit"], 2);
  });

  test("WD2 the clock moves by dpsBudgetMs during the first ship -> the rest is pending", () => {
    const f = fixture([[1001, "IN_BAY"], [1002, "IN_BAY"], [1003, "ACTIVE"]],
      { onWeapons: (clock) => { clock.ms += CONFIG.dpsBudgetMs; } });
    const out = f.dps.dpsOf(OWNER);
    assert.deepStrictEqual(out.ships.map((s) => [s.shipItemId, s.pending]), [[1001, false], [1002, true],
      [1003, true]]);
    assert.deepStrictEqual([out.pending, f.calls.weapons], [2, 1]);
    assert.deepStrictEqual(out.ships[1].weapons, { em: 0, th: 0, ki: 0, ex: 0 });
    assert.strictEqual(f.dps.stats().counters["dps.partial"], 1);
  });

  test("WD3 drones off for a copy stay out of the sums; the space sum takes only flying states", () => {
    const out = fixture([[1001, "IN_BAY"], [1002, "ACTIVE", "off"], [1003, "RETURNING", "auto"]]).dps.dpsOf(OWNER);
    const row = out.ships.find((s) => s.shipItemId === 1002);
    assert.deepStrictEqual([row.dronesOff, row.drones.th, row.noAmmo, row.skipped], [true, 4, 1, 1]);
    assert.deepStrictEqual(out.total.space, { em: 0, th: 4, ki: 20, ex: 0 });
    assert.deepStrictEqual(out.total.all, { em: 0, th: 8, ki: 30, ex: 0 });
  });

  test("WD4 dpsPanelEnabled false -> DISABLED without listing the wing; a bad character -> NO_CHARACTER", () => {
    const f = fixture([[1001, "IN_BAY"]], { config: { dpsPanelEnabled: false } });
    assert.deepStrictEqual(f.dps.dpsOf(OWNER), { ok: false, reason: "DISABLED" });
    assert.strictEqual(f.calls.weapons, 0);
    assert.deepStrictEqual(fixture([]).dps.dpsOf(0), { ok: false, reason: "NO_CHARACTER" });
  });
};
