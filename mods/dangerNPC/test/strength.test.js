"use strict";

const assert = require("node:assert/strict");

const { fleetStrength } = require("../lib/fleet/strength");
const { loadConfig } = require("../config");
const catalog = require("../lib/roles/catalog");
const { createRegistry } = require("../lib/fleet/registry");
const { createApi } = require("../lib/api");

const PARAMS = Object.freeze({ horizonSec: 60, neutPermilleEach: 50, tacklePermilleEach: 25, maxSupportBonusPermille: 500 });

const DPS = [{ role: "dps", sizeClass: "cruiser", count: 5 }];
const SUPPORTED = [...DPS, { role: "logistics", sizeClass: "cruiser", race: 4, count: 2 },
  { role: "neut", sizeClass: "cruiser", count: 1 }];

module.exports = ({ test }) => {
  test("logistics and neuts raise the score", () => {
    const plain = fleetStrength(DPS, PARAMS);
    const supported = fleetStrength(SUPPORTED, PARAMS);
    assert.equal(plain.ok, true);
    assert.equal(supported.ok, true);
    assert.equal(plain.supportPermille, 0);
    assert.ok(supported.supportPermille > 0);
    assert.ok(supported.score > plain.score);
  });

  test("support bonus is capped by maxSupportBonusPermille", () => {
    const heavy = [...DPS, { role: "logistics", sizeClass: "cruiser", count: 20 }, { role: "neut", sizeClass: "frigate", count: 20 }];
    const result = fleetStrength(heavy, { ...PARAMS, maxSupportBonusPermille: 300 });
    assert.equal(result.supportPermille, 300);
    assert.equal(result.score, Math.round(result.dps * 1300 / 1000));
  });

  test("unknown role is BAD_INPUT", () => {
    const result = fleetStrength([{ role: "sniper", sizeClass: "cruiser" }], PARAMS);
    assert.equal(result.ok, false);
    assert.equal(result.reason, "BAD_INPUT");
  });

  test("api methods return structured refusals and never throw", () => {
    const config = loadConfig({ modDir: __dirname, env: {} });
    const registry = createRegistry({ enabled: true, limits: config.limits });
    const api = createApi({ config, registry, catalog, modVersion: "0.1.0" });
    assert.equal(Object.isFrozen(api), true);
    assert.equal(api.apiVersion, 1);
    assert.deepEqual(api.status(), { ok: true, enabled: true, driver: "absent", seams: "pending", loadoutsInjected: false });
    assert.equal(api.fitFor({ role: "dps", sizeClass: "cruiser" }).reason, "ROLE_DISABLED");
    assert.equal(api.loadoutIdOf("missing").reason, "NO_FIT");
    assert.equal(api.stats().fitNotFound, 1);
    assert.equal(api.registerFleet(null).reason, "BAD_INPUT");
    assert.equal(api.fleetStrength(SUPPORTED).ok, true);
  });
};
