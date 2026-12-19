"use strict";

const DISTANCE = 1.24;
const SIZE = 0.13;
const ANGLE = -Math.PI / 4;

function findLoop(neighbors) {
  const [start] = neighbors.keys();
  const path = [start];
  const used = new Set(path);
  const walk = () => {
    const options = neighbors.get(path.at(-1));
    if (path.length === neighbors.size) return options.includes(start);
    for (const next of options) {
      if (used.has(next)) continue;
      used.add(next);
      path.push(next);
      if (walk()) return true;
      path.pop();
      used.delete(next);
    }
    return false;
  };
  return walk() ? path : [...neighbors.keys()];
}

/** Puts the systems of Pochven on a triangle next to the disk, in the order of their own stargate loop. */
function placePochven(universe) {
  const neighbors = new Map(universe.pochven.systems.map((system) => [system.id, []]));
  if (neighbors.size === 0) return [];
  for (const [a, b] of universe.pochven.links) {
    neighbors.get(a).push(b);
    neighbors.get(b).push(a);
  }
  const corners = [0, 1, 2].map((corner) => {
    const turn = ANGLE + (corner * 2 * Math.PI) / 3;
    return { x: DISTANCE * Math.cos(ANGLE) + SIZE * Math.cos(turn), y: DISTANCE * Math.sin(ANGLE) + SIZE * Math.sin(turn) };
  });
  return findLoop(neighbors).map((id, position, loop) => {
    const place = (position / loop.length) * corners.length;
    const side = Math.floor(place);
    const from = corners[side];
    const to = corners[(side + 1) % corners.length];
    return { id, x: from.x + (to.x - from.x) * (place - side), y: from.y + (to.y - from.y) * (place - side) };
  });
}

module.exports = { ANGLE, DISTANCE, placePochven };
