"use strict";

const TYPE_ROW_ATTRIBUTES = Object.freeze([[4, "mass"], [38, "capacity"], [161, "volume"], [162, "radius"]]);
const EMPTY = Object.freeze({});
const NO_EFFECTS = Object.freeze([]);

function withoutRepeatedRows(effect) {
  const rows = effect.modifierInfo;
  if (rows.length < 2) return effect;
  const seen = new Set();
  const unique = rows.filter((row) => {
    const key = JSON.stringify(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return unique.length === rows.length ? effect : Object.freeze({ ...effect, modifierInfo: Object.freeze(unique) });
}

/**
 * @param {{types:Map, typeDogma:Map, effects:Map, attributes:Map, migratedEffects:object}} sde
 * @returns {{getTypeAttributes:Function, getTypeEffects:Function, getTypeInfo:Function,
 *   getAttributeDefinition:Function}}
 */
function createStaticData({ types, typeDogma, effects, attributes, migratedEffects }) {
  const attributeCache = new Map();
  const effectCache = new Map();
  const infoCache = new Map();
  const migrated = migratedEffects || EMPTY;
  return Object.freeze({
    getTypeAttributes(typeID) {
      const id = Number(typeID);
      if (!attributeCache.has(id)) {
        const type = types.get(id);
        const merged = {};
        for (const [attributeID, field] of TYPE_ROW_ATTRIBUTES) {
          const value = type ? type[field] : null;
          if (typeof value === "number" && Number.isFinite(value)) merged[attributeID] = value;
        }
        const dogma = typeDogma.get(id);
        Object.assign(merged, dogma ? dogma.attrs : EMPTY);
        attributeCache.set(id, Object.freeze(merged));
      }
      return attributeCache.get(id);
    },
    getTypeEffects(typeID) {
      const id = Number(typeID);
      if (!effectCache.has(id)) {
        const dogma = typeDogma.get(id);
        const list = [];
        for (const effectID of dogma ? dogma.effectIds : NO_EFFECTS) {
          const effect = effects.get(effectID);
          if (!effect) continue;
          const record = withoutRepeatedRows(effect);
          const rows = migrated[effectID];
          const filled = rows && record.modifierInfo.length === 0;
          list.push(filled ? Object.freeze({ ...record, modifierInfo: rows }) : record);
        }
        effectCache.set(id, Object.freeze(list));
      }
      return effectCache.get(id);
    },
    getTypeInfo(typeID) {
      const id = Number(typeID);
      if (!infoCache.has(id)) {
        const type = types.get(id);
        infoCache.set(id, Object.freeze({ groupID: type ? type.groupId : 0, categoryID: type ? type.categoryId : 0 }));
      }
      return infoCache.get(id);
    },
    getAttributeDefinition(attributeID) {
      return attributes.get(Number(attributeID)) || null;
    },
  });
}

module.exports = { TYPE_ROW_ATTRIBUTES, createStaticData };
