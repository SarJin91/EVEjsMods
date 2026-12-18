"use strict";

const PERMILLE = 1000;
const METERS_PER_MEGAMETER_MASS = 1e6;
const PROP_MICROWARP = 2;
// Share of speed x time constant by which a ship flies outside the orbit it was ordered to.
const ORBIT_DRIFT = 0.3;
// Above ORBIT_DRIFT, so a ship at chase speed always gets close enough to slow down.
const SLOWDOWN_DRIFT = 0.4;

const positive = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;

function mainWeaponOf(weapons) {
  const groups = new Map();
  for (const w of Array.isArray(weapons) ? weapons : []) {
    if (!w || !positive(w.rangeMeters)) continue;
    const dps = positive(w.dps) ? w.dps : 0;
    const group = groups.get(w.key);
    if (group) {
      group.dps += dps;
      group.rangeMeters = Math.min(group.rangeMeters, w.rangeMeters);
    } else groups.set(w.key, { key: w.key, dps, rangeMeters: w.rangeMeters });
  }
  let main = null;
  for (const group of groups.values()) {
    if (main === null || group.dps > main.dps || (group.dps === main.dps && group.rangeMeters < main.rangeMeters)) {
      main = group;
    }
  }
  return main;
}

/**
 * Distances and speeds a pilot fights at, from its main weapon (the weapon type with the highest total dps).
 * @param {{weapons:{key:string, dps:number, rangeMeters:number}[], lockMeters:number, speed:number, mass:number,
 *   inertia:number, prop:number}} ship  values of the spawned ship; prop 0 none, 1 afterburner, 2 microwarpdrive
 * @param {{rangePermille:number, lockPermille:number, minMeters:number, maxMeters:number,
 *   afterburnerSpeedPermille:number, microwarpSpeedPermille:number, microwarpSignaturePermille:number}} cfg
 * @returns {{ok:true, rangeMeters:number, orbitMeters:number, slowdownMeters:number, cruiseSpeed:number,
 *   chaseSpeed:number, chaseSignaturePermille:number} | {ok:false, reason:"NO_WEAPON"|"NO_SPEED"}}
 *   chaseSpeed equals cruiseSpeed without a boost; chaseSignaturePermille is 1000 without a microwarpdrive
 */
function planEngagement(ship, cfg) {
  const main = mainWeaponOf(ship && ship.weapons);
  if (main === null) return { ok: false, reason: "NO_WEAPON" };
  if (!positive(ship.speed)) return { ok: false, reason: "NO_SPEED" };
  const lock = positive(ship.lockMeters) ? (ship.lockMeters * cfg.lockPermille) / PERMILLE : Infinity;
  const reach = Math.min(main.rangeMeters, lock);
  const seconds = positive(ship.mass) && positive(ship.inertia)
    ? (ship.mass * ship.inertia) / METERS_PER_MEGAMETER_MASS : 0;
  const boost = ship.prop === PROP_MICROWARP ? cfg.microwarpSpeedPermille : cfg.afterburnerSpeedPermille;
  const chaseSpeed = Math.max(ship.speed, (ship.speed * boost) / PERMILLE);
  const wanted = (reach * cfg.rangePermille) / PERMILLE - ORBIT_DRIFT * ship.speed * seconds;
  const orbit = Math.min(reach, Math.max(cfg.minMeters, Math.min(cfg.maxMeters, wanted)));
  const slowdown = Math.max((orbit + reach) / 2, orbit + SLOWDOWN_DRIFT * chaseSpeed * seconds);
  const chaseSignaturePermille = ship.prop === PROP_MICROWARP ? cfg.microwarpSignaturePermille : PERMILLE;
  return { ok: true, rangeMeters: Math.round(main.rangeMeters), orbitMeters: Math.floor(orbit),
    slowdownMeters: Math.ceil(slowdown), cruiseSpeed: ship.speed, chaseSpeed, chaseSignaturePermille };
}

module.exports = { planEngagement, mainWeaponOf };
