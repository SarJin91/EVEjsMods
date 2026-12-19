"use strict";

const { bfs } = require("../ai/bfs");
const { createRng, deriveSeed } = require("../../util/rng");
const { CAPITAL_HULL_GROUPS } = require("../../fleets/schema");

const HEAVY_HULL_GROUPS = Object.freeze(["cruiser", "battlecruiser", "battleship", "logistics", "ewar"]);
const SLOT = Object.freeze({
  HQ_GARRISON: "HQ_GARRISON",
  INVASION: "INVASION",
  STATION_GARRISON: "STATION_GARRISON",
  GATE_GARRISON: "GATE_GARRISON",
  PATROL: "PATROL",
});
const ROLE_OF_SLOT = Object.freeze({
  HQ_GARRISON: "garrison",
  INVASION: "invasion",
  STATION_GARRISON: "garrison",
  GATE_GARRISON: "garrison",
  PATROL: "patrol",
});
const TEMPLATE_OF_SLOT = Object.freeze({
  HQ_GARRISON: "garrison",
  INVASION: "invasion",
  STATION_GARRISON: "garrison",
  GATE_GARRISON: "garrison",
  PATROL: "garrison",
});
const TEMPLATE_CHAINS = Object.freeze({
  garrison: Object.freeze([["calibratedBattleshipTemplates", "garrison"], ["templates", "garrison"],
    ["templates", "invasion"]]),
  invasion: Object.freeze([["battleshipTemplates", "invasion"], ["templates", "invasion"]]),
});
const INT_PARAMS = Object.freeze(["invasionFleets", "stationGarrisons", "gateGarrisons", "patrolFleets",
  "maxJumpsFromCapital", "compositionScale", "capitalsPerFaction", "maxUpkeepIncomePermille",
  "fleetUpkeepPermillePerDay", "baseIncomeIskPerDay", "incomeIskPerStationPerDay", "costPerShipPermille",
  "incomePerStation", "maxBfsSystems", "maxShipsPerFleet", "maxCompositionEntries"]);
const LIST_PARAMS = Object.freeze(["kinds", "capitalKinds", "capitalClasses"]);
const PERMILLE = 1000;
const PATROL_MIN_JUMPS = 2;

const isNonNegInt = (v) => Number.isSafeInteger(v) && v >= 0;
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function listOf(value) {
  const raw = Array.isArray(value) ? value : (typeof value === "string" ? value.split(",") : null);
  if (raw === null) return null;
  const out = [];
  for (const item of raw) {
    if (typeof item !== "string") return null;
    const name = item.trim();
    if (name !== "" && name !== "none" && !out.includes(name)) out.push(name);
  }
  return out;
}

function compareStationIds(a, b) {
  const x = String(a);
  const y = String(b);
  const digits = /^\d+$/;
  if (digits.test(x) && digits.test(y) && x.length !== y.length) return x.length - y.length;
  return x < y ? -1 : (x > y ? 1 : 0);
}

function readParams(P) {
  if (!isObject(P)) return { ok: false, reason: "INVALID_PARAMS", detail: "P" };
  const out = {};
  for (const key of INT_PARAMS) {
    if (!isNonNegInt(P[key])) return { ok: false, reason: "INVALID_PARAMS", detail: key };
    out[key] = P[key];
  }
  for (const key of LIST_PARAMS) {
    const list = listOf(P[key]);
    if (list === null) return { ok: false, reason: "INVALID_PARAMS", detail: key };
    out[key] = list;
  }
  if (out.compositionScale < 1) return { ok: false, reason: "INVALID_PARAMS", detail: "compositionScale" };
  return { ok: true, params: out };
}

function heavyTemplateOf(doctrine, role) {
  const chain = TEMPLATE_CHAINS[role];
  if (!chain || !isObject(doctrine)) return { ok: false, reason: "NO_HEAVY_TEMPLATE" };
  for (const [field, name] of chain) {
    const group = doctrine[field];
    const template = isObject(group) ? group[name] : undefined;
    if (!Array.isArray(template) || template.length === 0) continue;
    const valid = template.every((e) => isObject(e) && typeof e.hullGroup === "string"
      && Number.isSafeInteger(e.count) && e.count > 0);
    if (!valid || !template.some((e) => HEAVY_HULL_GROUPS.includes(e.hullGroup))) {
      return { ok: false, reason: "NO_HEAVY_TEMPLATE" };
    }
    return { ok: true, template: template.map((e) => ({ hullGroup: e.hullGroup, count: e.count })) };
  }
  return { ok: false, reason: "NO_HEAVY_TEMPLATE" };
}

function scaledComposition(template, p) {
  if (template.length > p.maxCompositionEntries) return null;
  const base = template.reduce((sum, e) => sum + e.count, 0);
  if (base < 1 || base > p.maxShipsPerFleet) return null;
  const scale = Math.min(p.compositionScale, Math.floor(p.maxShipsPerFleet / base));
  return template.map((e) => ({ hullGroup: e.hullGroup, count: e.count * scale }));
}

const shipsOf = (composition) => composition.reduce((sum, e) => sum + e.count, 0);

function valueOfComposition(composition, valueOf) {
  let total = 0;
  for (const e of composition) {
    const v = typeof valueOf === "function" ? valueOf(e.hullGroup) : null;
    if (Number.isFinite(v) && v > 0) total += v * e.count;
  }
  return total;
}

function stationSystemsOf(input) {
  const stations = Array.isArray(input.stations) ? input.stations.filter((s) => isObject(s)
    && Number.isSafeInteger(s.systemId)) : [];
  const sorted = [...stations].sort((a, b) => compareStationIds(a.stationId, b.stationId));
  const out = [];
  for (const s of sorted) if (s.systemId !== input.hqSystemId && !out.includes(s.systemId)) out.push(s.systemId);
  return out;
}

function gateSystemsOf(input) {
  const list = typeof input.neighbors === "function" ? input.neighbors(input.hqSystemId) : null;
  if (!Array.isArray(list)) return [];
  const out = [...new Set(list.filter((id) => Number.isSafeInteger(id) && id !== input.hqSystemId
    && input.controllerOf(id) === input.factionId))];
  return out.sort((a, b) => a - b);
}

function patrolSystemsOf(input, p) {
  if (typeof input.neighbors !== "function") return [];
  const reach = bfs([input.hqSystemId], input.neighbors, { maxJumps: p.maxJumpsFromCapital,
    maxSystems: p.maxBfsSystems });
  const ids = [...reach.keys()].filter((id) => reach.get(id) >= PATROL_MIN_JUMPS
    && input.controllerOf(id) === input.factionId).sort((a, b) => a - b);
  const rng = createRng(deriveSeed(input.worldSeed, "startForces", String(input.factionId)));
  const keyed = ids.map((id) => ({ id, dist: reach.get(id), r: rng.nextUint32() }));
  keyed.sort((a, b) => (a.dist - b.dist) || (a.r - b.r) || (a.id - b.id));
  return keyed.map((k) => k.id);
}

function capitalPicks(input, p) {
  if (!p.capitalKinds.includes(input.kind) || p.capitalsPerFaction < 1) return [];
  const owned = isObject(input.capitalClasses) ? input.capitalClasses : {};
  const classes = p.capitalClasses.filter((cls) => CAPITAL_HULL_GROUPS.includes(cls)
    && Number.isSafeInteger(owned[cls]) && owned[cls] > 0);
  if (classes.length === 0) return [];
  const picks = [];
  for (let i = 0; i < p.capitalsPerFaction; i += 1) picks.push(classes[i % classes.length]);
  return picks;
}

function addCapitals(fleet, picks, owned, p) {
  for (const cls of picks) {
    if (fleet.ships + 1 > p.maxShipsPerFleet) break;
    const entry = fleet.composition.find((e) => e.hullGroup === cls && e.typeId === owned[cls]);
    if (entry) {
      entry.count += 1;
    } else {
      if (fleet.composition.length + 1 > p.maxCompositionEntries) break;
      fleet.composition.push({ hullGroup: cls, typeId: owned[cls], count: 1 });
    }
    fleet.ships += 1;
  }
}

const isCapitalEntry = (e) => CAPITAL_HULL_GROUPS.includes(e.hullGroup);

function budgetFits(fleets, P, ctx) {
  const stations = isNonNegInt(ctx.stations) ? ctx.stations : 0;
  let value = 0;
  let ships = 0;
  for (const f of fleets) {
    value += valueOfComposition(f.composition, ctx.valueOf);
    ships += shipsOf(f.composition);
  }
  const upkeepIsk = Math.floor(value * P.fleetUpkeepPermillePerDay / PERMILLE);
  const iskLimit = Math.floor((P.baseIncomeIskPerDay + stations * P.incomeIskPerStationPerDay)
    * P.maxUpkeepIncomePermille / PERMILLE);
  const units = Math.floor(ships * P.costPerShipPermille / PERMILLE);
  const unitLimit = Math.floor(P.incomePerStation * stations * P.maxUpkeepIncomePermille / PERMILLE);
  return upkeepIsk <= iskLimit && units <= unitLimit;
}

function dropLastCapital(fleets) {
  for (let i = fleets.length - 1; i >= 0; i -= 1) {
    const caps = fleets[i].composition.filter(isCapitalEntry);
    if (caps.length === 0) continue;
    const top = Math.max(...caps.map((e) => e.count));
    const entry = caps.filter((e) => e.count === top).pop();
    entry.count -= 1;
    if (entry.count === 0) fleets[i].composition.splice(fleets[i].composition.indexOf(entry), 1);
    return true;
  }
  return false;
}

function trimForUpkeep(fleets, P, ctx) {
  const c = isObject(ctx) ? ctx : {};
  const out = (Array.isArray(fleets) ? fleets : []).map((f) => ({ ...f,
    composition: f.composition.map((e) => ({ ...e })) }));
  const skipped = [];
  let trimmed = 0;
  while (out.length > 0 && !budgetFits(out, P, c)) {
    if (!dropLastCapital(out)) {
      skipped.push({ slot: out.pop().slot, reason: "UPKEEP_TRIM" });
    }
    trimmed += 1;
  }
  for (const f of out) {
    f.ships = shipsOf(f.composition);
    f.valueIsk = valueOfComposition(f.composition, c.valueOf);
  }
  return { fleets: out, skipped, trimmed };
}

function validInput(input) {
  return isObject(input) && Number.isSafeInteger(input.factionId) && typeof input.kind === "string"
    && Number.isSafeInteger(input.worldSeed) && typeof input.controllerOf === "function"
    && (input.hqSystemId === null || input.hqSystemId === undefined || Number.isSafeInteger(input.hqSystemId));
}

function planStartForces(input, P) {
  if (!validInput(input)) return { ok: false, reason: "INVALID_INPUT" };
  const read = readParams(P);
  if (!read.ok) return read;
  const p = read.params;
  if (!p.kinds.includes(input.kind)) {
    return { ok: true, fleets: [], skipped: [{ slot: SLOT.HQ_GARRISON, reason: "KIND_EXCLUDED" }], trimmed: 0 };
  }
  if (input.hqSystemId === null || input.hqSystemId === undefined) {
    return { ok: true, fleets: [], skipped: [{ slot: SLOT.HQ_GARRISON, reason: "NO_HQ" }], trimmed: 0 };
  }
  const hq = input.hqSystemId;
  const stationSystems = stationSystemsOf(input);
  const slots = [
    { slot: SLOT.HQ_GARRISON, count: 1, candidates: [hq] },
    { slot: SLOT.INVASION, count: p.invasionFleets, candidates: [hq, ...stationSystems] },
    { slot: SLOT.STATION_GARRISON, count: p.stationGarrisons * stationSystems.length, candidates: stationSystems },
    { slot: SLOT.GATE_GARRISON, count: p.gateGarrisons, candidates: gateSystemsOf(input) },
    { slot: SLOT.PATROL, count: p.patrolFleets, candidates: patrolSystemsOf(input, p) },
  ];
  const templates = {};
  const fleets = [];
  const skipped = [];
  const used = new Set();
  for (const s of slots) {
    const role = ROLE_OF_SLOT[s.slot];
    const templateName = TEMPLATE_OF_SLOT[s.slot];
    if (!templates[templateName]) templates[templateName] = heavyTemplateOf(input.doctrine, templateName);
    for (let i = 0; i < s.count; i += 1) {
      const t = templates[templateName];
      if (!t.ok) {
        skipped.push({ slot: s.slot, reason: t.reason });
        continue;
      }
      const systemId = s.candidates.find((id) => !used.has(`${role}:${id}`));
      if (systemId === undefined) {
        skipped.push({ slot: s.slot, reason: "NO_SYSTEM" });
        continue;
      }
      const composition = scaledComposition(t.template, p);
      if (composition === null) {
        skipped.push({ slot: s.slot, reason: "SHIP_LIMIT" });
        continue;
      }
      used.add(`${role}:${systemId}`);
      fleets.push({ slot: s.slot, role, systemId, composition, ships: shipsOf(composition), valueIsk: 0 });
    }
  }
  const hqFleet = fleets.find((f) => f.slot === SLOT.HQ_GARRISON);
  if (hqFleet) addCapitals(hqFleet, capitalPicks(input, p), input.capitalClasses, p);
  const stationCount = Array.isArray(input.stations) ? input.stations.length : 0;
  const trim = trimForUpkeep(fleets, p, { stations: stationCount, valueOf: input.valueOf });
  return { ok: true, fleets: trim.fleets, skipped: [...skipped, ...trim.skipped], trimmed: trim.trimmed };
}

module.exports = { HEAVY_HULL_GROUPS, SLOT, planStartForces, heavyTemplateOf, trimForUpkeep };
