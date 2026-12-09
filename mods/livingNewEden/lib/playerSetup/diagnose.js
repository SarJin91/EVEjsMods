"use strict";

const { STATE, MODS, RULES, BASE, isLoaded } = require("./rules");

const ROW_ORDER = Object.freeze([STATE.NEEDS_ACTION, STATE.OFF, STATE.UNKNOWN, STATE.ON, STATE.NOT_LOADED]);
const MOD_STATE_RANK = Object.freeze([STATE.NEEDS_ACTION, STATE.OFF, STATE.UNKNOWN, STATE.ON]);

function rowOf(mod, state, reasonKey, fixKey, fieldKey, setsState = true, values = null) {
  return Object.freeze({ mod: mod.id, state, reasonKey, fixKey, setsState,
    params: Object.freeze({ title: mod.title, fieldKey: fieldKey || null,
      values: values ? Object.freeze({ ...values }) : null }) });
}

function valuesOfRule(r, snapshot) {
  if (typeof r.valuesOf !== "function") return null;
  try {
    const values = r.valuesOf(snapshot);
    return values && typeof values === "object" ? values : null;
  } catch (_err) {
    return null;
  }
}

function matchedRules(mod, snapshot) {
  const out = [];
  for (const r of RULES) {
    if (r.mod !== mod.id) continue;
    let hit = false;
    try {
      hit = r.when(snapshot) === true;
    } catch (_err) {
      hit = false;
    }
    if (!hit) continue;
    out.push(r);
    if (r.exclusive) break;
  }
  return out;
}

function diagnoseMod(mod, snapshot) {
  if (!isLoaded(snapshot, mod.id)) {
    if (!mod.inLauncher) return { state: null, rows: [] };
    return { state: STATE.NOT_LOADED,
      rows: [rowOf(mod, STATE.NOT_LOADED, BASE.notLoaded.reasonKey, BASE.notLoaded.fixKey)] };
  }
  const rows = matchedRules(mod, snapshot)
    .map((r) => rowOf(mod, r.state, r.reasonKey, r.fixKey, r.fieldKey, r.setsState, valuesOfRule(r, snapshot)));
  const deciding = rows.filter((row) => row.setsState);
  const state = MOD_STATE_RANK.find((s) => deciding.some((row) => row.state === s)) || STATE.ON;
  if (deciding.length === 0) rows.unshift(rowOf(mod, STATE.ON, BASE.on.reasonKey, BASE.on.fixKey));
  return { state, rows };
}

function diagnose(snapshot) {
  const counts = { on: 0, off: 0, needsAction: 0, notLoaded: 0, unknown: 0 };
  const rows = [];
  for (const mod of MODS) {
    const d = diagnoseMod(mod, snapshot);
    if (d.state === null) continue;
    counts[d.state] += 1;
    rows.push(...d.rows);
  }
  const rank = (row) => ROW_ORDER.indexOf(row.state);
  const sorted = rows.map((row, i) => ({ row, i })).sort((a, b) => rank(a.row) - rank(b.row) || a.i - b.i)
    .map((e) => e.row);
  return Object.freeze({ rows: Object.freeze(sorted), counts: Object.freeze(counts) });
}

module.exports = { diagnose };
