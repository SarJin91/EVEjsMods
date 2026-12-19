"use strict";

const { SIZE_SETTINGS, sizeOfType, nameOfSize } = require("./types");
const { findPublicProfile, ensurePublicProfile } = require("./publicProfile");

const WORMHOLE_NOTICE = "Outlands stations cannot be deployed in wormhole space or Pochven.";
const UNAVAILABLE_NOTICE = "Outlands station deployment is unavailable right now.";

function positiveInt(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function messageOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function sessionSystemId(session) {
  return positiveInt((session._space && session._space.systemID) || session.solarsystemid2 || session.solarsystemid);
}

function createDeployPolicy({ vendor, settings, logger }) {
  function say(level, line) {
    try {
      logger[level](line);
    } catch (_ignored) {
    }
  }

  function countFor(characterID, size) {
    const structures = vendor.listStructures({ refresh: false });
    return (Array.isArray(structures) ? structures : []).filter((structure) => structure && !structure.destroyedAt
      && sizeOfType(structure.typeID) === size && structure.devFlags
      && Number(structure.devFlags.outlandsDeployerID) === characterID).length;
  }

  function refuse(notify) {
    vendor.throwWrappedUserError("CustomNotify", { notify });
  }

  function check(session, characterID, size) {
    try {
      if (vendor.isAssetSafetyDisabledSolarSystem(sessionSystemId(session)) === true) {
        return { ok: false, notify: WORMHOLE_NOTICE, reason: "NO_ASSET_SAFETY" };
      }
      const limit = settings[SIZE_SETTINGS[size].perPilot];
      if (countFor(characterID, size) >= limit) {
        return { ok: false, notify: `${nameOfSize(size)}: ${limit} per pilot.`, reason: "LIMIT" };
      }
      return { ok: true };
    } catch (err) {
      say("log", `stations: deployment check failed - ${messageOf(err)}`);
      return { ok: false, notify: UNAVAILABLE_NOTICE, reason: "INTERNAL" };
    }
  }

  function publicDockingOf(session, options) {
    if (settings.stationPublicDocking !== true) return null;
    try {
      const corporationID = positiveInt(session.corporationID || session.corpid);
      if (!corporationID) return null;
      const requested = positiveInt(options.profileID);
      if (requested && requested !== positiveInt(vendor.resolveUsableProfileIDForCorporation(corporationID, null))) {
        return null;
      }
      return { corporationID, profileID: findPublicProfile(vendor, corporationID) };
    } catch (err) {
      say("log", `stations: public docking profile failed - ${messageOf(err)}`);
    }
    return null;
  }

  function assignPublicProfile(publicDocking, structureID, characterID) {
    if (!publicDocking || publicDocking.profileID) return;
    try {
      const ensured = ensurePublicProfile(vendor, publicDocking.corporationID, characterID);
      if (!ensured.ok) {
        const detail = ensured.detail ? `: ${ensured.detail}` : "";
        say("log", `stations: public docking profile failed - ${ensured.reason}${detail}`);
        return;
      }
      const assigned = vendor.assignProfileToStructuresForCorporation(publicDocking.corporationID, ensured.profileID,
        [structureID]);
      if (!assigned || !Array.isArray(assigned.structureIDs) || !assigned.structureIDs.includes(structureID)) {
        say("log", `stations: public docking profile not assigned to ${structureID}`);
      }
    } catch (err) {
      say("log", `stations: public docking profile failed - ${messageOf(err)}`);
    }
  }

  function afterDeploy(result, size, characterID, publicDocking) {
    const structureID = positiveInt(result && result.data && result.data.structureID);
    if (!structureID) {
      say("log", `stations: ${size} deployed by ${characterID} without a structure id - core and offices not set`);
      return;
    }
    assignPublicProfile(publicDocking, structureID, characterID);
    try {
      const core = vendor.setStructureQuantumCoreInstalled(structureID, true);
      if (!core || core.success !== true) {
        say("log", `stations: core for ${structureID} not installed - ${(core && core.errorMsg) || "no result"}`);
      }
    } catch (err) {
      say("log", `stations: core for ${structureID} not installed - ${messageOf(err)}`);
    }
    try {
      const offices = vendor.setStructureServiceState(structureID, vendor.OFFICES_SERVICE_ID, vendor.SERVICE_OFFLINE);
      if (!offices || offices.success !== true) {
        say("log", `stations: offices of ${structureID} not offline - ${(offices && offices.errorMsg) || "no result"}`);
      }
    } catch (err) {
      say("log", `stations: offices of ${structureID} not offline - ${messageOf(err)}`);
    }
    say("log", `stations: ${size} ${structureID} deployed by ${characterID}`);
  }

  function deploy(original, self, args) {
    const session = args[0];
    const itemID = args[1];
    let size = null;
    try {
      const item = vendor.findItemById(itemID);
      size = sizeOfType(item && item.typeID);
    } catch (_err) {
      size = null;
    }
    const characterID = size && session && typeof session === "object"
      ? positiveInt(session.characterID || session.charid) : 0;
    if (!size || !characterID) return original.apply(self, args);

    const verdict = check(session, characterID, size);
    if (!verdict.ok) {
      say("debug", `stations: ${size} deployment by ${characterID} refused - ${verdict.reason}`);
      refuse(verdict.notify);
    }

    const options = args[2] && typeof args[2] === "object" ? args[2] : {};
    const next = {
      ...options,
      devFlags: {
        ...(options.devFlags && typeof options.devFlags === "object" ? options.devFlags : {}),
        outlandsDeployerID: characterID,
        outlandsSize: size,
      },
    };
    const publicDocking = publicDockingOf(session, options);
    if (publicDocking && publicDocking.profileID) next.profileID = publicDocking.profileID;

    const result = original.call(self, session, itemID, next);
    afterDeploy(result, size, characterID, publicDocking);
    return result;
  }

  return { deploy, countFor };
}

module.exports = { WORMHOLE_NOTICE, createDeployPolicy };
