"use strict";

const WRAPPED = Symbol.for("livingNewEden.customsOfficeDamageWrapped");

const WRAPPED_EXPORTS = Object.freeze(["applyRuntimeOrbitalDamage", "markOrbitalDestroyed"]);
const READ_EXPORTS = Object.freeze(["getOrbitalByID", "resolveOrbitalOrDefaultByID", "normalizeOrbitalConditionState"]);

const DAMAGE_ANCHORS = Object.freeze([
  Object.freeze({ file: "services/planet/planetOrbitalState.js",
    text: "function applyRuntimeOrbitalDamage(orbitalID, damageResult, nowMs = Date.now(), options = {}) {" }),
  Object.freeze({ file: "services/planet/planetOrbitalState.js",
    text: "function markOrbitalDestroyed(orbitalID, nowMs = Date.now()) {" }),
  Object.freeze({ file: "space/runtime/targetDamageApplication.js",
    text: "const orbitalDamageResult = planetOrbitalState.applyRuntimeOrbitalDamage(" }),
  Object.freeze({ file: "space/runtime/targetDamageApplication.js",
    text: "if (orbitalDamageResult.data.preventDestroy === true && damageResult.data) {" }),
  Object.freeze({ file: "space/runtime/combatDestruction.js",
    text: "const destroyRecordResult = planetOrbitalState.markOrbitalDestroyed(entity.itemID);" }),
  Object.freeze({ file: "services/planet/planetOrbitalReinforcement.js",
    text: "return toInt(record.typeID, 0) === TYPE_CUSTOMS_OFFICE &&" }),
]);

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

function countOccurrences(text, needle) {
  let n = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) n += 1;
  return n;
}

function checkDamageAnchors(readText) {
  const texts = new Map();
  const failed = [];
  for (const anchor of DAMAGE_ANCHORS) {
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

function constsOf(ex) {
  if (!ex || typeof ex !== "object") return null;
  const groupId = ex.GROUP_PLANETARY_CUSTOMS_OFFICES;
  const offset = ex.DEFAULT_CUSTOMS_OFFICE_ITEM_ID_OFFSET;
  if (!isNum(groupId) || !isNum(offset)) return null;
  return Object.freeze({ groupId, offset });
}

function installCustomsOfficeDamage(orbitalStateExports, contest, deps) {
  const ex = orbitalStateExports;
  const consts = constsOf(ex);
  if (!consts || [...WRAPPED_EXPORTS, ...READ_EXPORTS].some((name) => typeof ex[name] !== "function")
    || !contest || ["isActive", "ownerOf", "onHit", "onDestroyed"].some((n) => typeof contest[n] !== "function")) {
    return { ok: false, reason: "SEAM_UNAVAILABLE" };
  }
  if (WRAPPED_EXPORTS.some((name) => ex[name][WRAPPED] === true)) return { ok: false, reason: "ALREADY_INSTALLED" };

  const d = deps || {};
  const telemetry = d.telemetry || null;
  const logger = d.logger || null;
  let errorLogged = false;
  const onError = (where, err) => {
    try {
      if (telemetry && typeof telemetry.count === "function") telemetry.count("customsOffices.contest.error", 1);
    } catch (_err) {
    }
    if (!errorLogged) {
      errorLogged = true;
      logger?.log?.(`[customsOffices] contest ${where} failed, vendor result kept: ${err && err.message}`);
    }
  };

  const original = Object.freeze({
    applyRuntimeOrbitalDamage: ex.applyRuntimeOrbitalDamage,
    markOrbitalDestroyed: ex.markOrbitalDestroyed,
  });

  function recordOf(orbitalID) {
    return ex.getOrbitalByID(orbitalID, { refresh: false }) || ex.resolveOrbitalOrDefaultByID(orbitalID,
      { refresh: false });
  }

  function lneOffice(orbitalID) {
    const id = Number(orbitalID);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const record = recordOf(id);
    if (!record || typeof record !== "object" || record.destroyedAtMs) return null;
    const planetId = Number(record.planetID);
    const systemId = Number(record.solarSystemID);
    if (!Number.isSafeInteger(planetId) || planetId <= 0 || Number(record.itemID) !== consts.offset + planetId
      || Number(record.groupID) !== consts.groupId || id !== consts.offset + planetId) {
      return null;
    }
    const owner = contest.ownerOf(systemId, id);
    if (!owner) return null;
    return { record, owner, office: Object.freeze({ officeId: id, planetId, systemId }) };
  }

  function decide(orbitalID, damageResult) {
    if (!contest.isActive() || !damageResult || damageResult.success !== true || !damageResult.data) return null;
    const target = lneOffice(orbitalID);
    if (!target) return null;
    const before = ex.normalizeOrbitalConditionState(target.record.conditionState);
    const after = ex.normalizeOrbitalConditionState(damageResult.data.afterConditionState);
    const r = contest.onHit({ office: target.office, owner: target.owner, before, after });
    if (!r || r.ok !== true || (r.verdict !== "HOLD" && r.verdict !== "REINFORCE") || !r.held) return null;
    return { verdict: r.verdict, held: r.held, record: target.record };
  }

  function applyRuntimeOrbitalDamage(orbitalID, damageResult) {
    let decision = null;
    try {
      decision = decide(orbitalID, damageResult);
    } catch (err) {
      onError("applyRuntimeOrbitalDamage", err);
      decision = null;
    }
    if (decision && decision.verdict === "HOLD") {
      return { success: true, data: { orbital: { ...decision.record, conditionState: { ...decision.held } },
        destroy: false, preventDestroy: true, changed: false } };
    }
    if (!decision) return original.applyRuntimeOrbitalDamage.apply(this, arguments);
    const args = Array.prototype.slice.call(arguments);
    args[1] = { ...damageResult, data: { ...damageResult.data, afterConditionState: { ...decision.held } } };
    const result = original.applyRuntimeOrbitalDamage.apply(this, args);
    try {
      if (!result || result.success !== true || !result.data || !result.data.orbital) return result;
      return { ...result, data: { ...result.data, orbital: { ...result.data.orbital,
        conditionState: { ...decision.held } }, destroy: false, preventDestroy: true } };
    } catch (err) {
      onError("applyRuntimeOrbitalDamage", err);
      return result;
    }
  }

  function markOrbitalDestroyed(orbitalID) {
    let target = null;
    try {
      target = contest.isActive() ? lneOffice(orbitalID) : null;
    } catch (err) {
      onError("markOrbitalDestroyed", err);
      target = null;
    }
    const result = original.markOrbitalDestroyed.apply(this, arguments);
    if (target && result && result.success === true) {
      try {
        contest.onDestroyed({ office: target.office, owner: target.owner });
      } catch (err) {
        onError("markOrbitalDestroyed", err);
      }
    }
    return result;
  }

  const wrappers = Object.freeze({ applyRuntimeOrbitalDamage, markOrbitalDestroyed });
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

module.exports = { installCustomsOfficeDamage, checkDamageAnchors, DAMAGE_ANCHORS, WRAPPED_EXPORTS, WRAPPED,
  CONSUMER: "customsOffices.contest" };
