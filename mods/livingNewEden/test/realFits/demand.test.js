"use strict";

const assert = require("node:assert");
const path = require("node:path");

const doctrines = require("../../lib/realFits/data/doctrines");
const { createRealFits } = require("../../lib/realFits/runtime");
const { mergeRealFits, validateDemand } = require("../../lib/realFits/demand");
const { DEMANDS_KEY, API_KEY, effectiveRealFitsOf, publishRealFitsApi, startEffective } =
  require("../../lib/runtime/realFitsDemand");
const { wrapBeltSpawnForFits } = require("../../lib/adapter/nativeFits");
const { install } = require("../../loader");
const { resolveConfig } = require("../../config");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const GURISTAS = 500010;
const DRONES = 500025;
const SEED = 424242;
const CORP = 98000555;

const HARD = Object.freeze({ version: 1, source: "outlands",
  native: { replacePermille: { highsec: 1000, lowsec: 1000, nullsec: 1000, wormhole: 1000 }, maxPerGroup: 12,
    siteKinds: ["anomaly", "signature", "escalation", "mission"], incursions: true },
  ambient: { sharePermille: { highsec: 1000, lowsec: 1000, nullsec: 1000 } }, verifyPermille: 100 });

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

function lneConfig(env = {}) {
  return resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_ENABLED: "1", ...env } });
}

function lines() {
  const out = [];
  return { out, logger: { log: (m) => out.push(m), logError: (m) => out.push(m), debug: () => {} } };
}

const FITS = [
  { fitKey: "1-a", shipTypeId: 1, hullGroup: "frigate", raceId: 1, factionId: 0, sizeClass: 1, tier: 1, prop: 1,
    modules: [{ typeId: 2000, flagId: 27 }], charges: [] },
  { fitKey: "2-a", shipTypeId: 2, hullGroup: "cruiser", raceId: 1, factionId: 0, sizeClass: 2, tier: 1, prop: 0,
    modules: [{ typeId: 2000, flagId: 27 }], charges: [] },
];

function catalog() {
  const groups = [...new Set(FITS.map((f) => f.hullGroup))].sort();
  return { get: (key) => FITS.find((f) => f.fitKey === key) || null,
    list: (group) => FITS.filter((f) => f.hullGroup === group), hull: (typeId) => ({ name: `Hull${typeId}` }),
    hullGroups: () => groups };
}

function band(hullGroups) {
  return { hullGroups, maxTier: 3, factionHullPermille: 0, maxDpsBySize: "0,0,0" };
}

function runtime(native) {
  const rf = createRealFits({
    config: { enabled: true, profiles: { enabled: true, factions: String(GURISTAS), maxFitsPerGroup: 12, maxRows: 100,
      maxChargesPerModule: 10, minDpsPermille: 0 }, live: { enabled: false }, identity: { enabled: true },
    ambient: { enabled: false, sharePermille: {} },
    native: { enabled: true, replacePermille: { highsec: 1000, lowsec: 1000, nullsec: 1000, wormhole: 0 },
      maxPerGroup: 3, sites: false, ...native },
    band: { highsec: band("frigate"), lowsec: band("frigate,cruiser"), nullsec: band("frigate,cruiser"),
      wormhole: band("frigate") } },
    loadCatalog: () => ({ ok: true, catalog: catalog() }),
    doctrines,
  });
  assert.strictEqual(rf.build().ok, true);
  return rf;
}

module.exports = ({ test }) => {
  test("RFD1 empty registry keeps the config; a hard demand turns the chain on at full share", () => {
    const base = deepFreeze(lneConfig().config.realFits);
    const before = JSON.parse(JSON.stringify(base));
    const empty = mergeRealFits(base, []);
    assert.strictEqual(empty.config, base);
    assert.deepStrictEqual(empty.config, before);
    assert.deepStrictEqual([empty.sources, empty.rejected], [[], []]);

    const merged = mergeRealFits(base, [{ source: "outlands", raw: HARD }]);
    const c = merged.config;
    assert.deepStrictEqual(merged.sources, ["outlands"]);
    assert.deepStrictEqual(["enabled", "profiles", "skills", "engagement", "native", "loot", "ambient"]
      .map((k) => (k === "enabled" ? c.enabled : c[k].enabled)), [true, true, true, true, true, true, true]);
    assert.deepStrictEqual(c.native.replacePermille, { highsec: 1000, lowsec: 1000, nullsec: 1000, wormhole: 1000 });
    assert.deepStrictEqual(c.ambient.sharePermille, { highsec: 1000, lowsec: 1000, nullsec: 1000 });
    assert.deepStrictEqual([c.native.maxPerGroup, c.skills.verifyPermille, c.native.sites, c.native.incursions],
      [12, 100, true, true]);
    assert.deepStrictEqual(c.native.siteKinds, ["anomaly", "signature", "escalation", "mission"]);
    assert.deepStrictEqual([c.strength, c.live, c.identity, c.pilots, c.band, c.profiles.factions],
      [base.strength, base.live, base.identity, base.pilots, base.band, base.profiles.factions]);
    assert.ok(Object.isFrozen(c) && Object.isFrozen(c.native) && Object.isFrozen(c.native.replacePermille));
    assert.ok(Object.isFrozen(base));
    assert.deepStrictEqual(base, before, "base untouched");
  });

  test("RFD2 merge only upwards; invalid demands refused with a reason, a valid one still applies", () => {
    const base = deepFreeze({ enabled: true, profiles: { enabled: true }, skills: { enabled: true, verifyPermille: 50 },
      native: { enabled: true, replacePermille: { highsec: 0, lowsec: 0, nullsec: 1000, wormhole: 0 }, maxPerGroup: 20,
        sites: false, bandAs: "highsec:nullsec", standInFactions: "500025:500011" },
      ambient: { enabled: false, sharePermille: { highsec: 0, lowsec: 0, nullsec: 0 } } });
    const merged = mergeRealFits(base, [
      { source: "a", raw: { version: 2, source: "a" } },
      { source: "b", raw: { version: 1, source: "b", native: { replacePermille: { lowsec: 1200 } } } },
      { source: "c", raw: { version: 1, source: "c", verifyPermille: 100,
        native: { replacePermille: { nullsec: 500, lowsec: 300 }, maxPerGroup: 4, bandAs: { highsec: "lowsec",
          lowsec: "nullsec" }, standInFactions: [[500025, 500010], [500026, 500020]] } } },
    ]);
    assert.deepStrictEqual(merged.rejected,
      [{ source: "a", reason: "VERSION" }, { source: "b", reason: "PERMILLE_RANGE" }]);
    assert.deepStrictEqual(merged.sources, ["c"]);
    const n = merged.config.native;
    assert.deepStrictEqual(n.replacePermille, { highsec: 0, lowsec: 300, nullsec: 1000, wormhole: 0 });
    assert.deepStrictEqual([n.maxPerGroup, merged.config.skills.verifyPermille, n.sites, n.siteKinds],
      [20, 50, false, []]);
    assert.deepStrictEqual(n.bandAs, { highsec: "nullsec", lowsec: "nullsec" }, "base entry wins");
    assert.deepStrictEqual(n.standInFactions, [[500025, 500011], [500026, 500020]]);
    assert.strictEqual(merged.config.ambient.enabled, false, "no ambient share above 0");
    assert.deepStrictEqual(validateDemand({ version: 1, source: "x", native: { maxPerGroup: 65 } }),
      { ok: false, reason: "MAX_PER_GROUP_RANGE" });
  });

  test("RFD3 demands off or LNE off: base config and the reason in the status", () => {
    const g = { [DEMANDS_KEY]: new Map([["outlands", HARD]]) };
    const off = lneConfig({ EVEJS_LNE_REAL_FITS_DEMANDS_ENABLED: "0" });
    const ctx = { globalObj: g, logger: lines().logger, state: {} };
    assert.strictEqual(effectiveRealFitsOf(ctx, off).config, off.config.realFits);
    assert.strictEqual(publishRealFitsApi(ctx, g, () => off).status().reason, "DEMANDS_OFF");
    assert.strictEqual(g[API_KEY].apiVersion, 1);

    const lneOff = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_ENABLED: "0" } });
    const ctx2 = { globalObj: g, logger: lines().logger, state: {} };
    assert.strictEqual(effectiveRealFitsOf(ctx2, lneOff).config, null);
    const st = publishRealFitsApi(ctx2, g, () => lneOff).status();
    assert.deepStrictEqual([st.ready, st.reason, st.sources], [false, "LNE_DISABLED", []]);

    const on = lneConfig();
    const ctx3 = { globalObj: {}, logger: lines().logger, state: {} };
    assert.strictEqual(effectiveRealFitsOf(ctx3, on).config, on.config.realFits, "no registry = base");
    assert.strictEqual(publishRealFitsApi(ctx3, ctx3.globalObj, () => on).status().reason, "NO_DEMAND");
  });

  test("RFD4 demand written after install applies at the first runtime; a later source is LATE_DEMAND", () => {
    const g = {};
    const log = lines();
    const exportsByRequest = { "./npcLoot": { rollNpcLootEntries: () => [] } };
    const moduleApi = { _load: (request) => exportsByRequest[request] || {} };
    const r = install({ env: {}, logger: log.logger, isMainThread: true, globalObj: g, moduleApi,
      loadConfig: () => lneConfig() });
    assert.strictEqual(r.ok, true);
    const api = g[API_KEY];
    assert.strictEqual(api.status().reason, "NO_DEMAND");

    g[DEMANDS_KEY] = new Map([["outlands", HARD]]);
    assert.strictEqual(api.status().reason, "NOT_STARTED");
    moduleApi._load("./npcLoot", { filename: "loot.js" });
    const started = api.status();
    assert.deepStrictEqual(started.sources, ["outlands"]);
    assert.deepStrictEqual([started.native.maxPerGroup, started.native.incursions], [12, true]);
    assert.notStrictEqual(started.reason, "NOT_STARTED");
    assert.ok(log.out.includes("realFits: demand from outlands - profiles, skills, engagement, native, loot, "
      + "ambient on (max per group 12)"), log.out.join("\n"));

    g[DEMANDS_KEY].set("late", { version: 1, source: "late", native: { maxPerGroup: 64 } });
    assert.strictEqual(api.status().reason, "LATE_DEMAND");
    assert.strictEqual(api.status().reason, "LATE_DEMAND");
    assert.strictEqual(api.status().native.maxPerGroup, 12, "flags unchanged");
    assert.strictEqual(log.out.filter((l) => l === "realFits: demand from late arrived after start - restart needed")
      .length, 1);
  });

  test("RFD5 pickNative: bandAs picks the fit of another band, standIn picks another faction, none = kept", () => {
    const q = { factionId: GURISTAS, hullGroup: "cruiser", band: "highsec", seedKey: "native:belt:b:1:0" };
    const plain = runtime({}).nativePilots({ worldSeed: SEED });
    assert.strictEqual(plain.pick(q), null, "highsec band has no cruiser");
    const shifted = runtime({ bandAs: "highsec:lowsec" }).nativePilots({ worldSeed: SEED });
    assert.strictEqual(shifted.pick(q).profileId, `lne_fit_${GURISTAS}_2-a`);

    const rf = runtime({});
    const none = rf.nativePilots({ worldSeed: SEED }).pick({ ...q, factionId: DRONES, hullGroup: "frigate" });
    assert.strictEqual(none, null);
    assert.strictEqual(rf.stats()["native.kept"], 1);

    const roles = [];
    const standIn = runtime({ standInFactions: [[DRONES, GURISTAS]] }).nativePilots({ worldSeed: SEED,
      corporationForRole: (factionId) => {
        roles.push(factionId);
        return CORP;
      } });
    const got = standIn.pick({ ...q, factionId: DRONES, hullGroup: "frigate", band: "lowsec" });
    assert.strictEqual(got.profileId, `lne_fit_${GURISTAS}_1-a`);
    assert.deepStrictEqual([got.ownerId, [...new Set(roles)]], [CORP, [GURISTAS]]);

    const spawned = [];
    const vendorRat = { profile: { profileID: "drone_frigate", name: "Drone", factionID: DRONES, corporationID: 1,
      bounty: 0, lootTableID: "loot_drone" }, lootTable: { lootTableID: "loot_drone" }, loadout: { loadoutID: "d" } };
    const vendor = (scene, session, ship, options = {}) => options.spawnNativeDefinitionsInContext(
      { systemID: scene.systemID, scene }, { success: true, data: { selectionKind: "beltRat",
        selectionID: "belt_rat:drones:lowsec", definitions: [vendorRat] } },
      { ...options, spawnSiteID: "belt:1:1", spawnDistanceMeters: 3000, formationSpacingMeters: 1250 });
    const tools = { ok: true, resolveNpcBounty: () => 1, resolveFactionId: () => DRONES,
      buildNpcDefinition: (id) => ({ profile: { profileID: id, factionID: GURISTAS, corporationID: 2, bounty: 1,
        lootTableID: "fit_loot" }, lootTable: { lootTableID: "fit_loot" }, loadout: { loadoutID: id } }),
      spawnNativeDefinitionsInContext: (...args) => {
        spawned.push(args[1].data.definitions);
        return { success: true, data: { spawned: [] } };
      } };
    const wrap = wrapBeltSpawnForFits(vendor, { getPilots: () => standIn, getNpcSpawnTools: () => tools,
      resolveSecurityProfile: () => ({ band: "lowsec", eligible: true }) });
    wrap.wrapped({ systemID: 30002510 }, {}, {}, {});
    const fitted = spawned.flat().find((d) => d.profile.profileID.startsWith("lne_fit_"));
    assert.deepStrictEqual([fitted.profile.profileID.startsWith(`lne_fit_${GURISTAS}_`), fitted.profile.factionID],
      [true, DRONES], "definition keeps the vendor faction");
  });

  test("RFD6 key other than source refused; profiles not built yet; a late empty key logs once", () => {
    const base = lneConfig().config.realFits;
    const merged = mergeRealFits(base, [{ source: "other", raw: HARD }, { source: "outlands", raw: HARD }]);
    assert.deepStrictEqual([merged.sources, merged.rejected], [["outlands"], [{ source: "other", reason: "SOURCE" }]]);

    const g = { [DEMANDS_KEY]: new Map([["outlands", HARD]]) };
    const log = lines();
    const ctx = { state: {}, logger: log.logger, globalObj: g };
    const cfg = lneConfig();
    startEffective(ctx, cfg);
    let stats = { builds: 0, rows: 0 };
    ctx.state.realFitsRuntime = { stats: () => stats };
    ctx.state.nativeBeltFits = "wrapped";
    const api = publishRealFitsApi(ctx, g, () => cfg);
    assert.strictEqual(api.status().reason, "PROFILES_NOT_BUILT");
    stats = { builds: 1, rows: 0 };
    assert.strictEqual(api.status().reason, "PROFILES_EMPTY");
    stats = { builds: 1, rows: 4 };
    assert.strictEqual(api.status().reason, null);

    g[DEMANDS_KEY].set("", { version: 1, source: "x" });
    assert.deepStrictEqual([api.status().reason, api.status().reason], ["LATE_DEMAND", "LATE_DEMAND"]);
    assert.strictEqual(log.out.filter((l) => l.startsWith("realFits: demand from  arrived after start")).length, 1);
  });
};
