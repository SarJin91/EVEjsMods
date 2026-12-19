"use strict";

const ZONES = Object.freeze(["coreNull", "innerLow", "high", "outerLow", "outerNull"]);

const GROUPS = Object.freeze([
  Object.freeze({ key: "core", paramKey: "coreFactions", zones: Object.freeze(["coreNull"]), capitalZone: "coreNull" }),
  Object.freeze({ key: "empire", paramKey: "empireFactions", zones: Object.freeze(["innerLow", "high"]),
    capitalZone: "high" }),
  Object.freeze({ key: "pirate", paramKey: "pirateFactions", zones: Object.freeze(["outerLow", "outerNull"]),
    capitalZone: "outerNull" }),
]);

const DEFAULTS = Object.freeze({
  systemsPerFaction: 80,
  zoneMinJumps: 3,
  coreFactions: Object.freeze([500019]),
  empireFactions: Object.freeze([500001, 500002, 500003, 500004]),
  pirateFactions: Object.freeze([500010, 500011, 500012, 500020, 500025]),
  allowEnclaves: true,
  enclaveMinSystems: 5,
  enclaveSlackJumps: 2,
  sizeTolerance: 0.25,
  empireInnerLowShare: 0.25,
  pirateOuterLowShare: 0.4,
  centerCandidates: 48,
  minConstellationSize: 3,
  minStationSystems: 3,
  excludedRegionIds: Object.freeze([10000070]),
  knownSpaceMin: 30000000,
  knownSpaceMax: 30099999,
  securityHigh: Object.freeze([0.55, 1.0]),
  securityLow: Object.freeze([0.15, 0.4]),
  securityNull: Object.freeze([-0.1, -1.0]),
  tiers: 5,
  rebalancePasses: 2000,
});

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(text) {
  let h = 2166136261;
  for (const ch of String(text)) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function byNumber(a, b) {
  return a - b;
}

function bfs(sources, adjacency, allowed) {
  const dist = new Map();
  const queue = [];
  for (const s of sources) {
    if (allowed && !allowed.has(s)) continue;
    if (!dist.has(s)) {
      dist.set(s, 0);
      queue.push(s);
    }
  }
  for (let i = 0; i < queue.length; i += 1) {
    const cur = queue[i];
    const d = dist.get(cur);
    for (const n of adjacency.get(cur) || []) {
      if (dist.has(n) || (allowed && !allowed.has(n))) continue;
      dist.set(n, d + 1);
      queue.push(n);
    }
  }
  return dist;
}

function componentsOf(members, adjacency) {
  const seen = new Set();
  const out = [];
  for (const id of [...members].sort(byNumber)) {
    if (seen.has(id)) continue;
    const comp = [...bfs([id], adjacency, members).keys()].sort(byNumber);
    for (const k of comp) seen.add(k);
    out.push(comp);
  }
  return out.sort((a, b) => b.length - a.length || a[0] - b[0]);
}

function shuffled(items, rng) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function buildIndex(input, params) {
  const systems = new Map();
  for (const s of input.systems) {
    if (!s || !Number.isInteger(s.id)) continue;
    if (s.id < params.knownSpaceMin || s.id > params.knownSpaceMax) continue;
    if (params.excludedRegionIds.includes(s.regionId)) continue;
    systems.set(s.id, s);
  }
  const adjacency = new Map();
  for (const id of systems.keys()) adjacency.set(id, []);
  for (const g of input.gates) {
    if (!g || !systems.has(g.from) || !systems.has(g.to) || g.from === g.to) continue;
    const list = adjacency.get(g.from);
    if (!list.includes(g.to)) list.push(g.to);
    const back = adjacency.get(g.to);
    if (!back.includes(g.from)) back.push(g.from);
  }
  for (const list of adjacency.values()) list.sort(byNumber);

  const all = new Set(systems.keys());
  const comps = componentsOf(all, adjacency);
  const largest = new Set(comps.length > 0 ? comps[0] : []);

  const constellations = new Map();
  for (const id of [...largest].sort(byNumber)) {
    const c = systems.get(id).constellationId;
    if (!constellations.has(c)) constellations.set(c, []);
    constellations.get(c).push(id);
  }
  const constAdj = new Map();
  for (const c of constellations.keys()) constAdj.set(c, new Set());
  for (const id of largest) {
    const c = systems.get(id).constellationId;
    for (const n of adjacency.get(id)) {
      const nc = systems.get(n).constellationId;
      if (nc !== c && constellations.has(nc)) constAdj.get(c).add(nc);
    }
  }
  return { systems, adjacency, component: largest, constellations, constAdj };
}

function growGalaxy(index, startConst, target, rng) {
  const chosen = new Set([startConst]);
  let count = index.constellations.get(startConst).length;
  const depth = new Map([[startConst, 0]]);
  let frontier = [...index.constAdj.get(startConst)].sort(byNumber);
  for (const c of frontier) depth.set(c, 1);
  while (count < target && frontier.length > 0) {
    frontier.sort((a, b) => depth.get(a) - depth.get(b) || a - b);
    const best = depth.get(frontier[0]);
    const tier = frontier.filter((c) => depth.get(c) === best);
    const pick = tier[Math.floor(rng() * tier.length)];
    frontier = frontier.filter((c) => c !== pick);
    chosen.add(pick);
    count += index.constellations.get(pick).length;
    for (const n of [...index.constAdj.get(pick)].sort(byNumber)) {
      if (chosen.has(n) || depth.has(n)) continue;
      depth.set(n, depth.get(pick) + 1);
      frontier.push(n);
    }
  }
  const ids = new Set();
  for (const c of chosen) for (const id of index.constellations.get(c)) ids.add(id);
  return ids;
}

function cutLayers(layerCounts, cumulativeTargets, minWidth) {
  const cuts = [];
  let layer = 0;
  let cumulative = 0;
  const maxLayer = layerCounts.length - 1;
  const width = Math.max(1, Math.min(minWidth, Math.floor(layerCounts.length / cumulativeTargets.length)));
  for (let z = 0; z < cumulativeTargets.length - 1; z += 1) {
    const remainingZones = cumulativeTargets.length - 1 - z;
    let end = layer;
    cumulative += layerCounts[end];
    while (end + 1 < layer + width) {
      end += 1;
      cumulative += layerCounts[end];
    }
    while (end + 1 <= maxLayer - remainingZones * width
      && Math.abs(cumulative + layerCounts[end + 1] - cumulativeTargets[z]) < Math.abs(cumulative - cumulativeTargets[z])) {
      end += 1;
      cumulative += layerCounts[end];
    }
    cuts.push(end);
    layer = end + 1;
  }
  return cuts;
}

function allocateFactions(components, count) {
  const alloc = components.map(() => 0);
  for (let k = 0; k < count; k += 1) {
    let best = -1;
    for (let i = 0; i < components.length; i += 1) {
      if (alloc[i] >= components[i].length) continue;
      if (best < 0 || components[i].length / (alloc[i] + 1) > components[best].length / (alloc[best] + 1)) best = i;
    }
    if (best < 0) break;
    alloc[best] += 1;
  }
  return alloc;
}

function pickSeeds(candidates, count, distFrom, rng) {
  if (candidates.length === 0) return [];
  const seeds = [candidates[Math.floor(rng() * candidates.length)]];
  const minDist = new Map(candidates.map((id) => [id, Infinity]));
  while (seeds.length < count) {
    const last = distFrom(seeds[seeds.length - 1]);
    let best = null;
    let bestValue = -1;
    for (const id of candidates) {
      const d = Math.min(minDist.get(id), last.get(id) ?? Infinity);
      minDist.set(id, d);
      if (seeds.includes(id)) continue;
      if (d > bestValue || (d === bestValue && id < best)) {
        best = id;
        bestValue = d;
      }
    }
    if (best === null) break;
    seeds.push(best);
  }
  return seeds;
}

function growTerritories(factions, seeds, members, adjacency, owner, size) {
  const quota = Math.ceil(members.size / factions.length);
  const frontier = new Map();
  factions.forEach((f, i) => {
    owner.set(seeds[i], f);
    size.set(f, (size.get(f) || 0) + 1);
    frontier.set(f, (adjacency.get(seeds[i]) || []).filter((n) => members.has(n)));
  });
  const grown = new Map(factions.map((f) => [f, 1]));
  let grew = true;
  let round = 0;
  while (grew) {
    grew = false;
    for (let k = 0; k < factions.length; k += 1) {
      const f = factions[(k + round) % factions.length];
      if (grown.get(f) >= quota) continue;
      const queue = frontier.get(f);
      while (queue.length > 0) {
        const next = queue.shift();
        if (owner.has(next)) continue;
        owner.set(next, f);
        size.set(f, size.get(f) + 1);
        grown.set(f, grown.get(f) + 1);
        for (const n of adjacency.get(next) || []) if (members.has(n) && !owner.has(n)) queue.push(n);
        grew = true;
        break;
      }
    }
    round += 1;
  }
  const queue = [...members].filter((id) => owner.has(id)).sort(byNumber);
  for (let i = 0; i < queue.length; i += 1) {
    const cur = queue[i];
    for (const n of adjacency.get(cur) || []) {
      if (!members.has(n) || owner.has(n)) continue;
      const f = owner.get(cur);
      owner.set(n, f);
      size.set(f, size.get(f) + 1);
      queue.push(n);
    }
  }
}

function reachableCount(owner, faction, removed, capital, adjacency) {
  const seen = new Set([capital]);
  const queue = [capital];
  for (let i = 0; i < queue.length; i += 1) {
    for (const n of adjacency.get(queue[i]) || []) {
      if (seen.has(n) || n === removed || owner.get(n) !== faction) continue;
      seen.add(n);
      queue.push(n);
    }
  }
  return seen.size;
}

function rebalance(home, owner, size, capitalOf, adjacency, passes) {
  const factions = new Set(home.factions);
  const movable = new Set(home.members);
  const frozen = new Set(home.factions.map((f) => capitalOf.get(f)));
  const order = [...home.members].sort(byNumber);
  for (let pass = 0; pass < passes; pass += 1) {
    let move = null;
    for (const id of order) {
      if (frozen.has(id)) continue;
      const from = owner.get(id);
      if (!factions.has(from)) continue;
      for (const n of adjacency.get(id) || []) {
        if (!movable.has(n)) continue;
        const to = owner.get(n);
        if (to === from || !factions.has(to)) continue;
        const diff = size.get(from) - size.get(to);
        if (diff > 1 && (move === null || diff > move.diff)) move = { id, from, to, diff };
      }
    }
    if (move === null) return;
    const capital = capitalOf.get(move.from);
    if (reachableCount(owner, move.from, move.id, capital, adjacency)
      !== reachableCount(owner, move.from, null, capital, adjacency) - 1) {
      frozen.add(move.id);
      continue;
    }
    owner.set(move.id, move.to);
    size.set(move.from, size.get(move.from) - 1);
    size.set(move.to, size.get(move.to) + 1);
  }
}

function smallestOf(factions, size) {
  return [...factions].sort((a, b) => size.get(a) - size.get(b) || a - b)[0];
}

function nearestOwner(pocket, adjacency, owner, size, accept, slack) {
  const dist = new Map(pocket.map((id) => [id, 0]));
  let frontier = [...pocket];
  const found = new Set();
  let firstHit = null;
  for (let step = 1; frontier.length > 0; step += 1) {
    if (firstHit !== null && step > firstHit + slack) break;
    const next = [];
    for (const cur of frontier) {
      for (const n of adjacency.get(cur) || []) {
        if (dist.has(n)) continue;
        dist.set(n, step);
        const f = owner.get(n);
        if (f !== undefined && accept(f)) found.add(f);
        next.push(n);
      }
    }
    if (firstHit === null && found.size > 0) firstHit = step;
    frontier = next.sort(byNumber);
  }
  return found.size === 0 ? null : smallestOf(found, size);
}

function adjacentOwner(pocket, adjacency, owner, size) {
  const members = new Set(pocket);
  const found = new Set();
  for (const id of pocket) {
    for (const n of adjacency.get(id) || []) {
      if (members.has(n)) continue;
      const f = owner.get(n);
      if (f !== undefined) found.add(f);
    }
  }
  return found.size === 0 ? null : smallestOf(found, size);
}

function assignPockets(pockets, adjacency, owner, size, groupOf, params) {
  const give = (pocket, f) => {
    for (const id of pocket) owner.set(id, f);
    size.set(f, size.get(f) + pocket.length);
  };
  let pending = [];
  for (const pocket of pockets) {
    if (params.allowEnclaves !== true || pocket.members.length < params.enclaveMinSystems) {
      pending.push(pocket);
      continue;
    }
    const f = nearestOwner(pocket.members, adjacency, owner, size, (x) => groupOf.get(x) === pocket.group,
      params.enclaveSlackJumps);
    if (f === null) pending.push(pocket);
    else give(pocket.members, f);
  }
  while (pending.length > 0) {
    const waiting = [];
    for (const pocket of pending) {
      const f = adjacentOwner(pocket.members, adjacency, owner, size);
      if (f === null) waiting.push(pocket);
      else give(pocket.members, f);
    }
    if (waiting.length === pending.length) break;
    pending = waiting;
  }
  for (const { members } of pending) {
    const f = nearestOwner(members, adjacency, owner, size, () => true, 0);
    if (f !== null) give(members, f);
  }
}

function territoryOf(owner, faction) {
  const out = [];
  for (const [id, f] of owner) if (f === faction) out.push(id);
  return out.sort(byNumber);
}

function chooseCapital(group, territory, zone, adjacency, hasStation, centerDist) {
  if (group.key === "core") {
    return [...territory].sort((a, b) => centerDist.get(a) - centerDist.get(b)
      || Number(hasStation(b)) - Number(hasStation(a)) || a - b)[0];
  }
  const inZone = territory.filter((id) => zone.get(id) === group.capitalZone);
  const pools = [inZone.filter(hasStation), inZone, territory.filter(hasStation), territory];
  const candidates = pools.find((p) => p.length > 0);
  const members = new Set(territory);
  let best = null;
  let bestKey = null;
  for (const id of candidates) {
    const d = bfs([id], adjacency, members);
    const key = [members.size - d.size, Math.max(...d.values())];
    if (bestKey === null || key[0] < bestKey[0] || (key[0] === bestKey[0] && key[1] < bestKey[1])) {
      best = id;
      bestKey = key;
    }
  }
  return best;
}

function lerp(range, t) {
  return range[0] + (range[1] - range[0]) * t;
}

function securityFor(zone, strength, params) {
  if (zone === "high") return lerp(params.securityHigh, strength);
  if (zone === "innerLow" || zone === "outerLow") return lerp(params.securityLow, strength);
  return lerp(params.securityNull, strength);
}

function zoneTargetsOf(params) {
  const spf = params.systemsPerFaction;
  return {
    coreNull: spf * params.coreFactions.length,
    innerLow: spf * params.empireFactions.length * params.empireInnerLowShare,
    high: spf * params.empireFactions.length * (1 - params.empireInnerLowShare),
    outerLow: spf * params.pirateFactions.length * params.pirateOuterLowShare,
    outerNull: spf * params.pirateFactions.length * (1 - params.pirateOuterLowShare),
  };
}

function buildOnce(index, input, params, startConst) {
  const rng = mulberry32(hashSeed(`${input.seed}:layout:${startConst}`));
  const factionCount = GROUPS.reduce((n, g) => n + params[g.paramKey].length, 0);
  const total = params.systemsPerFaction * factionCount;
  const grown = growGalaxy(index, startConst, total, rng);
  const centerSystems = index.constellations.get(startConst);
  const grownAdj = new Map();
  for (const id of grown) grownAdj.set(id, index.adjacency.get(id).filter((n) => grown.has(n)));
  const ids = new Set(bfs(centerSystems, grownAdj).keys());
  const adjacency = new Map();
  for (const id of [...ids].sort(byNumber)) adjacency.set(id, grownAdj.get(id).filter((n) => ids.has(n)));
  const centerDist = bfs(centerSystems, adjacency);

  const maxLayer = Math.max(...centerDist.values());
  const layerCounts = new Array(maxLayer + 1).fill(0);
  for (const d of centerDist.values()) layerCounts[d] += 1;
  if (layerCounts.length < ZONES.length) return null;
  const targets = zoneTargetsOf(params);
  const scale = ids.size / total;
  const cumulativeTargets = [];
  let acc = 0;
  for (const z of ZONES) {
    acc += targets[z] * scale;
    cumulativeTargets.push(acc);
  }
  const cuts = cutLayers(layerCounts, cumulativeTargets, params.zoneMinJumps);
  const zoneOfLayer = (d) => {
    for (let z = 0; z < cuts.length; z += 1) if (d <= cuts[z]) return ZONES[z];
    return ZONES[ZONES.length - 1];
  };
  const zone = new Map();
  for (const [id, d] of centerDist) zone.set(id, zoneOfLayer(d));

  const hasStation = (id) => (input.stationCounts.get(id) || 0) > 0;
  const owner = new Map();
  const size = new Map();
  const capitalOf = new Map();
  const groupOf = new Map();
  const homes = [];
  const pockets = [];
  for (const group of GROUPS) {
    const factions = shuffled(params[group.paramKey], rng);
    for (const f of factions) {
      groupOf.set(f, group.key);
      size.set(f, 0);
    }
    const eligible = new Set([...ids].filter((id) => group.zones.includes(zone.get(id))));
    if (eligible.size < factions.length) return null;
    const components = componentsOf(eligible, adjacency);
    const alloc = allocateFactions(components, factions.length);
    let next = 0;
    components.forEach((members, i) => {
      if (alloc[i] === 0) {
        pockets.push({ group: group.key, members });
        return;
      }
      const set = new Set(members);
      const own = factions.slice(next, next + alloc[i]);
      next += alloc[i];
      const inZone = members.filter((id) => zone.get(id) === group.capitalZone);
      const pools = [inZone.filter(hasStation), inZone, members.filter(hasStation), members];
      const candidates = pools.find((p) => p.length >= own.length) || members;
      const distFrom = (id) => bfs([id], adjacency, set);
      const seeds = pickSeeds(candidates, own.length, distFrom, rng);
      if (seeds.length < own.length) return;
      growTerritories(own, seeds, set, adjacency, owner, size);
      own.forEach((f, k) => capitalOf.set(f, seeds[k]));
      homes.push({ group, factions: own, members });
    });
    if (next < factions.length) return null;
  }

  assignPockets(pockets, adjacency, owner, size, groupOf, params);
  for (const home of homes) rebalance(home, owner, size, capitalOf, adjacency, params.rebalancePasses);

  const capitalsByFaction = new Map();
  for (const home of homes) {
    for (const f of home.factions) {
      capitalsByFaction.set(f, chooseCapital(home.group, territoryOf(owner, f), zone, adjacency, hasStation,
        centerDist));
    }
  }

  const distCache = new Map();
  const distFrom = (id) => {
    if (!distCache.has(id)) distCache.set(id, bfs([id], adjacency));
    return distCache.get(id);
  };
  const maxDistByFaction = new Map();
  for (const id of ids) {
    const f = owner.get(id);
    if (f === undefined) continue;
    const d = distFrom(capitalsByFaction.get(f)).get(id);
    maxDistByFaction.set(f, Math.max(maxDistByFaction.get(f) || 0, d));
  }
  const result = [];
  for (const id of [...ids].sort(byNumber)) {
    const f = owner.has(id) ? owner.get(id) : null;
    const capital = f === null ? null : capitalsByFaction.get(f);
    const dCap = capital === null ? null : distFrom(capital).get(id);
    const maxD = f === null ? 1 : maxDistByFaction.get(f) || 1;
    const strength = dCap === null ? 0 : Math.round((1 - dCap / (maxD + 1)) * 1000) / 1000;
    const z = zone.get(id);
    result.push({
      id, zone: z, factionId: f, capital: capital === id, distCenter: centerDist.get(id), distCapital: dCap,
      strength, tier: 1 + Math.min(params.tiers - 1, Math.floor(strength * params.tiers)),
      security: Math.round(securityFor(z, strength, params) * 100) / 100,
    });
  }
  return { ids, adjacency, result, capitalsByFaction, cuts, layerCounts, startConst, zoneTargets: targets };
}

function zoneWidthsOf(cuts, layerCount) {
  const ends = [...cuts, layerCount - 1];
  return ends.map((end, i) => end - (i === 0 ? -1 : ends[i - 1]));
}

function factionSizes(built) {
  const out = {};
  for (const r of built.result) if (r.factionId !== null) out[r.factionId] = (out[r.factionId] || 0) + 1;
  return out;
}

function factionComponents(built) {
  const byFaction = new Map();
  for (const r of built.result) {
    if (r.factionId === null) continue;
    if (!byFaction.has(r.factionId)) byFaction.set(r.factionId, new Set());
    byFaction.get(r.factionId).add(r.id);
  }
  const out = {};
  for (const [f, members] of byFaction) out[f] = componentsOf(members, built.adjacency).length;
  return out;
}

function score(built, input, params) {
  const byFaction = new Map();
  for (const r of built.result) {
    if (r.factionId === null) continue;
    const s = byFaction.get(r.factionId) || { systems: 0, stationSystems: 0 };
    s.systems += 1;
    if ((input.stationCounts.get(r.id) || 0) > 0) s.stationSystems += 1;
    byFaction.set(r.factionId, s);
  }
  let value = 0;
  for (const s of byFaction.values()) {
    value += Math.min(s.stationSystems, 8) - (s.stationSystems < params.minStationSystems ? 20 : 0);
  }
  for (const cap of built.capitalsByFaction.values()) if ((input.stationCounts.get(cap) || 0) > 0) value += 5;
  const unowned = built.result.filter((r) => r.factionId === null).length;
  const zoneSize = {};
  for (const r of built.result) zoneSize[r.zone] = (zoneSize[r.zone] || 0) + 1;
  let deviation = 0;
  for (const [z, target] of Object.entries(built.zoneTargets)) deviation += Math.abs((zoneSize[z] || 0) - target);
  const fragments = Object.values(factionComponents(built)).reduce((a, n) => a + n - 1, 0);
  const mean = built.result.length / Math.max(1, byFaction.size);
  let spread = 0;
  for (const s of byFaction.values()) {
    const dev = Math.abs(s.systems - mean) / mean;
    spread += dev * 10 + (dev > params.sizeTolerance ? 50 : 0);
  }
  const narrow = zoneWidthsOf(built.cuts, built.layerCounts.length)
    .reduce((n, w) => n + Math.max(0, params.zoneMinJumps - w), 0);
  return value - unowned - deviation / 5 - fragments * 3 - spread - narrow * 30;
}

function paramsValid(params) {
  const lists = GROUPS.map((g) => params[g.paramKey]);
  if (lists.some((l) => !Array.isArray(l) || l.length === 0 || !l.every((f) => Number.isInteger(f) && f > 0))) {
    return false;
  }
  const all = lists.flat();
  if (new Set(all).size !== all.length) return false;
  return Number.isInteger(params.systemsPerFaction) && params.systemsPerFaction > 0;
}

/**
 * @param {{seed:string|number, systems:Array<{id:number, regionId:number, constellationId:number}>,
 *   gates:Array<{from:number, to:number}>, stationCounts:Map<number,number>, params?:object}} input
 * @returns {{ok:true, seed:string|number, params:object, centerConstellation:number,
 *   systems:Array<{id:number, zone:string, factionId:number|null, capital:boolean, distCenter:number,
 *   distCapital:number|null, strength:number, tier:number, security:number}>,
 *   capitals:Object<string,number>, borderGates:number}|{ok:false, reason:string}}
 */
function generateGalaxy(input) {
  if (!input || !Array.isArray(input.systems) || !Array.isArray(input.gates)
    || !(input.stationCounts instanceof Map)) {
    return { ok: false, reason: "NO_LAYOUT" };
  }
  const params = { ...DEFAULTS, ...(input.params || {}) };
  if (!paramsValid(params)) return { ok: false, reason: "NO_LAYOUT" };
  const index = buildIndex(input, params);
  const factionCount = GROUPS.reduce((n, g) => n + params[g.paramKey].length, 0);
  const eligibleConsts = [...index.constellations.keys()]
    .filter((c) => index.constellations.get(c).length >= params.minConstellationSize)
    .sort(byNumber);
  if (eligibleConsts.length === 0 || index.component.size < params.systemsPerFaction * factionCount) {
    return { ok: false, reason: "GRAPH_TOO_SMALL" };
  }
  const rng = mulberry32(hashSeed(`${input.seed}:centers`));
  let best = null;
  let bestScore = -Infinity;
  let tried = 0;
  for (let i = 0; i < params.centerCandidates; i += 1) {
    const start = eligibleConsts[Math.floor(rng() * eligibleConsts.length)];
    const built = buildOnce(index, input, params, start);
    if (built === null) continue;
    tried += 1;
    const s = score(built, input, params);
    if (s > bestScore) {
      best = built;
      bestScore = s;
    }
  }
  if (best === null) return { ok: false, reason: "NO_LAYOUT" };
  let borderGates = 0;
  for (const id of best.ids) for (const n of index.adjacency.get(id)) if (!best.ids.has(n)) borderGates += 1;
  return {
    ok: true,
    seed: input.seed,
    params,
    centerConstellation: best.startConst,
    layers: best.layerCounts,
    cuts: best.cuts,
    zoneWidths: Object.fromEntries(zoneWidthsOf(best.cuts, best.layerCounts.length).map((w, i) => [ZONES[i], w])),
    capitals: Object.fromEntries(best.capitalsByFaction),
    systems: best.result,
    edges: [...best.ids].sort(byNumber).flatMap((id) => best.adjacency.get(id).filter((n) => n > id)
      .map((n) => [id, n])),
    borderGates,
    factionSizes: factionSizes(best),
    factionComponents: factionComponents(best),
    score: Math.round(bestScore * 1000) / 1000,
    candidates: tried,
  };
}

module.exports = { ZONES, GROUPS, DEFAULTS, generateGalaxy, mulberry32, hashSeed, bfs };
