"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { fitKeyOfLoadout, createSkillMaps } = require("../../lib/realFits/skills");
const { wrapSpawnDynamicShip, measureWeaponsWith } = require("../../lib/adapter/fitPilots");
const { createRealFits } = require("../../lib/realFits/runtime");

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");
const SERVER_SRC = path.join(REPO_ROOT, "server", "src");

const readText = (file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");

const CONFIG = Object.freeze({
  enabled: true,
  profiles: { enabled: true, factions: "500010", maxFitsPerGroup: 12, maxRows: 1500, maxChargesPerModule: 40,
    minDpsPermille: 500 },
  skills: { enabled: true, verifyPermille: 1000, tolerancePermille: 50, maxCheckLogs: 20 },
});

module.exports = ({ test }) => {
  test("RP6 createSkillMaps: level V records, one Map per skill set, missing type and reference refused;"
    + " fitKeyOfLoadout", () => {
    const sets = { a: [3300, 3301], b: [3300, 3301], c: [9999] };
    const index = { a: 0, b: 0, c: 1 };
    const reference = { get: (key) => (sets[key] ? { skills: sets[key], skillSetIndex: index[key] } : null) };
    const built = [];
    const maps = createSkillMaps({ reference, buildRecord: (typeId) => {
      built.push(typeId);
      return typeId === 9999 ? null : { typeID: typeId, skillLevel: 5 };
    } });
    const a = maps.mapFor("a");
    assert.strictEqual(a.ok, true);
    assert.deepStrictEqual([...a.skillMap.values()].map((r) => r.skillLevel), [5, 5]);
    assert.strictEqual(maps.mapFor("b").skillMap, a.skillMap);
    assert.deepStrictEqual(maps.mapFor("c"), { ok: false, reason: "SKILL_TYPE_MISSING" });
    assert.deepStrictEqual(maps.mapFor("c"), { ok: false, reason: "SKILL_TYPE_MISSING" });
    assert.deepStrictEqual(maps.mapFor("zz"), { ok: false, reason: "NO_REFERENCE" });
    assert.deepStrictEqual(built, [3300, 3301, 9999]);
    assert.deepStrictEqual(fitKeyOfLoadout("lne_fit_587-abc"), { ok: true, fitKey: "587-abc" });
    assert.deepStrictEqual(fitKeyOfLoadout("pirate_x"), { ok: false, reason: "NOT_REAL_FIT" });
  });

  test("RP7 spawn wrap: native real fit spec gets a copy with skillMap, other specs pass the same object, unwrap"
    + " restores, second wrap refused", () => {
    const calls = [];
    const proto = {
      spawnDynamicShip(systemID, spec) {
        calls.push(spec);
        return { success: true, data: { entity: { itemID: spec.itemID } } };
      },
    };
    const original = proto.spawnDynamicShip;
    const runtime = Object.create(proto);
    const map = new Map([[3300, { skillLevel: 5 }]]);
    const queued = [];
    const spawned = [];
    const r = wrapSpawnDynamicShip(runtime, {
      resolveSkillMap: (spec) => {
        if (spec.loadout === "boom") throw new Error("boom");
        return spec.loadout === "lne" ? map : null;
      },
      onSpawned: (entity) => spawned.push(entity.itemID),
      defer: (fn) => queued.push(fn),
    });
    assert.strictEqual(r.ok, true);
    const real = { itemID: 1, nativeNpc: true, loadout: "lne" };
    const result = runtime.spawnDynamicShip(30000142, real);
    assert.strictEqual(result.success, true);
    assert.notStrictEqual(calls[0], real);
    assert.strictEqual(calls[0].skillMap, map);
    assert.strictEqual(real.skillMap, undefined, "caller spec not mutated");
    const player = { itemID: 2, loadout: "lne" };
    const pirate = { itemID: 3, nativeNpc: true, loadout: "pirate" };
    const own = { itemID: 4, nativeNpc: true, loadout: "lne", skillMap: new Map() };
    const thrown = { itemID: 5, nativeNpc: true, loadout: "boom" };
    for (const spec of [player, pirate, own, thrown]) runtime.spawnDynamicShip(30000142, spec);
    assert.deepStrictEqual(calls.slice(1), [player, pirate, own, thrown]);
    assert.strictEqual(queued.length, 1);
    queued[0]();
    assert.deepStrictEqual(spawned, [1]);
    assert.deepStrictEqual(r.stats(), { applied: 1, passed: 2, resolveErrors: 1, verifyErrors: 0 });
    assert.deepStrictEqual(wrapSpawnDynamicShip(runtime, { resolveSkillMap: () => null, onSpawned: () => {} }),
      { ok: false, reason: "already_wrapped" });
    r.unwrap();
    assert.strictEqual(proto.spawnDynamicShip, original);
    assert.strictEqual(wrapSpawnDynamicShip(Object.create({}), { resolveSkillMap: () => null, onSpawned: () => {} })
      .reason, "spawn_symbol_missing");
  });

  test("RP8 dps check: 96% of the reference ok, 90% mismatch with a log line, no weapons skipped, a throwing"
    + " snapshot counted without a throw; weapon measure sums alpha and dps", () => {
    const lines = [];
    const counts = [];
    const reference = { get: (key) => (key === "f1"
      ? { dps: { total: 100 }, alpha: 200, skills: [3300], skillSetIndex: 0 } : null) };
    const rf = createRealFits({
      config: CONFIG,
      logger: { log: (l) => lines.push(l) },
      getTelemetry: () => ({ count: (name) => counts.push(name), gauge: () => {} }),
      loadCatalog: () => ({ ok: true, catalog: {} }),
      loadReference: () => ({ ok: true, reference }),
      doctrines: require("../../lib/realFits/data/doctrines"),
    });
    let measured = null;
    const seam = {
      checkBehaviorProfiles: () => ({ ok: true, missing: [] }),
      checkLootTables: () => ({ ok: true, missing: [] }),
      skillRecord: (typeId) => ({ typeID: typeId, skillLevel: 5 }),
      wrapSpawn: () => ({ ok: true, unwrap: () => {}, stats: () => ({}) }),
      entityLoadout: () => ({ ok: true, loadoutId: "lne_fit_f1" }),
      measureWeapons: () => {
        if (measured === "throw") throw new Error("snapshot failed");
        return measured;
      },
    };
    assert.deepStrictEqual(rf.startPilots({ ok: true, seam }), { ok: true, skills: "wrapped" });
    assert.strictEqual(rf.resolveSkillMap(seam, { itemID: 7 }).get(3300).skillLevel, 5);
    measured = { ok: true, dps: 96, alpha: 192 };
    assert.strictEqual(rf.verify(seam, { itemID: 7 }, { itemID: 7 }).match, true);
    measured = { ok: true, dps: 90, alpha: 200 };
    assert.strictEqual(rf.verify(seam, { itemID: 8 }, { itemID: 8 }).match, false);
    measured = { ok: false, reason: "NO_WEAPONS" };
    assert.deepStrictEqual(rf.verify(seam, { itemID: 9 }, { itemID: 9 }), { ok: false, reason: "NO_WEAPONS" });
    measured = "throw";
    assert.deepStrictEqual(rf.verify(seam, { itemID: 10 }, { itemID: 10 }), { ok: false, reason: "MEASURE_THREW" });
    const s = rf.stats();
    assert.deepStrictEqual([s["dps.ok"], s["dps.mismatch"], s["dps.skipped"], s["dps.errors"], s["skills.applied"]],
      [1, 1, 1, 1, 1]);
    assert.ok(counts.includes("realFits.dps.mismatch"));
    assert.ok(lines.some((l) => l.startsWith("realFits dps check mismatch fitKey=f1 ref=100 measured=90 ratio=900")),
      lines.join("\n"));

    const snapshots = { a: { rawShotDamage: { em: 10, thermal: 10, kinetic: 0, explosive: 0 }, durationMs: 2000 },
      b: { rawShotDamage: { em: 0, thermal: 0, kinetic: 30, explosive: 0 }, durationMs: 3000 } };
    const mods = {
      equipment: { getNpcWeaponModules: () => ["a", "b"], getNpcLoadedChargeForModule: () => null },
      snapshot: { buildWeaponSnapshotForEntity: (_e, m) => snapshots[m] },
    };
    assert.deepStrictEqual(measureWeaponsWith(mods, {}), { ok: true, modules: 2, alpha: 50, dps: 20 });
    const none = { ...mods, equipment: { ...mods.equipment, getNpcWeaponModules: () => [] } };
    assert.deepStrictEqual(measureWeaponsWith(none, {}), { ok: false, reason: "NO_WEAPONS" });
  });

  test("RP9 vendor facts: native spawn passes the runtime spec, ship entity and dogma view keep a skillMap, hull"
    + " bonuses without skills only for an empty map", () => {
    const service = readText(path.join(SERVER_SRC, "space", "npc", "nativeNpcService.js"));
    assert.ok(service.includes("spaceRuntime.spawnDynamicShip("), "spawn call");
    assert.ok(service.includes("buildNativeRuntimeShipSpec(entityRecord)"), "runtime spec");
    const shipEntity = readText(path.join(SERVER_SRC, "space", "runtime", "shipEntity.js"));
    assert.ok(shipEntity.includes("skillMap: source && source.skillMap instanceof Map"), "ship entity skillMap");
    const view = readText(path.join(SERVER_SRC, "space", "runtime", "entityDogmaView.js"));
    assert.ok(view.includes("if (entity.skillMap instanceof Map)"), "dogma view skillMap");
    const fitGraph = readText(path.join(SERVER_SRC, "services", "dogma", "evaluator", "fitGraph.js"));
    assert.ok(fitGraph.includes("rawHullBonusesWithoutSkills"), "hull bonuses without skills");
  });
};
