"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { computeFitReference } = require("../../tools/realFits/reference");
const { buildReferenceData, serializeReference } = require("../../tools/realFits/serializeReference");
const { createFitCatalog } = require("../../lib/realFits/catalog");
const { createFitReference, withinTolerance } = require("../../lib/realFits/reference");
const { EVEJS_ROOT, FITS, SDE_DIR, T, catalogData, loadFixture } = require("./fixtures/referenceFixture");

const CLI = path.join(__dirname, "..", "..", "tools", "buildRealFitReference.js");
const SDE_AUTHORITY = path.join(EVEJS_ROOT, "services", "fitting", "hullBonusSkillAuthority.js");

async function referenceFor(fits) {
  const fx = await loadFixture();
  const results = new Map(fits.map((fit) => [fit.fitKey, computeFitReference({ fit, engine: fx.engine,
    staticData: fx.staticData, allSkillTypeIds: fx.allSkillTypeIds, attr: fx.attr, weaponGroups: fx.weaponGroups })]));
  const catalog = createFitCatalog(catalogData(fits, 1)).catalog;
  const data = buildReferenceData({ fitKeys: fits.map((f) => f.fitKey), results, sdeBuild: 1, evejsVersion: "x",
    graphSha256: fx.engine.graphSha256, catalogFingerprint: catalog.fingerprint() });
  return { data, catalog };
}

function writeModule(file, value) {
  fs.writeFileSync(file, `"use strict";\nmodule.exports = ${JSON.stringify(value)};\n`, "utf8");
}

function run(args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

module.exports = ({ test }) => {
  test("RR5 serialized reference is deterministic and the accessor reads it, refuses stale and broken data",
    async () => {
      const fits = [FITS.turret(), FITS.missile(), FITS.ambiguous()];
      const first = await referenceFor(fits);
      const second = await referenceFor(fits);
      const text = serializeReference(first.data);
      assert.strictEqual(serializeReference(second.data), text);
      assert.strictEqual(first.data.HEADER.counts.refs, 2);
      assert.strictEqual(first.data.HEADER.rejected.REF_AMBIGUOUS_CHARGE, 1);

      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lne-fit-reference-"));
      try {
        const file = path.join(dir, "fitReference.js");
        fs.writeFileSync(file, text, "utf8");
        const loaded = createFitReference({ catalog: first.catalog, data: require(file) });
        assert.strictEqual(loaded.ok, true, JSON.stringify(loaded));
        assert.strictEqual(loaded.reference.size, 2);
        const turret = loaded.reference.get(FITS.turret().fitKey);
        assert.deepStrictEqual([...turret.skills], [T.SKILL_HULL, T.SKILL_SMALL_HYBRID, T.SKILL_RAPID_FIRING]);
        assert.strictEqual(turret.dps.total, Math.round(turret.dps.thermal * 100 + turret.dps.kinetic * 100) / 100);
        assert.deepStrictEqual(turret.hp, { shield: 400, armor: 300, hull: 350 });
        assert.deepStrictEqual(turret.res, { shield: 725, armor: 700, hull: 670 });
        assert.strictEqual(loaded.reference.get(FITS.ambiguous().fitKey), null);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }

      const otherCatalog = createFitCatalog(catalogData([FITS.turret()], 1)).catalog;
      const stale = createFitReference({ catalog: otherCatalog, data: first.data });
      assert.strictEqual(stale.reason, "REAL_FIT_REFERENCE_STALE");
      const key = FITS.turret().fitKey;
      const broken = { ...first.data, REFS: { ...first.data.REFS, [key]: first.data.REFS[key].slice(1) } };
      assert.strictEqual(createFitReference({ catalog: first.catalog, data: broken }).reason,
        "REAL_FIT_REFERENCE_INVALID");
      const emptySet = { ...first.data, SKILL_SETS: [[], ...first.data.SKILL_SETS.slice(1)] };
      assert.strictEqual(createFitReference({ catalog: first.catalog, data: emptySet }).reason,
        "REAL_FIT_REFERENCE_INVALID");

      const shipped = createFitReference({ catalog: createFitCatalog().catalog });
      assert.strictEqual(shipped.ok, true, JSON.stringify(shipped));

      assert.strictEqual(withinTolerance(95, 100, 50).ok, true);
      assert.strictEqual(withinTolerance(94.9, 100, 50).ok, false);
      assert.strictEqual(withinTolerance(0, 0, 50).ok, true);
    });

  test("RR5 generator CLI: writes the reference, check 0 then 1 after a change, refuses an SDE build mismatch", () => {
    const expected = Number(/EXPECTED_SDE_BUILD = (\d+)/.exec(fs.readFileSync(SDE_AUTHORITY, "utf8"))[1]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lne-fit-reference-cli-"));
    try {
      const sdeDir = path.join(dir, "sde");
      fs.mkdirSync(sdeDir);
      for (const name of fs.readdirSync(SDE_DIR)) fs.copyFileSync(path.join(SDE_DIR, name), path.join(sdeDir, name));
      fs.writeFileSync(path.join(sdeDir, "_sde.jsonl"),
        `{"_key": "sde", "buildNumber": ${expected}, "releaseDate": "2026-11-19T11:07:08Z"}\n`, "utf8");
      const catalogFile = path.join(dir, "fitCatalog.js");
      writeModule(catalogFile, catalogData([FITS.turret(), FITS.missile()], expected));
      const out = path.join(dir, "fitReference.js");
      const base = ["--sde", sdeDir, "--catalog", catalogFile, "--out", out];

      const written = run([...base, "--summary"]);
      assert.strictEqual(written.code, 0, written.out);
      assert.match(written.out, /fits 2, refs 2/);
      const catalog = createFitCatalog(require(catalogFile)).catalog;
      assert.strictEqual(createFitReference({ catalog, data: require(out) }).ok, true);
      assert.strictEqual(run([...base, "--check"]).code, 0);
      fs.appendFileSync(out, "\n", "utf8");
      assert.strictEqual(run([...base, "--check"]).code, 1);

      const mismatchFile = path.join(dir, "fitCatalogOld.js");
      writeModule(mismatchFile, catalogData([FITS.turret()], expected - 1));
      const refused = run(["--sde", sdeDir, "--catalog", mismatchFile, "--out", out]);
      assert.strictEqual(refused.code, 2, refused.out);
      assert.match(refused.out, /SDE build mismatch/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
};
