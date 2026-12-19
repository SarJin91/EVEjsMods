"use strict";

const { wrapClassMethod } = require("../adapter/methodWrap");
const { loadSeams, positiveInt, messageOf } = require("./seams");

const FOUNDING_SKILL_TYPE_IDS = Object.freeze([3363, 3731, 3732]);
const MAX_SKILL_LEVEL = 5;
const FOUNDING_SKILL_LEVELS = Object.freeze(FOUNDING_SKILL_TYPE_IDS.map((typeID) =>
  Object.freeze({ typeID, level: MAX_SKILL_LEVEL })));
const READ_OPTIONS = Object.freeze({ skipBootstrap: true, readOnly: true });
const METHOD = "Handle_SelectCharacterID";

function levelOf(record) {
  if (!record) return 0;
  const value = Math.trunc(Number(record.effectiveSkillLevel ?? record.trainedSkillLevel ?? record.skillLevel) || 0);
  return Math.max(0, Math.min(MAX_SKILL_LEVEL, value));
}

function belowOf(levels, map) {
  return levels.filter((entry) => levelOf(map.get(entry.typeID)) < entry.level);
}

function createSkillGrant({ requireGame, levels = FOUNDING_SKILL_LEVELS } = {}) {
  const complete = new Set();
  let known = null;

  function seam() {
    const loaded = loadSeams(requireGame, ["skills"]);
    if (!loaded.ok) return loaded;
    const skills = loaded.seams.skills;
    if (typeof skills.getCharacterSkillMap !== "function" || typeof skills.grantCharacterSkillLevels !== "function") {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "skillState exports" };
    }
    return { ok: true, skills };
  }

  function isSkill(skills, typeID) {
    try {
      const type = skills.getSkillTypeByID(typeID);
      return type !== null && type !== undefined;
    } catch (_err) {
      return true;
    }
  }

  function knownLevels() {
    if (known !== null) return known;
    const s = seam();
    if (!s.ok) return { levels, unknown: [] };
    if (typeof s.skills.getSkillTypeByID !== "function") {
      known = { levels, unknown: [] };
      return known;
    }
    const kept = [];
    const unknown = [];
    for (const entry of levels) {
      if (isSkill(s.skills, entry.typeID)) kept.push(entry);
      else unknown.push(entry.typeID);
    }
    known = { levels: kept, unknown };
    return known;
  }

  function readMap(skills, characterId) {
    const map = skills.getCharacterSkillMap(characterId, READ_OPTIONS);
    return map instanceof Map ? map : new Map();
  }

  function ensureSkills(characterId) {
    if (!Number.isSafeInteger(characterId) || characterId <= 0) return { ok: false, reason: "INVALID_ID" };
    if (complete.has(characterId)) return { ok: true, changed: 0, cached: true };
    const s = seam();
    if (!s.ok) return s;
    try {
      const wanted = knownLevels().levels;
      let current = readMap(s.skills, characterId);
      if (current.size === 0 && typeof s.skills.ensureCharacterSkills === "function") {
        s.skills.ensureCharacterSkills(characterId);
        current = readMap(s.skills, characterId);
      }
      if (current.size === 0) return { ok: true, changed: 0, cached: false, deferred: true };
      const missing = belowOf(wanted, current);
      if (missing.length > 0) {
        s.skills.grantCharacterSkillLevels(characterId, missing.map((entry) => ({ typeID: entry.typeID,
          level: entry.level })));
        const left = belowOf(missing, readMap(s.skills, characterId));
        if (left.length > 0) {
          return { ok: false, reason: "GRANT_FAILED",
            detail: `below ${left.map((entry) => `${entry.typeID}:${entry.level}`).join(",")}` };
        }
      }
      complete.add(characterId);
      return { ok: true, changed: missing.length, cached: false };
    } catch (err) {
      return { ok: false, reason: "GRANT_FAILED", detail: messageOf(err) };
    }
  }

  return { ensureSkills, knownLevels, cachedCount: () => complete.size };
}

const CHARACTER_ID_KEYWORDS = Object.freeze(["charID", "characterID"]);
const DECIMAL_ID = /^[1-9][0-9]*$/;

function idFrom(value, codec) {
  if (typeof value === "number") return positiveInt(value);
  if (typeof value === "bigint") return value > 0n && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : 0;
  if (value === null || value === undefined) return 0;
  if (typeof value !== "object" && typeof value !== "string") return 0;
  const text = codec.strVal(value);
  return typeof text === "string" && DECIMAL_ID.test(text) ? positiveInt(text) : 0;
}

function keywordOf(kwargs, key, codec) {
  if (!kwargs || typeof kwargs !== "object") return undefined;
  if (kwargs.type === "dict") return Array.isArray(kwargs.entries) ? codec.dictGet(kwargs, key) : undefined;
  return Object.prototype.hasOwnProperty.call(kwargs, key) ? kwargs[key] : undefined;
}

function requestedCharacterId(args, kwargs, codec) {
  const positional = Array.isArray(args) && args.length > 0 ? idFrom(args[0], codec) : 0;
  if (positional > 0) return positional;
  for (const key of CHARACTER_ID_KEYWORDS) {
    const id = idFrom(keywordOf(kwargs, key, codec), codec);
    if (id > 0) return id;
  }
  return 0;
}

function safeLog(logger, level, line) {
  try {
    logger[level](line);
  } catch (_ignored) {
  }
}

function runGrant(logger, entry, charId) {
  let result;
  try {
    result = entry.grant.ensureSkills(charId);
  } catch (err) {
    result = { ok: false, reason: "GRANT_FAILED", detail: messageOf(err) };
  }
  if (!result.ok) {
    safeLog(logger, "log", `skills: ${entry.name} failed - ${result.reason}${result.detail ? `: ${result.detail}` : ""}`);
  } else if (result.deferred === true) {
    safeLog(logger, "debug", `skills: ${entry.name} deferred - ${charId} has no skills yet`);
  } else if (result.changed > 0) {
    safeLog(logger, "debug", `skills: ${entry.name} granted ${result.changed} to ${charId}`);
  }
}

function installSkillGrant({ requireGame, logger, grants }) {
  const list = Array.isArray(grants) ? grants.filter((entry) => entry && entry.grant
    && typeof entry.grant.ensureSkills === "function") : [];
  if (list.length === 0) return { ok: false, reason: "NO_GRANTS" };
  const loaded = loadSeams(requireGame, ["charService", "characters", "codec"]);
  if (!loaded.ok) return loaded;
  const { charService, characters, codec } = loaded.seams;
  if (typeof codec.strVal !== "function" || typeof codec.dictGet !== "function") {
    return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "marshal exports" };
  }

  function grantBeforeSelect(args, session, kwargs) {
    const charId = requestedCharacterId(args, kwargs, codec);
    if (charId <= 0) {
      logger.log("skills: skipped - character id unreadable");
      return;
    }
    if (!session || typeof session !== "object") return;
    const record = characters.getCharacterRecord(charId);
    const accountId = positiveInt(session.userid);
    if (!record || accountId === 0 || positiveInt(record.accountId) !== accountId) return;
    for (const entry of list) runGrant(logger, entry, charId);
  }

  const wrapped = wrapClassMethod(charService, METHOD, (original) => function outlandsSelectCharacterID() {
    try {
      grantBeforeSelect(arguments[0], arguments[1], arguments[2]);
    } catch (err) {
      safeLog(logger, "log", `skills: failed - ${messageOf(err)}`);
    }
    return original.apply(this, arguments);
  });
  if (!wrapped.ok) return { ok: false, reason: wrapped.reason === "already_wrapped" ? "already_wrapped" : "SEAM_UNAVAILABLE",
    detail: wrapped.reason };
  return { ok: true, restore: wrapped.restore };
}

module.exports = { FOUNDING_SKILL_TYPE_IDS, FOUNDING_SKILL_LEVELS, MAX_SKILL_LEVEL, createSkillGrant,
  requestedCharacterId, installSkillGrant };
