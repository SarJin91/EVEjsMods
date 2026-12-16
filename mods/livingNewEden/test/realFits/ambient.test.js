"use strict";

const assert = require("node:assert");
const path = require("node:path");

const doctrines = require("../../lib/realFits/data/doctrines");
const { createRealFits } = require("../../lib/realFits/runtime");
const { createAmbientRatSeam } = require("../../lib/adapter/ambientRats");
const { NAVY_PASSIVE_BEHAVIOR } = require("../../lib/adapter/data/liveProfiles");
const { isValidCharacterName } = require("../../lib/names");
const { resolveConfig } = require("../../config");
const { harness, SYS_A, T0, P } = require("../ambientRats/service.test.js").harness;

const MOD_DIR = path.resolve(__dirname, "..", "..");
const GURISTAS = 500010;
const SEED = 424242;
const CORP = 98000555;
const SYSTEM = 30002510;
const GATE = 50001001;

const FITS = [
  { fitKey: "1-a", shipTypeId: 1, hullGroup: "frigate", raceId: 1, factionId: 0, sizeClass: 1, tier: 1, prop: 1,
    modules: [{ typeId: 2000, flagId: 27 }], charges: [] },
  { fitKey: "2-a", shipTypeId: 2, hullGroup: "cruiser", raceId: 1, factionId: 0, sizeClass: 2, tier: 1, prop: 0,
    modules: [{ typeId: 2000, flagId: 27 }], charges: [] },
];

const BANDS = {
  highsec: { hullGroups: "frigate,cruiser", maxTier: 2, factionHullPermille: 0, maxDpsBySize: "0,0,0" },
  lowsec: { hullGroups: "frigate,cruiser", maxTier: 3, factionHullPermille: 0, maxDpsBySize: "0,0,0" },
  nullsec: { hullGroups: "frigate,cruiser", maxTier: 3, factionHullPermille: 0, maxDpsBySize: "0,0,0" },
  wormhole: { hullGroups: "", maxTier: 3, factionHullPermille: 0, maxDpsBySize: "0,0,0" },
};

function catalog() {
  const groups = [...new Set(FITS.map((f) => f.hullGroup))].sort();
  return {
    get: (key) => FITS.find((f) => f.fitKey === key) || null,
    list: (group) => FITS.filter((f) => f.hullGroup === group),
    hull: (typeId) => ({ name: `Hull${typeId}` }),
    hullGroups: () => groups,
  };
}

function realFits(ambient, shares) {
  const rf = createRealFits({
    config: { enabled: true, profiles: { enabled: true, factions: String(GURISTAS), maxFitsPerGroup: 12, maxRows: 100,
      maxChargesPerModule: 10, minDpsPermille: 0 }, live: { enabled: false }, identity: { enabled: true },
    ambient: { enabled: ambient, sharePermille: shares || { highsec: 0, lowsec: 500, nullsec: 1000 } }, band: BANDS },
    loadCatalog: () => ({ ok: true, catalog: catalog() }),
    doctrines,
  });
  assert.strictEqual(rf.build().ok, true);
  return rf;
}

function fakeSeam() {
  const calls = { spawn: [] };
  const statics = [{ itemID: GATE, kind: "stargate", itemName: "Stargate (X)", position: { x: 1, y: 0, z: 0 } }];
  const scene = { staticEntities: statics, dynamicEntities: new Map(),
    getEntityByID: (id) => statics.find((e) => e.itemID === id) || null };
  const defs = [{ profile: { profileID: "guristas_frigate", name: "Pithi frigate" } },
    { profile: { profileID: "guristas_cruiser", name: "Pith cruiser" } },
    { profile: { profileID: "guristas_frigate_2", name: "Pithi frigate" } }];
  const modules = {
    "space/runtime": { isSolarSystemSceneLoaded: (id) => id === SYSTEM, scenes: new Map([[SYSTEM, scene]]) },
    "space/npc/beltRatRuntime": { resolveSecurityProfile: () => ({ band: "nullsec", eligible: true }),
      buildBeltRatSpawnPlan: () => ({ success: true, data: { definitions: defs } }) },
  };
  const requireGame = (rel) => (modules[rel] ? { ok: true, exports: modules[rel] } : { ok: false, reason: "missing" });
  let nextId = 7000;
  const tools = { ok: true,
    buildNpcDefinition: (id) => (id.startsWith("lne_fit_") ? { profile: { profileID: id } } : null),
    spawnNativeDefinitionsInContext: (...args) => {
      calls.spawn.push(args);
      return { success: true, data: { spawned: args[1].data.definitions.map((d) => {
        nextId += 1;
        return { entity: { itemID: nextId }, definition: d };
      }) } };
    } };
  return { seam: createAmbientRatSeam({ requireGame, getSpawnTools: () => tools }), calls };
}

const INPUT = { systemId: SYSTEM, anchorId: GATE, factionId: GURISTAS, source: { type: "pirate", factionKey: "guristas" },
  minCount: 1, maxCount: 5, distanceFromSurfaceMeters: 20000, groupKey: "amb:1:1", random: () => 0.5 };

module.exports = ({ test }) => {
  test("RFA1 ambientPilots: flag off, share per band, deterministic pick, pilot name and faction corporation", () => {
    assert.strictEqual(realFits(false).ambientPilots({ worldSeed: SEED }), null, "flag off");
    const rf = realFits(true);
    const ap = rf.ambientPilots({ worldSeed: SEED, corporationForRole: () => CORP });
    const q = { factionId: GURISTAS, hullGroup: "frigate", band: "nullsec", seedKey: "ambient:amb:1:1:0" };
    const got = ap.pick(q);
    assert.strictEqual(got.profileId, `lne_fit_${GURISTAS}_1-a`);
    assert.strictEqual(isValidCharacterName(got.slimName).ok, true);
    assert.strictEqual(got.ownerId, CORP);
    assert.deepStrictEqual(ap.pick(q), got, "same seedKey, same pilot");
    assert.strictEqual(rf.stats()["ambient.selected"], 0, "a pick alone counts nothing");
    got.note("selected");
    got.note("selected");
    got.note("rejected");
    got.note("kept");
    assert.strictEqual(ap.pick({ ...q, band: "highsec" }), null, "highsec share 0");
    assert.strictEqual(ap.pick({ ...q, band: "wormhole" }), null, "no ambient share for the band");
    assert.strictEqual(ap.pick({ ...q, hullGroup: "battleship" }), null, "no candidate");
    let lowsec = 0;
    for (let i = 0; i < 400; i += 1) {
      if (ap.pick({ ...q, band: "lowsec", seedKey: `ambient:amb:1:${i}:0` })) lowsec += 1;
    }
    assert.ok(lowsec > 140 && lowsec < 260, `lowsec share 500 -> ${lowsec}/400`);
    const stats = rf.stats();
    assert.ok(stats["ambient.skipped"] > 0 && stats["ambient.fallback"] === 1);
    assert.deepStrictEqual([stats["ambient.selected"], stats["ambient.rejected"]], [2, 1], "only noted outcomes");
    assert.strictEqual(stats["live.selected"], 0, "own counters");
    const anon = realFits(true).ambientPilots({ worldSeed: SEED });
    assert.strictEqual(anon.pick(q).ownerId, null, "no corporation source");
  });

  test("RFA2 adapter spawnGroup: fit definitions by hull, one spawn per ship with name and owner, old path kept", () => {
    const old = fakeSeam();
    const plain = old.seam.spawnGroup(INPUT);
    assert.deepStrictEqual(plain.hulls, ["frigate", "cruiser", "frigate"]);
    assert.strictEqual(old.calls.spawn.length, 1, "no fitPick = one batch");

    const picks = [];
    const notes = [];
    const s = fakeSeam();
    const res = s.seam.spawnGroup({ ...INPUT, fitPick: (q) => {
      picks.push(q);
      if (q.index === 2) return null;
      return { profileId: `lne_fit_${GURISTAS}_${q.hullGroup}`, slimName: q.index === 0 ? "Ivo Kask" : null,
        ownerId: CORP, note: (outcome) => notes.push(outcome) };
    } });
    assert.deepStrictEqual(notes, ["selected", "selected"], "no pick = no note");
    assert.deepStrictEqual(picks.map((q) => [q.factionId, q.hullGroup, q.index]),
      [[GURISTAS, "frigate", 0], [GURISTAS, "cruiser", 1], [GURISTAS, "frigate", 2]]);
    assert.deepStrictEqual(res, { ok: true, entityIds: [7001, 7002, 7003], hulls: ["frigate", "cruiser", "frigate"] });
    assert.strictEqual(s.calls.spawn.length, 3, "one spawn per ship");
    const opts = s.calls.spawn.map((c) => c[2]);
    assert.deepStrictEqual(s.calls.spawn.map((c) => c[1].data.definitions.map((d) => d.profile.profileID)),
      [[`lne_fit_${GURISTAS}_frigate`], [`lne_fit_${GURISTAS}_cruiser`], ["guristas_frigate_2"]]);
    assert.deepStrictEqual(opts.map((o) => [o.slimNameOverride, o.ownerIDOverride, o.spawnDistanceMeters]),
      [["Ivo Kask", CORP, 3000], [undefined, CORP, 5000], [undefined, undefined, 7000]]);
    assert.ok(opts.every((o) => o.selectionID === "lne_ambient:500010:amb:1:1" && o.operatorKind === "lneAmbient"
      && o.deferGroupBehaviorTick === true && o.behaviorOverrides.autoAggro === NAVY_PASSIVE_BEHAVIOR.autoAggro));

    const bare = fakeSeam();
    bare.seam.spawnGroup({ ...INPUT, fitPick: () => ({ profileId: `lne_fit_${GURISTAS}_frigate`, slimName: "<b>",
      ownerId: 0 }) });
    assert.strictEqual(bare.calls.spawn.length, 1, "fit without name and owner = one batch");
    assert.ok(!("slimNameOverride" in bare.calls.spawn[0][2]));

    const brokenNotes = [];
    const broken = fakeSeam();
    const kept = broken.seam.spawnGroup({ ...INPUT, fitPick: (q) => {
      if (q.index === 0) throw new Error("boom");
      return { profileId: "missing_profile", slimName: "Ivo Kask", ownerId: CORP,
        note: (outcome) => { brokenNotes.push(outcome); throw new Error("note boom"); } };
    } });
    assert.deepStrictEqual(brokenNotes, ["rejected", "rejected"], "unbuilt fit = rejected, never selected");
    assert.strictEqual(kept.entityIds.length, 3);
    assert.deepStrictEqual(broken.calls.spawn[0][1].data.definitions.map((d) => d.profile.profileID),
      ["guristas_frigate", "guristas_cruiser", "guristas_frigate_2"], "throw or unknown profile = vendor ship");
  });

  test("RFA3 ambient service hands a fitPick with band and seedKey per ship; none without pilots", () => {
    const seen = [];
    const pilots = { pick: (q) => { seen.push(q); return null; } };
    const h = harness({}, { shipsPerSpawn: 2, deps: { getFitPilots: () => pilots } });
    h.space.set(SYS_A, 1);
    h.players.set(SYS_A, [{ characterId: 7, entityId: 70, position: P(0) }]);
    h.pass(T0);
    const input = h.calls.spawn[0];
    assert.strictEqual(typeof input.fitPick, "function");
    input.fitPick({ factionId: GURISTAS, hullGroup: "frigate", index: 1 });
    assert.deepStrictEqual(seen, [{ factionId: GURISTAS, hullGroup: "frigate", band: "nullsec",
      seedKey: `ambient:${input.groupKey}:1`, systemId: SYS_A }]);

    const none = harness({}, { shipsPerSpawn: 2, deps: { getFitPilots: () => null } });
    none.space.set(SYS_A, 1);
    none.players.set(SYS_A, [{ characterId: 7, entityId: 70, position: P(0) }]);
    none.pass(T0);
    assert.ok(!("fitPick" in none.calls.spawn[0]));
  });

  test("RFA4 config: ambient flag off, shares 0/500/1000 clamped, W367 without profiles", () => {
    const base = resolveConfig({ modDir: MOD_DIR, env: {} });
    assert.deepStrictEqual(base.config.realFits.ambient, { enabled: false,
      sharePermille: { highsec: 0, lowsec: 500, nullsec: 1000 } });
    const on = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_REAL_FITS_AMBIENT_ENABLED: "1",
      EVEJS_LNE_REAL_FITS_AMBIENT_SHARE_PERMILLE_LOWSEC: "5000" } });
    assert.strictEqual(on.config.realFits.ambient.sharePermille.lowsec, 1000);
    assert.ok(on.warnings.some((w) => /W367/.test(w)));
    assert.ok(!base.warnings.some((w) => /W367/.test(w)));
  });
};
