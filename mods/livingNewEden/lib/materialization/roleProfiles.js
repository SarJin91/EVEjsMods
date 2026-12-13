"use strict";

const DPS = "dps";

const hasOwn = (object, key) => Boolean(object) && Object.prototype.hasOwnProperty.call(object, key);

/**
 * Swaps the profile of each role member for the dangerNPC role profile of its faction and hull group.
 * A member without a role profile, or of a faction that flies its own hulls, keeps its profile and flies as dps.
 * @param {{members:Array<{memberKey:string, factionId:number, hullGroup:string}>, profiles:string[],
 *   roles:string[], index:object|null, dpsFits?:boolean}} input
 * @returns {{profiles:string[], roleOf:Map<string,{role:string, fitId:string|null}>, noFit:number,
 *   ownHull:number}}
 */
function applyRoleProfiles(input) {
  const members = Array.isArray(input.members) ? input.members : [];
  const roles = Array.isArray(input.roles) ? input.roles : [];
  const index = input.index && typeof input.index === "object" ? input.index : null;
  const dpsFits = input.dpsFits === true;
  const profiles = [...input.profiles];
  const roleOf = new Map();
  let noFit = 0;
  let ownHull = 0;
  members.forEach((m, i) => {
    const role = typeof roles[i] === "string" ? roles[i] : DPS;
    if (role === DPS && !dpsFits) {
      roleOf.set(m.memberKey, { role: DPS, fitId: null });
      return;
    }
    const key = `${m.factionId}|${m.hullGroup}`;
    const entry = hasOwn(index, key) ? index[key] : null;
    if (entry && entry.ownHull === true) {
      ownHull += 1;
      roleOf.set(m.memberKey, { role: DPS, fitId: null });
      return;
    }
    if (!entry || entry.role !== role || typeof entry.profileId !== "string") {
      noFit += 1;
      roleOf.set(m.memberKey, { role: DPS, fitId: null });
      return;
    }
    profiles[i] = entry.profileId;
    roleOf.set(m.memberKey, { role, fitId: typeof entry.fitId === "string" ? entry.fitId : null });
  });
  return { profiles, roleOf, noFit, ownHull };
}

module.exports = { applyRoleProfiles };
