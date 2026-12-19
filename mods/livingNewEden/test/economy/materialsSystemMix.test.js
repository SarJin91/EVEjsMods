"use strict";

const assert = require("node:assert");

const { systemMixOf } = require("../../lib/economy/materials/systemMix");
const { ORE_YIELD } = require("../../lib/economy/data/oreYield");
const { ORE_BANDS } = require("../../lib/economy/data/industryCatalog");

const VELDSPAR = 1230;
const SCORDITE = 1228;
const ARKONOR = 22;
const OPTS = Object.freeze({ oreYield: ORE_YIELD, oreBands: ORE_BANDS, unlistedSharePermille: 50, includeAnomalies: true });

const ore = (baseTypeId, distance = 0, source = "belt") => ({ baseTypeId, family: null, distance, source });
const view = (ores, extra = {}) => ({ systemId: 30000001, pending: false, unknown: false, ores, ...extra });

module.exports = ({ test }) => {
  test("SM1 system with only Veldspar and Scordite yields no Zydrine or Megacyte, unlike the highsec band", () => {
    const r = systemMixOf(view([ore(VELDSPAR), ore(SCORDITE), ore(ARKONOR, 1)]), "highsec", OPTS);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.source, "SYSTEM");
    assert.deepStrictEqual(r.ores, [SCORDITE, VELDSPAR]);
    assert.strictEqual(r.mineralsPerMillionM3["type:40"], 0);
    assert.strictEqual(r.mineralsPerMillionM3["type:39"], 0);
    assert.ok(ORE_BANDS.highsec.mineralsPerMillionM3["type:40"] > 0);
    assert.ok(ORE_BANDS.highsec.mineralsPerMillionM3["type:39"] > 0);
  });

  test("SM2 band weights 330 and 250 give the weighted sum of the yield table", () => {
    const shares = new Map(ORE_BANDS.highsec.ores.map((o) => [o.typeId, o.sharePermille]));
    assert.strictEqual(shares.get(VELDSPAR), 330);
    assert.strictEqual(shares.get(SCORDITE), 250);
    const r = systemMixOf(view([ore(VELDSPAR), ore(SCORDITE)]), "highsec", OPTS);
    const v = ORE_YIELD[String(VELDSPAR)].mineralsPerMillionM3["type:34"];
    const s = ORE_YIELD[String(SCORDITE)].mineralsPerMillionM3["type:34"];
    assert.strictEqual(r.mineralsPerMillionM3["type:34"], Math.floor((330 * v + 250 * s) / 580));
  });

  test("SM3 pending view, empty view and skipped anomaly ores", () => {
    assert.deepStrictEqual(systemMixOf(view([ore(VELDSPAR)], { pending: true }), "highsec", OPTS),
      { ok: false, reason: "NO_VIEW" });
    assert.deepStrictEqual(systemMixOf(null, "highsec", OPTS), { ok: false, reason: "NO_VIEW" });
    assert.deepStrictEqual(systemMixOf(view([]), "highsec", OPTS), { ok: false, reason: "NO_ORES" });
    const mixed = view([ore(VELDSPAR), ore(ARKONOR, 0, "anomaly")]);
    const off = systemMixOf(mixed, "highsec", { ...OPTS, includeAnomalies: false });
    assert.deepStrictEqual(off.ores, [VELDSPAR]);
    assert.strictEqual(off.mineralsPerMillionM3["type:40"], 0);
    const on = systemMixOf(mixed, "highsec", OPTS);
    assert.deepStrictEqual(on.ores, [ARKONOR, VELDSPAR]);
    assert.ok(on.mineralsPerMillionM3["type:40"] > 0);
    assert.deepStrictEqual(systemMixOf(view([ore(VELDSPAR)]), "nowhere", OPTS), { ok: false, reason: "INVALID_INPUT" });
  });
};
