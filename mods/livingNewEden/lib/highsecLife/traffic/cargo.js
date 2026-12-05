"use strict";

const { deterministicUnit } = require("../../util/rng");
const { TRAFFIC_METRICS } = require("../schema");
const { HAULER_CARGO_STAGES, HAULER_CARGO } = require("../data/haulerCargo");
const { createCargoBudget } = require("./cargoBudget");

const PERMILLE = 1000;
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

function planCargo(ship, table, C) {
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
  const fillPermille = Math.min(range.maxPermille, range.minPermille + Math.floor(u1 * span));
  const maxM3 = Math.min(Math.floor((row.holdM3 * fillPermille) / PERMILLE),
    freighter ? C.cargoMaxM3PerFreighter : C.cargoMaxM3PerShip);
  if (!(maxM3 > 0)) return { ok: false, reason: "ZERO_M3" };
  return { ok: true, stage, typeId: pickGood(row.goods, u2).typeId, fillPermille, maxM3,
    ...(freighter ? { freighter: true } : {}) };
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

  function fill(ship, now) {
    const plan = planCargo(ship, table, C);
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
    const r = scene.fillCargo(ship.systemId, ship.entityId, { typeId: plan.typeId, maxM3: plan.maxM3, maxIsk });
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

module.exports = { CARGO_ROLES, STAGE, stageOf, planCargo, createHaulerCargo };
