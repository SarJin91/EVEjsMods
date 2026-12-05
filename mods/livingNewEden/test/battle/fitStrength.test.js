"use strict";

const assert = require("node:assert");
const path = require("node:path");
const { applyTypeOverlay, createStrengthCatalog, FIT_STRENGTH_STALE, FIT_STRENGTH_INVALID } =
  require("../../lib/battle/strength");
const { strengthSourceOf } = require("../../lib/battle/fitStrength");

const OVERLAY_FILE = path.join(__dirname, "..", "..", "lib", "battle", "data", "fitStrengthTypes.js");
const PARAMS = Object.freeze({ groupConfidence: 0.9, unknownTypeConfidence: 0.6 });
const ALL = Object.freeze(["dps", "alpha", "ehp"]);

function baseCatalog() {
  return require("../../lib/battle/data/strengthCatalog");
}

function overlayFor(base, rows, header = {}) {
  return { HEADER: { overlayVersion: 1, methodVersion: "fits-v1", sourceHash: "overlay-hash",
    strengthSourceHash: base.HEADER.sourceHash, ...header }, TYPES: rows };
}

function pickRow(base, offset) {
  const key = Object.keys(base.TYPES)[offset];
  const v2 = base.TYPES[key];
  return { key, v2, row: { typeId: v2.typeId, hullGroup: v2.hullGroup, fits: 4, dpsFromFits: 1, dps: v2.dps + 11,
    alpha: v2.alpha + 7, ehp: v2.ehp + 1000 } };
}

const fitConfig = (strength) => ({ realFits: { enabled: true, strength: { enabled: true, ehpEnabled: true,
  ...strength } } });

module.exports = ({ test }) => {
  test("RFS3 applyTypeOverlay: only chosen fields change, v2 kept elsewhere, stale and invalid rows refused", () => {
    const base = baseCatalog();
    const a = pickRow(base, 0);
    const b = pickRow(base, 1);
    const overlay = overlayFor(base, { [a.key]: a.row });
    const before = JSON.stringify(overlay);

    const full = applyTypeOverlay(base, overlay, { fields: [...ALL] });
    assert.strictEqual(full.ok, true, JSON.stringify(full));
    assert.strictEqual(full.applied, 1);
    assert.strictEqual(full.data.GROUPS, base.GROUPS);
    assert.deepStrictEqual(full.data.TYPES[a.key], { ...a.v2, dps: a.row.dps, alpha: a.row.alpha, ehp: a.row.ehp });
    assert.strictEqual(full.data.TYPES[b.key], base.TYPES[b.key]);
    assert.strictEqual(full.data.HEADER.methodVersion, "strength-v2+fits-v1");
    assert.strictEqual(full.data.HEADER.sourceHash, "overlay-hash");
    assert.strictEqual(base.HEADER.methodVersion, "strength-v2");
    assert.strictEqual(JSON.stringify(overlay), before);

    const dpsOnly = applyTypeOverlay(base, overlay, { fields: ["dps", "alpha"] });
    assert.strictEqual(dpsOnly.ok, true, JSON.stringify(dpsOnly));
    assert.strictEqual(dpsOnly.data.TYPES[a.key].ehp, a.v2.ehp);
    assert.strictEqual(dpsOnly.data.TYPES[a.key].dps, a.row.dps);
    assert.strictEqual(dpsOnly.data.HEADER.methodVersion, "strength-v2+fits-v1-dps");

    const stale = applyTypeOverlay(base, overlayFor(base, {}, { strengthSourceHash: "other" }), { fields: [...ALL] });
    assert.strictEqual(stale.reason, FIT_STRENGTH_STALE);
    const unknown = applyTypeOverlay(base, overlayFor(base, { 999999999: { ...a.row, typeId: 999999999 } }),
      { fields: [...ALL] });
    assert.strictEqual(unknown.reason, FIT_STRENGTH_INVALID);
    const wrongGroup = applyTypeOverlay(base, overlayFor(base, { [a.key]: { ...a.row, hullGroup: "notAGroup" } }),
      { fields: [...ALL] });
    assert.strictEqual(wrongGroup.reason, FIT_STRENGTH_INVALID);
    const zeroEhp = applyTypeOverlay(base, overlayFor(base, { [a.key]: { ...a.row, ehp: 0 } }), { fields: [...ALL] });
    assert.strictEqual(zeroEhp.reason, FIT_STRENGTH_INVALID);

    const made = createStrengthCatalog(full.data, PARAMS);
    assert.strictEqual(made.ok, true, JSON.stringify(made));
    assert.strictEqual(made.catalog.lookup(a.v2.hullGroup, a.v2.typeId).strength.dps, a.row.dps);
    assert.strictEqual(made.catalog.lookup(b.v2.hullGroup, b.v2.typeId).strength.dps, b.v2.dps);
  });

  test("RFS4 strengthSourceOf: off without loading the overlay, rejected on a load error, applied from the repo file",
    () => {
      delete require.cache[require.resolve(OVERLAY_FILE)];
      const offConfigs = [{}, { realFits: { enabled: false, strength: { enabled: true } } },
        { realFits: { enabled: true, strength: { enabled: false } } }];
      for (const config of offConfigs) {
        const off = strengthSourceOf(config);
        assert.strictEqual(off.state, "off");
        assert.strictEqual(off.data, undefined);
      }
      assert.strictEqual(require.cache[require.resolve(OVERLAY_FILE)], undefined);

      const rejected = strengthSourceOf(fitConfig(), { loadOverlay: () => { throw new Error("broken file"); } });
      assert.strictEqual(rejected.state, "rejected");
      assert.strictEqual(rejected.reason, FIT_STRENGTH_INVALID);
      assert.match(rejected.detail, /broken file/);

      const committed = require(OVERLAY_FILE);
      const applied = strengthSourceOf(fitConfig());
      assert.strictEqual(applied.state, "applied", JSON.stringify(applied));
      assert.strictEqual(applied.applied, Object.keys(committed.TYPES).length);
      assert.deepStrictEqual(applied.fields, [...ALL]);
      assert.strictEqual(applied.sourceHash, committed.HEADER.sourceHash);
      assert.strictEqual(applied.data.HEADER.methodVersion, "strength-v2+fits-v1");

      const noEhp = strengthSourceOf(fitConfig({ ehpEnabled: false }));
      assert.strictEqual(noEhp.state, "applied");
      assert.deepStrictEqual(noEhp.fields, ["dps", "alpha"]);
    });

  test("RFS6 config realFits keys: defaults off/off/on, env overrides, W354 when strength is on without realFits",
    () => {
      const { resolveConfig } = require("../../config");
      const modDir = path.join(__dirname, "..", "..");
      const def = resolveConfig({ modDir, env: {} });
      const head = (rf) => ({ enabled: rf.enabled, strength: rf.strength });
      assert.deepStrictEqual(head(def.config.realFits),
        { enabled: false, strength: { enabled: false, ehpEnabled: true } });
      assert.ok(!def.warnings.some((w) => /W354/.test(w)));
      const on = resolveConfig({ modDir, env: { EVEJS_LNE_REAL_FITS_ENABLED: "1",
        EVEJS_LNE_REAL_FITS_STRENGTH_ENABLED: "1", EVEJS_LNE_REAL_FITS_STRENGTH_EHP_ENABLED: "0" } });
      assert.deepStrictEqual(head(on.config.realFits), { enabled: true, strength: { enabled: true, ehpEnabled: false } });
      assert.ok(!on.warnings.some((w) => /W354/.test(w)));
      assert.strictEqual(strengthSourceOf(on.config).state, "applied");
      const orphan = resolveConfig({ modDir, env: { EVEJS_LNE_REAL_FITS_STRENGTH_ENABLED: "1" } });
      assert.ok(orphan.warnings.some((w) => /\(W354\)/.test(w)), orphan.warnings.join(" | "));
      assert.strictEqual(strengthSourceOf(orphan.config).state, "off");
    });
};
