"use strict";

const { chargeGroupsOf, chargeSizeOf, compatible } = require("./charges");

const CHARACTER_TYPE_ID = 1373;
const CHARACTER_ITEM = "character";
const SHIP_ITEM = "ship";
const SKILL_LEVEL = 5;
const MIN_CYCLE_MS = 1;
const RESONANCE_SCALE = 1000;
const MS_PER_SECOND = 1000;

const FLAG_PRECURSOR_NO_SPOOL = 1;
const FLAG_WEAPON_WITHOUT_CHARGE = 2;
const FLAG_WEAPON_NOT_COUNTED = 4;

const ACTIVATION_EFFECT_CATEGORIES = new Set([1, 2, 3]);
const PASSIVE_SLOT_EFFECTS = new Set(["online", "onlineforstructures", "anchordropforstructures",
  "anchorliftforstructures", "hipower", "medpower", "lopower", "rigslot", "subsystem", "turretfitted",
  "launcherfitted"]);

const DAMAGE_TYPES = Object.freeze(["emDamage", "thermalDamage", "kineticDamage", "explosiveDamage"]);
const LAYER_HP = Object.freeze(["shieldCapacity", "armorHP", "hp"]);
const LAYER_RESONANCES = Object.freeze([
  Object.freeze(["shieldEmDamageResonance", "shieldThermalDamageResonance", "shieldKineticDamageResonance",
    "shieldExplosiveDamageResonance"]),
  Object.freeze(["armorEmDamageResonance", "armorThermalDamageResonance", "armorKineticDamageResonance",
    "armorExplosiveDamageResonance"]),
  Object.freeze(["emDamageResonance", "thermalDamageResonance", "kineticDamageResonance",
    "explosiveDamageResonance"]),
]);
const ATTRIBUTE_NAMES = Object.freeze(["damageMultiplier", "speed", "missileDamageMultiplier", ...DAMAGE_TYPES,
  ...LAYER_HP, ...LAYER_RESONANCES.flat()]);

/**
 * @param {Map<string,number>} attributeIdsByName
 * @returns {{ok:true, attr:Record<string,number>} | {ok:false, reason:"SDE_ATTRIBUTE_MISSING", detail:string}}
 */
function resolveAttributeIds(attributeIdsByName) {
  const attr = {};
  const missing = [];
  for (const name of ATTRIBUTE_NAMES) {
    const id = attributeIdsByName.get(name);
    if (Number.isSafeInteger(id) && id > 0) attr[name] = id;
    else missing.push(name);
  }
  if (missing.length > 0) return { ok: false, reason: "SDE_ATTRIBUTE_MISSING", detail: missing.join(",") };
  return { ok: true, attr: Object.freeze(attr) };
}

function activationDurationAttribute(staticData, typeId, speedId) {
  for (const effect of staticData.getTypeEffects(typeId) || []) {
    if (!ACTIVATION_EFFECT_CATEGORIES.has(Number(effect.effectCategoryID))) continue;
    if (PASSIVE_SLOT_EFFECTS.has(String(effect.name || "").trim().toLowerCase())) continue;
    const id = Number(effect.durationAttributeID);
    return Number.isSafeInteger(id) && id > 0 ? id : speedId;
  }
  return speedId;
}

function planFit(fit, staticData, weaponGroups) {
  const typeOf = (typeId) => ({ attrs: staticData.getTypeAttributes(typeId) || {} });
  const charges = fit.charges.map((c) => ({ typeId: c.typeId, groupId: staticData.getTypeInfo(c.typeId).groupID,
    chargeSize: chargeSizeOf(typeOf(c.typeId)) }));
  const plan = { modules: [], charges: [], weapons: [], flags: 0 };
  fit.modules.forEach((m, i) => {
    const groupId = staticData.getTypeInfo(m.typeId).groupID;
    const module = { itemID: `m${i}`, typeId: m.typeId, flagId: m.flagId, chargeItemID: null };
    plan.modules.push(module);
    const turret = weaponGroups.turret.has(groupId);
    if (!turret && !weaponGroups.missile.has(groupId)) {
      if (weaponGroups.uncounted && weaponGroups.uncounted.has(groupId)) plan.flags |= FLAG_WEAPON_NOT_COUNTED;
      return;
    }
    const weapon = { chargeGroups: chargeGroupsOf(typeOf(m.typeId)), chargeSize: chargeSizeOf(typeOf(m.typeId)) };
    const matches = charges.filter((c) => compatible(weapon, c));
    if (matches.length > 1) {
      plan.error = `weapon ${m.typeId} flag ${m.flagId} matches charges ${matches.map((c) => c.typeId).join(",")}`;
      return;
    }
    if (matches.length === 0) {
      plan.flags |= FLAG_WEAPON_WITHOUT_CHARGE;
      return;
    }
    module.chargeItemID = `c${i}`;
    plan.charges.push({ itemID: module.chargeItemID, typeId: matches[0].typeId, moduleID: module.itemID });
    if (weaponGroups.precursor && weaponGroups.precursor.has(groupId)) plan.flags |= FLAG_PRECURSOR_NO_SPOOL;
    plan.weapons.push({ moduleID: module.itemID, typeId: m.typeId, chargeID: module.chargeItemID, turret });
  });
  return plan;
}

function buildGraph(engine, staticData, fit, plan, skills) {
  const graph = engine.createDogmaGraph(staticData);
  graph.addItem({ itemID: CHARACTER_ITEM, typeID: CHARACTER_TYPE_ID, kind: "character" });
  graph.addItem({ itemID: SHIP_ITEM, typeID: fit.shipTypeId, kind: "ship" });
  for (const m of plan.modules) {
    graph.addItem({ itemID: m.itemID, typeID: m.typeId, kind: "module", state: "online", flagID: m.flagId,
      chargeID: m.chargeItemID });
  }
  for (const c of plan.charges) {
    graph.addItem({ itemID: c.itemID, typeID: c.typeId, kind: "charge", moduleID: c.moduleID });
  }
  for (const skillTypeId of skills) {
    graph.addItem({ itemID: `skill:${skillTypeId}`, typeID: skillTypeId, kind: "skill", skillLevel: SKILL_LEVEL });
  }
  graph.startEffects();
  return graph;
}

function targetsOf(plan, staticData, attr) {
  const targets = [];
  for (const w of plan.weapons) {
    if (w.turret) targets.push([w.moduleID, attr.damageMultiplier]);
    targets.push([w.moduleID, w.turret ? attr.speed : activationDurationAttribute(staticData, w.typeId, attr.speed)]);
    for (const name of DAMAGE_TYPES) targets.push([w.chargeID, attr[name]]);
  }
  if (plan.weapons.some((w) => !w.turret)) targets.push([CHARACTER_ITEM, attr.missileDamageMultiplier]);
  for (const name of LAYER_HP) targets.push([SHIP_ITEM, attr[name]]);
  for (const names of LAYER_RESONANCES) for (const name of names) targets.push([SHIP_ITEM, attr[name]]);
  return targets;
}

function readValues(graph, engine, targets) {
  return targets.map(([itemID, attributeID]) => engine.normalizeDogmaFloat(graph.getValue(itemID, attributeID)));
}

function measure(graph, engine, plan, staticData, attr) {
  const read = (itemID, attributeID) => engine.normalizeDogmaFloat(graph.getValue(itemID, attributeID));
  const missileMultiplier = graph.hasModifiers(CHARACTER_ITEM, attr.missileDamageMultiplier)
    ? read(CHARACTER_ITEM, attr.missileDamageMultiplier)
    : 1;
  const dps = [0, 0, 0, 0];
  let alpha = 0;
  for (const w of plan.weapons) {
    const multiplier = w.turret ? read(w.moduleID, attr.damageMultiplier) : missileMultiplier;
    const cycleAttr = w.turret ? attr.speed : activationDurationAttribute(staticData, w.typeId, attr.speed);
    const cycleMs = Math.max(MIN_CYCLE_MS, read(w.moduleID, cycleAttr));
    DAMAGE_TYPES.forEach((name, t) => {
      const shot = Math.max(0, read(w.chargeID, attr[name])) * Math.max(0, multiplier);
      dps[t] += shot / (cycleMs / MS_PER_SECOND);
      alpha += shot;
    });
  }
  const hp = LAYER_HP.map((name) => read(SHIP_ITEM, attr[name]));
  const res = LAYER_RESONANCES.map((names) => Math.round(
    (names.reduce((sum, name) => sum + read(SHIP_ITEM, attr[name]), 0) / names.length) * RESONANCE_SCALE));
  return { dps, alpha, hp, res };
}

function skillClosure(graph, staticData, targets) {
  const skills = new Set();
  const seen = new Set();
  const queue = targets.map(([itemID, attributeID]) => [itemID, attributeID]);
  while (queue.length > 0) {
    const [itemID, attributeID] = queue.pop();
    const key = `${itemID}:${attributeID}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const definition = staticData.getAttributeDefinition(attributeID);
    const capId = Number(definition && definition.maxAttributeID) || 0;
    if (capId > 0) queue.push([itemID, capId]);
    for (const edge of graph.explain(itemID, attributeID)) {
      if (edge.sourceKind === "skill") skills.add(Number(edge.sourceTypeID));
      if (edge.sourceKind === "literal" || edge.sourceAttributeID === undefined) continue;
      queue.push([edge.sourceItemID, edge.sourceAttributeID]);
    }
  }
  return [...skills].sort((a, b) => a - b);
}

function totalDps(measured) {
  return measured.dps.reduce((sum, v) => sum + v, 0);
}

/**
 * @param {{fit:object, engine:{createDogmaGraph:Function, normalizeDogmaFloat:Function}, staticData:object,
 *   allSkillTypeIds:number[], attr:Record<string,number>,
 *   weaponGroups:{turret:Set<number>, missile:Set<number>, precursor?:Set<number>, uncounted?:Set<number>}}} input
 * @returns {{ok:true, ref:{dps:number[], alpha:number, skills:number[], hp:number[], res:number[], flags:number,
 *   dpsNoSkills:number}}
 *   | {ok:false, reason:"REF_NO_WEAPON"|"REF_AMBIGUOUS_CHARGE"|"REF_SKILL_SUBSET_MISMATCH"|"REF_NO_SKILLS"
 *     |"REF_GRAPH_ERROR", detail:string}}
 */
function computeFitReference(input) {
  const { fit, engine, staticData, allSkillTypeIds, attr, weaponGroups } = input;
  const plan = planFit(fit, staticData, weaponGroups);
  if (plan.error) return { ok: false, reason: "REF_AMBIGUOUS_CHARGE", detail: `${fit.fitKey}: ${plan.error}` };
  if (plan.weapons.length === 0) return { ok: false, reason: "REF_NO_WEAPON", detail: fit.fitKey };
  try {
    const targets = targetsOf(plan, staticData, attr);
    const full = buildGraph(engine, staticData, fit, plan, allSkillTypeIds);
    const fullValues = readValues(full, engine, targets);
    const bad = fullValues.findIndex((v) => !Number.isFinite(v));
    if (bad >= 0) {
      return { ok: false, reason: "REF_GRAPH_ERROR", detail: `${fit.fitKey}: ${targets[bad].join(":")} not finite` };
    }
    const skills = skillClosure(full, staticData, targets);
    if (skills.length === 0) return { ok: false, reason: "REF_NO_SKILLS", detail: fit.fitKey };
    const subset = buildGraph(engine, staticData, fit, plan, skills);
    const subsetValues = readValues(subset, engine, targets);
    const diff = fullValues.findIndex((v, i) => v !== subsetValues[i]);
    if (diff >= 0) {
      return { ok: false, reason: "REF_SKILL_SUBSET_MISMATCH",
        detail: `${fit.fitKey}: ${targets[diff].join(":")} all-V ${fullValues[diff]}, subset ${subsetValues[diff]}` };
    }
    const measured = measure(full, engine, plan, staticData, attr);
    const none = measure(buildGraph(engine, staticData, fit, plan, []), engine, plan, staticData, attr);
    return { ok: true, ref: { dps: measured.dps, alpha: measured.alpha, skills, hp: measured.hp, res: measured.res,
      flags: plan.flags, dpsNoSkills: totalDps(none) } };
  } catch (err) {
    return { ok: false, reason: "REF_GRAPH_ERROR", detail: `${fit.fitKey}: ${(err && err.message) || err}` };
  }
}

module.exports = {
  ACTIVATION_EFFECT_CATEGORIES,
  ATTRIBUTE_NAMES,
  PASSIVE_SLOT_EFFECTS,
  CHARACTER_TYPE_ID,
  FLAG_PRECURSOR_NO_SPOOL,
  FLAG_WEAPON_NOT_COUNTED,
  FLAG_WEAPON_WITHOUT_CHARGE,
  SKILL_LEVEL,
  computeFitReference,
  resolveAttributeIds,
  totalDps,
};
