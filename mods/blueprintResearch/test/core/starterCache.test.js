"use strict";

const assert = require("node:assert/strict");
const { createLazyCatalog, createStarterSource } = require("../../lib/runtime");
const { starterMailbox } = require("../../lib/adapter/starterMailbox");
const { cfg } = require("../helpers");

const ROWS = Object.freeze([
  { blueprintTypeId: 1075, productTypeId: 443, maxRuns: 300, bpPublished: true, copyable: true,
    productCategoryId: 7, productName: "Ship Scanner I", blueprintName: "Ship Scanner I Blueprint" },
  { blueprintTypeId: 2455, productTypeId: 2454, maxRuns: 300, bpPublished: true, copyable: true,
    productCategoryId: 18, productName: "Hobgoblin I", blueprintName: "Hobgoblin I Blueprint" },
]);

module.exports = ({ test }) => {
  test("starter list is read again only when the mailbox changes", () => {
    const c = cfg({ starterEnabled: true, starterExternalEnabled: true, starterTypeIds: [1075] });
    const globalObj = {};
    const box = starterMailbox(globalObj);
    const starter = createStarterSource(c, globalObj, { log() {} });
    const first = starter.ids();
    assert.deepEqual([...first], [1075]);
    assert.equal(starter.ids(), first);

    const outside = [2455];
    box.set("outlands", outside);
    const second = starter.ids();
    assert.deepEqual([...second], [1075, 2455]);
    assert.equal(starter.ids(), second);
    outside.push(443);
    assert.deepEqual([...starter.ids()], [1075, 2455, 443]);
  });

  test("catalog lookups reuse the starter index while the list is the same", () => {
    let reads = 0;
    const ids = new Proxy([2455], { get(target, key, receiver) {
      if (key === "map") reads += 1;
      return Reflect.get(target, key, receiver);
    } });
    const catalog = createLazyCatalog(() => ({ ok: true, rows: ROWS }), cfg(), () => {}, () => 0, () => ids);
    assert.equal(catalog.byProduct(2454).starter, true);
    const warm = reads;
    for (let i = 0; i < 5; i += 1) {
      assert.equal(catalog.byProduct(2454).starter, true);
      assert.equal(catalog.resolve(2455).productTypeId, 2454);
    }
    assert.equal(reads, warm);
  });
};
