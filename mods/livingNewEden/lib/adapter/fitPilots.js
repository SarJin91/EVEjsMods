"use strict";

const { checkLootTablesFrom } = require("./nativeWrecks");
const { applyPlan, applyChaseSignature, CHASE_SIGNATURE } = require("./engagementMark");

const CONSUMER = "realFits";
const METHOD = "spawnDynamicShip";
const WRAPPED = Symbol.for("livingNewEden.fitPilots");
const DEFAULT_MAX_SKILL_LEVEL = 5;
const PATHS = Object.freeze({
  runtime: "space/runtime",
  store: "space/npc/nativeNpcStore",
  skills: "services/skills/skillState",
  equipment: "space/npc/npcEquipment",
  snapshot: "space/runtime/weaponSnapshot",
  npcData: "space/npc/npcData",
  registry: "space/npc/npcRegistry",
});
const FUNCTIONS = Object.freeze({
  runtime: Object.freeze([METHOD]),
  store: Object.freeze(["getNativeEntity"]),
  skills: Object.freeze(["buildSkillRecord", "getSkillTypeByID"]),
  equipment: Object.freeze(["getNpcWeaponModules", "getNpcLoadedChargeForModule", "estimateNpcWeaponEffectiveRange"]),
  snapshot: Object.freeze(["buildWeaponSnapshotForEntity"]),
  npcData: Object.freeze(["getNpcBehaviorProfile", "getNpcLootTable"]),
  registry: Object.freeze(["getControllerByEntityID"]),
});
const DAMAGE_KINDS = Object.freeze(["em", "thermal", "kinetic", "explosive"]);
const MS_PER_SECOND = 1000;
const SIGNATURE_UNCHANGED = 1000;

const isObj = (v) => Boolean(v) && typeof v === "object";

/**
 * @param {object} runtimeExports  exports object of space/runtime
 * @param {{resolveSkillMap:(spec:object)=>Map|null, onSpawned:(entity:object, spec:object)=>void,
 *   defer?:(fn:Function)=>void}} hooks
 * @returns {{ok:true, unwrap:()=>void, stats:()=>object}
 *   | {ok:false, reason:"spawn_symbol_missing"|"spawn_symbol_not_writable"|"already_wrapped"}}
 */
function wrapSpawnDynamicShip(runtimeExports, hooks) {
  if (!isObj(runtimeExports) || !isObj(hooks) || typeof hooks.resolveSkillMap !== "function"
    || typeof hooks.onSpawned !== "function") {
    return { ok: false, reason: "spawn_symbol_missing" };
  }
  const proto = Object.getPrototypeOf(runtimeExports);
  if (proto === null || typeof proto !== "object") return { ok: false, reason: "spawn_symbol_missing" };
  const previous = Object.getOwnPropertyDescriptor(proto, METHOD);
  if (!previous) return { ok: false, reason: "spawn_symbol_missing" };
  if (previous.get || previous.set) return { ok: false, reason: "spawn_symbol_not_writable" };
  if (typeof previous.value !== "function") return { ok: false, reason: "spawn_symbol_missing" };
  if (previous.writable !== true || previous.configurable !== true) {
    return { ok: false, reason: "spawn_symbol_not_writable" };
  }
  if (previous.value[WRAPPED] === true) return { ok: false, reason: "already_wrapped" };

  const found = previous.value;
  const defer = typeof hooks.defer === "function" ? hooks.defer : setImmediate;
  const counters = { applied: 0, passed: 0, resolveErrors: 0, verifyErrors: 0 };
  let active = true;

  const verify = (entity, spec) => {
    try {
      hooks.onSpawned(entity, spec);
    } catch (_err) {
      counters.verifyErrors += 1;
    }
  };

  const wrapper = {
    [METHOD]: function livingNewEdenFitPilots(systemID, spec) {
      if (!active || !isObj(spec) || spec.nativeNpc !== true || spec.skillMap instanceof Map) {
        return found.apply(this, arguments);
      }
      let map = null;
      try {
        map = hooks.resolveSkillMap(spec);
      } catch (_err) {
        counters.resolveErrors += 1;
        map = null;
      }
      if (!(map instanceof Map)) {
        counters.passed += 1;
        return found.apply(this, arguments);
      }
      const args = Array.prototype.slice.call(arguments);
      args[1] = { ...spec, skillMap: map };
      const result = found.apply(this, args);
      counters.applied += 1;
      const entity = isObj(result) && result.success === true && isObj(result.data) ? result.data.entity : null;
      if (isObj(entity)) {
        try {
          defer(() => verify(entity, spec));
        } catch (_err) {
          counters.verifyErrors += 1;
        }
      }
      return result;
    },
  }[METHOD];
  Object.defineProperty(wrapper, WRAPPED, { value: true });
  Object.defineProperty(proto, METHOD, { ...previous, value: wrapper });

  function unwrap() {
    if (!active) return;
    active = false;
    if (proto[METHOD] === wrapper) Object.defineProperty(proto, METHOD, previous);
  }

  return { ok: true, unwrap, stats: () => ({ ...counters }) };
}

function readModule(requireGame, key) {
  try {
    const read = typeof requireGame === "function" ? requireGame(PATHS[key]) : null;
    const mod = read && read.ok === true && read.exports ? read.exports : null;
    if (!mod) return null;
    return (FUNCTIONS[key] || []).every((name) => typeof mod[name] === "function") ? mod : null;
  } catch (_err) {
    return null;
  }
}

function checkFitPilotSeamFrom(requireGame) {
  const missing = Object.keys(FUNCTIONS).filter((key) => readModule(requireGame, key) === null)
    .map((key) => PATHS[key]);
  return missing.length === 0 ? { ok: true } : { ok: false, reason: "SEAM_UNAVAILABLE", missing };
}

function shotOf(snapshot) {
  const raw = isObj(snapshot) ? snapshot.rawShotDamage : null;
  if (!isObj(raw)) return null;
  let total = 0;
  for (const kind of DAMAGE_KINDS) {
    const value = Number(raw[kind]) || 0;
    if (!Number.isFinite(value) || value < 0) return null;
    total += value;
  }
  return total;
}

function measureWeaponsWith(mods, entity) {
  const list = mods.equipment.getNpcWeaponModules(entity);
  if (!Array.isArray(list) || list.length === 0) return { ok: false, reason: "NO_WEAPONS" };
  let alpha = 0;
  let dps = 0;
  for (const moduleItem of list) {
    const charge = mods.equipment.getNpcLoadedChargeForModule(entity, moduleItem);
    const snapshot = mods.snapshot.buildWeaponSnapshotForEntity(entity, moduleItem, charge || null);
    const shot = shotOf(snapshot);
    const durationMs = isObj(snapshot) ? Number(snapshot.durationMs) : NaN;
    if (shot === null || !Number.isFinite(durationMs) || durationMs <= 0) return { ok: false, reason: "NO_SNAPSHOT" };
    alpha += shot;
    dps += shot / (durationMs / MS_PER_SECOND);
  }
  return { ok: true, modules: list.length, alpha, dps };
}

function measureEngagementWith(mods, entity) {
  const list = mods.equipment.getNpcWeaponModules(entity);
  const weapons = new Map();
  for (const moduleItem of Array.isArray(list) ? list : []) {
    const charge = mods.equipment.getNpcLoadedChargeForModule(entity, moduleItem);
    const key = `${moduleItem && moduleItem.typeID}:${(charge && charge.typeID) || 0}`;
    const known = weapons.get(key);
    if (known) {
      known.dps += known.moduleDps;
      continue;
    }
    const snapshot = mods.snapshot.buildWeaponSnapshotForEntity(entity, moduleItem, charge || null);
    const durationMs = isObj(snapshot) ? Number(snapshot.durationMs) : NaN;
    const moduleDps = durationMs > 0 ? (shotOf(snapshot) || 0) / (durationMs / MS_PER_SECOND) : 0;
    weapons.set(key, { key, dps: moduleDps, moduleDps,
      rangeMeters: Number(mods.equipment.estimateNpcWeaponEffectiveRange(entity, moduleItem)) || 0 });
  }
  return { weapons: [...weapons.values()], lockMeters: Number(entity.maxTargetRange) || 0,
    speed: Number(entity.maxVelocity) || 0, mass: Number(entity.mass) || 0, inertia: Number(entity.inertia) || 0 };
}

function createFitPilotSeam(deps) {
  const requireGame = deps && deps.requireGame;
  const mod = (key) => readModule(requireGame, key);
  const need = (...keys) => {
    const out = {};
    for (const key of keys) {
      const m = mod(key);
      if (!m) return null;
      out[key] = m;
    }
    return out;
  };

  return Object.freeze({
    wrapSpawn(hooks) {
      const runtime = mod("runtime");
      if (!runtime) return { ok: false, reason: "spawn_symbol_missing" };
      return wrapSpawnDynamicShip(runtime, hooks);
    },
    entityLoadout(entityId) {
      const store = mod("store");
      if (!store) return { ok: false, reason: "SEAM_UNAVAILABLE" };
      const record = store.getNativeEntity(entityId);
      if (!isObj(record)) return { ok: false, reason: "NO_RECORD" };
      return { ok: true, loadoutId: typeof record.loadoutID === "string" ? record.loadoutID : null };
    },
    skillRecord(typeId) {
      const skills = mod("skills");
      if (!skills) return null;
      const type = skills.getSkillTypeByID(typeId);
      if (!isObj(type)) return null;
      const level = Number.isSafeInteger(skills.MAX_SKILL_LEVEL) ? skills.MAX_SKILL_LEVEL : DEFAULT_MAX_SKILL_LEVEL;
      const record = skills.buildSkillRecord(0, type, level);
      return isObj(record) ? record : null;
    },
    measureWeapons(entity) {
      const mods = need("equipment", "snapshot");
      if (!mods) return { ok: false, reason: "SEAM_UNAVAILABLE" };
      return measureWeaponsWith(mods, entity);
    },
    measureEngagement(entity) {
      const mods = need("equipment", "snapshot");
      if (!mods) return { ok: false, reason: "SEAM_UNAVAILABLE" };
      return { ok: true, ship: measureEngagementWith(mods, entity) };
    },
    applyEngagement(entityId, plan, entity) {
      const registry = mod("registry");
      if (!registry) return { ok: false, reason: "SEAM_UNAVAILABLE" };
      const controller = registry.getControllerByEntityID(entityId);
      const applied = applyPlan(controller, plan);
      if (applied.ok !== true) return applied;
      const permille = plan.chaseSignaturePermille;
      const bloom = Number.isFinite(permille) && permille > SIGNATURE_UNCHANGED;
      const ownPropulsion = controller.behaviorProfile.useChasePropulsion !== false;
      if (!isObj(entity) || ownPropulsion || (!bloom && !isObj(entity[CHASE_SIGNATURE]))) return applied;
      const signature = applyChaseSignature(entity, bloom ? permille : SIGNATURE_UNCHANGED);
      return signature.ok === true ? applied : { ok: true, signature: signature.reason };
    },
    checkBehaviorProfiles(ids) {
      const npcData = mod("npcData");
      if (!npcData) return { ok: false, reason: "SEAM_UNAVAILABLE" };
      const missing = [];
      for (const id of Array.isArray(ids) ? ids : []) {
        if (typeof id === "string" && id !== "" && !npcData.getNpcBehaviorProfile(id)) missing.push(id);
      }
      return { ok: true, missing };
    },
    checkLootTables(ids) {
      const npcData = mod("npcData");
      if (!npcData) return { ok: false, reason: "SEAM_UNAVAILABLE" };
      return checkLootTablesFrom({ npcData }, ids);
    },
  });
}

module.exports = {
  CONSUMER, METHOD, WRAPPED, PATHS, FUNCTIONS, wrapSpawnDynamicShip, checkFitPilotSeamFrom, measureWeaponsWith,
  measureEngagementWith, createFitPilotSeam,
};
