"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const fx = require("./fixtures/strengthFixture");
const { createFitCatalog } = require("../../lib/realFits/catalog");
const { createFitReference } = require("../../lib/realFits/reference");
const { buildFitStrength, serializeFitStrength } = require("../../tools/realFits/strength");

const MOD_DIR = path.join(__dirname, "..", "..");
const CLI = path.join(MOD_DIR, "tools", "buildRealFitStrength.js");
const COMMITTED = path.join(MOD_DIR, "lib", "battle", "data", "fitStrengthTypes.js");

function inputsOf(set) {
  const catalog = createFitCatalog(set.catalogData);
  assert.strictEqual(catalog.ok, true, JSON.stringify(catalog));
  const reference = createFitReference({ catalog: catalog.catalog, data: set.referenceData });
  assert.strictEqual(reference.ok, true, JSON.stringify(reference));
  return { fitCatalog: catalog.catalog, reference: reference.reference, base: set.base,
    referenceData: set.referenceData };
}

function built(set) {
  const out = buildFitStrength(inputsOf(set));
  assert.strictEqual(out.ok, true, JSON.stringify(out));
  return out;
}

function run(args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

const moduleText = (value) => `"use strict";\nmodule.exports = ${JSON.stringify(value)};\n`;

function writeSet(dir, set) {
  const files = { catalog: path.join(dir, "fitCatalog.js"), reference: path.join(dir, "fitReference.js"),
    strength: path.join(dir, "strengthCatalog.js") };
  fs.writeFileSync(files.catalog, moduleText(set.catalogData), "utf8");
  fs.writeFileSync(files.reference, moduleText(set.referenceData), "utf8");
  fs.writeFileSync(files.strength, moduleText(set.base), "utf8");
  return ["--catalog", files.catalog, "--reference", files.reference, "--strength", files.strength];
}

module.exports = ({ test }) => {
  test("RFS1 fit strength build: medians times global scale, min fits, DPS floor keeps v2, skipped fits", () => {
    const { data } = built(fx.build());
    // Type A medians: dps 120, alpha 300, ehp = 1500*1000/500 + 500*1000/1000 + 500*1000/1000 = 4000.
    // Type C medians: dps 10, alpha 20, ehp = 2000*1000/500 + 500 + 500 = 5000.
    // scale = median of v2 values over {A, C} / median of fit medians over {A, C}.
    assert.deepStrictEqual(data.HEADER.scale, { dps: 1.153846, alpha: 0.78125, ehp: 0.555556 });
    assert.deepStrictEqual(Object.keys(data.TYPES), [String(fx.TYPE_A), String(fx.TYPE_C)]);
    assert.deepStrictEqual(data.TYPES[fx.TYPE_A], { typeId: fx.TYPE_A, hullGroup: "frigate", fits: 3, dpsFromFits: 1,
      dps: 138.5, alpha: 234.4, ehp: 2222.2 });
    assert.deepStrictEqual(data.TYPES[fx.TYPE_C], { typeId: fx.TYPE_C, hullGroup: "destroyer", fits: 3,
      dpsFromFits: 0, dps: 90, alpha: 150, ehp: 2777.8 });
    assert.deepStrictEqual(data.HEADER.counts, { types: 2, fits: 6, fitsNoReference: 1, fitsInvalid: 1,
      typesBelowMinFits: 1, dpsKeptV2: 1 });
    assert.strictEqual(data.HEADER.strengthSourceHash, "fixture-strength-v2");
    assert.strictEqual(data.HEADER.methodVersion, "fits-v1");
    assert.strictEqual(data.HEADER.baseMethodVersion, "strength-v2");
  });

  test("RFS2 fit strength determinism and refusals: same text twice, CLI write/check/stale, committed overlay up to date", () => {
    const first = serializeFitStrength(built(fx.build()).data);
    assert.strictEqual(serializeFitStrength(built(fx.build()).data), first);
    const reversed = built(fx.build({ reverse: true })).data;
    const straight = built(fx.build()).data;
    assert.deepStrictEqual(reversed.TYPES, straight.TYPES);
    assert.deepStrictEqual(reversed.HEADER.scale, straight.HEADER.scale);
    assert.deepStrictEqual(reversed.HEADER.counts, straight.HEADER.counts);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lne-fitstrength-"));
    try {
      const out = path.join(dir, "fitStrengthTypes.js");
      const args = [...writeSet(dir, fx.build()), "--out", out];
      const written = run(args);
      assert.strictEqual(written.code, 0, written.out);
      assert.strictEqual(fs.readFileSync(out, "utf8"), first);
      assert.strictEqual(run([...args, "--check"]).code, 0);
      fs.appendFileSync(out, "\n", "utf8");
      assert.strictEqual(run([...args, "--check"]).code, 1);

      const staleArgs = [...writeSet(dir, fx.build({ fingerprint: "0".repeat(64) })), "--out", out];
      const stale = run(staleArgs);
      assert.strictEqual(stale.code, 2, stale.out);
      assert.match(stale.out, /REAL_FIT_REFERENCE_STALE/);

      const broken = fx.build();
      broken.catalogData.FITS[0][0] = "bad-key";
      const invalid = run([...writeSet(dir, broken), "--out", out]);
      assert.strictEqual(invalid.code, 2, invalid.out);
      assert.match(invalid.out, /REAL_FIT_CATALOG_INVALID/);
      assert.strictEqual(run(["--min-fits", "0"]).code, 2);

      const stubOut = path.join(dir, "stub.js");
      const stub = run(["--out", stubOut]);
      assert.strictEqual(stub.code, 0, stub.out);
      assert.ok(Object.keys(require(stubOut).TYPES).length > 0);
      const check = run(["--check"]);
      assert.strictEqual(check.code, 0, check.out);
      assert.strictEqual(fs.readFileSync(stubOut, "utf8").replace(/\r\n/g, "\n"),
        fs.readFileSync(COMMITTED, "utf8").replace(/\r\n/g, "\n"));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
};
