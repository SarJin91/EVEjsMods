"use strict";

const METHOD = "rollNpcLootEntries";
const WRAPPED = Symbol.for("livingNewEden.fitLoot");
const PROFILE_RE = /^lne_fit_\d+_(.+)$/;
const ITEM_TYPES_PATH = "services/inventory/itemTypeRegistry";

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isObj = (v) => Boolean(v) && typeof v === "object";

/**
 * @param {*} profileId
 * @returns {string|null}
 */
function fitKeyOfProfile(profileId) {
  if (typeof profileId !== "string") return null;
  const match = PROFILE_RE.exec(profileId);
  return match ? match[1] : null;
}

/**
 * @param {object} registry  exports of services/inventory/itemTypeRegistry
 * @param {number} typeId
 * @returns {object|null}
 */
function lootItemTypeFrom(registry, typeId) {
  if (!isObj(registry) || typeof registry.resolveItemByTypeID !== "function") return null;
  const itemType = registry.resolveItemByTypeID(typeId);
  return isObj(itemType) && Number(itemType.typeID) === typeId ? itemType : null;
}

/**
 * @param {object} npcLootExports  exports of space/npc/npcLoot
 * @param {{fitOf:(fitKey:string)=>object|null, roll:(input:object)=>object, params:object,
 *   metaOf:(typeId:number)=>number, resolveItem:(typeId:number)=>object|null, random:()=>number,
 *   onOutcome?:(outcome:object)=>void}} opts
 * @returns {{ok:true, alreadyInstalled:boolean, stats?:()=>object}
 *   | {ok:false, reason:"NOT_A_FUNCTION"|"BAD_OPTIONS"|"NOT_WRITABLE"}}
 */
function install(npcLootExports, opts) {
  if (!isObj(npcLootExports) || !hasOwn(npcLootExports, METHOD) || typeof npcLootExports[METHOD] !== "function") {
    return { ok: false, reason: "NOT_A_FUNCTION" };
  }
  if (!isObj(opts) || typeof opts.fitOf !== "function" || typeof opts.roll !== "function"
    || typeof opts.metaOf !== "function" || typeof opts.resolveItem !== "function"
    || typeof opts.random !== "function" || !isObj(opts.params)) {
    return { ok: false, reason: "BAD_OPTIONS" };
  }
  const previous = npcLootExports[METHOD];
  if (previous[WRAPPED] === true) return { ok: true, alreadyInstalled: true };
  const counters = { wrecks: 0, items: 0, missingTypes: 0, errors: 0 };

  const report = (outcome) => {
    if (typeof opts.onOutcome !== "function") return;
    try {
      opts.onOutcome(outcome);
    } catch (_err) {
      counters.errors += 1;
    }
  };

  const extraEntries = (options) => {
    const source = isObj(options) && isObj(options.source) ? options.source : null;
    const fitKey = fitKeyOfProfile(source && source.profileID);
    if (fitKey === null) return null;
    const fit = opts.fitOf(fitKey);
    if (!isObj(fit)) return null;
    const random = typeof options.random === "function" ? options.random : opts.random;
    const rolled = opts.roll({ fit, random, params: opts.params, metaOf: opts.metaOf });
    if (!isObj(rolled) || rolled.ok !== true || !Array.isArray(rolled.items)) {
      counters.errors += 1;
      return null;
    }
    const entries = [];
    let modules = 0;
    let cargoUnits = 0;
    let missing = 0;
    for (const item of rolled.items) {
      const itemType = opts.resolveItem(item.typeId);
      if (!itemType) {
        missing += 1;
        continue;
      }
      entries.push({ itemType, typeID: itemType.typeID, name: itemType.name, quantity: item.quantity,
        singleton: false });
      if (item.kind === "module") modules += item.quantity;
      else cargoUnits += item.quantity;
    }
    counters.wrecks += 1;
    counters.items += entries.length;
    counters.missingTypes += missing;
    report({ fitKey, modules, cargoUnits, capped: rolled.capped, missingTypes: missing });
    return entries;
  };

  const wrapper = {
    [METHOD]: function livingNewEdenFitLoot(lootTable, options) {
      const result = previous.apply(this, arguments);
      if (!Array.isArray(result)) return result;
      let added = null;
      try {
        added = extraEntries(options);
      } catch (_err) {
        counters.errors += 1;
        added = null;
      }
      if (!added || added.length === 0) return result;
      if (!Object.isExtensible(result)) return result.concat(added);
      result.push(...added);
      return result;
    },
  }[METHOD];
  Object.defineProperty(wrapper, WRAPPED, { value: true });
  try {
    npcLootExports[METHOD] = wrapper;
  } catch (_err) {
    return { ok: false, reason: "NOT_WRITABLE" };
  }
  if (npcLootExports[METHOD] !== wrapper) return { ok: false, reason: "NOT_WRITABLE" };
  return { ok: true, alreadyInstalled: false, stats: () => ({ ...counters }) };
}

module.exports = { METHOD, WRAPPED, ITEM_TYPES_PATH, fitKeyOfProfile, lootItemTypeFrom, install };
