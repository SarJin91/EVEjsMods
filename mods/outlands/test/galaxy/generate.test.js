"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { generateGalaxy, GROUPS, bfs } = require("../../lib/galaxy/generate");
const { loadOrCreateSeason, seasonPathOf, generatorParamsOf } = require("../../lib/galaxy/season");
const { DEFAULTS, SPEC } = require("../../config");
const { cfg, tempDir, removeDir } = require("../helpers");

const SIDE = 20;
const BLOCK = 5;
const BASE_ID = 30000000;
const PARAMS = Object.freeze({ systemsPerFaction: 30, zoneMinJumps: 2, centerCandidates: 6 });

function gridWorld() {
  const systems = [];
  const gates = [];
  const stationCounts = new Map();
  const idOf = (x, y) => BASE_ID + y * SIDE + x;
  for (let y = 0; y < SIDE; y += 1) {
    for (let x = 0; x < SIDE; x += 1) {
      const id = idOf(x, y);
      systems.push({ id, regionId: 10000001,
        constellationId: 20000000 + Math.floor(y / BLOCK) * (SIDE / BLOCK) + Math.floor(x / BLOCK) });
      if ((x + y) % 3 === 0) stationCounts.set(id, 1);
      if (x + 1 < SIDE) gates.push({ from: id, to: idOf(x + 1, y) }, { from: idOf(x + 1, y), to: id });
      if (y + 1 < SIDE) gates.push({ from: id, to: idOf(x, y + 1) }, { from: idOf(x, y + 1), to: id });
    }
  }
  return { systems, gates, stationCounts };
}

const WORLD = gridWorld();

function generate(seed, params = PARAMS) {
  return generateGalaxy({ seed, ...WORLD, params });
}

module.exports = ({ test }) => {
  test("ring galaxy: same seed gives the same layout, another seed a different one", () => {
    const a = generate("alpha");
    assert.equal(a.ok, true);
    assert.deepEqual(generate("alpha"), a);
    const b = generate("bravo");
    assert.equal(b.ok, true);
    assert.notDeepEqual(b.systems, a.systems);
  });

  test("ring galaxy: every path from the core to the rim crosses highsec and each ring is wide enough", () => {
    const galaxy = generate("alpha");
    const zoneOf = new Map(galaxy.systems.map((s) => [s.id, s.zone]));
    const adjacency = new Map(galaxy.systems.map((s) => [s.id, []]));
    for (const [a, b] of galaxy.edges) {
      adjacency.get(a).push(b);
      adjacency.get(b).push(a);
    }
    const withoutHigh = new Set(galaxy.systems.filter((s) => s.zone !== "high").map((s) => s.id));
    const core = galaxy.systems.filter((s) => s.zone === "coreNull").map((s) => s.id);
    const reached = [...bfs(core, adjacency, withoutHigh).keys()].map((id) => zoneOf.get(id));
    assert.ok(galaxy.systems.some((s) => s.zone === "outerNull"));
    assert.deepEqual([...new Set(reached)].sort(), ["coreNull", "innerLow"]);
    for (const width of Object.values(galaxy.zoneWidths)) assert.ok(width >= PARAMS.zoneMinJumps);
  });

  test("ring galaxy: each capital lies in the capital zone of its faction group", () => {
    const galaxy = generate("charlie");
    const byId = new Map(galaxy.systems.map((s) => [s.id, s]));
    const flagged = galaxy.systems.filter((s) => s.capital).map((s) => s.id).sort();
    assert.deepEqual(flagged, Object.values(galaxy.capitals).sort());
    for (const group of GROUPS) {
      for (const faction of DEFAULTS[`ringGalaxy${group.key[0].toUpperCase()}${group.key.slice(1)}FactionIds`]) {
        const capital = byId.get(galaxy.capitals[faction]);
        assert.equal(capital.factionId, faction);
        assert.equal(capital.zone, group.capitalZone, `${group.key} ${faction}`);
        assert.equal(capital.strength, 1);
      }
    }
  });

  test("ring galaxy season: written once, then kept with a log line when settings differ", () => {
    const dir = tempDir("galaxy");
    try {
      const file = seasonPathOf(path.join(dir, "mods", "outlands"));
      const lines = [];
      let generated = 0;
      const gen = (seed, params) => {
        generated += 1;
        return generate(seed, { ...params, ...PARAMS });
      };
      const first = loadOrCreateSeason({ file, settings: cfg(), generate: gen, log: (l) => lines.push(l),
        now: () => 0 });
      assert.equal(first.ok, true);
      assert.equal(first.created, true);
      assert.deepEqual(fs.readdirSync(path.dirname(file)), ["galaxy.json"]);
      const again = loadOrCreateSeason({ file, settings: cfg({ ringGalaxySeed: "other" }), generate: gen,
        log: (l) => lines.push(l) });
      assert.equal(again.created, false);
      assert.equal(again.settingsDiffer, true);
      assert.deepEqual(again.season, JSON.parse(fs.readFileSync(file, "utf8")));
      assert.equal(again.season.seed, "outlands");
      assert.equal(generated, 1);
      assert.deepEqual(lines, ["galaxy: kept season outlands, settings differ"]);
    } finally {
      removeDir(dir);
    }
  });

  test("ring galaxy settings: off by default and every key is in the launcher manifest", () => {
    const keys = Object.keys(SPEC).filter((k) => k.startsWith("ringGalaxy"));
    assert.equal(DEFAULTS.ringGalaxyEnabled, false);
    assert.equal(generatorParamsOf(DEFAULTS).systemsPerFaction, 80);
    const manifestPath = path.join(__dirname, "..", "..", "evejs-launcher.mod.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const fields = new Map(manifest.settings.fields.map((f) => [f.key[0], f]));
    for (const key of keys) {
      assert.ok(fields.has(key), key);
      const def = DEFAULTS[key];
      assert.equal(fields.get(key).default, Array.isArray(def) ? def.join(", ") : def, key);
    }
  });
};
