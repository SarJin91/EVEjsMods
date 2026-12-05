"use strict";

const WRAPPED = Symbol.for("livingNewEden.customsOwnerWrapped");

const WRAPPED_EXPORTS = Object.freeze(["listDefaultCustomsOfficesForSystem", "resolveOrbitalOrDefaultByID", "getTaxRate"]);

const VENDOR_ANCHORS = Object.freeze([
  Object.freeze({ file: "services/planet/planetOrbitalState.js",
    text: "function listDefaultCustomsOfficesForSystem(solarSystemID) {" }),
  Object.freeze({ file: "services/planet/planetOrbitalState.js",
    text: "function resolveOrbitalOrDefaultByID(orbitalID, options = {}) {" }),
  Object.freeze({ file: "services/planet/planetOrbitalState.js",
    text: "function getTaxRate(orbitalID, session = null) {" }),
  Object.freeze({ file: "services/planet/planetOrbitalState.js",
    text: "const DEFAULT_CUSTOMS_OFFICE_OWNER_ID = 1000148;" }),
  Object.freeze({ file: "services/planet/planetOrbitalState.js",
    text: "const DEFAULT_CUSTOMS_OFFICE_ITEM_ID_OFFSET = 1_200_000_000_000;" }),
  Object.freeze({ file: "services/inventory/invBroker/planetaryImportExport.js",
    text: "const currentTaxRate = planetOrbitalState.getTaxRate(customsOfficeID, session);" }),
  Object.freeze({ file: "services/inventory/invBroker/planetaryImportExport.js",
    text: "customsOfficeOwnerID: this._normalizeInventoryId(customsOffice.ownerID, 0)," }),
]);

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

function countOccurrences(text, needle) {
  let n = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) n += 1;
  return n;
}

function checkVendorAnchors(readText) {
  const texts = new Map();
  const failed = [];
  for (const anchor of VENDOR_ANCHORS) {
    if (!texts.has(anchor.file)) {
      let text = null;
      try {
        text = readText(anchor.file);
      } catch (_err) {
        text = null;
      }
      texts.set(anchor.file, typeof text === "string" ? text : null);
    }
    const text = texts.get(anchor.file);
    if (text === null || countOccurrences(text, anchor.text) !== 1) failed.push(`${anchor.file}: ${anchor.text}`);
  }
  return failed.length === 0 ? { ok: true } : { ok: false, reason: "DRIFT", detail: failed.join("; ") };
}

function constsOf(exportsObj) {
  if (!exportsObj || typeof exportsObj !== "object") return null;
  const groupId = exportsObj.GROUP_PLANETARY_CUSTOMS_OFFICES;
  const ownerId = exportsObj.DEFAULT_CUSTOMS_OFFICE_OWNER_ID;
  const offset = exportsObj.DEFAULT_CUSTOMS_OFFICE_ITEM_ID_OFFSET;
  if (!isNum(groupId) || !isNum(ownerId) || !isNum(offset)) return null;
  return Object.freeze({ groupId, ownerId, offset });
}

function isDefaultInterBusOffice(record, consts) {
  if (!record || typeof record !== "object" || !consts) return false;
  const planetId = Number(record.planetID);
  if (!Number.isSafeInteger(planetId) || planetId <= 0) return false;
  return Number(record.groupID) === consts.groupId
    && Number(record.ownerID) === consts.ownerId
    && Number(record.itemID) === consts.offset + planetId
    && !record.destroyedAtMs;
}

function installCustomsOwnerOverlay(orbitalStateExports, sessionIdentity, resolver, deps) {
  const ex = orbitalStateExports;
  const consts = constsOf(ex);
  if (!consts || WRAPPED_EXPORTS.some((name) => typeof ex[name] !== "function")
    || !sessionIdentity || typeof sessionIdentity.resolveSessionCharacterID !== "function"
    || !resolver || typeof resolver.lookupSystem !== "function" || typeof resolver.taxFor !== "function"
    || typeof resolver.isActive !== "function") {
    return { ok: false, reason: "SEAM_UNAVAILABLE" };
  }
  if (WRAPPED_EXPORTS.some((name) => ex[name][WRAPPED] === true)) return { ok: false, reason: "ALREADY_INSTALLED" };

  const d = deps || {};
  const telemetry = d.telemetry || null;
  const logger = d.logger || null;
  const count = (name, n) => {
    try {
      if (telemetry && typeof telemetry.count === "function") telemetry.count(name, n);
    } catch (_err) {
    }
  };
  let errorLogged = false;
  const onError = (where, err) => {
    count("customsOffices.overlayError", 1);
    if (!errorLogged) {
      errorLogged = true;
      logger?.log?.(`[customsOffices] overlay ${where} failed, vendor result kept: ${err && err.message}`);
    }
  };

  const original = Object.freeze({
    listDefaultCustomsOfficesForSystem: ex.listDefaultCustomsOfficesForSystem,
    resolveOrbitalOrDefaultByID: ex.resolveOrbitalOrDefaultByID,
    getTaxRate: ex.getTaxRate,
  });

  function ownerFor(record) {
    if (!isDefaultInterBusOffice(record, consts)) return null;
    return resolver.lookupSystem(Number(record.solarSystemID)) || null;
  }

  function withOwner(record, owner) {
    return { ...record, ownerID: owner.corporationId, corporationID: owner.corporationId, allianceID: owner.allianceId };
  }

  function listDefaultCustomsOfficesForSystem(solarSystemID) {
    const result = original.listDefaultCustomsOfficesForSystem.apply(this, arguments);
    try {
      if (!Array.isArray(result) || result.length === 0 || !resolver.isActive()) return result;
      const owner = resolver.lookupSystem(Number(solarSystemID));
      if (!owner) return result;
      let changed = 0;
      const out = result.map((r) => {
        if (!isDefaultInterBusOffice(r, consts)) return r;
        changed += 1;
        return withOwner(r, owner);
      });
      if (changed === 0) return result;
      count("customsOffices.overlay.records", changed);
      return out;
    } catch (err) {
      onError("listDefaultCustomsOfficesForSystem", err);
      return result;
    }
  }

  function resolveOrbitalOrDefaultByID(orbitalID, options) {
    const result = original.resolveOrbitalOrDefaultByID.apply(this, arguments);
    try {
      if (!result || !resolver.isActive()) return result;
      const owner = ownerFor(result);
      if (!owner) return result;
      count("customsOffices.overlay.records", 1);
      return withOwner(result, owner);
    } catch (err) {
      onError("resolveOrbitalOrDefaultByID", err);
      return result;
    }
  }

  function getTaxRate(orbitalID, session) {
    let decided;
    try {
      decided = null;
      if (resolver.isActive()) {
        const record = original.resolveOrbitalOrDefaultByID.call(ex, orbitalID, { refresh: true });
        const owner = ownerFor(record);
        if (owner) {
          const characterId = Number(sessionIdentity.resolveSessionCharacterID(session)) || 0;
          const res = resolver.taxFor(Number(record.solarSystemID), characterId);
          if (res && res.ok === true) decided = { rate: res.allowed === true ? res.rate : null };
        }
      }
    } catch (err) {
      onError("getTaxRate", err);
      decided = null;
    }
    if (decided) return decided.rate;
    return original.getTaxRate.apply(this, arguments);
  }

  const wrappers = Object.freeze({ listDefaultCustomsOfficesForSystem, resolveOrbitalOrDefaultByID, getTaxRate });
  for (const name of WRAPPED_EXPORTS) {
    wrappers[name][WRAPPED] = true;
    ex[name] = wrappers[name];
  }

  let installed = true;
  function uninstall() {
    if (!installed) return;
    installed = false;
    for (const name of WRAPPED_EXPORTS) {
      if (ex[name] === wrappers[name]) {
        ex[name] = original[name];
      } else {
        logger?.log?.(`[customsOffices] ${name} was wrapped again by another module, left in place`);
      }
    }
  }

  return { ok: true, uninstall };
}

module.exports = { installCustomsOwnerOverlay, isDefaultInterBusOffice, checkVendorAnchors, VENDOR_ANCHORS,
  WRAPPED_EXPORTS, WRAPPED, CONSUMER: "customsOffices.overlay" };
