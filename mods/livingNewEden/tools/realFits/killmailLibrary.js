"use strict";

const { ATTR } = require("./sde");
const { CHARGE_CATEGORY_ID } = require("./charges");
const { SLOT_RANGES, validateFit } = require("./validate");

const CARGO_FLAG = 5;
const RIG_FLAG_FROM = 92;
const BLUEPRINT_COPY = 2;
const TOOL_NAME = "killmail-library";

const positive = (v) => Number.isSafeInteger(v) && v > 0;
const isRigFlag = (flagId) => flagId >= RIG_FLAG_FROM;

function killmailRecord(killmail) {
  const victim = killmail && killmail.victim;
  if (!victim || !positive(victim.character_id) || !positive(victim.ship_type_id)) return null;
  if (!positive(killmail.killmail_id) || !Array.isArray(victim.items)) return null;
  const quantities = new Map();
  for (const item of victim.items) {
    const qty = (item.quantity_destroyed || 0) + (item.quantity_dropped || 0);
    if (!positive(item.item_type_id) || !positive(item.flag) || !positive(qty)) continue;
    if (item.singleton === BLUEPRINT_COPY) continue;
    const key = `${item.item_type_id}:${item.flag}`;
    const entry = quantities.get(key);
    if (entry) entry[2] += qty;
    else quantities.set(key, [item.item_type_id, item.flag, qty]);
  }
  const fitData = [...quantities.values()].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  if (fitData.length === 0) return null;
  return { shipTypeId: victim.ship_type_id, pilotId: victim.character_id, killmailId: killmail.killmail_id,
    killmailTime: String(killmail.killmail_time || ""), fitData };
}

function fittedModules(record, sde) {
  return record.fitData.filter(([typeId, flagId]) => {
    const type = sde.types.get(typeId);
    return SLOT_RANGES.some((r) => flagId >= r.from && flagId <= r.to)
      && !(type && type.categoryId === CHARGE_CATEGORY_ID);
  });
}

function filledPermille(modules, hull) {
  const slots = [ATTR.lowSlots, ATTR.medSlots, ATTR.hiSlots, ATTR.rigSlots]
    .reduce((sum, attr) => sum + (hull.attrs[attr] || 0), 0);
  return slots > 0 ? Math.floor((modules.length * 1000) / slots) : 0;
}

const fitShapeOf = (modules) => modules.filter(([, flagId]) => !isRigFlag(flagId)).map(([typeId]) => typeId)
  .sort((a, b) => a - b).join(",");
const cargoSize = (record) => record.fitData.filter(([, flagId]) => flagId === CARGO_FLAG).length;

/**
 * Collects player losses and keeps the most flown fits of every hull. Fits with the same modules outside the rig
 * slots count as one; the loss with the smallest cargo represents them.
 * @param {{sde:object, validation:object, perHull:number, minFilledPermille:number}} opts
 * @returns {{add:(killmail:object)=>void, records:()=>object[], stats:()=>object}}
 */
function createKillmailLibrary({ sde, validation, perHull, minFilledPermille }) {
  const hulls = new Map();
  const stats = { killmails: 0, accepted: 0, incomplete: 0, rejected: {} };
  let newestTime = "";

  function add(killmail) {
    stats.killmails += 1;
    const record = killmailRecord(killmail);
    if (!record) return;
    const hull = sde.types.get(record.shipTypeId);
    const checked = validateFit(record, sde, validation);
    if (!checked.ok) {
      stats.rejected[checked.reason] = (stats.rejected[checked.reason] || 0) + 1;
      return;
    }
    const modules = fittedModules(record, sde);
    const filled = filledPermille(modules, hull);
    if (filled < minFilledPermille) {
      stats.incomplete += 1;
      return;
    }
    stats.accepted += 1;
    if (record.killmailTime > newestTime) newestTime = record.killmailTime;
    if (!hulls.has(record.shipTypeId)) hulls.set(record.shipTypeId, new Map());
    const shapes = hulls.get(record.shipTypeId);
    const shape = fitShapeOf(modules);
    const cargo = cargoSize(record);
    const known = shapes.get(shape);
    if (!known) {
      shapes.set(shape, { pilots: new Set([record.pilotId]), filled, cargo, record });
      return;
    }
    known.pilots.add(record.pilotId);
    const better = filled - known.filled || known.cargo - cargo || known.record.killmailId - record.killmailId;
    if (better > 0) Object.assign(known, { filled, cargo, record });
  }

  function records() {
    const out = [];
    for (const shipTypeId of [...hulls.keys()].sort((a, b) => a - b)) {
      const ranked = [...hulls.get(shipTypeId).values()].sort((a, b) => b.pilots.size - a.pilots.size
        || b.filled - a.filled || a.record.killmailId - b.record.killmailId);
      for (const { record } of ranked.slice(0, perHull)) {
        const hull = sde.types.get(shipTypeId);
        out.push({ status: "ok", shipTypeID: shipTypeId, groupName: hull.groupName, fitData: record.fitData,
          source: { killmail_id: record.killmailId, killmail_time: record.killmailTime } });
      }
    }
    return out;
  }

  return { add, records, stats: () => ({ ...stats, newestTime, hulls: hulls.size }) };
}

module.exports = { TOOL_NAME, createKillmailLibrary, killmailRecord };
