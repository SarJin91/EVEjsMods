"use strict";

const { deterministicUnit } = require("../../util/rng");
const { TRAFFIC_METRICS } = require("../schema");
const { HAULER_CARGO_STAGES, HAULER_CARGO } = require("../data/haulerCargo");
const { createCargoBudget } = require("./cargoBudget");
const { ORE_BAND_FAMILIES, MINERAL_MIX } = require("../../economy/prices/catalog");
const { ORE_TYPES } = require("../../economy/data/oreTypes");

const PERMILLE = 1000;
const MINERAL_PREFIX = "min:";
const ORE_PREFIX = "ore:";
const ORE_FAMILY_OF = new Map(Object.values(ORE_TYPES).map((o) => [o.typeId, o.family]));
const MINERAL_KEYS = new Set(MINERAL_MIX.parts.map((p) => p.itemKey));
const MAX_DETAIL = 120;
const CARGO_ROLES = Object.freeze(["HAULER", "UNDOCK"]);
const STAGE = Object.freeze({ INBOUND: "INBOUND", TRANSIT: "TRANSIT", OUTBOUND: "OUTBOUND" });
const DEFAULT_TABLE = Object.freeze({ stages: HAULER_CARGO_STAGES, rows: HAULER_CARGO });

function messageOf(err) {
  return String((err && err.message) || err).slice(0, MAX_DETAIL);
}

function stageOf(ship) {
  if (!ship || typeof ship !== "object") return null;
  if (Number.isSafeInteger(ship.startStationId) && ship.startStationId > 0) return STAGE.OUTBOUND;
  const kind = ship.target && typeof ship.target === "object" ? ship.target.kind : null;
  if (kind === "station") return STAGE.INBOUND;
  if (kind === "stargate") return STAGE.TRANSIT;
  return null;
}

function pickGood(list, u) {
  let total = 0;
  for (const g of list) total += g.weight;
  let at = u * total;
  for (const g of list) {
    if (at < g.weight) return g;
    at -= g.weight;
  }
  return list[list.length - 1];
}

function routeTypeOf(commodity, goods) {
  if (typeof commodity !== "string") return null;
  if (commodity.startsWith(MINERAL_PREFIX)) {
    const id = Number(commodity.slice(MINERAL_PREFIX.length));
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }
  if (!commodity.startsWith(ORE_PREFIX)) return null;
  const band = commodity.slice(ORE_PREFIX.length);
  const families = Object.hasOwn(ORE_BAND_FAMILIES, band) ? ORE_BAND_FAMILIES[band] : null;
  if (!families || !Array.isArray(goods)) return null;
  const hit = goods.find((g) => g && families.includes(ORE_FAMILY_OF.get(g.typeId)));
  return hit ? hit.typeId : null;
}

function flowSharePermille(bonusPermille, flowIsk, refIsk) {
  if (!(flowIsk > 0) || !(refIsk > 0) || !(bonusPermille > 0)) return 0;
  return Math.floor((bonusPermille * Math.min(flowIsk, refIsk)) / refIsk);
}

function systemGoodsOf(goods, systemMix) {
  if (!systemMix || systemMix.ok !== true || !Array.isArray(systemMix.ores)) return goods;
  const ores = new Set(systemMix.ores);
  const minerals = systemMix.mineralsPerMillionM3 && typeof systemMix.mineralsPerMillionM3 === "object"
    ? systemMix.mineralsPerMillionM3 : {};
  const kept = goods.filter((g) => {
    if (ORE_FAMILY_OF.has(g.typeId)) return ores.has(g.typeId);
    if (MINERAL_KEYS.has(`type:${g.typeId}`)) return minerals[`type:${g.typeId}`] > 0;
    return true;
  });
  return kept.length > 0 ? kept : goods;
}

function planCargo(ship, table, C, route, systemMix = null) {
  if (!ship || typeof ship !== "object" || !CARGO_ROLES.includes(ship.role)) return { ok: false, reason: "NOT_HAULER" };
  const stage = stageOf(ship);
  const range = stage && table && table.stages ? table.stages[stage] : null;
  if (!range) return { ok: false, reason: "NO_STAGE" };
  const rows = table && Array.isArray(table.rows) ? table.rows : [];
  const row = rows.find((r) => r && r.profileId === ship.profileId);
  if (!row || !Array.isArray(row.goods) || row.goods.length === 0) return { ok: false, reason: "NO_PROFILE" };
  const freighter = row.freighter === true;
  if (freighter && C.cargoFreightersEnabled !== true) return { ok: false, reason: "NO_PROFILE" };
  const u1 = deterministicUnit(ship.entityId, ship.spawnedAt, "cargoFill");
  const u2 = deterministicUnit(ship.entityId, ship.spawnedAt, "cargoType");
  const span = range.maxPermille - range.minPermille + 1;
  let fillPermille = Math.min(range.maxPermille, range.minPermille + Math.floor(u1 * span));
  let typeId = pickGood(systemGoodsOf(row.goods, systemMix), u2).typeId;
  let routed = false;
  if (route && typeof route === "object" && C.routeCargoEnabled === true) {
    const u3 = deterministicUnit(ship.entityId, ship.spawnedAt, "cargoRoute");
    const routeType = u3 * PERMILLE < C.routeCargoPermille ? routeTypeOf(route.commodity, row.goods) : null;
    if (routeType !== null) {
      typeId = routeType;
      routed = true;
    }
    fillPermille = Math.min(range.maxPermille,
      fillPermille + flowSharePermille(C.routeFillBonusPermille, route.flowIsk, C.routeFlowRefIsk));
  }
  const maxM3 = Math.min(Math.floor((row.holdM3 * fillPermille) / PERMILLE),
    freighter ? C.cargoMaxM3PerFreighter : C.cargoMaxM3PerShip);
  if (!(maxM3 > 0)) return { ok: false, reason: "ZERO_M3" };
  return { ok: true, stage, typeId, fillPermille, maxM3,
    ...(freighter ? { freighter: true } : {}), ...(routed ? { routed: true } : {}) };
}

function runCargoOf(ship) {
  const run = ship && ship.tradeRun;
  return run && Number.isSafeInteger(run.typeId) && run.typeId > 0
    && Number.isSafeInteger(run.quantity) && run.quantity > 0 ? run : null;
}

function strongestRouteGood(routes) {
  let best = null;
  let flowIsk = 0;
  for (const r of routes) {
    if (!r || !(r.flowIsk > 0)) continue;
    flowIsk += r.flowIsk;
    for (const item of Array.isArray(r.items) ? r.items : []) {
      if (!item || typeof item.commodity !== "string" || !(item.flowIsk > 0)) continue;
      if (best === null || item.flowIsk > best.flowIsk
        || (item.flowIsk === best.flowIsk && item.commodity < best.commodity)) best = item;
    }
  }
  return best === null ? null : { commodity: best.commodity, flowIsk };
}

function createHaulerCargo(deps) {
  const C = deps && deps.settings;
  const scene = deps && deps.scene;
  if (!C || typeof C !== "object") return { ok: false, reason: "MISSING_DEPS", detail: "settings" };
  if (!scene || typeof scene.fillCargo !== "function") {
    return { ok: false, reason: "MISSING_DEPS", detail: "scene.fillCargo" };
  }
  for (const k of ["bump", "logLimited"]) {
    if (typeof deps[k] !== "function") return { ok: false, reason: "MISSING_DEPS", detail: k };
  }
  const bump = deps.bump;
  const logLimited = deps.logLimited;
  const metric = typeof deps.metric === "function" ? deps.metric : null;
  const table = deps.table && typeof deps.table === "object" ? deps.table : DEFAULT_TABLE;
  const getHubs = typeof deps.getHubs === "function" ? deps.getHubs : null;
  const budget = createCargoBudget({ windowMs: C.cargoWindowMs, perKeyMax: C.cargoMaxIskPerSystemWindow,
    globalMax: C.cargoMaxIskPerWindow });
  const freighterBudget = C.cargoFreightersEnabled === true
    ? createCargoBudget({ windowMs: C.cargoWindowMs, perKeyMax: C.cargoMaxIskFreightersPerWindow,
      globalMax: C.cargoMaxIskFreightersPerWindow }) : null;

  const soft = (fn) => {
    try {
      fn();
    } catch (_err) {
    }
  };

  const refused = (ship, now, reason, detail) => {
    soft(() => bump("cargoRefused"));
    soft(() => logLimited(now, `hauler cargo ${ship.entityId} refused - ${reason}${detail ? ` ${detail}` : ""}`));
  };

  function routeOf(ship) {
    if (C.routeCargoEnabled !== true || !CARGO_ROLES.includes(ship.role)) return null;
    let r = null;
    try {
      const hubs = getHubs ? getHubs() : null;
      r = hubs && typeof hubs.routesAt === "function" ? hubs.routesAt(ship.systemId) : null;
    } catch (_err) {
      r = null;
    }
    if (!r || r.ok !== true || !Array.isArray(r.routes)) {
      bump("routeCargoSkipped");
      return null;
    }
    return strongestRouteGood(r.routes);
  }

  function systemMixOf(ship) {
    if (typeof deps.systemMixOf !== "function") return null;
    try {
      return deps.systemMixOf(ship.systemId);
    } catch (_err) {
      return null;
    }
  }

  function fill(ship, now) {
    const plan = planCargo(ship, table, C, routeOf(ship), systemMixOf(ship));
    if (!plan.ok) {
      if (plan.reason === "NO_PROFILE") bump("cargoNoProfile");
      else if (plan.reason === "ZERO_M3") bump("cargoZeroUnits");
      else if (plan.reason !== "NOT_HAULER") refused(ship, now, plan.reason);
      return;
    }
    const freighter = plan.freighter === true && freighterBudget !== null;
    const pool = freighter ? freighterBudget : budget;
    const perShip = freighter ? C.cargoMaxIskPerFreighter : C.cargoMaxIskPerShip;
    const maxIsk = Math.min(perShip, pool.remaining(ship.systemId, now));
    if (!(maxIsk > 0)) {
      bump(freighter ? "cargoFreighterBudgetEmpty" : "cargoBudgetEmpty");
      return;
    }
    if (maxIsk < perShip) bump("cargoBudgetCut");
    const run = runCargoOf(ship);
    const r = scene.fillCargo(ship.systemId, ship.entityId, run
      ? { typeId: run.typeId, maxM3: plan.maxM3, maxIsk, maxUnits: run.quantity }
      : { typeId: plan.typeId, maxM3: plan.maxM3, maxIsk });
    if (!r || r.ok !== true) {
      refused(ship, now, r && r.reason ? r.reason : "NO_RESULT", r && r.detail);
      return;
    }
    const added = Number.isSafeInteger(r.addedUnits) && r.addedUnits > 0 ? r.addedUnits : 0;
    if (added === 0) {
      bump("cargoZeroUnits");
      return;
    }
    const isk = Number.isFinite(r.addedIsk) && r.addedIsk > 0 ? r.addedIsk : 0;
    pool.commit(ship.systemId, isk, now);
    bump("cargoFilled");
    if (freighter) bump("cargoFreighterFilled");
    if (run) bump("tradeRunCargo");
    else if (plan.routed === true) bump("routeCargo");
    bump("cargoUnits", added);
    bump("cargoIsk", isk);
    if (metric) soft(() => metric("count", TRAFFIC_METRICS.cargoFilled, 1));
  }

  function onSpawned(ship, now) {
    if (!ship || typeof ship !== "object" || ship.cargoTried === true) return;
    ship.cargoTried = true;
    try {
      fill(ship, now);
    } catch (err) {
      refused(ship, now, "THREW", messageOf(err));
    }
  }

  return { ok: true, onSpawned };
}

module.exports = { CARGO_ROLES, STAGE, stageOf, routeTypeOf, strongestRouteGood, planCargo, createHaulerCargo };
