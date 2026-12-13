"use strict";

const { ROLES } = require("../roles/data/fits");
const catalog = require("../roles/catalog");

const PERMILLE = 1000;

/**
 * @param {Array<{role:string, sizeClass:string, race?:number, count?:number}>} members
 * @param {{horizonSec:number, neutPermilleEach:number, tacklePermilleEach:number, maxSupportBonusPermille:number}} params
 */
function fleetStrength(members, params) {
  if (!Array.isArray(members)) return { ok: false, reason: "BAD_INPUT", detail: "members is not an array" };
  if (!params || typeof params !== "object") return { ok: false, reason: "BAD_INPUT", detail: "params missing" };
  const total = { dps: 0, ehp: 0, remoteRepPerSec: 0, neutPerSec: 0, tackle: 0 };
  let neutCount = 0;
  for (const [index, member] of members.entries()) {
    if (!member || !ROLES.includes(member.role)) return { ok: false, reason: "BAD_INPUT", detail: `member ${index}: unknown role` };
    const count = member.count === undefined ? 1 : member.count;
    if (!Number.isSafeInteger(count) || count < 0) return { ok: false, reason: "BAD_INPUT", detail: `member ${index}: bad count` };
    const found = catalog.fitFor({ role: member.role, sizeClass: member.sizeClass, race: member.race },
      { ignoreSwitches: true });
    if (!found.ok) {
      return { ok: false, reason: found.reason === "NO_FIT" ? "NO_FIT" : "BAD_INPUT", detail: `member ${index}: ${found.reason}` };
    }
    const figures = found.fit.figures;
    total.dps += figures.dps * count;
    total.ehp += figures.ehp * count;
    total.remoteRepPerSec += figures.remoteRepPerSec * count;
    total.neutPerSec += (figures.neutPerSec + figures.nosPerSec) * count;
    if (member.role === "neut") neutCount += count;
    if (member.role === "tackle") total.tackle += count;
  }
  const repPermille = Math.floor(PERMILLE * total.remoteRepPerSec * params.horizonSec / Math.max(1, total.ehp));
  const supportPermille = Math.min(params.maxSupportBonusPermille,
    repPermille + neutCount * params.neutPermilleEach + total.tackle * params.tacklePermilleEach);
  const score = Math.round(total.dps * (PERMILLE + supportPermille) / PERMILLE);
  return { ok: true, ...total, supportPermille, score };
}

module.exports = { fleetStrength };
