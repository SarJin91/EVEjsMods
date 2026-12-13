"use strict";

const defaultStrength = require("../fleet/strength");

const API_VERSION = 1;
const MINOR_VERSION = 1;
const ROLES = Object.freeze(["dps", "logistics", "tackle", "neut"]);

/**
 * Builds the frozen public API v1 object. Methods never throw.
 * @param {{config:object, registry:object, catalog:object, driver?:object, seams?:object, active?:boolean,
 *   modVersion?:string}} deps
 */
function createApi(deps) {
  const { config, registry, catalog } = deps;
  const driver = deps.driver || null;
  const seams = deps.seams || null;
  const loadouts = deps.loadouts || null;
  const active = deps.active !== false;
  const strength = deps.strength || defaultStrength;
  const counters = { fitNotFound: 0, fitUnavailable: 0, internalErrors: 0, driverUnavailable: 0 };
  const fitOptions = Object.freeze({ dpsEnabled: config.fits.dpsEnabled, roles: config.roles });
  let validFits = { invalid: null, fits: null };

  const guard = (operation) => (...args) => {
    try {
      return operation(...args);
    } catch (_error) {
      counters.internalErrors += 1;
      return { ok: false, reason: "INTERNAL" };
    }
  };

  const lookupFit = (fitId) => (typeof fitId === "string" ? catalog.fitById(fitId) : null);

  function status() {
    let driverState = "absent";
    if (driver && typeof driver.state === "function") driverState = driver.state() === "running" ? "running" : "stopped";
    const base = { ok: true, enabled: config.enabled === true && active, driver: driverState };
    if (!seams) return { ...base, seams: "pending", loadoutsInjected: false };
    const seamStatus = seams.status();
    return { ...base, seams: seamStatus.summary, seamStates: seamStatus.states, loadoutsInjected: seamStatus.loadoutsInjected };
  }

  function releaseFleet(key) {
    if (driver && typeof driver.releaseFleet === "function") return driver.releaseFleet(key);
    return registry.release(key);
  }

  /** Fits are handed out only after their npcLoadouts rows were built and injected. */
  function loadoutCheck() {
    const checked = loadouts ? loadouts.check() : null;
    if (checked && checked.ok === true) return checked;
    counters.fitUnavailable += 1;
    return { ok: false, reason: "LOADOUTS_UNAVAILABLE" };
  }

  function usableFits(invalid) {
    if (validFits.invalid !== invalid) {
      validFits = { invalid, fits: catalog.listFits().filter((fit) => !invalid.has(fit.fitId)) };
    }
    return validFits.fits;
  }

  function usableFit(fitId) {
    const fit = lookupFit(fitId);
    if (!fit) {
      counters.fitNotFound += 1;
      return { ok: false, reason: "NO_FIT" };
    }
    const checked = loadoutCheck();
    if (!checked.ok) return checked;
    if (checked.invalid.has(fit.fitId)) {
      counters.fitUnavailable += 1;
      return { ok: false, reason: "FIT_INVALID" };
    }
    return { ok: true, fit };
  }

  function fitFor(q) {
    let result = catalog.fitFor(q, fitOptions);
    if (result.ok) {
      const checked = loadoutCheck();
      if (!checked.ok) return checked;
      if (checked.invalid.size > 0) result = catalog.fitFor(q, { ...fitOptions, fits: usableFits(checked.invalid) });
    }
    if (!result.ok && result.reason === "NO_FIT") counters.fitNotFound += 1;
    return result;
  }

  function profileRowOf(fitId, identity) {
    const usable = usableFit(fitId);
    if (!usable.ok) return usable;
    return catalog.profileRowOf(usable.fit, identity);
  }

  function loadoutIdOf(fitId) {
    const usable = usableFit(fitId);
    if (!usable.ok) return usable;
    return { ok: true, loadoutId: catalog.loadoutIdOf(usable.fit.fitId) };
  }

  function registerFleet(spec) {
    if (active && driver && typeof driver.availability === "function") {
      const available = driver.availability();
      if (!available.ok) {
        counters.driverUnavailable += 1;
        return { ok: false, reason: "DRIVER_UNAVAILABLE" };
      }
    }
    return registry.register(spec);
  }

  function stats() {
    const registryStats = registry.stats();
    const driverStats = driver && typeof driver.stats === "function" ? driver.stats() : {};
    const seamStats = seams ? seams.stats() : {};
    const registerRefused = counters.driverUnavailable > 0
      ? Object.freeze({ ...registryStats.registerRefused, DRIVER_UNAVAILABLE: counters.driverUnavailable })
      : registryStats.registerRefused;
    return Object.freeze({ ...registryStats, ...driverStats, ...seamStats, registerRefused,
      fitNotFound: counters.fitNotFound, fitUnavailable: counters.fitUnavailable, internalErrors: counters.internalErrors });
  }

  return Object.freeze({
    apiVersion: API_VERSION,
    minorVersion: MINOR_VERSION,
    modVersion: typeof deps.modVersion === "string" ? deps.modVersion : "0.0.0",
    roles: ROLES,
    status: guard(status),
    fitFor: guard(fitFor),
    profileRowOf: guard(profileRowOf),
    loadoutIdOf: guard(loadoutIdOf),
    registerFleet: guard(registerFleet),
    updateFleet: guard((key, patch) => registry.update(key, patch)),
    releaseFleet: guard(releaseFleet),
    roleOf: guard((entityId) => registry.roleOf(entityId)),
    fleetStrength: guard((members) => strength.fleetStrength(members, config.strength)),
    stats: guard(stats),
  });
}

module.exports = { API_VERSION, MINOR_VERSION, createApi };
