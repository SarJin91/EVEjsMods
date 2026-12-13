"use strict";

const assert = require("node:assert");
const { installGuards, installGuardsFromGame, collectIds, plainTopLevelIds, createGuardErrorReporter, GUARDED,
  READ_ONLY } = require("../../lib/adapter/guards");
const { createCargoExemption } = require("../../lib/adapter/guardCargo");

const BLOCKED = 1000000501;
const FREE = 1000000502;
const HANGAR = 60003760;

class ShipServiceFixture {
  Handle_Board(args, session, kwargs) {
    return { self: this, args, session, kwargs, from: "Board" };
  }

  Handle_LaunchFromContainer(args) {
    return { args, from: "LaunchFromContainer" };
  }

  Handle_GetModules(args) {
    return { args, from: "GetModules" };
  }

  Handle_SomethingNew(args) {
    return { args, from: "SomethingNew" };
  }
}

function invBrokerFixture() {
  class InvBrokerServiceFixture {
    constructor() {
      this._boundContexts = new Map();
      this.adds = 0;
    }

    _getBoundContext(session) {
      if (!session || !session.currentBoundObjectID) return null;
      return this._boundContexts.get(session.currentBoundObjectID) || null;
    }

    _extractKwarg(kwargs, key) {
      if (!kwargs || typeof kwargs !== "object") return undefined;
      if (Object.prototype.hasOwnProperty.call(kwargs, key)) return kwargs[key];
      if (kwargs.type === "dict" && Array.isArray(kwargs.entries)) {
        for (const [k, v] of kwargs.entries) if (k === key) return v;
      }
      return undefined;
    }

    _normalizeItemIdList(value) {
      const list = Array.isArray(value) ? value
        : value && value.type === "list" && Array.isArray(value.items) ? value.items : null;
      if (list) return list.map((entry) => Math.trunc(Number(entry))).filter((n) => Number.isFinite(n) && n > 0);
      const n = Math.trunc(Number(value));
      return Number.isFinite(n) && n > 0 ? [n] : [];
    }

    Handle_Add(args) {
      this.adds += 1;
      return { args, from: "Add" };
    }

    Handle_MultiAdd(args, session, kwargs) {
      return args[0].map((id) => this.Handle_Add([id, args[1]], session, kwargs));
    }

    Handle_MultiMerge(args) {
      return { args, from: "MultiMerge" };
    }

    Handle_List(args) {
      return { args, from: "List" };
    }
  }
  for (const [name, fn] of Object.entries({
    Handle_TrashItems(args) {
      return { args, from: "TrashItems" };
    },
    Handle_DeliverToCorpHangar(args, session, kwargs) {
      return { args, kwargs, from: "DeliverToCorpHangar" };
    },
  })) {
    Object.defineProperty(InvBrokerServiceFixture.prototype, name, { value: fn, writable: true, configurable: true });
  }
  return InvBrokerServiceFixture;
}

function fakeWing(ids) {
  const wing = { set: new Set(ids), countCalls: 0, blockedCalls: 0 };
  wing.blockedCount = () => {
    wing.countCalls += 1;
    return wing.set.size;
  };
  wing.isBlocked = (id) => {
    wing.blockedCalls += 1;
    return wing.set.has(id);
  };
  wing.lost = new Set();
  wing.hasLossRecord = (id) => wing.lost.has(id);
  return wing;
}

function throwWrappedUserError(message, values) {
  const err = new Error(`${message}: ${values.notify}`);
  err.userError = { message, values };
  throw err;
}

function setup(ids, config = {}, extra = {}) {
  const InvBrokerService = invBrokerFixture();
  const wing = fakeWing(ids);
  const result = installGuards({
    ShipService: ShipServiceFixture, InvBrokerService, throwWrappedUserError, wing,
    config: { guardMaxScannedIds: 256, chatTrigger: "!wing", ...config }, ...extra,
  });
  return { InvBrokerService, wing, result };
}

const HOST = 1000000400;
const BLOCKED2 = 1000000503;
const STACK_A = 1000000601;
const STACK_B = 1000000602;
const SHIP_ITEM = 1000000603;
const BAY_STACK = 1000000604;
const DRONE_STACK = 1000000605;
const OTHER_STACK = 1000000606;
const CAN_IN_HULL = 1000000607;
const INNER_CAN = 1000000608;
const NESTED_STACK = 1000000609;
const CARGO_HOLD = 5;
const ORE_HOLD = 134;

function cargoRig(options = {}) {
  const items = new Map([
    [FREE, { itemID: FREE, categoryID: 4, locationID: HOST, flagID: CARGO_HOLD }],
    [STACK_A, { itemID: STACK_A, categoryID: 25, locationID: BLOCKED, flagID: CARGO_HOLD }],
    [STACK_B, { itemID: STACK_B, categoryID: 25, locationID: BLOCKED, flagID: ORE_HOLD }],
    [SHIP_ITEM, { itemID: SHIP_ITEM, categoryID: 6, locationID: HOST, flagID: CARGO_HOLD }],
    [DRONE_STACK, { itemID: DRONE_STACK, categoryID: 18, locationID: HOST, flagID: 87 }],
    [OTHER_STACK, { itemID: OTHER_STACK, categoryID: 4, locationID: BLOCKED2, flagID: CARGO_HOLD }],
    [BAY_STACK, { itemID: BAY_STACK, categoryID: 4, locationID: BLOCKED, flagID: CARGO_HOLD }],
    [CAN_IN_HULL, { itemID: CAN_IN_HULL, categoryID: 2, locationID: BLOCKED, flagID: CARGO_HOLD }],
    [INNER_CAN, { itemID: INNER_CAN, categoryID: 2, locationID: CAN_IN_HULL, flagID: 0 }],
    [NESTED_STACK, { itemID: NESTED_STACK, categoryID: 4, locationID: INNER_CAN, flagID: 0 }],
  ]);
  const findItemById = options.findItemById || ((id) => items.get(id) || null);
  const counters = {};
  const wingIds = options.wingIds || [BLOCKED];
  const InvBrokerService = invBrokerFixture();
  Object.defineProperty(InvBrokerService.prototype, "Handle_MultiAdd", {
    value(args) {
      return { args, from: "MultiAdd" };
    },
    writable: true, configurable: true,
  });
  const wing = fakeWing(wingIds);
  const cargoExempt = options.noExempt ? undefined : createCargoExemption({
    deps: { findItemById, hasLossRecord: (id) => wing.hasLossRecord(id), holdFlags: new Set([CARGO_HOLD, ORE_HOLD]) },
    counters,
  });
  const result = installGuards({
    ShipService: ShipServiceFixture, InvBrokerService, throwWrappedUserError, wing,
    config: { guardMaxScannedIds: 256, chatTrigger: "!wing", guardLocationDepth: options.depth }, counters, cargoExempt,
    itemLocation: options.locations ? (id) => {
      const item = findItemById(id);
      return item ? item.locationID : null;
    } : undefined,
  });
  const inv = new InvBrokerService();
  inv._boundContexts.set("hull", { inventoryID: BLOCKED, locationID: HOST, flagID: CARGO_HOLD, kind: "shipInventory" });
  inv._boundContexts.set("host", { inventoryID: HOST, locationID: 30000142, flagID: CARGO_HOLD,
    kind: "shipInventory" });
  inv._boundContexts.set("can", { inventoryID: BLOCKED, locationID: HOST, flagID: null, kind: "container" });
  return { inv, wing, result, counters, hull: { currentBoundObjectID: "hull" }, host: { currentBoundObjectID: "host" },
    can: { currentBoundObjectID: "can" } };
}

function refused(fn) {
  let error = null;
  try {
    fn();
  } catch (err) {
    error = err;
  }
  assert.ok(error && error.userError, "expected a CustomNotify refusal");
  assert.strictEqual(error.userError.message, "CustomNotify");
  return error.userError.values.notify;
}

function unwrapShip(saved) {
  for (const [name, fn] of saved) {
    Object.defineProperty(ShipServiceFixture.prototype, name, { value: fn, writable: true, configurable: true });
  }
}

function saveShip() {
  return Object.getOwnPropertyNames(ShipServiceFixture.prototype)
    .filter((n) => n.startsWith("Handle_")).map((n) => [n, ShipServiceFixture.prototype[n]]);
}

module.exports = ({ test }) => {
  test("G1 blocked ID in args, array, marshal list/tuple, kwargs dict or bound context -> CustomNotify; "
    + "READ_ONLY and other IDs pass with the same this/args/result", () => {
    const saved = saveShip();
    try {
      const { InvBrokerService, result } = setup([BLOCKED]);
      assert.strictEqual(result.ok, true);
      assert.deepStrictEqual(result.ship.guarded,
        ["Handle_Board", "Handle_LaunchFromContainer", "Handle_SomethingNew"]);
      assert.deepStrictEqual(result.ship.readOnly, ["Handle_GetModules"]);
      assert.deepStrictEqual(result.invBroker.readOnly, ["Handle_List"]);
      const ship = new ShipServiceFixture();
      const notify = refused(() => ship.Handle_Board([BLOCKED, 1], {}, null));
      assert.strictEqual(notify, "Ship is deployed as a wing copy. Use !wing return first.");
      refused(() => ship.Handle_LaunchFromContainer([HANGAR, BigInt(BLOCKED)]));
      refused(() => ship.Handle_SomethingNew([String(BLOCKED)]));
      const session = { id: 1 };
      const passed = ship.Handle_Board([FREE, 1], session, { k: 1 });
      assert.strictEqual(passed.self, ship);
      assert.deepStrictEqual([passed.args, passed.session, passed.kwargs], [[FREE, 1], session, { k: 1 }]);
      assert.strictEqual(ship.Handle_GetModules([BLOCKED]).from, "GetModules", "READ_ONLY passes");

      const inv = new InvBrokerService();
      refused(() => inv.Handle_MultiAdd([[FREE, BLOCKED], HANGAR], {}, null));
      assert.strictEqual(inv.adds, 0, "nothing added");
      refused(() => inv.Handle_TrashItems([{ type: "list", items: [BigInt(FREE), BigInt(BLOCKED)] }, HANGAR]));
      refused(() => inv.Handle_MultiMerge([{ type: "list", items: [{ type: "tuple", items: [FREE, BLOCKED, 1] }] }]));
      refused(() => inv.Handle_DeliverToCorpHangar([], {}, { type: "dict", entries: [["itemIDs", [BLOCKED]]] }));
      inv._boundContexts.set("N=1:5", { inventoryID: BLOCKED, locationID: BLOCKED, flagID: 5, kind: "boundInventory" });
      const bound = { currentBoundObjectID: "N=1:5" };
      refused(() => inv.Handle_Add([FREE, HANGAR], bound, null));
      assert.strictEqual(inv.Handle_List([], bound, null).from, "List", "READ_ONLY on the bound ship passes");
      assert.strictEqual(inv.Handle_Add([FREE, HANGAR], { currentBoundObjectID: "none" }, null).from, "Add");
      assert.strictEqual(inv.Handle_MultiAdd([[FREE], HANGAR], {}, null).length, 1);
      assert.strictEqual(result.counters["guard.refused.Handle_Board"], 1);
      assert.strictEqual(result.counters["guard.refused.Handle_Add"], 1);
    } finally {
      unwrapShip(saved);
    }
  });

  test("G2 empty blocked set -> original without a scan (no isBlocked, no bound context read)", () => {
    const saved = saveShip();
    try {
      const { InvBrokerService, wing } = setup([]);
      const inv = new InvBrokerService();
      let contextReads = 0;
      inv._getBoundContext = () => {
        contextReads += 1;
        return null;
      };
      assert.strictEqual(inv.Handle_Add([BLOCKED, HANGAR], {}, null).from, "Add");
      assert.strictEqual(new ShipServiceFixture().Handle_Board([BLOCKED]).from, "Board");
      assert.strictEqual(wing.countCalls, 2);
      assert.strictEqual(wing.blockedCalls, 0);
      assert.strictEqual(contextReads, 0);
    } finally {
      unwrapShip(saved);
    }
  });

  test("G3 double install leaves the wrap alone and is refused GUARDS_ALREADY_INSTALLED ("
    + "another core object gets no ok); chained over another mod's wrapper (its mark kept)", () => {
    const saved = saveShip();
    try {
      const foreignMark = Symbol.for("otherMod.wrapped");
      const before = ShipServiceFixture.prototype.Handle_Board;
      let foreignCalls = 0;
      function otherModBoard() {
        foreignCalls += 1;
        return before.apply(this, arguments);
      }
      otherModBoard[foreignMark] = true;
      ShipServiceFixture.prototype.Handle_Board = otherModBoard;
      const first = setup([BLOCKED]);
      const wrapped = ShipServiceFixture.prototype.Handle_Board;
      assert.strictEqual(wrapped[GUARDED], true);
      assert.strictEqual(wrapped[foreignMark], true);
      const otherWing = fakeWing([BLOCKED + 1]);
      const second = installGuards({ ShipService: ShipServiceFixture, InvBrokerService: first.InvBrokerService,
        throwWrappedUserError, wing: otherWing, config: { guardMaxScannedIds: 256 } });
      assert.deepStrictEqual([second.ok, second.reason], [false, "GUARDS_ALREADY_INSTALLED"]);
      assert.deepStrictEqual(second.ship.guarded, []);
      assert.strictEqual(second.ship.already.length, 3);
      assert.deepStrictEqual(second.invBroker.already, first.result.invBroker.guarded);
      const InvBrokerFresh = invBrokerFixture();
      const third = installGuards({ ShipService: ShipServiceFixture, InvBrokerService: InvBrokerFresh,
        throwWrappedUserError, wing: otherWing, config: { guardMaxScannedIds: 256 } });
      assert.deepStrictEqual([third.ok, third.reason], [false, "GUARDS_ALREADY_INSTALLED"]);
      assert.strictEqual(InvBrokerFresh.prototype.Handle_TrashItems[GUARDED], undefined, "nothing wrapped");
      assert.strictEqual(ShipServiceFixture.prototype.Handle_Board, wrapped, "not wrapped twice");
      assert.strictEqual(otherWing.countCalls, 0, "the second core is never asked");
      assert.strictEqual(new ShipServiceFixture().Handle_Board([FREE]).from, "Board");
      assert.strictEqual(foreignCalls, 1);
      refused(() => new ShipServiceFixture().Handle_Board([BLOCKED]));
      assert.strictEqual(foreignCalls, 1, "refused before the chain");
    } finally {
      unwrapShip(saved);
    }
  });

  test("G4 more IDs than guardMaxScannedIds -> refused while a wing is out "
    + "guard bug, no session character -> original runs (c); probe guards unavailable -> nothing wrapped", () => {
    const saved = saveShip();
    try {
      assert.deepStrictEqual(collectIds([[1, 2], 3], null, 2), { ids: [1, 2], overflow: true });
      const { InvBrokerService, wing, result } = setup([BLOCKED], { guardMaxScannedIds: 3 });
      const inv = new InvBrokerService();
      const notify = refused(() => inv.Handle_TrashItems([[1, 2, 3, 4], HANGAR]));
      assert.ok(notify.startsWith("Too many items"), notify);
      assert.strictEqual(result.counters["guard.overflow"], 1);
      wing.isBlocked = () => {
        throw new Error("bug");
      };
      assert.strictEqual(inv.Handle_TrashItems([[BLOCKED]]).from, "TrashItems");
      assert.strictEqual(result.counters["guard.error"], 1);
    } finally {
      unwrapShip(saved);
    }
    const proto = invBrokerFixture().prototype;
    const original = proto.Handle_Add;
    const adapter = { isConsumerAvailable: (c) => c !== "guards", requireGame: () => assert.fail("no require") };
    assert.deepStrictEqual(installGuardsFromGame(adapter, fakeWing([]), {}),
      { ok: false, reason: "probe_guards_unavailable", counters: {} });
    assert.strictEqual(proto.Handle_Add, original);
    assert.ok(Object.isFrozen(READ_ONLY.ShipService) && Object.isFrozen(READ_ONLY.InvBrokerService));
  });

  test("G5: guard error -> plain top-level scan refuses a blocked ID, other IDs pass; scan fails too -> "
    + "refused only when the session's character owns a record; first error logged, next ones rate-limited", () => {
    const saved = saveShip();
    try {
      const InvBrokerService = invBrokerFixture();
      const wing = fakeWing([BLOCKED]);
      const lines = [];
      const clock = { t: 0 };
      const result = installGuards({ ShipService: ShipServiceFixture, InvBrokerService, throwWrappedUserError, wing,
        config: { guardMaxScannedIds: 256 },
        onError: createGuardErrorReporter({ log: { log: (l) => lines.push(l) }, intervalMs: 60000,
          now: () => clock.t }) });
      const ship = new ShipServiceFixture();
      let throwNext = true;
      wing.isBlocked = (id) => {
        if (throwNext) {
          throwNext = false;
          throw new Error("bug");
        }
        return wing.set.has(id);
      };
      refused(() => ship.Handle_Board([BLOCKED, 1], {}, null));
      throwNext = true;
      assert.strictEqual(ship.Handle_Board([FREE, 1], {}, null).from, "Board", "(a) other IDs -> original");
      wing.isBlocked = () => {
        throw new Error("bug");
      };
      wing.ownsBlocked = (charId) => charId === 90000001;
      refused(() => ship.Handle_Board([FREE], { characterID: 90000001 }, null));
      assert.strictEqual(ship.Handle_Board([FREE], { characterID: 90000002 }, null).from, "Board", "(c)");
      assert.strictEqual(result.counters["guard.error"], 4);
      assert.strictEqual(result.counters["guard.refused.Handle_Board"], 2);
      assert.deepStrictEqual(lines, ["guard error in Handle_Board - bug"], "first at once, the rest rate-limited");
      clock.t = 60000;
      assert.strictEqual(ship.Handle_Board([FREE], {}, null).from, "Board");
      assert.deepStrictEqual(lines[1], "guard error in Handle_Board - bug (3 more since the last line)");
      assert.deepStrictEqual(plainTopLevelIds([[1, 2], 3, "x", { type: "list" }], 10), [1, 2, 3]);
      assert.strictEqual(plainTopLevelIds([[1, 2, 3]], 2), null);
    } finally {
      unwrapShip(saved);
    }
  });

  test("G6 guard refusals follow the session language: DE differs from EN, keeps the trigger and the limit", () => {
    const saved = saveShip();
    try {
      const { InvBrokerService } = setup([BLOCKED], { guardMaxScannedIds: 3, chatTrigger: "!flotte" });
      const ship = new ShipServiceFixture();
      const en = refused(() => ship.Handle_Board([BLOCKED], { languageID: "EN" }, null));
      const de = refused(() => ship.Handle_Board([BLOCKED], { languageID: "DE" }, null));
      assert.strictEqual(en, "Ship is deployed as a wing copy. Use !flotte return first.");
      assert.notStrictEqual(de, en);
      assert.ok(de.includes("!flotte return") && !/\{[a-zA-Z]+\}/.test(de), de);
      const inv = new InvBrokerService();
      const overEn = refused(() => inv.Handle_TrashItems([[1, 2, 3, 4], HANGAR], { languageID: "EN" }, null));
      const overDe = refused(() => inv.Handle_TrashItems([[1, 2, 3, 4], HANGAR], { languageID: "DE" }, null));
      assert.ok(overEn.startsWith("Too many items") && overEn.includes("(limit 3)"), overEn);
      assert.notStrictEqual(overDe, overEn);
      assert.ok(overDe.includes("3") && !/\{[a-zA-Z]+\}/.test(overDe), overDe);
    } finally {
      unwrapShip(saved);
    }
  });

  test("G7 cargo exemption on: Add from the host hold into the hull with a copy and MultiAdd from that hull to the "
    + "host reach the original and count guard.cargo.allowed; without the exemption both are refused", () => {
    const saved = saveShip();
    try {
      const rig = cargoRig();
      assert.deepStrictEqual(rig.result.cargo, { on: true, reason: null });
      assert.strictEqual(rig.inv.Handle_Add([FREE, HOST], rig.hull, null).from, "Add");
      const multi = rig.inv.Handle_MultiAdd([{ type: "list", items: [STACK_A, STACK_B] }, BLOCKED], rig.host, null);
      assert.strictEqual(multi.from, "MultiAdd");
      assert.strictEqual(rig.inv.adds, 1);
      assert.strictEqual(rig.counters["guard.cargo.allowed"], 2);
      assert.strictEqual(rig.result.counters, rig.counters);
    } finally {
      unwrapShip(saved);
    }
    try {
      const off = cargoRig({ noExempt: true });
      assert.deepStrictEqual(off.result.cargo, { on: false, reason: "off" });
      const notify = refused(() => off.inv.Handle_Add([FREE, HOST], off.hull, null));
      assert.strictEqual(notify, "Ship is deployed as a wing copy. Use !wing return first.");
      refused(() => off.inv.Handle_MultiAdd([[STACK_A, STACK_B], BLOCKED], off.host, null));
      assert.strictEqual(off.inv.adds, 0);
      assert.strictEqual(off.counters["guard.cargo.allowed"], undefined);
    } finally {
      unwrapShip(saved);
    }
  });

  test("G8 cargo exemption refusals: ship item, slot or drone bay target, drone bay source, LOST record, item in "
    + "another hull, a third blocked hull, container context, source 0; MultiMerge stays refused uncounted", () => {
    const saved = saveShip();
    try {
      const rig = cargoRig({ wingIds: [BLOCKED, BLOCKED2] });
      const { inv, hull, host, can } = rig;
      refused(() => inv.Handle_Add([SHIP_ITEM, HOST], hull, null));
      refused(() => inv.Handle_Add([FREE, HOST], hull, { flag: 27 }));
      refused(() => inv.Handle_Add([FREE, HOST], hull, { type: "dict", entries: [["flag", 87]] }));
      refused(() => inv.Handle_Add([DRONE_STACK, HOST], hull, null));
      rig.wing.lost.add(BLOCKED);
      refused(() => inv.Handle_Add([FREE, HOST], hull, null));
      rig.wing.lost.clear();
      refused(() => inv.Handle_MultiAdd([[STACK_A, OTHER_STACK], BLOCKED], host, null));
      refused(() => inv.Handle_MultiAdd([[STACK_A, BLOCKED2], BLOCKED], host, null));
      refused(() => inv.Handle_Add([BAY_STACK, BLOCKED], can, null));
      refused(() => inv.Handle_Add([FREE, 0], hull, null));
      const cargoKeys = () => Object.keys(rig.counters).filter((k) => k.startsWith("guard.cargo.")).sort();
      const before = cargoKeys();
      refused(() => inv.Handle_MultiMerge([[[FREE, BLOCKED, 1]]], hull, null));
      assert.deepStrictEqual(cargoKeys(), before);
      assert.deepStrictEqual(Object.fromEntries(before.map((k) => [k, rig.counters[k]])), {
        "guard.cargo.refused.BLOCKED_OTHER": 1,
        "guard.cargo.refused.CONTEXT": 1,
        "guard.cargo.refused.ITEM_IS_SHIP": 1,
        "guard.cargo.refused.LOST": 1,
        "guard.cargo.refused.SOURCE_FLAG": 1,
        "guard.cargo.refused.SOURCE_MISMATCH": 2,
        "guard.cargo.refused.TARGET_FLAG": 2,
      });
      assert.strictEqual(inv.adds, 0);
    } finally {
      unwrapShip(saved);
    }
  });

  test("G9 an error inside the cargo decision refuses the move and counts guard.cargo.error", () => {
    const saved = saveShip();
    try {
      const rig = cargoRig({ findItemById: () => {
        throw new Error("store bug");
      } });
      refused(() => rig.inv.Handle_Add([FREE, HOST], rig.hull, null));
      assert.strictEqual(rig.counters["guard.cargo.error"], 1);
      assert.strictEqual(rig.counters["guard.cargo.allowed"], undefined);
      assert.strictEqual(rig.inv.adds, 0);
    } finally {
      unwrapShip(saved);
    }
  });

  test("G10 installGuardsFromGame: flag off -> cargo off, only itemStore loaded for item locations; flag on with the "
    + "guardCargo probe down -> guards still installed, cargo off with the probe reason", () => {
    function gameAdapter(available) {
      const required = [];
      const exportsOf = {
        "services/ship/shipService": ShipServiceFixture,
        "services/inventory/invBrokerService": invBrokerFixture(),
        "common/machoErrors": { throwWrappedUserError },
        "services/inventory/itemStore": { ITEM_FLAGS: { CARGO_HOLD }, findItemById: () => null },
        "services/mining/miningInventory": { MINING_SHIP_BAY_FLAGS: [ORE_HOLD] },
      };
      return { required, isConsumerAvailable: (name) => available.includes(name),
        requireGame: (rel) => {
          required.push(rel);
          return { ok: true, exports: exportsOf[rel] };
        } };
    }
    const saved = saveShip();
    const itemModules = ["services/inventory/itemStore", "services/mining/miningInventory"];
    try {
      const adapter = gameAdapter(["guards", "guardCargo"]);
      const off = installGuardsFromGame(adapter, fakeWing([]), { guardMaxScannedIds: 256 });
      assert.strictEqual(off.ok, true);
      assert.deepStrictEqual(off.cargo, { on: false, reason: "off" });
      assert.deepStrictEqual(adapter.required.filter((rel) => itemModules.includes(rel)),
        ["services/inventory/itemStore"], "item locations for the guard; no cargo modules");
    } finally {
      unwrapShip(saved);
    }
    try {
      const adapter = gameAdapter(["guards"]);
      const down = installGuardsFromGame(adapter, fakeWing([]),
        { guardMaxScannedIds: 256, guardCargoMovesEnabled: true });
      assert.strictEqual(down.ok, true);
      assert.deepStrictEqual(down.cargo, { on: false, reason: "probe_guardCargo_unavailable" });
    } finally {
      unwrapShip(saved);
    }
    try {
      const adapter = gameAdapter(["guards", "guardCargo"]);
      const on = installGuardsFromGame(adapter, fakeWing([]),
        { guardMaxScannedIds: 256, guardCargoMovesEnabled: true });
      assert.deepStrictEqual([on.ok, on.cargo], [true, { on: true, reason: null }]);
      assert.deepStrictEqual([...new Set(adapter.required.filter((rel) => itemModules.includes(rel)))], itemModules);
    } finally {
      unwrapShip(saved);
    }
  });

  test("G11 source 0: Add or MultiAdd of an item that lies in a hull with a copy, bound to the host, is refused with "
    + "and without the cargo exemption; MultiMerge and TrashItems of such an item too; items outside such hulls and a "
    + "declared source still behave as before; installGuardsFromGame wires item locations", () => {
    const saved = saveShip();
    try {
      const rig = cargoRig({ locations: true });
      refused(() => rig.inv.Handle_Add([STACK_A, 0], rig.host, null));
      refused(() => rig.inv.Handle_MultiAdd([[STACK_A, STACK_B], 0], rig.host, null));
      assert.strictEqual(rig.counters["guard.cargo.refused.BLOCKED_OTHER"], 2);
      refused(() => rig.inv.Handle_MultiMerge([[[STACK_A, FREE, 1]]], rig.host, null));
      refused(() => rig.inv.Handle_TrashItems([[STACK_A]], rig.host, null));
      assert.strictEqual(rig.inv.Handle_Add([FREE, 0], rig.host, null).from, "Add");
      assert.strictEqual(rig.inv.Handle_MultiAdd([[STACK_A, STACK_B], BLOCKED], rig.host, null).from, "MultiAdd");
      assert.strictEqual(rig.counters["guard.cargo.allowed"], 1);
      assert.strictEqual(rig.inv.adds, 1);
    } finally {
      unwrapShip(saved);
    }
    try {
      const off = cargoRig({ locations: true, noExempt: true });
      refused(() => off.inv.Handle_Add([STACK_A, 0], off.host, null));
      assert.strictEqual(off.inv.Handle_Add([FREE, 0], off.host, null).from, "Add");
      assert.strictEqual(off.inv.adds, 1);
    } finally {
      unwrapShip(saved);
    }
    try {
      const InvBrokerService = invBrokerFixture();
      const items = new Map([[STACK_A, { itemID: STACK_A, locationID: BLOCKED }], [FREE, { itemID: FREE,
        locationID: HOST }]]);
      const exportsOf = {
        "services/ship/shipService": ShipServiceFixture,
        "services/inventory/invBrokerService": InvBrokerService,
        "common/machoErrors": { throwWrappedUserError },
        "services/inventory/itemStore": { findItemById: (id) => items.get(id) || null },
      };
      const adapter = { isConsumerAvailable: (name) => name === "guards",
        requireGame: (rel) => ({ ok: true, exports: exportsOf[rel] }) };
      const result = installGuardsFromGame(adapter, fakeWing([BLOCKED]), { guardMaxScannedIds: 256 });
      assert.deepStrictEqual([result.ok, result.itemLocations], [true, true]);
      const inv = new InvBrokerService();
      refused(() => inv.Handle_Add([STACK_A, 0], {}, null));
      assert.strictEqual(inv.Handle_Add([FREE, 0], {}, null).from, "Add");
    } finally {
      unwrapShip(saved);
    }
  });

  test("G12 source 0 with nested containers: an item two containers deep in a hull with a copy is refused at "
    + "guardLocationDepth 4 (also with the container named as source), passes at depth 2; depth 1 refuses only "
    + "what lies directly in the hull", () => {
    const saved = saveShip();
    try {
      const rig = cargoRig({ locations: true, depth: 4 });
      refused(() => rig.inv.Handle_Add([NESTED_STACK, 0], rig.host, null));
      refused(() => rig.inv.Handle_Add([NESTED_STACK, INNER_CAN], rig.host, null));
      refused(() => rig.inv.Handle_Add([INNER_CAN, 0], rig.host, null));
      assert.strictEqual(rig.inv.Handle_Add([FREE, 0], rig.host, null).from, "Add");
      assert.strictEqual(rig.inv.adds, 1);
    } finally {
      unwrapShip(saved);
    }
    try {
      const shallow = cargoRig({ locations: true, depth: 2 });
      assert.strictEqual(shallow.inv.Handle_Add([NESTED_STACK, 0], shallow.host, null).from, "Add");
      refused(() => shallow.inv.Handle_Add([INNER_CAN, 0], shallow.host, null));
    } finally {
      unwrapShip(saved);
    }
    try {
      const one = cargoRig({ locations: true, depth: 1 });
      refused(() => one.inv.Handle_Add([STACK_A, 0], one.host, null));
      refused(() => one.inv.Handle_Add([CAN_IN_HULL, 0], one.host, null));
      assert.strictEqual(one.inv.Handle_Add([INNER_CAN, 0], one.host, null).from, "Add");
    } finally {
      unwrapShip(saved);
    }
  });
};
