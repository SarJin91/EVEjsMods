"use strict";

const { WORK_CLASS } = require("../schema");

const GANKS_VIEW_ID = "kb-ganks";
const OPT_PARAMS = Object.freeze(["gang", "before", "all"]);

function buildKbGanksView(deps) {
  const { store, repo, pageRows } = deps;

  function admitted() {
    try {
      const governor = deps.getGovernor();
      return !governor || typeof governor.admits !== "function" || governor.admits(WORK_CLASS) !== false;
    } catch (_err) {
      return true;
    }
  }

  function hullNameOf(typeId) {
    try {
      const name = deps.hullName(typeId);
      return typeof name === "string" && name !== "" ? name : null;
    } catch (_err) {
      return null;
    }
  }

  function pageOf(rows) {
    if (rows.length <= pageRows) return { page: rows, nextBefore: null };
    let page = rows.slice(0, pageRows);
    const lastAt = page[page.length - 1].at;
    const kept = page.filter((r) => r.at !== lastAt);
    if (kept.length > 0) page = kept;
    return { page, nextBefore: kept.length > 0 ? lastAt : page[page.length - 1].at };
  }

  function getData(req) {
    if (!admitted()) return { available: false, reason: "GOVERNOR_HOLD" };
    const params = (req && req.params) || {};
    const filters = { gang: Number.isSafeInteger(params.gang) && params.gang > 0 ? params.gang : null,
      before: Number.isSafeInteger(params.before) && params.before >= 0 ? params.before : null,
      all: params.all === 1 };
    const r = store.transaction("killboard.view.ganks", (db) => repo.listGanks(db, { gangId: filters.gang,
      before: filters.before, killedOnly: !filters.all, limit: pageRows + 1 }));
    if (!r.ok) return { available: false, reason: String(r.reason) };
    if (!r.value || r.value.ok !== true) return { available: false, reason: String(r.value && r.value.reason) };
    const { page, nextBefore } = pageOf(r.value.rows);
    const rows = page.map((row) => {
      const sys = deps.systemOf(row.systemId);
      return { at: row.at, systemId: row.systemId, systemName: sys ? sys.name : null,
        security: sys ? sys.security : null, mode: row.mode, outcome: row.outcome, gangId: row.gangId,
        gangName: row.gangName, victimTypeId: row.victimTypeId, victimHull: hullNameOf(row.victimTypeId),
        victimClass: row.victimClass, escorts: row.escorts, gankers: row.gankers, valueIsk: row.valueIsk,
        attackers: { gang: row.gangName, gankers: row.gankers },
        finalBlow: row.outcome === "VICTIM_KILLED" ? "CONCORD" : null };
    });
    return { available: true, filters, rows, nextBefore };
  }

  return Object.freeze({
    title: "Killboard: high-sec ganks",
    listed: false,
    optParams: OPT_PARAMS,
    cacheKey: () => (admitted() ? deps.cacheVersion() : null),
    getData,
  });
}

module.exports = { buildKbGanksView, GANKS_VIEW_ID };
