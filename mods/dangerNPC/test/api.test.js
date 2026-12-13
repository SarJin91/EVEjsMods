"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { API_KEY, boot } = require("../lib/boot");
const { loadConfig } = require("../config");
const { createApi } = require("../lib/api");
const { createRegistry } = require("../lib/fleet/registry");
const catalog = require("../lib/roles/catalog");
const rows = require("../lib/adapter/rows");

const MISSING_TYPE = 26913;

function invalidFitIds() {
  const lookup = { typeExists: (typeId) => typeId !== MISSING_TYPE, typeHasEffect: () => true };
  const built = rows.buildLoadoutRows({ fits: catalog.listFits(), loadoutRowOf: catalog.loadoutRowOf, lookup });
  return new Set(built.invalid.map((entry) => entry.fitId));
}

function apiWith({ loadouts, driver } = {}) {
  const config = loadConfig({ modDir: __dirname, env: {} });
  const registry = createRegistry({ enabled: true, limits: config.limits });
  return createApi({ config, registry, catalog, loadouts, driver });
}

const quiet = { log: () => undefined, warn: () => undefined };
const SPEC = Object.freeze({ key: "a", client: "test", systemId: 30000142, members: [{ entityId: 1, role: "dps" }] });

function bootWith(env) {
  const originalLoad = () => ({});
  const moduleApi = { _load: originalLoad };
  const globalObj = {};
  const modDir = fs.mkdtempSync(path.join(os.tmpdir(), "dangernpc-api-"));
  const api = boot({ log: quiet, env, modDir, moduleApi, globalObj, isMainThread: true, startTimers: false });
  return { api, globalObj, hooked: moduleApi._load !== originalLoad };
}

module.exports = ({ test }) => {
  test("disabled mod publishes the api without hooks and refuses fleets", () => {
    const { api, globalObj, hooked } = bootWith({ EVEJS_DANGERNPC_ENABLED: "0" });
    assert.equal(hooked, false);
    assert.equal(globalObj[API_KEY], api);
    assert.equal(Object.isFrozen(api), true);
    assert.equal(api.apiVersion, 1);
    assert.equal(api.status().enabled, false);
    assert.deepEqual(api.registerFleet(SPEC), { ok: false, reason: "DISABLED" });
    for (const call of [() => api.registerFleet(undefined), () => api.updateFleet(null, 5), () => api.releaseFleet({}),
      () => api.roleOf("x"), () => api.fitFor(42), () => api.profileRowOf(), () => api.loadoutIdOf(7),
      () => api.fleetStrength("x"), () => api.stats(), () => api.status()]) {
      assert.doesNotThrow(call);
    }
  });

  test("enabled mod hooks the module loader and accepts fleets", () => {
    const { api, globalObj, hooked } = bootWith({});
    assert.equal(hooked, true);
    assert.equal(globalObj[API_KEY], api);
    assert.equal(api.status().enabled, true);
    assert.equal(api.status().driver, "stopped");
    assert.equal(api.registerFleet(SPEC).ok, true);
    assert.equal(api.releaseFleet("a").released, true);
  });

  test("fits whose loadout row was rejected or not injected are refused", () => {
    const invalid = invalidFitIds();
    const rejected = catalog.listFits().find((fit) => invalid.has(fit.fitId) && fit.role === "logistics");
    assert.ok(rejected);
    const api = apiWith({ loadouts: { check: () => ({ ok: true, invalid }) } });
    assert.equal(api.profileRowOf(rejected.fitId, {}).reason, "FIT_INVALID");
    assert.equal(api.loadoutIdOf(rejected.fitId).reason, "FIT_INVALID");
    const picked = api.fitFor({ role: rejected.role, sizeClass: rejected.sizeClass, race: rejected.race, tank: rejected.tank });
    assert.ok(picked.ok ? !invalid.has(picked.fit.fitId) : picked.reason === "NO_FIT");
    const valid = catalog.listFits().find((fit) => !invalid.has(fit.fitId));
    assert.equal(api.loadoutIdOf(valid.fitId).ok, true);
    assert.equal(apiWith().loadoutIdOf(valid.fitId).reason, "LOADOUTS_UNAVAILABLE");
    assert.equal(apiWith({ loadouts: { check: () => ({ ok: false }) } }).fitFor({ role: "logistics", sizeClass: "cruiser" })
      .reason, "LOADOUTS_UNAVAILABLE");
  });

  test("registerFleet is refused while the driver lost a seam", () => {
    const driver = { availability: () => ({ ok: false, reason: "DRIVER_UNAVAILABLE" }), state: () => "stopped" };
    const api = apiWith({ driver });
    assert.deepEqual(api.registerFleet(SPEC), { ok: false, reason: "DRIVER_UNAVAILABLE" });
    assert.equal(api.stats().registerRefused.DRIVER_UNAVAILABLE, 1);
    assert.equal(api.status().driver, "stopped");
  });
};
