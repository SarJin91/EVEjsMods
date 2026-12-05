"use strict";

const crypto = require("node:crypto");

const TYPE_A = 587;
const TYPE_B = 588;
const TYPE_C = 16236;
const TYPE_D = 590;
const BLASTER = 564;
const HIGH_SLOT = 27;
const SKILL = 3300;

const fitKey = (typeId, n) => `${typeId}-${String(n).padStart(10, "0")}`;
const fitRow = (typeId, n) => [fitKey(typeId, n), typeId, 1, 0, [BLASTER, HIGH_SLOT], [], []];

function refRow({ dps, alpha, shieldHp, resShield = 500, armorHp = 500, resArmor = 1000, hullHp = 500,
  resHull = 1000 }) {
  return [Math.round(dps * 100), 0, 0, 0, Math.round(alpha * 100), 0, shieldHp, armorHp, hullHp, resShield, resArmor,
    resHull, 0];
}

const SPECS = Object.freeze([
  { typeId: TYPE_A, n: 1, ref: { dps: 100, alpha: 200, shieldHp: 1000 } },
  { typeId: TYPE_A, n: 2, ref: { dps: 120, alpha: 300, shieldHp: 1500 } },
  { typeId: TYPE_A, n: 3, ref: { dps: 140, alpha: 400, shieldHp: 2000 } },
  { typeId: TYPE_A, n: 4, ref: null },
  { typeId: TYPE_B, n: 1, ref: { dps: 50, alpha: 100, shieldHp: 900 } },
  { typeId: TYPE_B, n: 2, ref: { dps: 60, alpha: 110, shieldHp: 900 } },
  { typeId: TYPE_B, n: 3, ref: { dps: 70, alpha: 120, shieldHp: 900, resHull: 0 } },
  { typeId: TYPE_C, n: 1, ref: { dps: 10, alpha: 20, shieldHp: 2000 } },
  { typeId: TYPE_C, n: 2, ref: { dps: 10, alpha: 20, shieldHp: 2000 } },
  { typeId: TYPE_C, n: 3, ref: { dps: 10, alpha: 20, shieldHp: 2000 } },
]);

const baseRow = (typeId, hullGroup, dps, alpha, ehp) => ({ typeId, groupId: 25, hullGroup, dps, alpha, ehp });

function base(sourceHash = "fixture-strength-v2") {
  return {
    HEADER: { catalogVersion: 1, methodVersion: "strength-v2", sourceHash },
    TYPES: {
      [TYPE_A]: baseRow(TYPE_A, "frigate", 60, 100, 2000),
      [TYPE_B]: baseRow(TYPE_B, "frigate", 40, 90, 1800),
      [TYPE_D]: baseRow(TYPE_D, "frigate", 30, 80, 1500),
      [TYPE_C]: baseRow(TYPE_C, "destroyer", 90, 150, 3000),
    },
  };
}

/**
 * @param {{reverse?:boolean, fingerprint?:string}} [opts]
 * @returns {{catalogData:object, referenceData:object, base:object}}
 */
function build(opts = {}) {
  const specs = opts.reverse ? [...SPECS].reverse() : SPECS;
  const FITS = specs.map((s) => fitRow(s.typeId, s.n));
  const catalogData = {
    HEADER: { catalogVersion: 1, method: "realfits-v1", sdeBuild: 1 },
    HULLS: { [TYPE_A]: ["Type A", 2, 0, "frigate", 1], [TYPE_B]: ["Type B", 2, 0, "frigate", 1],
      [TYPE_C]: ["Type C", 4, 0, "destroyer", 1] },
    META: {},
    FITS,
  };
  const REFS = {};
  for (const s of specs) if (s.ref) REFS[fitKey(s.typeId, s.n)] = refRow(s.ref);
  const referenceData = {
    HEADER: { referenceVersion: 1, method: "allv-v1", sdeBuild: 1, graphSha256: "fixture-graph",
      catalogFingerprint: opts.fingerprint || crypto.createHash("sha256").update(JSON.stringify(FITS)).digest("hex") },
    SKILL_SETS: [[SKILL]],
    REFS,
  };
  return { catalogData, referenceData, base: base() };
}

module.exports = { TYPE_A, TYPE_B, TYPE_C, TYPE_D, build, base };
