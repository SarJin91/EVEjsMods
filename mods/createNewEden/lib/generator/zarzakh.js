"use strict";

const { createRandom } = require("./random");
const { ANGLE, DISTANCE } = require("./pochven");
const { ZONE_CLASS } = require("./skins");

const KINDS = Object.freeze(["low", "null"]);
const PER_KIND = 2;

/** Point of Zarzakh next to the disk, opposite to Pochven, in radius units. */
function placeZarzakh() {
  const angle = ANGLE + Math.PI;
  return { x: DISTANCE * Math.cos(angle), y: DISTANCE * Math.sin(angle) };
}

function pickTwo(candidates) {
  const [first, ...rest] = candidates;
  if (!first) return [];
  const second = rest.find((candidate) => candidate.factionId !== first.factionId) || rest[0];
  return second ? [first, second] : [first];
}

/**
 * Picks two low-sec and two null-sec systems that are not capitals and still have a free real stargate.
 * @param {{ seed:string, systems:Array<{id:number, zone:string, factionId:number, capital:boolean}>,
 *   links:Array<{gateA:number, gateB:number}>, realOf:(id:number)=>{gates:number[]}, zarzakh:{gates:number[]} }} input
 * @returns {{ok:true, links:Array<{gate:number, system:number, systemGate:number}>}|{ok:false, detail:string}}
 */
function linkZarzakh({ seed, systems, links, realOf, zarzakh }) {
  const used = new Set(links.flatMap(({ gateA, gateB }) => [gateA, gateB]));
  const candidates = systems.filter((system) => !system.capital && KINDS.includes(ZONE_CLASS[system.zone]))
    .map((system) => ({ ...system, kind: ZONE_CLASS[system.zone],
      spare: realOf(system.id).gates.find((gate) => !used.has(gate)) }))
    .filter((candidate) => candidate.spare !== undefined)
    .sort((a, b) => a.id - b.id);
  const shuffled = createRandom(`${seed}:zarzakh`).shuffle(candidates);
  const picked = [];
  for (const kind of KINDS) {
    const chosen = pickTwo(shuffled.filter((candidate) => candidate.kind === kind));
    if (chosen.length < PER_KIND) {
      return { ok: false, detail: `no free ${kind}-sec stargate is left for Zarzakh; try another seed` };
    }
    picked.push(...chosen);
  }
  const gates = [...zarzakh.gates].sort((a, b) => a - b);
  return { ok: true, links: picked.map((system, index) => ({ gate: gates[index], system: system.id,
    systemGate: system.spare })) };
}

module.exports = { linkZarzakh, placeZarzakh };
