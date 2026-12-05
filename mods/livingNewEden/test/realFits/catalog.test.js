"use strict";

const assert = require("node:assert");
const fx = require("./fixtures/fitFixture");
const { normalizeLibrary } = require("../../tools/realFits/library");
const { resolveDefaultCharges } = require("../../tools/realFits/charges");
const { buildFitCatalog } = require("../../tools/realFits/build");
const { createFitCatalog } = require("../../lib/realFits/catalog");

const OPTS = Object.freeze({ maxPerHull: 8, maxCargoUnits: 200 });

function build(records) {
  const sde = fx.sde();
  const library = { ...normalizeLibrary(fx.rawLibrary(records)), sha256: "0".repeat(64) };
  const defaults = resolveDefaultCharges(sde, fx.DEFAULT_IDS).defaults;
  return buildFitCatalog({ library, sde, hullGroups: fx.hullGroups, defaults, evejsVersion: "test" }, OPTS);
}

const clone = (value) => JSON.parse(JSON.stringify(value));

module.exports = ({ test }) => {
  test("RF4 serialize(build(fixture)) is identical across runs and record order", () => {
    const records = Object.values(fx.records());
    const a = build(records);
    const b = build(records);
    const c = build([...records].reverse());
    assert.strictEqual(a.source, b.source);
    assert.strictEqual(a.source, c.source);
    const h = a.catalog.HEADER;
    assert.deepStrictEqual(h.counts, { fits: 4, hulls: 1, byHullGroup: { frigate: 4 }, byTier: { 1: 3, 2: 1 } });
    assert.strictEqual(h.rejected.TYPE_UNKNOWN, 1);
    assert.strictEqual(h.rejected.SLOT_INVALID, 1);
    assert.strictEqual(h.rejected.HULL_EXCLUDED, 1);
    assert.strictEqual(h.source.records, records.length + 1);
    assert.strictEqual(h.source.ok, records.length);
    assert.deepStrictEqual(a.catalog.HULLS, { [fx.RIFTER]: ["Rifter", 2, 0, "frigate", 1] });
    assert.strictEqual(a.catalog.META[fx.DC_T2], 2);

    const limited = buildFitCatalog({ library: { ...normalizeLibrary(fx.rawLibrary([...records, ...records])),
      sha256: "" }, sde: fx.sde(), hullGroups: fx.hullGroups,
    defaults: resolveDefaultCharges(fx.sde(), fx.DEFAULT_IDS).defaults, evejsVersion: "test" },
    { maxPerHull: 2, maxCargoUnits: 200 });
    assert.strictEqual(limited.catalog.FITS.length, 2);
    assert.strictEqual(limited.catalog.HEADER.rejected.DUPLICATE, 4);
    assert.strictEqual(limited.catalog.HEADER.rejected.HULL_LIMIT, 2);
  });

  test("RF5 createFitCatalog indexes a valid catalog and refuses a broken one", () => {
    const { catalog } = build(Object.values(fx.records()));
    const result = createFitCatalog(catalog);
    assert.strictEqual(result.ok, true, JSON.stringify(result));
    const c = result.catalog;
    assert.strictEqual(c.size, 4);
    assert.strictEqual(c.list("frigate").length, 4);
    assert.deepStrictEqual(c.list("battleship"), []);
    const first = c.get(catalog.FITS[0][0]);
    assert.strictEqual(first.hullGroup, "frigate");
    assert.strictEqual(first.sizeClass, 1);
    assert.ok(Object.isFrozen(first) && Object.isFrozen(first.modules));
    assert.strictEqual(c.get("587-0000000000"), null);
    assert.strictEqual(c.hull(fx.RIFTER).name, "Rifter");
    assert.strictEqual(c.metaOf(fx.DC_T2), 2);

    const odd = clone(catalog);
    odd.FITS[0][4].push(11);
    const noHull = clone(catalog);
    delete noHull.HULLS[fx.RIFTER];
    const version = clone(catalog);
    version.HEADER.catalogVersion = 2;
    for (const broken of [odd, noHull, version, null]) {
      const refused = createFitCatalog(broken);
      assert.strictEqual(refused.ok, false);
      assert.strictEqual(refused.reason, "REAL_FIT_CATALOG_INVALID");
    }
    const shipped = createFitCatalog();
    assert.strictEqual(shipped.ok, true, JSON.stringify(shipped));
    assert.strictEqual(shipped.catalog.size, shipped.catalog.header.counts.fits);
  });
};
