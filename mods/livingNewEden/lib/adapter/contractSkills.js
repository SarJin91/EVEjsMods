"use strict";

const SKILL_STATE = "services/skills/skillState";
const CONSUMER = "trade.contractSkills";

const CONTRACT_SKILL_TYPES = Object.freeze({ corp: 25233, personal: 25235, advanced: 73912 });
const NUM_CONTRACTS_BY_SKILL = Object.freeze([1, 5, 9, 13, 17, 21]);
const NUM_CONTRACTS_BY_ADVSKILL = Object.freeze([0, 4, 8, 12, 16, 20]);
const NUM_CONTRACTS_BY_SKILL_CORP = Object.freeze([10, 20, 30, 40, 50, 60]);
const MAX_LEVEL = 5;
const HARD_CONTRACT_CAP = 500;
const SKILL_TYPE_IDS = Object.freeze([CONTRACT_SKILL_TYPES.corp, CONTRACT_SKILL_TYPES.personal,
  CONTRACT_SKILL_TYPES.advanced]);
const READ_OPTIONS = Object.freeze({ skipBootstrap: true, readOnly: true });

const clampLevel = (value) => {
  const n = Math.trunc(Number(value) || 0);
  return Math.max(0, Math.min(MAX_LEVEL, n));
};

function limitsOfLevels(levels = {}) {
  const corp = clampLevel(levels.corp);
  const personal = clampLevel(levels.personal);
  const advanced = clampLevel(levels.advanced);
  return {
    corpLimit: Math.min(HARD_CONTRACT_CAP, NUM_CONTRACTS_BY_SKILL_CORP[corp]),
    personalLimit: Math.min(HARD_CONTRACT_CAP, NUM_CONTRACTS_BY_SKILL[personal] + NUM_CONTRACTS_BY_ADVSKILL[advanced]),
  };
}

const BASE_LIMITS = Object.freeze(limitsOfLevels({}));
const SKILLED_LIMITS = Object.freeze(limitsOfLevels({ corp: MAX_LEVEL, personal: MAX_LEVEL, advanced: MAX_LEVEL }));

const levelOf = (record) => (record
  ? clampLevel(record.effectiveSkillLevel ?? record.trainedSkillLevel ?? record.skillLevel) : 0);

const detailOf = (err) => String((err && err.message) || err || "unknown").slice(0, 200);

function createContractSkills({ requireGame, enabled = true, disabledReason = () => null } = {}) {
  const cache = new Map();
  const isEnabled = typeof enabled === "function" ? enabled : () => enabled;

  function seam() {
    const drift = disabledReason(CONSUMER);
    if (drift !== null && drift !== undefined) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: String(drift) };
    const loaded = typeof requireGame === "function" ? requireGame(SKILL_STATE) : { ok: false, reason: "no_loader" };
    if (!loaded || !loaded.ok) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: String((loaded && loaded.reason) || "not_loaded") };
    }
    const skills = loaded.exports;
    if (!skills || typeof skills.getCharacterSkillMap !== "function"
        || typeof skills.grantCharacterSkillLevels !== "function") {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "skillState exports" };
    }
    return { ok: true, skills };
  }

  function readLevels(skills, characterId) {
    const map = skills.getCharacterSkillMap(characterId, READ_OPTIONS);
    const get = (typeId) => (map instanceof Map ? map.get(typeId) : null);
    return {
      corp: levelOf(get(CONTRACT_SKILL_TYPES.corp)),
      personal: levelOf(get(CONTRACT_SKILL_TYPES.personal)),
      advanced: levelOf(get(CONTRACT_SKILL_TYPES.advanced)),
    };
  }

  const isId = (id) => Number.isSafeInteger(id) && id > 0;
  const allMax = (levels) => levels.corp === MAX_LEVEL && levels.personal === MAX_LEVEL
    && levels.advanced === MAX_LEVEL;
  const remember = (characterId, levels) => {
    const limits = limitsOfLevels(levels);
    cache.set(characterId, Object.freeze(limits));
    return limits;
  };

  function ensureContractSkills(characterId) {
    if (!isEnabled()) return { ok: false, reason: "DISABLED" };
    if (!isId(characterId)) return { ok: false, reason: "INVALID_ID" };
    const hit = cache.get(characterId);
    if (hit) return { ok: true, changed: 0, corpLimit: hit.corpLimit, personalLimit: hit.personalLimit, cached: true };
    const s = seam();
    if (!s.ok) return s;
    try {
      const before = readLevels(s.skills, characterId);
      if (allMax(before)) {
        const limits = remember(characterId, before);
        return { ok: true, changed: 0, ...limits, cached: false };
      }
      s.skills.grantCharacterSkillLevels(characterId, SKILL_TYPE_IDS.map((typeID) => ({ typeID, level: MAX_LEVEL })));
      const after = readLevels(s.skills, characterId);
      if (!allMax(after)) return { ok: false, reason: "GRANT_FAILED", detail: "level below 5 after the grant" };
      const changed = ["corp", "personal", "advanced"].filter((k) => before[k] < MAX_LEVEL).length;
      const limits = remember(characterId, after);
      return { ok: true, changed, ...limits, cached: false };
    } catch (err) {
      return { ok: false, reason: "GRANT_FAILED", detail: detailOf(err) };
    }
  }

  function contractLimitsOf(characterId) {
    if (!isId(characterId)) return { ok: false, reason: "INVALID_ID" };
    const hit = cache.get(characterId);
    if (hit) return { ok: true, corpLimit: hit.corpLimit, personalLimit: hit.personalLimit };
    const s = seam();
    if (!s.ok) return s;
    try {
      const levels = readLevels(s.skills, characterId);
      return { ok: true, ...limitsOfLevels(levels) };
    } catch (err) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: detailOf(err) };
    }
  }

  return { ensureContractSkills, contractLimitsOf, cachedCount: () => cache.size };
}

module.exports = {
  BASE_LIMITS,
  CONSUMER,
  CONTRACT_SKILL_TYPES,
  HARD_CONTRACT_CAP,
  NUM_CONTRACTS_BY_ADVSKILL,
  NUM_CONTRACTS_BY_SKILL,
  NUM_CONTRACTS_BY_SKILL_CORP,
  SKILLED_LIMITS,
  createContractSkills,
  limitsOfLevels,
};
