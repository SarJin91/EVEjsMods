"use strict";

const PERMILLE = 1000;
const PER_UNIT_ROLL_LIMIT = 100;
const ALWAYS_DESTROYED_FLAGS = Object.freeze([[92, 99], [125, 132]]);
const MAX_META_GROUP = 1000;

const isAlwaysDestroyed = (flagId) => ALWAYS_DESTROYED_FLAGS.some(([from, to]) => flagId >= from && flagId <= to);

/**
 * @param {string} value  "metaGroup:permille" pairs separated by commas
 * @returns {Record<string,number>|null}
 */
function parseMetaPermille(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const out = {};
  for (const part of value.split(",")) {
    const match = /^\s*(\d+)\s*:\s*(\d+)\s*$/.exec(part);
    if (!match) return null;
    const group = Number(match[1]);
    const permille = Number(match[2]);
    if (group > MAX_META_GROUP || permille > PERMILLE || Object.prototype.hasOwnProperty.call(out, String(group))) {
      return null;
    }
    out[String(group)] = permille;
  }
  return out;
}

function normalDraw(random) {
  const u1 = 1 - random();
  const u2 = random();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function droppedUnits(quantity, chance, random) {
  if (chance <= 0 || quantity <= 0) return 0;
  if (quantity <= PER_UNIT_ROLL_LIMIT) {
    let dropped = 0;
    for (let i = 0; i < quantity; i += 1) if (random() < chance) dropped += 1;
    return dropped;
  }
  const spread = Math.sqrt(quantity * chance * (1 - chance));
  const dropped = Math.round(quantity * chance + normalDraw(random) * spread);
  return Math.min(quantity, Math.max(0, dropped));
}

/**
 * @param {{fit:{modules:{typeId:number, flagId:number}[], cargo:{typeId:number, qty:number}[]},
 *   random:()=>number, metaOf:(typeId:number)=>number,
 *   params:{modulePermille:number, cargoPermille:number, metaPermille:Record<string,number>,
 *     maxItemsPerWreck:number, maxUnitsPerStack:number}}} input
 * @returns {{ok:true, items:{typeId:number, quantity:number, kind:"module"|"cargo"}[], capped:number}
 *   | {ok:false, reason:"INVALID_INPUT"}}
 */
function rollFitDrops(input) {
  const fit = input && input.fit;
  const random = input && input.random;
  const metaOf = input && input.metaOf;
  const params = input && input.params;
  if (!fit || !Array.isArray(fit.modules) || !Array.isArray(fit.cargo) || typeof random !== "function"
    || typeof metaOf !== "function" || !params || !params.metaPermille || typeof params.metaPermille !== "object") {
    return { ok: false, reason: "INVALID_INPUT" };
  }
  const metaFactor = (typeId) => {
    const permille = Number(params.metaPermille[String(metaOf(typeId))]);
    return Number.isFinite(permille) && permille > 0 ? permille / PERMILLE : 0;
  };
  const maxUnits = params.maxUnitsPerStack;

  const modules = new Map();
  const ordered = fit.modules.slice().sort((a, b) => a.flagId - b.flagId || a.typeId - b.typeId);
  for (const mod of ordered) {
    if (isAlwaysDestroyed(mod.flagId)) continue;
    const chance = (params.modulePermille / PERMILLE) * metaFactor(mod.typeId);
    if (chance <= 0 || random() >= chance) continue;
    modules.set(mod.typeId, (modules.get(mod.typeId) || 0) + 1);
  }
  const entries = [];
  for (const [typeId, quantity] of modules) {
    entries.push({ typeId, quantity: Math.min(quantity, maxUnits), kind: "module" });
  }
  for (const stack of fit.cargo) {
    const chance = (params.cargoPermille / PERMILLE) * metaFactor(stack.typeId);
    const dropped = Math.min(droppedUnits(stack.qty, chance, random), maxUnits);
    if (dropped > 0) entries.push({ typeId: stack.typeId, quantity: dropped, kind: "cargo" });
  }
  const limit = Math.max(0, params.maxItemsPerWreck);
  const items = entries.slice(0, limit);
  return { ok: true, items, capped: entries.length - items.length };
}

module.exports = { rollFitDrops, parseMetaPermille, PER_UNIT_ROLL_LIMIT };
