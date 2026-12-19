"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const config = require("../../_support/configCache");
const D = require("../../../lib/adapter/clientDelivery");
const { createFuelWindow, PART_NAMES, CLIENT_SOURCE } = require("../../../lib/economy/fuelDepots/window");
const { buildView } = require("../../../lib/economy/fuelDepots/view");

const MOD_DIR = path.resolve(__dirname, "..", "..", "..");
const BUYER = 90000002;
const OWNER = 90000001;
const OTHER = 90000099;
const SYS_A = 30002100;
const SYS_B = 30002101;
const SYS_C = 30002102;
const SYS_D = 30002103;
const VIEW_KEYS = ["ok", "v", "rangeM", "systemId", "docked", "ship", "walletIsk", "depots", "mine", "mineError",
  "focus", "price"].sort();
const DEPOT_KEYS = ["depotId", "itemId", "typeId", "typeName", "ownerId", "own", "unitPriceIsk", "stockUnits",
  "isotopeTypeId", "isotopeName", "state", "distanceM", "inRange"].sort();

function resolve(extra = {}) {
  const r = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_FUEL_DEPOTS_ENABLED: "1", ...extra } });
  assert.ok(r.ok, JSON.stringify(r.errors));
  return r.config;
}

function fakeAdapter(online) {
  const calls = { publish: [], withdraw: 0, notify: [], registered: null };
  const part = { ready: false, setReady(f) { part.ready = f; }, stats: () => ({ composed: 0, skipped: 0 }) };
  return { calls, part,
    boardHookState: () => ({ status: "WRAPPED" }),
    publishClientPart(name, spec) {
      calls.publish.push([name, spec.maxOwnBytes, spec.names]);
      return { ok: true, delivery: part, bytes: 100 };
    },
    withdrawClientPart() {
      calls.withdraw += 1;
      return { ok: true };
    },
    registerFuelClientService(world, spec) {
      calls.registered = spec;
      return { ok: true, unregister() {} };
    },
    sendFuelNotification(characterId, type, payload) {
      if (!online.has(characterId)) return { ok: false, reason: "NO_SESSION" };
      calls.notify.push([characterId, type, payload]);
      return { ok: true };
    } };
}

function fakeService(opts = {}) {
  const seen = [];
  const codes = new Map();
  let listener = null;
  const svc = { seen,
    emit: (e) => listener(e),
    onSaleSettled(fn) {
      listener = fn;
      return { ok: true, unsubscribe() { listener = null; } };
    },
    quote(spec) {
      seen.push(["quote", spec.characterId]);
      return { ok: true, code: "00AB00CD00EF", depotId: spec.depotId, units: 500, unitPriceIsk: 700, totalIsk: 350000,
        expiresAt: 60000 };
    },
    confirm(spec) {
      seen.push(["confirm", spec.characterId]);
      const saleId = `p:${spec.characterId}:${spec.code}`;
      const duplicate = codes.has(spec.code);
      codes.set(spec.code, saleId);
      return { ok: true, saleId, state: "RESERVED", duplicate, units: 500, totalIsk: 350000 };
    },
    viewForCharacter: () => ({ ok: true, systemId: SYS_A, rangeM: 2500, ship: null, depots: [], price: {} }),
    ownerView: () => opts.ownerView || { ok: true, depots: [] },
    listOpenNear(systemIds) {
      seen.push(["listOpenNear", systemIds.length]);
      const systems = systemIds.filter((id) => (opts.depots || {})[id])
        .map((systemId) => ({ systemId, depots: opts.depots[systemId] }));
      return { ok: true, truncated: false, systems };
    } };
  return svc;
}

function req(characterId, args, extra = {}) {
  return { characterId, systemId: null, args, badArgs: false, ...extra };
}

function started(cfg, service, online, more = {}) {
  const adapter = fakeAdapter(online || new Set());
  const clock = { t: 0, now: () => clock.t };
  const w = createFuelWindow({ adapter, service, config: cfg, clock, log: () => {},
    readSource: () => "x = 1\n", ...more });
  assert.strictEqual(w.start().ok, true);
  return { w, adapter, clock, h: adapter.calls.registered.handlers };
}

module.exports = ({ test }) => {
  test("fuel-window-quote-confirm: same sale id, duplicate on repeat, character from the session, part fuel", () => {
    const cfg = resolve();
    const service = fakeService();
    const { w, adapter, h } = started(cfg, service);
    assert.deepStrictEqual(adapter.calls.publish, [["fuel", cfg.fuelDepots.window.maxClientPayloadBytes, PART_NAMES]]);
    assert.deepStrictEqual(PART_NAMES, D.PART_NAMES.fuel);
    assert.strictEqual(D.PART_PRIORITY.fuel, 15);
    assert.strictEqual(adapter.part.ready, true);
    const q = h.Quote(req(BUYER, [11, 500, OTHER]));
    assert.strictEqual(q.ok, true);
    assert.strictEqual(q.expiresInMs, 60000);
    const a = h.Confirm(req(BUYER, [q.code, OTHER]));
    const b = h.Confirm(req(BUYER, [q.code]));
    assert.strictEqual(a.saleId, b.saleId);
    assert.deepStrictEqual([a.duplicate, b.duplicate], [false, true]);
    assert.deepStrictEqual(service.seen, [["quote", BUYER], ["confirm", BUYER], ["confirm", BUYER]]);
    assert.strictEqual(h.Quote(req(BUYER, [-1])).reason, "BAD_ARGS");
    assert.strictEqual(h.Quote(req(BUYER, ["11"])).reason, "BAD_ARGS");
    w.stop();
    assert.strictEqual(adapter.calls.withdraw, 1);

    const off = started(resolve({ EVEJS_LNE_FUEL_DEPOTS_WINDOW_ENABLED: "0" }), fakeService());
    assert.deepStrictEqual(off.adapter.calls.publish, []);
    assert.strictEqual(off.h.GetView(req(BUYER, [])).reason, "DISABLED");
  });

  test("fuel-window-rate-limit-and-view: second GetView in the interval is refused, view rows cut to the limit", () => {
    const cfg = resolve();
    const { h, clock } = started(cfg, fakeService());
    assert.strictEqual(h.GetView(req(BUYER, [])).ok, true);
    clock.t = 500;
    const r = h.GetView(req(BUYER, []));
    assert.strictEqual(r.reason, "RATE_LIMIT");
    assert.strictEqual(r.retryMs, cfg.fuelDepots.window.minCallIntervalMs - 500);
    assert.strictEqual(h.GetView(req(OWNER, [])).ok, true);

    const row = (depotId) => ({ depotId, itemId: depotId + 1000, typeId: 340560, kind: "player",
      ownerCharacterId: OWNER, own: false, unitPriceIsk: 700, stockUnits: 300, isotopeTypeId: 16274, state: "OPEN",
      distanceM: null, inRange: false, extra: "x" });
    const view = buildView({ ok: true, systemId: SYS_A, rangeM: 2500, ship: { bayFree: 10, bayCap: 20, cargoFree: 5 },
      depots: [row(1), row(2)], price: { min: 1, max: 100000, suggested: null } }, null, null,
    { names: new Map([[16274, "Helium Isotopes"]]) }, { listLimit: 1, recentSales: 5 });
    assert.deepStrictEqual(Object.keys(view).sort(), VIEW_KEYS);
    assert.strictEqual(view.depots.length, 1);
    assert.deepStrictEqual(Object.keys(view.depots[0]).sort(), DEPOT_KEYS);
    assert.strictEqual(view.depots[0].distanceM, -1);
    assert.strictEqual(view.depots[0].isotopeName, "Helium Isotopes");
    assert.strictEqual(view.price.suggested, -1);
    const packed = D.buildPayload(fs.readFileSync(CLIENT_SOURCE, "utf8").replace(/\r\n/g, "\n"),
      cfg.fuelDepots.window.maxClientPayloadBytes, PART_NAMES);
    assert.strictEqual(packed.ok, true, JSON.stringify(packed));
  });

  test("fuel-window-push: a settled sale reaches buyer and owner with their role, an offline owner is counted", () => {
    const service = fakeService();
    const { w, adapter } = started(resolve(), service, new Set([BUYER, OWNER]));
    service.emit({ saleId: "p:1:A", depotId: 3, buyerCharacterId: BUYER, ownerCharacterId: OWNER, state: "DONE",
      units: 40 });
    assert.deepStrictEqual(adapter.calls.notify.map((n) => [n[0], n[1]]),
      [[BUYER, "OnLneFuelChanged"], [OWNER, "OnLneFuelChanged"]]);
    assert.deepStrictEqual(adapter.calls.notify[0][2],
      { v: 1, saleId: "p:1:A", depotId: 3, state: "DONE", units: 40, role: "buyer" });
    assert.deepStrictEqual(adapter.calls.notify[1][2],
      { v: 1, saleId: "p:1:A", depotId: 3, state: "DONE", units: 40, role: "owner" });

    const service2 = fakeService();
    const two = started(resolve(), service2, new Set([BUYER]));
    service2.emit({ saleId: "p:1:B", depotId: 3, buyerCharacterId: BUYER, ownerCharacterId: OWNER, state: "DONE" });
    assert.strictEqual(two.adapter.calls.notify.length, 1);
    const c = two.w.getStatus().counters;
    assert.deepStrictEqual([c.pushes, c.pushNoSession], [1, 1]);
    w.stop();
  });

  test("fuel-window-nearby: breadth first search stops at whereMaxJumps", () => {
    const line = new Map([[SYS_A, [SYS_B]], [SYS_B, [SYS_A, SYS_C]], [SYS_C, [SYS_B, SYS_D]], [SYS_D, [SYS_C]]]);
    const service = fakeService({ depots: { [SYS_B]: [{ depotId: 1, unitPriceIsk: 700, stockUnits: 300 },
      { depotId: 3, unitPriceIsk: 100, stockUnits: 0 }],
    [SYS_D]: [{ depotId: 2, unitPriceIsk: 500, stockUnits: 900 }] } });
    const { h } = started(resolve({ EVEJS_LNE_FUEL_DEPOTS_WHERE_MAX_JUMPS: "2" }), service, null,
      { graph: () => ({ getNeighbors: (id) => line.get(id) }) });
    const r = h.GetNearby(req(BUYER, [], { systemId: SYS_A }));
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.systems, [{ systemId: SYS_B, jumps: 1, depots: 1, minPriceIsk: 700, stockUnits: 300 }]);
  });

  test("fuel-window-nearby-one-read: 1000 systems without depots at 50 jumps ask the service once", () => {
    const first = 30010000;
    const count = 1000;
    const ring = (id) => [first + ((id - first + 1) % count), first + ((id - first + count - 1) % count)];
    const service = fakeService();
    const { h } = started(resolve({ EVEJS_LNE_FUEL_DEPOTS_WHERE_MAX_JUMPS: "50" }), service, null,
      { graph: () => ({ getNeighbors: ring }) });
    const r = h.GetNearby(req(BUYER, [], { systemId: first }));
    assert.deepStrictEqual([r.ok, r.systems, r.truncated], [true, [], 0]);
    assert.deepStrictEqual(service.seen, [["listOpenNear", 101]]);
  });

  test("fuel-window-view-owner-error: a failed owner read is reported, not shown as no own depots", () => {
    const { h } = started(resolve(), fakeService({ ownerView: { ok: false, reason: "TX_FAILED" } }));
    const v = h.GetView(req(OWNER, []));
    assert.deepStrictEqual([v.ok, v.mine, v.mineError], [true, [], "TX_FAILED"]);
    const { h: fine } = started(resolve(), fakeService());
    assert.strictEqual(fine.GetView(req(OWNER, [])).mineError, "");
  });

  test("fuel-window-mine-stations: jumps from the pilot system over the graph, rows cut to mineLimit, unregistered "
    + "stations keep depot 0", () => {
    const line = new Map([[SYS_A, [SYS_B]], [SYS_B, [SYS_A, SYS_C]], [SYS_C, [SYS_B, SYS_D]], [SYS_D, [SYS_C]]]);
    const seen = {};
    const mine = (itemId, systemId, jumps) => ({ depotId: null, itemId, systemId, jumps, active: true,
      reinforced: false, state: null, stockUnits: 40, isotopeTypeId: null, reservedUnits: 0, soldUnits: 0,
      soldIsk: 0, recent: [] });
    const service = fakeService();
    service.ownerView = (characterId, o) => {
      seen.opts = { maxItems: o.stations.maxItems, limit: o.stations.limit };
      seen.jumps = [...o.stations.jumpsOf([SYS_C, SYS_A, 30009999])];
      return { ok: true, stationsError: null, depots: [mine(1, SYS_A, 0), mine(2, SYS_C, 2), mine(3, SYS_D, 3)] };
    };
    const cfg = resolve({ EVEJS_LNE_FUEL_DEPOTS_WINDOW_MINE_LIMIT: "2", EVEJS_LNE_FUEL_DEPOTS_WINDOW_MINE_SCAN_LIMIT: "7" });
    const { h } = started(cfg, service, null, { graph: () => ({ getNeighbors: (id) => line.get(id) }) });
    const v = h.GetView(req(OWNER, []));
    assert.deepStrictEqual(seen.opts, { maxItems: 7, limit: 2 });
    assert.deepStrictEqual(new Map(seen.jumps).get(SYS_C), 2);
    assert.strictEqual(new Map(seen.jumps).has(30009999), false);
    assert.deepStrictEqual(v.mine.map((r) => [r.itemId, r.depotId, r.systemId, r.jumps, r.active, r.reinforced]),
      [[1, 0, SYS_A, 0, 1, 0], [2, 0, SYS_C, 2, 1, 0]]);
    const unknown = buildView({ ok: true }, { ok: true, stationsError: "SEAM_ERROR", depots: [{ itemId: 4 }] }, null,
      null, { listLimit: 5, mineLimit: 5 });
    assert.deepStrictEqual([unknown.mineError, unknown.mine[0].jumps, unknown.mine[0].active], ["SEAM_ERROR", -1, -1]);
    const open = buildView({ ok: true }, { ok: true, depots: [{ itemId: 6 }, { itemId: 7 }, { itemId: 8, depotId: 3 }] },
      null, null, { listLimit: 5, mineLimit: 1 });
    assert.deepStrictEqual(open.mine.map((r) => r.itemId), [6, 8], "an open sale is never cut by mineLimit");
  });

  test("fuel-window-mine-docked: a docked pilot gets the station list with jumps from the station system, no depots "
    + "to buy from and no focus", () => {
    const line = new Map([[SYS_A, [SYS_B]], [SYS_B, [SYS_A, SYS_C]], [SYS_C, [SYS_B]]]);
    const seen = [];
    const service = fakeService();
    service.viewForCharacter = () => ({ ok: false, reason: "NOT_IN_SPACE", detail: "ship" });
    service.describeItem = () => {
      seen.push("describe");
      return { ok: false, reason: "NOT_IN_SPACE" };
    };
    service.ownerView = (characterId, o) => {
      seen.push(new Map(o.stations.jumpsOf([SYS_C])).get(SYS_C));
      return { ok: true, stationsError: null, depots: [{ itemId: 5, systemId: SYS_C, jumps: 1, active: true }] };
    };
    const { h, clock } = started(resolve(), service, null, { graph: () => ({ getNeighbors: (id) => line.get(id) }) });
    const v = h.GetView(req(OWNER, [5], { systemId: SYS_B }));
    assert.deepStrictEqual([v.ok, v.docked, v.systemId, v.depots, v.focus, v.mine.map((r) => r.itemId)],
      [true, 1, SYS_B, [], null, [5]]);
    assert.deepStrictEqual(seen, [1]);
    clock.t = 60000;
    assert.strictEqual(h.GetView(req(OWNER, [])).reason, "NOT_IN_SPACE", "no session system = refusal as before");
  });
};
