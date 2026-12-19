"use strict";

const { createDensity } = require("./density");

const SHAPE_KEYS = Object.freeze(["arms", "pitchDeg", "armWidth", "interarmDensity", "coreRadius", "barLength",
  "coreDensity", "diskFalloff", "clumpiness"]);
const REFERENCE_ARMS = 4;
const MAX_TRIES_PER_CANDIDATE = 400;
const FIRST_SPACING = 0.5;
const LAST_SPACING = 1e-5;

function createShape(params, random) {
  const shape = Object.fromEntries(SHAPE_KEYS.map((key) => [key, params[key]]));
  shape.armWidth = params.armWidth * Math.sqrt(params.arms / REFERENCE_ARMS);
  shape.rotation = random.next() * 2 * Math.PI;
  shape.noiseSeed = Math.floor(random.next() * 1e9);
  return shape;
}

function sampleCandidates(density, params, random) {
  const out = [];
  const peak = params.coreDensity + 1.5;
  for (let tries = params.candidates * MAX_TRIES_PER_CANDIDATE; tries > 0 && out.length < params.candidates; tries -= 1) {
    const x = random.next() * 2 - 1;
    const y = random.next() * 2 - 1;
    const { total } = density.at(x, y);
    if (random.next() * peak < total) out.push({ x, y, room: total ** -params.spacingContrast, gap: Infinity });
  }
  return out;
}

/** Dense places get close systems and empty places get far ones. The spacing shrinks until every system has a place. */
function pickSpaced(candidates, total, step) {
  const picked = [];
  let open = candidates;
  for (let spacing = FIRST_SPACING; picked.length < total && open.length > 0 && spacing > LAST_SPACING; spacing *= step) {
    for (const candidate of open) {
      if (candidate.gap < spacing) continue;
      picked.push(candidate);
      if (picked.length === total) break;
      for (const other of open) {
        const gap = Math.hypot(other.x - candidate.x, other.y - candidate.y) / ((other.room + candidate.room) / 2);
        if (gap < other.gap) other.gap = gap;
      }
    }
    open = open.filter((candidate) => candidate.gap > 0);
  }
  return picked;
}

/** @returns {{points:Array<{x:number,y:number,height:number,radius:number,angle:number,unwound:number}>, shape:object}} */
function placeSystems(params, total, random) {
  const shape = createShape(params, random);
  const density = createDensity(shape);
  const points = pickSpaced(sampleCandidates(density, params, random), total, params.packingStep).map(({ x, y }) => {
    const { core, total: sum } = density.at(x, y);
    return { x, y, height: random.gauss() * (0.5 + core / sum), radius: Math.hypot(x, y), angle: Math.atan2(y, x),
      unwound: density.unwound(x, y) };
  }).sort((a, b) => a.radius - b.radius);
  return { points, shape };
}

module.exports = { placeSystems };
