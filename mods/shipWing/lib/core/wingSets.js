"use strict";

const { FLYING_STATES } = require("./states");

const EDIT_OPS = Object.freeze(["use", "create", "rename", "delete", "add", "remove"]);

function posInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function shipsOf(view) {
  return view && Array.isArray(view.ships) ? view.ships : [];
}

function presentIds(view) {
  return new Set(shipsOf(view).filter((s) => s.state !== "LOST").map((s) => Number(s.shipItemId)));
}

function createWingSets(deps) {
  const store = deps.store;

  function hostEntry(charId, view) {
    const host = Number(view && view.bayHostShipId);
    if (!posInt(Number(charId)) || !posInt(host)) return null;
    return store.hostOf(Number(charId), host);
  }

  function annotate(view) {
    const entry = hostEntry(view && view.characterId, view);
    if (!entry) {
      view.wingSets = { active: null, sets: [] };
      return view;
    }
    const present = presentIds(view);
    const membership = new Map();
    const sets = entry.sets.map((set) => {
      let inBay = 0;
      for (const id of set.ships) {
        if (!present.has(id)) continue;
        inBay += 1;
        if (!membership.has(id)) membership.set(id, []);
        membership.get(id).push(set.id);
      }
      return { id: set.id, name: set.name, inBay };
    });
    const active = entry.sets.some((s) => s.id === entry.active) ? entry.active : null;
    view.wingSets = { active, sets };
    for (const ship of shipsOf(view)) {
      const ids = ship.state === "LOST" ? null : membership.get(Number(ship.shipItemId));
      if (ids) ship.sets = ids;
    }
    return view;
  }

  function flyingOther(charId, view, active) {
    if (active === null) return 0;
    const entry = hostEntry(charId, view);
    const set = entry ? entry.sets.find((s) => s.id === active) : null;
    const members = new Set(set ? set.ships : []);
    return shipsOf(view).filter((s) => FLYING_STATES.includes(s.state) && !members.has(Number(s.shipItemId))).length;
  }

  function run(charId, input, view) {
    const host = Number(view && view.bayHostShipId);
    const op = input.op;
    if (op === "use") {
      const result = store.use(charId, host, input.setId === undefined ? null : input.setId);
      return result.ok ? { ...result, flyingOther: flyingOther(charId, view, result.active) } : result;
    }
    if (op === "create") return store.create(charId, host, input.name);
    if (op === "rename") return store.rename(charId, host, input.setId, input.name);
    if (op === "delete") return store.remove(charId, host, input.setId);
    return store.assign(charId, host, input.setId, input.ids, op === "add", presentIds(view));
  }

  function edit(charId, input, view) {
    const op = input && typeof input.op === "string" ? input.op : "";
    if (!EDIT_OPS.includes(op)) return { ok: false, reason: "BAD_OP", op };
    return { ...run(charId, input, view), op };
  }

  function stats() {
    const s = store.stats();
    return { pilots: s.pilots, hosts: s.hosts, readOnly: s.readOnly, counters: s.counters };
  }

  return { annotate, edit, stats };
}

module.exports = { EDIT_OPS, createWingSets };
