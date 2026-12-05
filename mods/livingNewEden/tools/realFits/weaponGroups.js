"use strict";

const TURRET_WEAPON_GROUP_NAMES = Object.freeze(["Energy Weapon", "Projectile Weapon", "Hybrid Weapon",
  "Precursor Weapon"]);
const MISSILE_WEAPON_GROUP_NAMES = Object.freeze(["Missile Launcher Light", "Missile Launcher Rapid Light",
  "Missile Launcher Heavy", "Missile Launcher Heavy Assault", "Missile Launcher Rapid Heavy",
  "Missile Launcher Rocket", "Missile Launcher Cruise", "Missile Launcher Torpedo", "Missile Launcher XL Torpedo",
  "Missile Launcher XL Cruise"]);
const WEAPON_GROUP_NAMES = Object.freeze([...TURRET_WEAPON_GROUP_NAMES, ...MISSILE_WEAPON_GROUP_NAMES]);
const PRECURSOR_WEAPON_GROUP_NAME = "Precursor Weapon";
const UNCOUNTED_WEAPON_GROUP_NAMES = Object.freeze(["Vorton Projector", "Breacher Pod Launchers", "Festival Launcher",
  "Missile Launcher Bomb", "Missile Launcher Defender", "Smart Bomb"]);

function isWeaponGroupName(name) {
  return WEAPON_GROUP_NAMES.includes(name);
}

/**
 * @param {Map<number,{name:string}>} groups SDE groups by groupID
 * @returns {{ok:true, turret:Set<number>, missile:Set<number>}
 *   | {ok:false, reason:"SDE_WEAPON_GROUP_MISSING", detail:string}}
 */
function resolveWeaponGroups(groups) {
  const idsOf = (names) => {
    const ids = new Set();
    const missing = [];
    for (const name of names) {
      const found = [...groups.entries()].filter(([, g]) => g && g.name === name).map(([id]) => id);
      if (found.length === 0) missing.push(name);
      for (const id of found) ids.add(id);
    }
    return { ids, missing };
  };
  const turret = idsOf(TURRET_WEAPON_GROUP_NAMES);
  const missile = idsOf(MISSILE_WEAPON_GROUP_NAMES);
  const missing = [...turret.missing, ...missile.missing];
  if (missing.length > 0) return { ok: false, reason: "SDE_WEAPON_GROUP_MISSING", detail: missing.join(",") };
  return { ok: true, turret: turret.ids, missile: missile.ids };
}

/**
 * @param {Map<number,{name:string}>} groups SDE groups by groupID
 * @returns {{ok:true, turret:Set<number>, missile:Set<number>, precursor:Set<number>, uncounted:Set<number>}
 *   | {ok:false, reason:"SDE_WEAPON_GROUP_MISSING", detail:string}}
 */
function resolveReferenceWeaponGroups(groups) {
  const counted = resolveWeaponGroups(groups);
  if (!counted.ok) return counted;
  const idsNamed = (names) => new Set([...groups.entries()]
    .filter(([, g]) => g && names.includes(g.name)).map(([id]) => id));
  return { ok: true, turret: counted.turret, missile: counted.missile,
    precursor: idsNamed([PRECURSOR_WEAPON_GROUP_NAME]), uncounted: idsNamed(UNCOUNTED_WEAPON_GROUP_NAMES) };
}

module.exports = {
  MISSILE_WEAPON_GROUP_NAMES,
  PRECURSOR_WEAPON_GROUP_NAME,
  TURRET_WEAPON_GROUP_NAMES,
  UNCOUNTED_WEAPON_GROUP_NAMES,
  WEAPON_GROUP_NAMES,
  isWeaponGroupName,
  resolveReferenceWeaponGroups,
  resolveWeaponGroups,
};
