"use strict";

const assert = require("node:assert");
const { createWingSetStore } = require("../../lib/store/wingSetStore");
const { createWingSets } = require("../../lib/core/wingSets");

const CHAR = 90000001;
const HOST = 1000000400;

function memoryStore() {
  const store = createWingSetStore({ filePath: "/none/wingSets.json", now: () => 1,
    fs: { readFileSync() { throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); }, mkdirSync() {},
      openSync: () => 1, writeFileSync() {}, fsyncSync() {}, closeSync() {}, renameSync() {} },
    maxPilots: 10, maxHostsPerPilot: 4, maxSetsPerHost: 4, maxShipsPerSet: 10, nameMaxChars: 16 });
  store.load();
  return store;
}

function view(ships, host = HOST) {
  return { characterId: CHAR, bayHostShipId: host,
    ships: ships.map(([shipItemId, state]) => ({ shipItemId, state })) };
}

module.exports = ({ test }) => {
  test("WSC1 annotate adds the wing list with ships in the bay and tags present ships; lost ships are not counted; "
    + "no host or no entry gives an empty list", () => {
    const store = memoryStore();
    const sets = createWingSets({ store });
    store.create(CHAR, HOST, "Alpha");
    store.create(CHAR, HOST, "Beta");
    store.assign(CHAR, HOST, "w1", [501, 502, 503], true);
    store.assign(CHAR, HOST, "w2", [502], true);
    store.use(CHAR, HOST, "w2");

    const v = sets.annotate(view([[501, "DOCKED_IN_BAY"], [502, "DOCKED_IN_BAY"], [503, "LOST"], [504, "ACTIVE"]]));
    assert.deepStrictEqual(v.wingSets, { active: "w2", sets: [{ id: "w1", name: "Alpha", inBay: 2 },
      { id: "w2", name: "Beta", inBay: 1 }] });
    assert.deepStrictEqual(v.ships.map((s) => s.sets), [["w1"], ["w1", "w2"], undefined, undefined]);
    store.flush();
    store.remove(CHAR, HOST, "w2");
    store.flush();
    assert.strictEqual(sets.annotate(view([[501, "DOCKED_IN_BAY"]])).wingSets.active, null);
    assert.strictEqual(store.isDirty(), false, "annotate never writes");

    assert.deepStrictEqual(sets.annotate(view([[501, "DOCKED_IN_BAY"]], HOST + 1)).wingSets, { active: null, sets: [] });
    assert.deepStrictEqual(sets.annotate(view([], null)).wingSets, { active: null, sets: [] });
  });

  test("WSC2 edit: use reports copies of other wings still flying, add skips ships outside the bay, deleting the "
    + "active wing makes All active, an unknown op is refused", () => {
    const store = memoryStore();
    const sets = createWingSets({ store });
    const v = view([[501, "DOCKED_IN_BAY"], [502, "ACTIVE"], [503, "RETURNING"], [504, "LOST"]]);
    assert.deepStrictEqual(sets.edit(CHAR, { op: "create", name: "Alpha" }, v),
      { ok: true, id: "w1", name: "Alpha", persisted: true, op: "create" });
    const added = sets.edit(CHAR, { op: "add", setId: "w1", ids: [501, 502, 504, 999] }, v);
    assert.deepStrictEqual([added.ok, added.changed, added.skipped, added.op], [true, 2, 2, "add"]);
    const used = sets.edit(CHAR, { op: "use", setId: "w1" }, v);
    assert.deepStrictEqual([used.ok, used.active, used.flyingOther], [true, "w1", 1]);
    assert.strictEqual(sets.edit(CHAR, { op: "use" }, v).flyingOther, 0);
    sets.edit(CHAR, { op: "use", setId: "w1" }, v);
    const deleted = sets.edit(CHAR, { op: "delete", setId: "w1" }, v);
    assert.deepStrictEqual([deleted.ok, deleted.active], [true, null]);
    assert.strictEqual(store.hostOf(CHAR, HOST).active, null);
    assert.deepStrictEqual(sets.edit(CHAR, { op: "launch" }, v), { ok: false, reason: "BAD_OP", op: "launch" });
    assert.deepStrictEqual(sets.edit(CHAR, { op: "rename", setId: "w9", name: "X" }, v),
      { ok: false, reason: "SET_NOT_FOUND", op: "rename" });
  });

  test("WSC3 wing service: off leaves the view without wing data and refuses edits; on annotates and edits through "
    + "the window call; a throwing annotate is counted and the view stays usable", () => {
    const { setup, cleanup } = require("./wingService.test").fixtures;
    const store = memoryStore();
    const off = setup({ wingSets: createWingSets({ store }) });
    try {
      const view = off.svc.listWing(CHAR);
      assert.strictEqual(view.bayHostShipId, HOST);
      assert.strictEqual("wingSets" in view, false);
      assert.strictEqual(off.svc.wingSetsOn, false);
      assert.deepStrictEqual(off.svc.editWingSets(CHAR, { op: "create", name: "Alpha" }),
        { ok: false, reason: "WING_SETS_OFF", op: "create" });
    } finally {
      cleanup(off.dir);
    }
    const on = setup({ wingSets: createWingSets({ store }), config: { wingSetsEnabled: true } });
    try {
      assert.strictEqual(on.svc.editWingSets(CHAR, { op: "create", name: "Alpha" }).ok, true);
      assert.strictEqual(on.svc.editWingSets(CHAR, { op: "add", setId: "w1", ids: [501, 502] }).changed, 2);
      assert.deepStrictEqual(on.changes, [CHAR, CHAR]);
      const view = on.svc.listWing(CHAR);
      assert.deepStrictEqual(view.wingSets, { active: null, sets: [{ id: "w1", name: "Alpha", inBay: 2 }] });
      assert.deepStrictEqual(view.ships.filter((s) => s.sets).map((s) => s.shipItemId), [501, 502]);
      const counters = on.svc.stats().counters;
      assert.strictEqual(counters["wingSets.edit.ok.create"], 1);
    } finally {
      cleanup(on.dir);
    }
    const broken = setup({ config: { wingSetsEnabled: true },
      wingSets: { annotate() { throw new Error("boom"); }, edit: () => ({ ok: true, op: "use" }) } });
    try {
      const view = broken.svc.listWing(CHAR);
      assert.strictEqual("wingSets" in view, false);
      assert.ok(view.ships.length > 0);
      assert.strictEqual(broken.svc.stats().counters["wingSets.annotate.error"], 1);
    } finally {
      cleanup(broken.dir);
    }
  });

  test("WSC4 wing service: a partly applied refusal notifies every listener, a refusal without a change does not", () => {
    const { setup, cleanup } = require("./wingService.test").fixtures;
    let answer = { ok: false, reason: "SET_FULL", op: "add", id: "w1", changed: 1, skipped: 3 };
    const t = setup({ config: { wingSetsEnabled: true },
      wingSets: { annotate: (v) => v, edit: () => answer } });
    try {
      assert.strictEqual(t.svc.editWingSets(CHAR, { op: "add", setId: "w1", ids: [501] }).reason, "SET_FULL");
      assert.deepStrictEqual(t.changes, [CHAR]);
      answer = { ok: false, reason: "SET_FULL", op: "add", id: "w1", changed: 0, skipped: 1 };
      t.svc.editWingSets(CHAR, { op: "add", setId: "w1", ids: [502] });
      answer = { ok: false, reason: "SET_NOT_FOUND", op: "delete" };
      t.svc.editWingSets(CHAR, { op: "delete", setId: "w7" });
      assert.deepStrictEqual(t.changes, [CHAR]);
      assert.strictEqual(t.svc.stats().counters["wingSets.edit.refused.SET_FULL"], 2);
    } finally {
      cleanup(t.dir);
    }
  });
};
