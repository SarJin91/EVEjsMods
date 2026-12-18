"use strict";

function createArmedCheck(equipment) {
  const available = Boolean(equipment) && typeof equipment.getNpcWeaponModules === "function";
  const cache = new WeakMap();
  const isArmed = (entity) => {
    if (!available || !entity || typeof entity !== "object") return false;
    if (cache.has(entity)) return cache.get(entity);
    let armed = true;
    try {
      const weapons = equipment.getNpcWeaponModules(entity);
      armed = !Array.isArray(weapons) || weapons.length > 0;
    } catch (_err) {
      armed = true;
    }
    cache.set(entity, armed);
    return armed;
  };
  return { available, isArmed };
}

module.exports = { createArmedCheck };
