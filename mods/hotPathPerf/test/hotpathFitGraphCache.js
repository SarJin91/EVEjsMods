"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const { createFitGraphCache } = require("../lib/fitGraphCache");

const CHARGE_CATEGORY_ID = 8;

const fitting = {
  isShipFittingFlag: (flagID) => Number(flagID) >= 11 && Number(flagID) <= 34,
  isFittedModuleItem(item) {
    return Boolean(item) && this.isShipFittingFlag(item.flagID) && Number(item.categoryID) !== CHARGE_CATEGORY_ID;
  },
  isEffectivelyOnlineModule(item) {
    return this.isFittedModuleItem(item) && !(item.moduleState && item.moduleState.online === false);
  },
};

function cacheConfig(overrides = {}) {
  return { maxEntries: 256, perHostMax: 48, dryRun: false, verify: false, verifySample: 1, ...overrides };
}

function createFakeBuilder() {
  const counter = { builds: 0 };
  function build(context, options = {}) {
    counter.builds += 1;
    const states = options.moduleStates instanceof Map ? options.moduleStates : new Map();
    const items = new Map();
    let skillSum = 0;
    for (const [, record] of context.skillMap) skillSum += Number(record.skillLevel) || 0;
    items.set(context.shipID, { itemID: context.shipID, kind: "ship", state: "online",
      attributes: { 1: context.dogmaFittedItems.length, 3: skillSum } });
    for (const item of context.dogmaFittedItems) {
      const rest = fitting.isEffectivelyOnlineModule(item) ? "online" : "offline";
      items.set(item.itemID, { itemID: item.itemID, kind: "module", state: states.get(item.itemID) || rest,
        attributes: { 2: item.typeID, 4: Number(item.flagID), 5: String(item.customInfo || "") } });
    }
    const valueOf = (itemID, attributeID) => {
      const item = items.get(itemID);
      return item ? item.attributes[attributeID] : undefined;
    };
    const graph = {
      addItem(record) { items.set(record.itemID, { state: "online", attributes: {}, ...record }); },
      addLiteralModifier(itemID, attributeID, operation, value) {
        const item = items.get(itemID);
        if (item) item.attributes[attributeID] = value;
      },
      startEffects() {},
      setItemState(itemID, state) {
        const item = items.get(itemID);
        if (item) item.state = state;
      },
      getValue: valueOf,
      getValueWith: valueOf,
      getAttributes(itemID) {
        const item = items.get(itemID);
        return item ? { ...item.attributes, state: item.state } : null;
      },
      hasModifiers: () => false,
      explain: () => [],
      items,
    };
    return { graph, context, characterItemID: "character" };
  }
  return { build, counter };
}

function fitted(itemID, typeID, flagID, extra = {}) {
  return { itemID, typeID, flagID, categoryID: 7, ...extra };
}

function fitContext(shipID, modules, skillLevel = 5) {
  return {
    charID: 0,
    shipID,
    shipTypeID: 587,
    isStructureHost: false,
    baseAttributeOverrides: {},
    dogmaFittedItems: modules,
    hiddenModifierItems: [],
    skillMap: new Map([[3300, { skillLevel }]]),
  };
}

const GRAPH_JS = path.resolve(__dirname, "../../../server/src/services/dogma/evaluator/graph.js");

function miniStaticData() {
  const types = {
    1373: { info: { groupID: 1, categoryID: 3 }, attributes: {}, effects: [] },
    100: { info: { groupID: 25, categoryID: 6 }, attributes: { 37: 300, 9: 1000 }, effects: [] },
    200: {
      info: { groupID: 46, categoryID: 7 },
      attributes: { 20: 50, 30: 10 },
      effects: [
        { effectID: 16, effectCategoryID: 4, modifierInfo: [] },
        { effectID: 6730, effectCategoryID: 1, modifierInfo: [
          { domain: "shipID", func: "ItemModifier", modifiedAttributeID: 37, modifyingAttributeID: 20, operation: 6 },
        ] },
        { effectID: 13, effectCategoryID: 4, modifierInfo: [
          { domain: "shipID", func: "ItemModifier", modifiedAttributeID: 9, modifyingAttributeID: 30, operation: 2 },
        ] },
      ],
    },
  };
  const definitions = { 37: { stackable: false }, 9: { stackable: true }, 20: { stackable: true }, 30: { stackable: true } };
  return {
    getTypeInfo: (typeID) => (types[typeID] ? types[typeID].info : null),
    getTypeAttributes: (typeID) => (types[typeID] ? types[typeID].attributes : null),
    getTypeEffects: (typeID) => (types[typeID] ? types[typeID].effects : []),
    getAttributeDefinition: (attributeID) => definitions[attributeID] || null,
  };
}

function createMiniBuilder(createDogmaGraph) {
  const staticData = miniStaticData();
  const counter = { builds: 0 };
  function build(context, options = {}) {
    counter.builds += 1;
    const states = options.moduleStates instanceof Map ? options.moduleStates : null;
    const graph = createDogmaGraph(staticData);
    graph.addItem({ itemID: "character", typeID: 1373, kind: "character" });
    graph.addItem({ itemID: context.shipID, typeID: context.shipTypeID, kind: "ship" });
    for (const item of context.dogmaFittedItems) {
      const rest = fitting.isEffectivelyOnlineModule(item) ? "online" : "offline";
      graph.addItem({ itemID: item.itemID, typeID: item.typeID, kind: "module", state: (states && states.get(item.itemID)) || rest });
    }
    graph.startEffects();
    return { graph, context, characterItemID: "character" };
  }
  return { build, counter };
}

function register({ test }) {
  test("FG1 key: equal content in new objects is one build and one hit; each changed input builds again", () => {
    const { build, counter } = createFakeBuilder();
    const cache = createFitGraphCache({ fitting, config: cacheConfig() });
    const wrapped = cache.wrap(build);
    const make = (overrides = {}, skillLevel = 5) => fitContext(9001, [fitted(11, 3170, 27, overrides)], skillLevel);
    const first = wrapped(make(), { moduleStates: new Map(), itemModifierEntries: new Map([[11, [{ value: 1 }]]]) });
    const ctx = make();
    const second = wrapped(ctx, { moduleStates: new Map(), itemModifierEntries: new Map([[11, [{ value: 1 }]]]) });
    assert.strictEqual(counter.builds, 1);
    assert.strictEqual(cache.stats().hits, 1);
    assert.strictEqual(second.context, ctx);
    assert.notStrictEqual(first, second);
    assert.deepStrictEqual(second.graph.getAttributes(11), first.graph.getAttributes(11));

    wrapped(make({ moduleState: { online: false } }), {});
    assert.strictEqual(counter.builds, 2, "online state");
    wrapped(make({ customInfo: "{\"attributes\":{\"20\":55}}" }), {});
    assert.strictEqual(counter.builds, 3, "customInfo");
    wrapped(make(), { itemModifierEntries: new Map([[11, [{ value: 2 }]]]) });
    assert.strictEqual(counter.builds, 4, "itemModifierEntries");
    wrapped(make({}, 4), {});
    assert.strictEqual(counter.builds, 5, "skill level");
    wrapped(make(), {});
    assert.strictEqual(counter.builds, 6, "no itemModifierEntries");
    wrapped(make(), {});
    assert.strictEqual(counter.builds, 6);
  });

  test("FG2 eviction: the per-host cap drops the host's oldest, the global cap drops the oldest overall", () => {
    const { build } = createFakeBuilder();
    const cache = createFitGraphCache({ fitting, config: cacheConfig({ maxEntries: 4, perHostMax: 2 }) });
    const wrapped = cache.wrap(build);
    const call = (shipID, typeID) => wrapped(fitContext(shipID, [fitted(shipID * 10, typeID, 27)]), {});
    call(1, 100);
    call(1, 101);
    call(1, 102);
    assert.strictEqual(cache.stats().evictions, 1);
    assert.strictEqual(cache.stats().entries, 2);
    call(2, 200);
    call(2, 201);
    assert.strictEqual(cache.stats().entries, 4);
    call(3, 300);
    assert.strictEqual(cache.stats().evictions, 2);
    assert.strictEqual(cache.stats().entries, 4);
    const before = cache.stats().builds;
    call(2, 201);
    call(1, 102);
    assert.strictEqual(cache.stats().hits, 2);
    assert.strictEqual(cache.stats().builds, before);
    call(1, 101);
    assert.strictEqual(cache.stats().builds, before + 1, "the oldest overall was evicted");
    call(1, 100);
    assert.strictEqual(cache.stats().builds, before + 2, "the host's oldest was evicted");
    assert.strictEqual(cache.stats().evictions, 4);
    call(2, 201);
    assert.strictEqual(cache.stats().hits, 3);
  });

  test("FG3 refit: a changed module list or flag on the same host builds again and never serves the old entry", () => {
    const { build, counter } = createFakeBuilder();
    const cache = createFitGraphCache({ fitting, config: cacheConfig() });
    const wrapped = cache.wrap(build);
    const base = () => [fitted(11, 3170, 27)];
    wrapped(fitContext(9001, base()), {});
    const added = wrapped(fitContext(9001, [...base(), fitted(12, 3170, 28)]), {});
    assert.strictEqual(counter.builds, 2);
    assert.strictEqual(added.graph.getValue(9001, 1), 2);
    const moved = wrapped(fitContext(9001, [fitted(11, 3170, 29)]), {});
    assert.strictEqual(counter.builds, 3);
    assert.strictEqual(moved.graph.getValue(11, 4), 29);
    const cargo = wrapped(fitContext(9001, [fitted(11, 3170, 5)]), {});
    assert.strictEqual(counter.builds, 4);
    assert.strictEqual(cargo.graph.getValue(11, 4), 5);
  });

  test("FG4 facade on the vendor graph: flipped states equal a build with those states; a second pass hits the cache", () => {
    if (!fs.existsSync(GRAPH_JS)) {
      console.log("SKIP FG4: vendor graph.js not found");
      return;
    }
    const { createDogmaGraph } = require(GRAPH_JS);
    const { build, counter } = createMiniBuilder(createDogmaGraph);
    const cache = createFitGraphCache({ fitting, config: cacheConfig() });
    const wrapped = cache.wrap(build);
    const ctx = () => fitContext(5000, [fitted(51, 200, 27), fitted(52, 200, 28), fitted(53, 200, 29)]);
    const states = new Map([[51, "active"], [52, "active"], [53, "offline"]]);
    const reference = build(ctx(), { moduleStates: states }).graph;
    const flipped = build(ctx(), { moduleStates: new Map() }).graph;
    for (const [itemID, state] of states) flipped.setItemState(itemID, state);
    const ids = [5000, 51, 52, 53];

    const pass = () => {
      const facade = wrapped(ctx(), { moduleStates: new Map() }).graph;
      for (const item of facade.items.values()) {
        if (states.has(item.itemID)) facade.setItemState(item.itemID, states.get(item.itemID));
      }
      return ids.map((itemID) => facade.getAttributes(itemID));
    };
    const expected = ids.map((itemID) => reference.getAttributes(itemID));
    assert.notStrictEqual(expected[0][37], 300, "the active effect reaches the hull");
    assert.deepStrictEqual(ids.map((itemID) => flipped.getAttributes(itemID)), expected);
    counter.builds = 0;
    assert.deepStrictEqual(pass(), expected);
    assert.strictEqual(counter.builds, 2);
    assert.deepStrictEqual(pass(), expected);
    assert.strictEqual(counter.builds, 2, "the second pass is served from the cache");
    assert.ok(cache.stats().resolves >= 2);
  });

  test("FG5 bypass, detach and verify: no entry on bypass, a private copy on mutation, stale verify disables the cache", () => {
    const { build, counter } = createFakeBuilder();
    const lines = [];
    const cache = createFitGraphCache({ fitting, config: cacheConfig(), log: (line) => lines.push(line) });
    const wrapped = cache.wrap(build);
    const ctx = () => fitContext(9001, [fitted(11, 3170, 27)]);
    wrapped(ctx(), { character: { typeID: 1373 } });
    wrapped(ctx(), { somethingNew: 1 });
    wrapped({ ...ctx(), charID: 90000001 }, {});
    const s = cache.stats();
    assert.deepStrictEqual(s.bypass, { character: 1, implants: 1, option: 1, keyError: 0 });
    assert.deepStrictEqual([...s.unknownOptions], ["somethingNew"]);
    assert.strictEqual(s.entries, 0);

    const facade = wrapped(ctx(), {}).graph;
    facade.addLiteralModifier(11, 2, 7, 999);
    assert.strictEqual(facade.getValue(11, 2), 999);
    assert.strictEqual(cache.stats().detach, 1);
    assert.strictEqual(wrapped(ctx(), {}).graph.getValue(11, 2), 3170, "the shared entry is untouched");

    const verifying = createFitGraphCache({ fitting, config: cacheConfig({ verify: true }), log: (line) => lines.push(line) });
    const checked = verifying.wrap(build);
    checked(ctx(), {}).graph.items.get(11).attributes[2] = 1;
    checked(ctx(), {});
    assert.deepStrictEqual(verifying.status(), { state: "disabled", disabledReason: "stale" });
    assert.strictEqual(verifying.stats().verifyMismatch, 1);
    assert.ok(lines.some((line) => line.includes("reason=stale")));
    const buildsBefore = counter.builds;
    const after = checked(ctx(), {});
    assert.strictEqual(counter.builds, buildsBefore + 1);
    assert.strictEqual(after.graph.getValue(11, 2), 3170);
    assert.ok(Object.getOwnPropertyDescriptor(after.graph, "items").value instanceof Map, "the original's own graph");
    assert.match(verifying.drainStatsLines()[0], /^fitGraphCache: state=disabled:stale .*verify=ok:0\/mismatch:1$/);
  });

  test("FG6 vendor loop: items.has before every setItemState resolves once; a failed build keeps the pending flips; items is read-only", () => {
    const { build, counter } = createFakeBuilder();
    let failNext = false;
    const flaky = (context, options) => {
      if (failNext) {
        failNext = false;
        throw new Error("builder failed");
      }
      return build(context, options);
    };
    const cache = createFitGraphCache({ fitting, config: cacheConfig() });
    const wrapped = cache.wrap(flaky);
    const modules = [fitted(11, 3170, 27), fitted(12, 3170, 28), fitted(13, 3170, 29)];
    const pass = () => {
      const facade = wrapped(fitContext(9001, modules), { moduleStates: new Map() }).graph;
      for (const item of modules) {
        if (!facade.items.has(item.itemID)) continue;
        facade.setItemState(item.itemID, "active");
      }
      return facade;
    };
    const first = pass();
    assert.strictEqual(first.getAttributes(13).state, "active");
    assert.strictEqual(cache.stats().resolves, 1);
    assert.strictEqual(counter.builds, 2);
    pass().getAttributes(11);
    assert.strictEqual(counter.builds, 2, "the second pass is served from the cache");

    const facade = wrapped(fitContext(9001, modules), { moduleStates: new Map() }).graph;
    facade.setItemState(12, "overloaded");
    failNext = true;
    assert.throws(() => facade.getAttributes(12), /builder failed/);
    assert.strictEqual(facade.getAttributes(12).state, "overloaded", "the pending flip survives a failed build");

    assert.strictEqual(facade.items.size, 4);
    assert.strictEqual(typeof facade.items.set, "undefined");
    assert.strictEqual(typeof facade.items.delete, "undefined");
    assert.throws(() => { facade.items.extra = 1; }, TypeError);
  });
}

module.exports = { register };
