"use strict";

const WRAPPED = Symbol.for("livingNewEden.customsSkyhookGuardWrapped");

const READ_EXPORTS = Object.freeze(["findNearestPlanetID", "buildDefaultCustomsOfficeItemID", "getOrbitalByID",
  "listOrbitalsForPlanet", "isOrbitalRecordDestroyed"]);

const HOSTILE_OFFICE = "PLANET_HAS_HOSTILE_CUSTOMS_OFFICE";

const SKYHOOK_ANCHORS = Object.freeze([
  Object.freeze({ file: "services/planet/skyhookOfficeReplacement.js",
    text: "function deploy(session, item, context, spawnState) {" }),
  Object.freeze({ file: "services/planet/skyhookOfficeReplacement.js",
    text: "const planetID = orbitals.findNearestPlanetID(context.systemID, spawnState.position);" }),
  Object.freeze({ file: "services/planet/skyhookOfficeReplacement.js",
    text: `return fail("${HOSTILE_OFFICE}");` }),
  // Split so the mod's require scan does not read this anchor text as an import.
  Object.freeze({ file: "services/ship/orbitalLaunchRuntime.js",
    text: ["return require", '("../planet/skyhookOfficeReplacement").deploy(session, item, context, {'].join("") }),
]);

const DECISION = Object.freeze({
  LNE_OFFICE: "LNE_OFFICE",
  NO_OWNER: "NO_OWNER",
  NO_PLANET: "NO_PLANET",
  OFFICE_DESTROYED: "OFFICE_DESTROYED",
  OTHER_ORBITAL: "OTHER_ORBITAL",
});

function countOccurrences(text, needle) {
  let n = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) n += 1;
  return n;
}

function checkSkyhookGuardAnchors(readText) {
  const texts = new Map();
  const failed = [];
  for (const anchor of SKYHOOK_ANCHORS) {
    if (!texts.has(anchor.file)) {
      let text = null;
      try {
        text = readText(anchor.file);
      } catch (_err) {
        text = null;
      }
      texts.set(anchor.file, typeof text === "string" ? text.replace(/\r\n/g, "\n") : null);
    }
    const text = texts.get(anchor.file);
    if (text === null || countOccurrences(text, anchor.text) !== 1) failed.push(`${anchor.file}: ${anchor.text}`);
  }
  return failed.length === 0 ? { ok: true } : { ok: false, reason: "DRIFT", detail: failed.join("; ") };
}

const isDestroyed = (row) => Boolean(row) && Number(row.destroyedAtMs) > 0;

function decideSkyhookDeploy(input) {
  const { planetId, defaultRow, planetRows, owner } = input || {};
  if (!Number.isSafeInteger(planetId) || planetId <= 0) return { block: false, reason: DECISION.NO_PLANET };
  if (!owner) return { block: false, reason: DECISION.NO_OWNER };
  if (defaultRow && isDestroyed(defaultRow)) return { block: false, reason: DECISION.OFFICE_DESTROYED };
  if (!defaultRow && Array.isArray(planetRows) && planetRows.length > 0) {
    return { block: false, reason: DECISION.OTHER_ORBITAL };
  }
  return { block: true, reason: DECISION.LNE_OFFICE };
}

function installCustomsSkyhookGuard(replacementExports, orbitalStateExports, guard, deps) {
  const ex = replacementExports;
  const orbitals = orbitalStateExports;
  if (!ex || typeof ex.deploy !== "function" || !orbitals || READ_EXPORTS.some((n) => typeof orbitals[n] !== "function")
    || !guard || typeof guard.isActive !== "function" || typeof guard.ownerOf !== "function") {
    return { ok: false, reason: "SEAM_UNAVAILABLE" };
  }
  if (ex.deploy[WRAPPED] === true) return { ok: false, reason: "ALREADY_INSTALLED" };

  const d = deps || {};
  const telemetry = d.telemetry || null;
  const logger = d.logger || null;
  let errorLogged = false;
  const count = (name) => {
    try {
      if (telemetry && typeof telemetry.count === "function") telemetry.count(name, 1);
    } catch (_err) {
    }
  };
  const onError = (err) => {
    count("customsOffices.skyhook.error");
    if (!errorLogged) {
      errorLogged = true;
      logger?.log?.(`[customsOffices] skyhook guard failed, vendor deploy kept: ${err && err.message}`);
    }
  };

  const original = ex.deploy;

  function decide(context, spawnState) {
    const systemId = Number(context && context.systemID);
    const planetId = Number(orbitals.findNearestPlanetID(systemId, spawnState ? spawnState.position : null));
    if (!Number.isSafeInteger(planetId) || planetId <= 0) return decideSkyhookDeploy({ systemId, planetId: 0 });
    const owner = guard.ownerOf(systemId);
    if (!owner) return decideSkyhookDeploy({ systemId, planetId, owner: null });
    const defaultId = Number(orbitals.buildDefaultCustomsOfficeItemID(planetId));
    const defaultRow = orbitals.getOrbitalByID(defaultId, { refresh: false }) || null;
    const listed = orbitals.listOrbitalsForPlanet(planetId);
    const planetRows = (Array.isArray(listed) ? listed : [])
      .filter((row) => row && Number(row.itemID) !== defaultId && !orbitals.isOrbitalRecordDestroyed(row));
    return decideSkyhookDeploy({ systemId, planetId, defaultRow, planetRows, owner });
  }

  function deploy(session, item, context, spawnState) {
    let decision = null;
    try {
      decision = guard.isActive() ? decide(context, spawnState) : null;
    } catch (err) {
      onError(err);
      decision = null;
    }
    if (decision && decision.block === true) {
      count("customsOffices.skyhook.blocked");
      return { success: false, errorMsg: HOSTILE_OFFICE };
    }
    if (decision) count("customsOffices.skyhook.passed");
    return original.apply(this, arguments);
  }
  deploy[WRAPPED] = true;
  ex.deploy = deploy;

  let installed = true;
  function uninstall() {
    if (!installed) return;
    installed = false;
    if (ex.deploy === deploy) {
      ex.deploy = original;
    } else {
      logger?.log?.("[customsOffices] deploy was wrapped again by another module, left in place");
    }
  }

  return { ok: true, uninstall };
}

module.exports = { installCustomsSkyhookGuard, checkSkyhookGuardAnchors, decideSkyhookDeploy, SKYHOOK_ANCHORS,
  READ_EXPORTS, DECISION, WRAPPED, HOSTILE_OFFICE, CONSUMER: "customsOffices.skyhookGuard" };
