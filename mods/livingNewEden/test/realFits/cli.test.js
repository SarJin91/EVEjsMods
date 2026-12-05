"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const fx = require("./fixtures/fitFixture");
const { DEFAULT_CHARGE_TYPE_IDS } = require("../../tools/realFits/charges");
const { WEAPON_GROUP_NAMES } = require("../../tools/realFits/weaponGroups");
const { createFitCatalog } = require("../../lib/realFits/catalog");

const MOD_DIR = path.join(__dirname, "..", "..");
const REPO_ROOT = path.join(MOD_DIR, "..", "..");
const CLI = path.join(MOD_DIR, "tools", "buildRealFitCatalog.js");
const SDE_AUTHORITY = path.join(REPO_ROOT, "server", "src", "services", "fitting", "hullBonusSkillAuthority.js");
const EFFECT_IDS = Object.freeze({ moduleBonusMicrowarpdrive: 6730, moduleBonusAfterburner: 6731 });
const SPARE_GROUP_ID = 90000;

function line(obj) {
  return `{${Object.entries(obj).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(", ")}}`;
}

function writeSde(dir, build) {
  const rows = fx.typeRows();
  for (const typeId of DEFAULT_CHARGE_TYPE_IDS) {
    const template = rows.find((r) => r.typeId === fx.ANTIMATTER_S);
    if (!rows.some((r) => r.typeId === typeId)) rows.push({ ...template, typeId });
  }
  const groups = new Map(rows.map((r) => [r.groupId, { categoryID: r.categoryId, name: { en: r.groupName } }]));
  WEAPON_GROUP_NAMES.forEach((name, i) => {
    if (![...groups.values()].some((g) => g.name.en === name)) {
      groups.set(SPARE_GROUP_ID + i, { categoryID: 7, name: { en: name } });
    }
  });
  const types = rows.map((r) => {
    const out = { _key: r.typeId, groupID: r.groupId, name: { en: r.name }, published: r.published, volume: r.volume };
    if (r.capacity !== null) out.capacity = r.capacity;
    if (r.raceId !== null) out.raceID = r.raceId;
    if (r.metaGroupId !== null) out.metaGroupID = r.metaGroupId;
    if (r.variationParentTypeId !== null) out.variationParentTypeID = r.variationParentTypeId;
    return out;
  });
  const dogma = rows.map((r) => ({ _key: r.typeId,
    dogmaAttributes: Object.entries(r.attrs).map(([id, value]) => ({ attributeID: Number(id), value })),
    dogmaEffects: r.effects.map((name) => ({ effectID: EFFECT_IDS[name], isDefault: false })) }));
  const files = {
    "_sde.jsonl": [{ _key: "sde", buildNumber: build, releaseDate: fx.RELEASE }],
    "groups.jsonl": [...groups.entries()].map(([id, g]) => ({ _key: id, ...g })),
    "dogmaEffects.jsonl": Object.entries(EFFECT_IDS).map(([name, id]) => ({ _key: id, name })),
    "types.jsonl": types,
    "typeDogma.jsonl": dogma,
  };
  for (const [name, list] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), `${list.map(line).join("\n")}\n`, "utf8");
  }
}

function run(args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

module.exports = ({ test }) => {
  test("RF6 generator CLI: writes the catalog, check 0 then 1 after a change, refuses an SDE build mismatch", () => {
    const expected = Number(/EXPECTED_SDE_BUILD = (\d+)/.exec(fs.readFileSync(SDE_AUTHORITY, "utf8"))[1]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lne-realfits-"));
    try {
      const sdeDir = path.join(dir, "sde");
      fs.mkdirSync(sdeDir);
      writeSde(sdeDir, expected);
      const library = path.join(dir, "library.json");
      fs.writeFileSync(library, JSON.stringify({ ...fx.rawLibrary(), sdeBuild: expected }), "utf8");
      const out = path.join(dir, "fitCatalog.js");
      const base = ["--library", library, "--sde", sdeDir, "--out", out];

      const written = run(base);
      assert.strictEqual(written.code, 0, written.out);
      const loaded = createFitCatalog(require(out));
      assert.strictEqual(loaded.ok, true, JSON.stringify(loaded));
      assert.strictEqual(loaded.catalog.size, 4);
      assert.strictEqual(run([...base, "--check"]).code, 0);

      fs.appendFileSync(out, "\n", "utf8");
      assert.strictEqual(run([...base, "--check"]).code, 1);

      fs.writeFileSync(library, JSON.stringify({ ...fx.rawLibrary(), sdeBuild: expected - 1 }), "utf8");
      const refused = run(base);
      assert.strictEqual(refused.code, 2, refused.out);
      assert.match(refused.out, /SDE build mismatch/);
      assert.strictEqual(run([...base, "--allow-sde-mismatch"]).code, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
};
