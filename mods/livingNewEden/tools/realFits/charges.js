"use strict";

const { ATTR, CHARGE_GROUP_ATTRS } = require("./sde");
const { isWeaponGroupName } = require("./weaponGroups");

const CHARGE_CATEGORY_ID = 8;
const FLOAT_TOLERANCE = 1e-9;

// Antimatter Charge S/M/L/XL, Scourge Light/Heavy/Cruise Missile, Scourge XL Torpedo.
const DEFAULT_CHARGE_TYPE_IDS = Object.freeze([222, 230, 238, 17648, 210, 209, 203, 17859]);

function chargeGroupsOf(type) {
  const out = [];
  for (const id of CHARGE_GROUP_ATTRS) {
    const value = type.attrs[id];
    if (Number.isSafeInteger(value) && value > 0 && !out.includes(value)) out.push(value);
  }
  return out;
}

function chargeSizeOf(type) {
  const value = type.attrs[ATTR.chargeSize];
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function capacityOf(type) {
  const value = type.attrs[ATTR.capacity];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return typeof type.capacity === "number" && Number.isFinite(type.capacity) ? type.capacity : 0;
}

function isWeapon(type) {
  return isWeaponGroupName(type.groupName);
}

function chargeInfo(type, qty) {
  return { typeId: type.typeId, groupId: type.groupId, chargeSize: chargeSizeOf(type), volume: type.volume, qty };
}

function resolveDefaultCharges(sde, typeIds = DEFAULT_CHARGE_TYPE_IDS) {
  const out = [];
  for (const typeId of typeIds) {
    const type = sde.types.get(typeId);
    if (!type || !type.published || type.categoryId !== CHARGE_CATEGORY_ID) {
      return { ok: false, reason: "DEFAULT_CHARGE_INVALID",
        detail: `type ${typeId} missing, unpublished or not a charge` };
    }
    out.push(chargeInfo(type, 0));
  }
  out.sort((a, b) => a.typeId - b.typeId);
  return { ok: true, defaults: out };
}

function compatible(weapon, charge) {
  if (!weapon.chargeGroups.includes(charge.groupId)) return false;
  return weapon.chargeSize === null || charge.chargeSize === weapon.chargeSize;
}

function pick(weapon, candidates, defaults) {
  let best = null;
  for (const c of candidates) {
    if (!compatible(weapon, c)) continue;
    if (!best || c.qty > best.qty || (c.qty === best.qty && c.typeId < best.typeId)) best = c;
  }
  if (best) return best;
  return defaults.find((d) => compatible(weapon, d)) || null;
}

function capFor(weapon, charge) {
  if (!(charge.volume > 0)) return 1;
  return Math.max(1, Math.floor(weapon.capacity / charge.volume + FLOAT_TOLERANCE));
}

/**
 * @param {{typeId:number, flagId:number, groupId:number, chargeGroups:number[], chargeSize:number|null,
 *   capacity:number}[]} weapons
 * @param {{typeId:number, groupId:number, chargeSize:number|null, volume:number|null, qty:number}[]} candidates
 * @param {object[]} defaults result of resolveDefaultCharges
 * @returns {{ok:true, charges:number[][], used:Set<number>} | {ok:false, reason:"NO_CHARGE", detail:string}}
 */
function selectCharges(weapons, candidates, defaults) {
  const ordered = [...weapons].sort((a, b) => a.flagId - b.flagId);
  const byGroup = new Map();
  const caps = new Map();
  for (const weapon of ordered) {
    const groupChoice = byGroup.get(weapon.groupId);
    const charge = groupChoice && compatible(weapon, groupChoice) ? groupChoice : pick(weapon, candidates, defaults);
    if (!charge) return { ok: false, reason: "NO_CHARGE", detail: `weapon ${weapon.typeId} flag ${weapon.flagId}` };
    if (!groupChoice) byGroup.set(weapon.groupId, charge);
    const cap = capFor(weapon, charge);
    caps.set(charge.typeId, caps.has(charge.typeId) ? Math.min(caps.get(charge.typeId), cap) : cap);
  }
  const charges = [...caps.entries()].sort((a, b) => a[0] - b[0]).map(([typeId, cap]) => [typeId, cap]);
  return { ok: true, charges, used: new Set(caps.keys()) };
}

module.exports = {
  CHARGE_CATEGORY_ID,
  DEFAULT_CHARGE_TYPE_IDS,
  chargeGroupsOf,
  chargeSizeOf,
  capacityOf,
  chargeInfo,
  compatible,
  isWeapon,
  resolveDefaultCharges,
  selectCharges,
};
