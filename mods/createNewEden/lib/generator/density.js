"use strict";

const FULL_TURN = 2 * Math.PI;
const CLUMP_CELLS = 9;
const EDGE_START = 0.86;
const EDGE_FRAY = 0.16;
const EDGE_SOFTNESS = 0.06;

function latticeValue(seed, ix, iy) {
  let hash = (seed ^ Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263)) | 0;
  hash = Math.imul(hash ^ (hash >>> 13), 1274126177);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296;
}

function smoothNoise(seed, x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const top = latticeValue(seed, ix, iy) * (1 - sx) + latticeValue(seed, ix + 1, iy) * sx;
  const bottom = latticeValue(seed, ix, iy + 1) * (1 - sx) + latticeValue(seed, ix + 1, iy + 1) * sx;
  return top * (1 - sy) + bottom * sy;
}

/**
 * Star density of a barred spiral galaxy on the unit disk.
 * @param {object} shape plain data: arms, pitchDeg, armWidth, interarmDensity, coreRadius, barLength, coreDensity,
 *   diskFalloff, clumpiness, rotation, noiseSeed
 * @returns {{at:(x:number,y:number)=>{core:number, arm:number, offset:number, total:number},
 *   unwound:(x:number,y:number)=>number}}
 */
function createDensity(shape) {
  const winding = 1 / Math.tan((shape.pitchDeg * Math.PI) / 180);
  const armAngle = FULL_TURN / shape.arms;
  const cos = Math.cos(shape.rotation);
  const sin = Math.sin(shape.rotation);
  const armStart = shape.coreRadius * shape.barLength * 0.8;

  function unwound(x, y) {
    const radius = Math.max(Math.hypot(x, y), armStart);
    const angle = Math.atan2(y, x) - shape.rotation - winding * Math.log(radius / armStart);
    return ((angle % FULL_TURN) + FULL_TURN) % FULL_TURN;
  }

  function at(x, y) {
    const radius = Math.hypot(x, y);
    const turn = unwound(x, y) / armAngle;
    const fine = smoothNoise(shape.noiseSeed + 7, x * CLUMP_CELLS * 2.3, y * CLUMP_CELLS * 2.3);
    const offset = turn - Math.round(turn) + (fine - 0.5) * 0.12;
    if (radius >= 1) return { core: 0, arm: 0, offset, total: 0 };
    const along = (x * cos + y * sin) / shape.barLength;
    const across = -x * sin + y * cos;
    const core = shape.coreDensity * Math.exp(-((along * along + across * across) / (shape.coreRadius ** 2)));
    const rough = smoothNoise(shape.noiseSeed, x * CLUMP_CELLS, y * CLUMP_CELLS);
    const clumps = Math.max(0.1, 1 + shape.clumpiness * (rough + fine - 1) * 1.6);
    const profile = Math.exp(-(offset * offset) / (2 * shape.armWidth ** 2));
    const inner = 1 - Math.exp(-((radius / armStart) ** 4));
    const edge = EDGE_START + (rough - 0.5) * EDGE_FRAY;
    const outer = radius <= edge ? 1 : Math.exp(-(((radius - edge) / EDGE_SOFTNESS) ** 2));
    const arm = inner * outer * Math.exp(-radius / shape.diskFalloff) * (shape.interarmDensity + profile * clumps);
    return { core, arm, offset, total: core + arm };
  }

  return { at, unwound };
}

module.exports = { createDensity };
