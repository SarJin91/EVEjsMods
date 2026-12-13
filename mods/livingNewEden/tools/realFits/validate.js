"use strict";

const crypto = require("node:crypto");
const { HULL_GROUPS_V1 } = require("../../lib/fleets/schema");
const { ATTR } = require("./sde");
const charges = require("./charges");

const SHIP_CATEGORY_ID = 6;
const MODULE_CATEGORY_ID = 7;
const CARGO_FLAG = 5;
const DRONE_CATEGORY_ID = 18;
const CARGO_CATEGORY_IDS = Object.freeze([MODULE_CATEGORY_ID, DRONE_CATEGORY_ID]);
const CARGO_GROUP_NAMES = Object.freeze(["Nanite Repair Paste", "Booster"]);
const NON_COMBAT_HULL_GROUPS = Object.freeze(["industrial", "capital"]);
const COMBAT_HULL_GROUPS = Object.freeze(HULL_GROUPS_V1.filter((g) => !NON_COMBAT_HULL_GROUPS.includes(g)));
const EXCLUDED_SDE_GROUP_NAMES = Object.freeze(["Strategic Cruiser"]);
const REMOTE_REPAIR_GROUP_NAMES = Object.freeze(["Remote Armor Repairer", "Remote Shield Booster",
  "Remote Hull Repairer", "Ancillary Remote Armor Repairer", "Ancillary Remote Shield Booster",
  "Mutadaptive Remote Armor Repairer"]);
const SIZE_CLASS_BY_HULL_GROUP = Object.freeze({ frigate: 1, destroyer: 1, tackle: 1, ewar: 1, cruiser: 2,
  battlecruiser: 2, logistics: 2, battleship: 3 });

const SLOT_RANGES = Object.freeze([
  { from: 11, to: 18, attr: ATTR.lowSlots },
  { from: 19, to: 26, attr: ATTR.medSlots },
  { from: 27, to: 34, attr: ATTR.hiSlots },
  { from: 92, to: 99, attr: ATTR.rigSlots },
]);
const DROPPED_FLAGS = Object.freeze([87, 89, ...range(125, 132), ...range(158, 168)]);

const PROP_EFFECTS = Object.freeze({ moduleBonusAfterburner: 1, moduleBonusMicrowarpdrive: 2 });
const META_TIER = Object.freeze({ 1: 1, 2: 2, 3: 3, 4: 3 });
const OFFICER_META = Object.freeze([5, 6]);
const OFFICER_TIER = 4;
const T2_META = 2;

const REJECT_REASONS = Object.freeze(["RECORD_INVALID", "HULL_UNKNOWN", "HULL_EXCLUDED", "TYPE_UNKNOWN",
  "SLOT_INVALID", "META_EXCLUDED", "META_NO_DOWNGRADE", "TIER_EXCLUDED", "NO_CHARGE", "NO_WEAPON", "DUPLICATE",
  "HULL_LIMIT"]);

function range(from, to) {
  const out = [];
  for (let i = from; i <= to; i += 1) out.push(i);
  return out;
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function fitKeyOf(shipTypeId, modules, prop, chargeList) {
  const digest = crypto.createHash("sha256").update(stableJson({ modules, prop, charges: chargeList })).digest("hex");
  return `${shipTypeId}-${digest.slice(0, 10)}`;
}

function slotRangeOf(flagId) {
  return SLOT_RANGES.find((r) => flagId >= r.from && flagId <= r.to) || null;
}

const isFleetSupply = (type) => CARGO_CATEGORY_IDS.includes(type.categoryId)
  || CARGO_GROUP_NAMES.includes(type.groupName);

const reject = (reason, detail) => ({ ok: false, reason, detail });

function checkHull(record, sde, hullGroups) {
  const hull = sde.types.get(record.shipTypeId);
  const entry = hullGroups[record.shipTypeId];
  if (!hull || !hull.published || hull.categoryId !== SHIP_CATEGORY_ID || !entry || !entry.hullGroup) {
    return reject("HULL_UNKNOWN", `ship ${record.shipTypeId}`);
  }
  if (!COMBAT_HULL_GROUPS.includes(entry.hullGroup) || EXCLUDED_SDE_GROUP_NAMES.includes(hull.groupName)) {
    return reject("HULL_EXCLUDED", `ship ${record.shipTypeId} ${entry.hullGroup} ${hull.groupName}`);
  }
  return { ok: true, hull, hullGroup: entry.hullGroup };
}

function sortEntries(state) {
  const modules = [];
  const chargeQty = new Map();
  const cargoQty = new Map();
  for (const [typeId, flagId, qty] of state.fitData) {
    if (DROPPED_FLAGS.includes(flagId)) {
      state.dropped += 1;
      continue;
    }
    const type = state.sde.types.get(typeId);
    const slot = slotRangeOf(flagId);
    if (!slot && flagId !== CARGO_FLAG && !(type && type.categoryId === charges.CHARGE_CATEGORY_ID)) {
      state.dropped += 1;
      continue;
    }
    const isCharge = Boolean(type) && type.categoryId === charges.CHARGE_CATEGORY_ID;
    if (!slot && !(type && type.published)) {
      state.dropped += 1;
      continue;
    }
    if (!type || !type.published) return reject("TYPE_UNKNOWN", `type ${typeId} flag ${flagId}`);
    if (isCharge) {
      chargeQty.set(typeId, (chargeQty.get(typeId) || 0) + qty);
    } else if (flagId === CARGO_FLAG && !isFleetSupply(type)) {
      state.dropped += 1;
    } else if (flagId === CARGO_FLAG) {
      cargoQty.set(typeId, (cargoQty.get(typeId) || 0) + qty);
    } else {
      if (type.categoryId !== MODULE_CATEGORY_ID) return reject("SLOT_INVALID", `type ${typeId} flag ${flagId}`);
      const limit = state.hull.attrs[slot.attr];
      if (!(Number.isFinite(limit) && flagId - slot.from < limit)) {
        return reject("SLOT_INVALID", `flag ${flagId} over hull limit ${limit}`);
      }
      if (modules.some((m) => m.flagId === flagId)) return reject("SLOT_INVALID", `flag ${flagId} used twice`);
      modules.push({ type, flagId });
    }
  }
  return { ok: true, modules, chargeQty, cargoQty };
}

function removePropulsion(modules) {
  let prop = 0;
  const kept = [];
  for (const m of modules) {
    const value = Math.max(0, ...m.type.effects.map((name) => PROP_EFFECTS[name] || 0));
    if (value > 0) prop = Math.max(prop, value);
    else kept.push(m);
  }
  return { prop, kept };
}

function applyMeta(modules, sde, keepOfficer) {
  let tier = 1;
  const out = [];
  for (const m of modules) {
    const meta = m.type.metaGroupId === null ? 1 : m.type.metaGroupId;
    if (OFFICER_META.includes(meta)) {
      if (keepOfficer) {
        tier = Math.max(tier, OFFICER_TIER);
        out.push(m);
        continue;
      }
      const parent = m.type.variationParentTypeId;
      const variants = parent === null ? [] : (sde.t2ByParent.get(parent) || []);
      const replacement = variants.map((id) => sde.types.get(id))
        .find((t) => t && t.published && t.categoryId === MODULE_CATEGORY_ID && t.metaGroupId === T2_META);
      if (!replacement) return reject("META_NO_DOWNGRADE", `type ${m.type.typeId}`);
      tier = Math.max(tier, META_TIER[T2_META]);
      out.push({ type: replacement, flagId: m.flagId });
      continue;
    }
    if (!META_TIER[meta]) return reject("META_EXCLUDED", `type ${m.type.typeId} meta ${meta}`);
    tier = Math.max(tier, META_TIER[meta]);
    out.push(m);
  }
  if (tier >= OFFICER_TIER) return reject("TIER_EXCLUDED", `tier ${tier}`);
  return { ok: true, tier, modules: out };
}

function hasRemoteRepair(modules) {
  return modules.some((m) => REMOTE_REPAIR_GROUP_NAMES.includes(m.type.groupName));
}

/**
 * @param {{shipTypeId:number, fitData:number[][]}} record normalized library record
 * @param {{types:Map<number,object>, t2ByParent:Map<number,number[]>}} sde
 * @param {{hullGroups:object, defaults:object[], maxCargoUnits:number, keepOfficer?:boolean}} opts
 * @returns {{ok:true, fit:object, dropped:number} | {ok:false, reason:string, detail:string}}
 */
function validateFit(record, sde, opts) {
  const hullCheck = checkHull(record, sde, opts.hullGroups);
  if (!hullCheck.ok) return hullCheck;
  const state = { fitData: record.fitData, sde, hull: hullCheck.hull, dropped: 0 };
  const sorted = sortEntries(state);
  if (!sorted.ok) return sorted;
  const { prop, kept } = removePropulsion(sorted.modules);
  const meta = applyMeta(kept, sde, opts.keepOfficer === true);
  if (!meta.ok) return meta;

  const weapons = meta.modules.filter((m) => charges.isWeapon(m.type)).map((m) => ({
    typeId: m.type.typeId, flagId: m.flagId, groupId: m.type.groupId, chargeGroups: charges.chargeGroupsOf(m.type),
    chargeSize: charges.chargeSizeOf(m.type), capacity: charges.capacityOf(m.type),
  }));
  if (weapons.length === 0 && !hasRemoteRepair(meta.modules)) {
    return reject("NO_WEAPON", `ship ${record.shipTypeId}`);
  }
  const candidates = [...sorted.chargeQty.entries()]
    .map(([typeId, qty]) => charges.chargeInfo(sde.types.get(typeId), qty));
  const selected = charges.selectCharges(weapons, candidates, opts.defaults);
  if (!selected.ok) return selected;

  const cargoQty = new Map(sorted.cargoQty);
  for (const [typeId, qty] of sorted.chargeQty) {
    if (!selected.used.has(typeId)) cargoQty.set(typeId, (cargoQty.get(typeId) || 0) + qty);
  }
  const cargo = [...cargoQty.entries()].sort((a, b) => a[0] - b[0])
    .map(([typeId, qty]) => [typeId, Math.min(qty, opts.maxCargoUnits)]);
  const modules = meta.modules.map((m) => [m.type.typeId, m.flagId]).sort((a, b) => a[1] - b[1]);
  const fitKey = fitKeyOf(record.shipTypeId, modules, prop, selected.charges);
  return {
    ok: true,
    dropped: state.dropped,
    fit: { fitKey, shipTypeId: record.shipTypeId, hullGroup: hullCheck.hullGroup, tier: meta.tier, prop, modules,
      charges: selected.charges, cargo },
  };
}

module.exports = {
  COMBAT_HULL_GROUPS,
  DROPPED_FLAGS,
  REJECT_REASONS,
  SIZE_CLASS_BY_HULL_GROUP,
  SLOT_RANGES,
  fitKeyOf,
  stableJson,
  validateFit,
};
