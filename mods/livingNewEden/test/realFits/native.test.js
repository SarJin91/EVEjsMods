"use strict";

const assert = require("node:assert");
const path = require("node:path");

const doctrines = require("../../lib/realFits/data/doctrines");
const { createRealFits } = require("../../lib/realFits/runtime");
const { wrapBeltSpawnForFits, createSiteFitStep, isGuardedSpawn, siteWavesLine, WRAPPED_NATIVE_BELT_FITS } =
  require("../../lib/adapter/nativeFits");
const fs = require("node:fs");
const { wrapSiteSpawnForNavy, guardTypeIdsOf } = require("../../lib/adapter/siteNavy");
const { buildHooks } = require("../../loader");
const { resolveConfig } = require("../../config");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const GURISTAS = 500010;
const GURISTAS_CORP = 1000127;
const SEED = 424242;
const CORP = 98000555;
const SYSTEM = 30002510;
const BOUNTY = 18750;

const FITS = [
  { fitKey: "1-a", shipTypeId: 1, hullGroup: "frigate", raceId: 1, factionId: 0, sizeClass: 1, tier: 1, prop: 1,
    modules: [{ typeId: 2000, flagId: 27 }], charges: [] },
  { fitKey: "2-a", shipTypeId: 2, hullGroup: "cruiser", raceId: 1, factionId: 0, sizeClass: 2, tier: 1, prop: 0,
    modules: [{ typeId: 2000, flagId: 27 }], charges: [] },
];

const BAND = { hullGroups: "frigate,cruiser", maxTier: 3, factionHullPermille: 0, maxDpsBySize: "0,0,0" };
const BANDS = { highsec: BAND, lowsec: BAND, nullsec: BAND, wormhole: BAND };
const SHARES = { highsec: 250, lowsec: 500, nullsec: 1000, wormhole: 0 };

function catalog() {
  const groups = [...new Set(FITS.map((f) => f.hullGroup))].sort();
  return {
    get: (key) => FITS.find((f) => f.fitKey === key) || null,
    list: (group) => FITS.filter((f) => f.hullGroup === group),
    hull: (typeId) => ({ name: `Hull${typeId}` }),
    hullGroups: () => groups,
  };
}

function realFits(native, over = {}) {
  const rf = createRealFits({
    config: { enabled: true, profiles: { enabled: true, factions: String(GURISTAS), maxFitsPerGroup: 12, maxRows: 100,
      maxChargesPerModule: 10, minDpsPermille: 0 }, live: { enabled: false }, identity: { enabled: true },
    ambient: { enabled: false, sharePermille: {} },
    native: { enabled: native, replacePermille: SHARES, maxPerGroup: 3, sites: false, ...over }, band: BANDS },
    loadCatalog: () => ({ ok: true, catalog: catalog() }),
    doctrines,
  });
  assert.strictEqual(rf.build().ok, true);
  return rf;
}

function rat(id, name, extra = {}) {
  return { profile: { profileID: id, name, factionID: GURISTAS, corporationID: GURISTAS_CORP, bounty: 0,
    lootTableID: `loot_${id}`, ...extra }, lootTable: { lootTableID: `loot_${id}` }, loadout: { loadoutID: id } };
}

const VENDOR_RATS = [rat("guristas_frigate", "Pithi frigate"), rat("guristas_cruiser", "Pith cruiser"),
  rat("guristas_frigate_2", "Pithi frigate"), rat("guristas_frigate_3", "Pithi frigate")];

function fitDefinition(id) {
  if (!id.startsWith("lne_fit_")) return null;
  return { profile: { profileID: id, name: id, factionID: GURISTAS, corporationID: 1, bounty: 1,
    lootTableID: "fit_loot" }, lootTable: { lootTableID: "fit_loot" }, loadout: { loadoutID: id } };
}

function fakePilots(pickFn, max = 2) {
  const notes = [];
  return { notes, maxPerGroup: max, sites: true, pick: pickFn, note: (o) => notes.push(o) };
}

function fakeTools(spawned, over = {}) {
  let nextId = 9000;
  return { ok: true, buildNpcDefinition: fitDefinition,
    resolveNpcBounty: (definition) => (definition.profile.profileID.startsWith("lne_fit_") ? 1 : BOUNTY),
    resolveFactionId: (profile) => (profile.corporationID === GURISTAS_CORP ? GURISTAS : 0),
    spawnNativeDefinitionsInContext: (...args) => {
      spawned.push(args);
      return { success: true, data: { spawned: args[1].data.definitions.map((d) => {
        nextId += 1;
        return { entity: { itemID: nextId }, definition: d };
      }) } };
    },
    ...over };
}

function vendorBelt(definitions, selectionID = "belt_rat:guristas:lowsec") {
  const seen = [];
  function maybeSpawnForSessionArrival(scene, session, ship, options = {}) {
    seen.push({ self: this, args: [scene, session, ship, options] });
    const spawn = typeof options.spawnNativeDefinitionsInContext === "function"
      ? options.spawnNativeDefinitionsInContext : () => "vendor default";
    return spawn({ systemID: scene.systemID, scene }, { success: true, data: { selectionKind: "beltRat", selectionID,
      definitions } }, { ...options, spawnSiteID: "belt:1:1", spawnDistanceMeters: 3000, formationSpacingMeters: 1250,
      selectionID });
  }
  return { fn: maybeSpawnForSessionArrival, seen };
}

function beltDeps(pilots, tools, band = "lowsec") {
  return { getPilots: () => pilots, getNpcSpawnTools: () => tools,
    resolveSecurityProfile: () => ({ band, eligible: true }) };
}

const ALL_KINDS = Object.freeze(["anomaly", "signature", "escalation", "mission"]);
const UNIVERSE = Object.freeze({ universeSeeded: true });
const SITES = Object.freeze({
  1: { siteFamily: "combat", siteKind: "anomaly", siteOrigin: "universe", templateID: "t1", runtimeFlags: UNIVERSE },
  2: { siteFamily: "combat", siteKind: "signature", siteOrigin: "universe", templateID: "t2", runtimeFlags: UNIVERSE },
  3: { siteFamily: "combat", siteKind: "escalation", siteOrigin: "escalation", templateID: "t3", runtimeFlags: {} },
  4: { siteFamily: "mission", siteKind: "mission", siteOrigin: "agentMission", templateID: "t4", runtimeFlags: {} },
  5: { siteFamily: "combat", siteKind: "anomaly", siteOrigin: "sansha_incursion", templateID: "t5",
    runtimeFlags: { universeSeeded: true, incursionRuntime: true } },
  6: { siteFamily: "abyssal", siteKind: "anomaly", siteOrigin: "universe", templateID: "t6", runtimeFlags: UNIVERSE },
  7: { siteFamily: "observatory_flashpoint", siteKind: "signature", siteOrigin: "universe", templateID: "t7",
    runtimeFlags: UNIVERSE },
  8: { siteFamily: "combat", siteKind: "signature", siteOrigin: "universe", templateID: "t8", runtimeFlags: {} },
});

function waveOptions(id, extra = {}, meta = {}) {
  return { entityScopeMetadata: { dungeonMaterializedSiteContent: true, dungeonSiteInstanceID: id,
    dungeonEncounterKey: `instance:${id}:wave1`, ...meta }, ...extra };
}

function siteWrap(pilots, over = {}) {
  const calls = [];
  const original = function vendorSpawn(...args) {
    calls.push({ self: this, args });
    return { success: true, data: { spawned: [] } };
  };
  const stub = () => null;
  const step = createSiteFitStep({ getPilots: () => pilots, buildNpcDefinition: fitDefinition,
    resolveNpcBounty: () => BOUNTY, resolveFactionId: (profile) => (profile.corporationID === GURISTAS_CORP
      ? GURISTAS : 0), resolveSecurityProfile: () => ({ band: "nullsec" }), maxTrackedWaves: 8,
    clockMs: over.clockMs });
  const wrapped = wrapSiteSpawnForNavy(original, { enabled: () => false, readSummary: (id) => SITES[id] || null,
    readInstanceRef: stub, readTemplate: stub, readController: stub, resolveSecurityProfile: stub,
    buildNpcDefinition: fitDefinition, resolveNpcBounty: () => BOUNTY, decideSite: stub, getAggroSink: stub,
    nowMs: () => 0, navyProfiles: {}, navyTypeIds: new Set([1]), maxTrackedSites: 8, fitSite: step.fitSite,
    ...(over.fitPolicy ? { fitPolicy: over.fitPolicy } : {}),
    ...(over.readPopulationHints ? { readPopulationHints: over.readPopulationHints } : {}) }).wrapped;
  const fittedOf = (call) => call.args[1].data.definitions.filter((d) => d.profile.profileID.startsWith("lne_fit_"));
  return { wrapped, calls, fittedOf };
}

function anyFit() {
  return { profileId: `lne_fit_${GURISTAS}_frigate`, slimName: null, ownerId: 0 };
}

module.exports = ({ test }) => {
  test("RFN1 nativePilots: flag off, share per band, kept without hull or fit, outcomes counted", () => {
    assert.strictEqual(realFits(false).nativePilots({ worldSeed: SEED }), null, "flag off");
    const rf = realFits(true);
    const np = rf.nativePilots({ worldSeed: SEED, corporationForRole: () => CORP });
    assert.strictEqual(np.maxPerGroup, 3);
    assert.strictEqual(np.sites, false);
    const q = { factionId: GURISTAS, hullGroup: "frigate", band: "nullsec", seedKey: "native:belt:b:1:0" };
    const got = np.pick(q);
    assert.strictEqual(got.profileId, `lne_fit_${GURISTAS}_1-a`);
    assert.strictEqual(got.ownerId, CORP);
    assert.strictEqual(typeof got.slimName, "string");
    assert.deepStrictEqual(np.pick(q), got, "same seedKey, same pilot");
    assert.strictEqual(np.pick({ ...q, band: "wormhole" }), null, "wormhole share 0");
    assert.strictEqual(np.pick({ ...q, hullGroup: null }), null, "unknown hull");
    assert.strictEqual(np.pick({ ...q, factionId: null }), null, "unknown faction");
    assert.strictEqual(np.pick({ ...q, hullGroup: "battleship" }), null, "no fit");
    let lowsec = 0;
    for (let i = 0; i < 400; i += 1) {
      if (np.pick({ ...q, band: "lowsec", seedKey: `native:belt:b:${i}:0` })) lowsec += 1;
    }
    assert.ok(lowsec > 140 && lowsec < 260, `lowsec share 500 -> ${lowsec}/400`);
    np.note("selected");
    np.note("unknown");
    const stats = rf.stats();
    assert.strictEqual(stats["native.kept"], 3);
    assert.strictEqual(stats["native.selected"], 1);
    assert.ok(stats["native.skipped"] > 0);
    assert.strictEqual(stats["ambient.selected"], 0, "own counters");
    assert.strictEqual(realFits(true, { maxPerGroup: 0 }).nativePilots({ worldSeed: SEED }).maxPerGroup, 0);
    assert.strictEqual(realFits(true, { sites: true }).nativePilots({ worldSeed: SEED }).sites, true);
  });

  test("RFN2 belt wrap: up to maxPerGroup fits with the rat bounty, loot and faction, one spawn per pilot", () => {
    const spawned = [];
    const picks = [];
    const pilots = fakePilots((q) => {
      picks.push(q);
      if (q.seedKey.endsWith(":1")) return { profileId: "missing", slimName: "Ivo Kask", ownerId: CORP };
      return { profileId: `lne_fit_${GURISTAS}_${q.hullGroup}`, slimName: "Ivo Kask", ownerId: CORP };
    });
    const vendor = vendorBelt(VENDOR_RATS.map((d, i) => (i === 2 ? rat(d.profile.profileID, d.profile.name,
      { factionID: 0 }) : d)));
    const wrap = wrapBeltSpawnForFits(vendor.fn, beltDeps(pilots, fakeTools(spawned)));
    assert.strictEqual(wrap.ok, true);
    assert.strictEqual(wrap.wrapped[WRAPPED_NATIVE_BELT_FITS], true);
    assert.strictEqual(wrapBeltSpawnForFits(wrap.wrapped, beltDeps(pilots, fakeTools([]))).noop, true);
    const res = wrap.wrapped({ systemID: SYSTEM }, {}, {}, { nowMs: 1 });
    assert.deepStrictEqual(picks.map((q) => [q.factionId, q.hullGroup, q.band, q.seedKey]), [
      [GURISTAS, "frigate", "lowsec", "native:belt:belt:1:1:0"],
      [GURISTAS, "cruiser", "lowsec", "native:belt:belt:1:1:1"],
      [GURISTAS, "frigate", "lowsec", "native:belt:belt:1:1:2"],
    ], "faction 0 resolved through the corporation; stops at maxPerGroup");
    assert.deepStrictEqual(pilots.notes, ["selected", "kept", "selected"]);
    assert.deepStrictEqual(spawned.map((c) => c[1].data.definitions.map((d) => d.profile.profileID)),
      [[`lne_fit_${GURISTAS}_frigate`], ["guristas_cruiser"], [`lne_fit_${GURISTAS}_frigate`], ["guristas_frigate_3"]]);
    const fitted = spawned[0][1].data.definitions[0];
    assert.deepStrictEqual([fitted.profile.bounty, fitted.profile.lootTableID, fitted.profile.factionID,
      fitted.profile.corporationID, fitted.lootTable.lootTableID],
    [BOUNTY, "loot_guristas_frigate", GURISTAS, GURISTAS_CORP, "loot_guristas_frigate"]);
    assert.strictEqual(fitDefinition(`lne_fit_${GURISTAS}_frigate`).profile.bounty, 1, "table row untouched");
    assert.deepStrictEqual(spawned.map((c) => [c[2].slimNameOverride, c[2].ownerIDOverride, c[2].spawnDistanceMeters]),
      [["Ivo Kask", CORP, 3000], [undefined, undefined, 4250], ["Ivo Kask", CORP, 5500], [undefined, undefined, 6750]]);
    assert.ok(spawned.every((c) => !("spawnNativeDefinitionsInContext" in c[2])));
    assert.strictEqual(res.data.spawned.length, 4);
    assert.deepStrictEqual([res.data.requestedAmount, res.data.partialFailure], [4, null]);

    const anon = [];
    const anonPilots = fakePilots(() => ({ profileId: `lne_fit_${GURISTAS}_frigate`, slimName: null, ownerId: 0 }), 3);
    wrapBeltSpawnForFits(vendorBelt(VENDOR_RATS).fn, beltDeps(anonPilots, fakeTools(anon))).wrapped({ systemID: SYSTEM },
      {}, {}, {});
    assert.strictEqual(anon.length, 1, "fits without name and owner = one batch");
    assert.strictEqual(anon[0][1].data.definitions.filter((d) => d.profile.profileID.startsWith("lne_fit_")).length, 3);
  });

  test("RFN3 belt wrap keeps the vendor call: no pilots, navy or special selection, failed tools, outer spawner", () => {
    const options = { nowMs: 1 };
    let defaultCalls = 0;
    const offTools = fakeTools([], { spawnNativeDefinitionsInContext: () => { defaultCalls += 1; return "vendor"; } });
    const self = { tag: "exports" };
    const seen = [];
    const vendor = function maybeSpawnForSessionArrival(...args) {
      seen.push({ self: this, args });
      return "vendor result";
    };
    const scene = { systemID: SYSTEM };
    for (const pilots of [null, fakePilots(() => null, 0)]) {
      const raw = wrapBeltSpawnForFits(vendor, beltDeps(pilots, offTools)).wrapped;
      assert.strictEqual(raw.call(self, scene, 1, 2, options), "vendor result");
    }
    assert.deepStrictEqual(seen.map((s) => [s.self, ...s.args]), [[self, scene, 1, 2, options],
      [self, scene, 1, 2, options]], "no pilots = the vendor call with the same arguments");

    for (const selectionID of ["belt_navy:500003:belt_rat:guristas:nullsec", "belt_rat:guristas:nullsec:commander"]) {
      const spawned = [];
      const pilots = fakePilots(() => ({ profileId: `lne_fit_${GURISTAS}_frigate`, slimName: null, ownerId: 0 }));
      wrapBeltSpawnForFits(vendorBelt(VENDOR_RATS, selectionID).fn, beltDeps(pilots, fakeTools(spawned)))
        .wrapped(scene, {}, {}, {});
      assert.deepStrictEqual(spawned[0][1].data.definitions, VENDOR_RATS, selectionID);
      assert.deepStrictEqual(pilots.notes, []);
    }

    const noBounty = [];
    const bountyPilots = fakePilots(() => ({ profileId: `lne_fit_${GURISTAS}_frigate`, slimName: null, ownerId: 0 }));
    const toolsNoBounty = fakeTools(noBounty);
    delete toolsNoBounty.resolveNpcBounty;
    assert.strictEqual(wrapBeltSpawnForFits(vendorBelt(VENDOR_RATS).fn, beltDeps(bountyPilots, toolsNoBounty))
      .wrapped(scene, {}, {}, {}), "vendor default");
    assert.strictEqual(noBounty.length, 0, "no bounty reader = vendor default spawner untouched");

    const zero = [];
    const zeroPilots = fakePilots(() => ({ profileId: `lne_fit_${GURISTAS}_frigate`, slimName: null, ownerId: 0 }));
    wrapBeltSpawnForFits(vendorBelt(VENDOR_RATS).fn, beltDeps(zeroPilots, fakeTools(zero,
      { resolveNpcBounty: () => 0 }))).wrapped(scene, {}, {}, {});
    assert.deepStrictEqual(zero[0][1].data.definitions, VENDOR_RATS, "bounty 0 = rat kept");
    assert.deepStrictEqual(zeroPilots.notes, ["kept", "kept", "kept", "kept"]);

    const outer = [];
    const outerPilots = fakePilots(() => ({ profileId: `lne_fit_${GURISTAS}_frigate`, slimName: null, ownerId: 0 }), 1);
    const own = (...args) => { outer.push(args); return { success: true, data: { spawned: [] } }; };
    wrapBeltSpawnForFits(vendorBelt(VENDOR_RATS).fn, beltDeps(outerPilots, fakeTools([])))
      .wrapped(scene, {}, {}, { spawnNativeDefinitionsInContext: own });
    assert.strictEqual(outer.length, 1, "a spawner given by an outer wrap stays the inner call");
    assert.strictEqual(outer[0][1].data.definitions[0].profile.profileID, `lne_fit_${GURISTAS}_frigate`);
    assert.strictEqual(defaultCalls, 0);
  });

  test("RFN4 site waves: fits only with the sites flag; navy off and no step = vendor call unchanged", () => {
    const calls = [];
    const original = function vendorSpawn(...args) {
      calls.push({ self: this, args });
      return { success: true, data: { spawned: [] } };
    };
    const stub = () => null;
    const summaries = { 77: { siteFamily: "combat", siteKind: "anomaly", siteOrigin: "universe", templateID: "t77",
      runtimeFlags: { universeSeeded: true } }, 88: { siteFamily: "mission", siteKind: "mission", templateID: "t88" },
    99: { siteFamily: "combat", siteKind: "anomaly", siteOrigin: "lne_event", templateID: "t99",
      runtimeFlags: { universeSeeded: true } } };
    const readSummary = (id) => summaries[id] || null;
    const navyDeps = { enabled: () => false, readSummary, readInstanceRef: stub, readTemplate: stub,
      readController: stub, resolveSecurityProfile: () => ({ band: "nullsec" }), buildNpcDefinition: fitDefinition,
      resolveNpcBounty: () => BOUNTY, decideSite: stub, getAggroSink: stub, nowMs: () => 0, navyProfiles: {},
      navyTypeIds: new Set([1]), maxTrackedSites: 4 };
    const siteOptions = { entityScopeMetadata: { dungeonMaterializedSiteContent: true, dungeonSiteInstanceID: 77,
      dungeonEncounterKey: "instance:77:wave1" } };
    const selection = { success: true, data: { selectionID: "wave", definitions: VENDOR_RATS } };
    const context = { systemID: SYSTEM };

    const plain = wrapSiteSpawnForNavy(original, navyDeps).wrapped;
    const self = { tag: "native" };
    plain.call(self, context, selection, siteOptions);
    assert.strictEqual(calls[0].self, self);
    assert.strictEqual(calls[0].args[1], selection, "no step = same selection object");

    const pilots = fakePilots(() => ({ profileId: `lne_fit_${GURISTAS}_frigate`, slimName: "Ivo Kask", ownerId: CORP }));
    const stepDeps = { getPilots: () => pilots, buildNpcDefinition: fitDefinition, resolveNpcBounty: () => BOUNTY,
      resolveSecurityProfile: () => ({ band: "nullsec" }), maxTrackedWaves: 4 };
    const step = createSiteFitStep(stepDeps);
    assert.strictEqual(step.ok, true);
    assert.strictEqual(createSiteFitStep({}).ok, false);
    assert.strictEqual(createSiteFitStep({ ...stepDeps, maxTrackedWaves: 0 }).ok, false);
    const fitted = wrapSiteSpawnForNavy(original, { ...navyDeps, fitSite: step.fitSite }).wrapped;
    fitted(context, selection, siteOptions);
    const sent = calls[1].args[1].data.definitions;
    assert.deepStrictEqual(sent.map((d) => d.profile.profileID), [`lne_fit_${GURISTAS}_frigate`,
      `lne_fit_${GURISTAS}_frigate`, "guristas_frigate_2", "guristas_frigate_3"]);
    assert.strictEqual(calls[1].args[2], siteOptions, "batch, no name or owner override");
    fitted(context, selection, {});
    assert.strictEqual(calls[2].args[1], selection, "not a site wave");

    const noSites = wrapSiteSpawnForNavy(original, { ...navyDeps, fitSite: createSiteFitStep({ ...stepDeps,
      getPilots: () => ({ ...pilots, sites: false }) }).fitSite }).wrapped;
    noSites(context, selection, siteOptions);
    assert.strictEqual(calls[3].args[1], selection, "sites flag off");

    const other = wrapSiteSpawnForNavy(original, { ...navyDeps, fitSite: createSiteFitStep(stepDeps).fitSite }).wrapped;
    for (const id of [88, 99, 55]) {
      const opts = { entityScopeMetadata: { ...siteOptions.entityScopeMetadata, dungeonSiteInstanceID: id,
        dungeonEncounterKey: `instance:${id}:wave1` } };
      other(context, selection, opts);
      assert.strictEqual(calls[calls.length - 1].args[1], selection, `site ${id} is not a universe combat anomaly`);
    }
  });

  test("RFN6 site wave of one-ship calls: maxPerGroup and seed per ship across the wave", () => {
    const sent = [];
    const original = (...args) => {
      sent.push(args[1].data.definitions[0].profile.profileID);
      return { success: true, data: { spawned: [] } };
    };
    const seeds = [];
    const pilots = fakePilots((q) => {
      seeds.push(q.seedKey);
      return { profileId: `lne_fit_${GURISTAS}_frigate`, slimName: null, ownerId: 0 };
    });
    const step = createSiteFitStep({ getPilots: () => pilots, buildNpcDefinition: fitDefinition,
      resolveNpcBounty: () => BOUNTY, resolveSecurityProfile: () => ({ band: "nullsec" }), maxTrackedWaves: 4 });
    const stub = () => null;
    const wrapped = wrapSiteSpawnForNavy(original, { enabled: () => false, readInstanceRef: stub, readTemplate: stub,
      readSummary: () => ({ siteFamily: "combat", siteKind: "anomaly", templateID: "t1",
        runtimeFlags: { universeSeeded: true } }), readController: stub, resolveSecurityProfile: stub,
      buildNpcDefinition: fitDefinition, resolveNpcBounty: () => BOUNTY, decideSite: stub, getAggroSink: stub,
      nowMs: () => 0, navyProfiles: {}, navyTypeIds: new Set([1]), maxTrackedSites: 4, fitSite: step.fitSite }).wrapped;
    const options = { entityScopeMetadata: { dungeonMaterializedSiteContent: true, dungeonSiteInstanceID: 7,
      dungeonEncounterKey: "instance:7:wave1" } };
    for (let i = 0; i < 4; i += 1) {
      wrapped({ systemID: SYSTEM }, { success: true, data: { selectionID: "entry", definitions: [VENDOR_RATS[0]] } },
        options);
    }
    assert.deepStrictEqual(sent, [`lne_fit_${GURISTAS}_frigate`, `lne_fit_${GURISTAS}_frigate`, "guristas_frigate",
      "guristas_frigate"], "at most maxPerGroup fits in one wave");
    assert.deepStrictEqual(seeds, ["native:site:instance:7:wave1:0", "native:site:instance:7:wave1:1"]);
  });

  test("RFN5 loader hook and config: off = vendor export untouched; defaults, clamp, W368", () => {
    const base = resolveConfig({ modDir: MOD_DIR, env: {} });
    assert.deepStrictEqual(base.config.realFits.native, { enabled: false,
      replacePermille: { highsec: 250, lowsec: 500, nullsec: 1000, wormhole: 0 }, maxPerGroup: 3, sites: false,
      siteKinds: "anomaly", incursions: false, groupBudgetMs: 5, bandAs: "", standInFactions: "" });
    const on = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_REAL_FITS_NATIVE_ENABLED: "1",
      EVEJS_LNE_REAL_FITS_NATIVE_REPLACE_PERMILLE_LOWSEC: "5000" } });
    assert.strictEqual(on.config.realFits.native.replacePermille.lowsec, 1000);
    assert.ok(on.warnings.some((w) => /W368/.test(w)));
    assert.ok(!base.warnings.some((w) => /W368/.test(w)));

    const run = (configResult) => {
      const lines = [];
      const ctx = { logger: { log: (m) => lines.push(m), logError: () => {}, debug: () => {} },
        loadConfig: () => configResult, state: { configResult: null } };
      const hook = buildHooks(ctx).find((h) => h.name === "nativeBeltFits");
      const vendor = () => "vendor";
      const exports = { maybeSpawnForSessionArrival: vendor, resolveSecurityProfile: () => ({ band: "lowsec" }) };
      assert.strictEqual(hook.match("./beltRatRuntime", exports), true);
      hook.run(exports);
      return { ctx, exports, vendor };
    };
    const offRun = run(base);
    assert.strictEqual(offRun.exports.maybeSpawnForSessionArrival, offRun.vendor, "flag off = not wrapped");
    assert.strictEqual(offRun.ctx.state.nativeBeltFits, "disabled");
    const enabled = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_ENABLED: "1", EVEJS_LNE_REAL_FITS_ENABLED: "1",
      EVEJS_LNE_REAL_FITS_PROFILES_ENABLED: "1", EVEJS_LNE_REAL_FITS_NATIVE_ENABLED: "1" } });
    const onRun = run(enabled);
    assert.strictEqual(onRun.ctx.state.nativeBeltFits, "wrapped");
    assert.strictEqual(onRun.exports.maybeSpawnForSessionArrival[WRAPPED_NATIVE_BELT_FITS], true);
    assert.strictEqual(onRun.exports.maybeSpawnForSessionArrival({ systemID: SYSTEM }, {}, {}, {}), "vendor",
      "no pilots before boot = vendor result");
  });

  test("RFN7 site kinds: default anomaly only; listed kinds fit; incursions only when on; abyssal and flashpoint never",
    () => {
      const selection = { success: true, data: { selectionID: "wave", definitions: VENDOR_RATS } };
      const fittedSites = (policy) => {
        const pilots = fakePilots(anyFit);
        const w = siteWrap(pilots, policy === undefined ? {} : { fitPolicy: () => policy });
        const out = [];
        for (const id of Object.keys(SITES).map(Number)) {
          w.wrapped({ systemID: SYSTEM }, selection, waveOptions(id));
          const last = w.calls[w.calls.length - 1];
          if (w.fittedOf(last).length > 0) out.push(id);
          else assert.strictEqual(last.args[1], selection, `site ${id} keeps the vendor selection`);
        }
        return { out, notes: pilots.notes };
      };
      assert.deepStrictEqual(fittedSites(undefined).out, [1], "no policy = the anomaly rule of before");
      assert.deepStrictEqual(fittedSites({ siteKinds: ["anomaly"], incursions: false }).out, [1]);
      const all = fittedSites({ siteKinds: ALL_KINDS, incursions: false });
      assert.deepStrictEqual(all.out, [1, 2, 3, 4], "mission and escalation without universeSeeded");
      assert.deepStrictEqual(["anomaly", "signature", "escalation", "mission"]
        .map((k) => all.notes.filter((n) => n === `sites.${k}`).length), [2, 2, 2, 2]);
      assert.deepStrictEqual(fittedSites({ siteKinds: ALL_KINDS, incursions: true }).out, [1, 2, 3, 4, 5]);
      assert.deepStrictEqual(fittedSites({ siteKinds: ["mission"], incursions: true }).out, [4, 5]);

      let policy = null;
      const late = siteWrap(fakePilots(anyFit), { fitPolicy: () => policy });
      late.wrapped({ systemID: SYSTEM }, selection, waveOptions(4));
      assert.strictEqual(late.calls[0].args[1], selection, "no policy before boot");
      policy = { siteKinds: ALL_KINDS, incursions: false };
      late.wrapped({ systemID: SYSTEM }, selection, waveOptions(4));
      assert.strictEqual(late.fittedOf(late.calls[1]).length, 2, "the site is not remembered without a policy");
    });

  test("RFN8 objective targets and own identity or behaviour stay vendor, counted; the wave seed still advances", () => {
    assert.strictEqual(isGuardedSpawn(waveOptions(4, { slimNameOverride: undefined, nameIDOverride: undefined,
      ownerIDOverride: undefined, behaviorOverrides: undefined }, { dungeonSiteContentKey: "" })), false,
    "keys passed as undefined or empty are not a guard");
    const rf = realFits(true, { sites: true });
    const np = rf.nativePilots({ worldSeed: SEED });
    const seeds = [];
    const pilots = { ...np, pick: (q) => {
      seeds.push(q.seedKey);
      return anyFit();
    } };
    const w = siteWrap(pilots, { fitPolicy: () => ({ siteKinds: ALL_KINDS, incursions: false }) });
    const one = { success: true, data: { selectionID: "entry", definitions: [VENDOR_RATS[0]] } };
    const self = { tag: "native" };
    const guarded = [waveOptions(4, {}, { dungeonObjectiveTargetKey: "boss" }),
      waveOptions(4, { behaviorOverrides: { autoAggro: false } })];
    for (const opts of guarded) {
      const context = { systemID: SYSTEM };
      w.wrapped.call(self, context, one, opts);
      const call = w.calls[w.calls.length - 1];
      assert.deepStrictEqual([call.self, call.args.length, call.args[0], call.args[1], call.args[2]],
        [self, 3, context, one, opts], "original called with the same arguments");
    }
    assert.strictEqual(rf.stats()["native.guarded"], 2);
    w.wrapped({ systemID: SYSTEM }, one, waveOptions(4));
    assert.strictEqual(w.fittedOf(w.calls[2]).length, 1);
    assert.deepStrictEqual(seeds, ["native:site:instance:4:wave1:2"], "guarded ships keep their place in the wave");
    assert.strictEqual(rf.stats()["native.sites.mission"], 1);
  });

  test("RFN9 group budget: past groupBudgetMs the rest of the group stays vendor, counted once", () => {
    let now = 0;
    const clockMs = () => now;
    const timed = () => {
      const pilots = fakePilots(() => {
        now += 10;
        return anyFit();
      }, 3);
      pilots.groupBudgetMs = 5;
      return pilots;
    };
    const sitePilots = timed();
    const w = siteWrap(sitePilots, { clockMs });
    w.wrapped({ systemID: SYSTEM }, { success: true, data: { selectionID: "wave", definitions: VENDOR_RATS } },
      waveOptions(1));
    assert.deepStrictEqual(w.calls[0].args[1].data.definitions.map((d) => d.profile.profileID),
      [`lne_fit_${GURISTAS}_frigate`, "guristas_cruiser", "guristas_frigate_2", "guristas_frigate_3"]);
    assert.deepStrictEqual(sitePilots.notes, ["selected", "budget", "sites.anomaly"]);

    const spawned = [];
    const beltPilots = timed();
    wrapBeltSpawnForFits(vendorBelt(VENDOR_RATS).fn, { ...beltDeps(beltPilots, fakeTools(spawned)), clockMs })
      .wrapped({ systemID: SYSTEM }, {}, {}, {});
    assert.strictEqual(spawned.flatMap((c) => c[1].data.definitions)
      .filter((d) => d.profile.profileID.startsWith("lne_fit_")).length, 1);
    assert.deepStrictEqual(beltPilots.notes, ["selected", "budget"]);
  });

  test("RFN10 fit in a mission wave keeps the vendor loot table, bounty, faction and corporation", () => {
    const w = siteWrap(fakePilots(anyFit), { fitPolicy: () => ({ siteKinds: ["mission"], incursions: false }) });
    w.wrapped({ systemID: SYSTEM }, { success: true, data: { selectionID: "wave", definitions: VENDOR_RATS } },
      waveOptions(4));
    const fitted = w.fittedOf(w.calls[0])[0];
    assert.deepStrictEqual([fitted.lootTable.lootTableID, fitted.profile.lootTableID, fitted.profile.bounty,
      fitted.profile.factionID, fitted.profile.corporationID],
    ["loot_guristas_frigate", "loot_guristas_frigate", BOUNTY, GURISTAS, GURISTAS_CORP]);
  });

  test("RFN11 policy from the runtime and config: site kinds, incursions, group budget, counters, start line", () => {
    const np = realFits(true, { sites: true, siteKinds: "mission,anomaly", incursions: true, groupBudgetMs: 7 })
      .nativePilots({ worldSeed: SEED });
    assert.deepStrictEqual([np.siteKinds, np.incursions, np.groupBudgetMs], [["anomaly", "mission"], true, 7]);
    const off = realFits(true, { siteKinds: "mission", incursions: true }).nativePilots({ worldSeed: SEED });
    assert.deepStrictEqual([off.siteKinds, off.incursions], [[], false], "sites off = no site kinds");
    const rf = realFits(true, { sites: true });
    const counted = rf.nativePilots({ worldSeed: SEED });
    assert.deepStrictEqual([counted.siteKinds, counted.groupBudgetMs], [["anomaly"], null]);
    for (const o of ["guarded", "budget", "sites.incursion", "sites.unknown"]) counted.note(o);
    const stats = rf.stats();
    assert.deepStrictEqual([stats["native.guarded"], stats["native.budget"], stats["native.sites.incursion"],
      stats["native.sites.unknown"]], [1, 1, 1, undefined]);

    const set = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_REAL_FITS_NATIVE_SITE_KINDS: "mission, signature",
      EVEJS_LNE_REAL_FITS_NATIVE_INCURSIONS: "1", EVEJS_LNE_REAL_FITS_NATIVE_GROUP_BUDGET_MS: "5000" } });
    assert.deepStrictEqual([set.config.realFits.native.siteKinds, set.config.realFits.native.incursions,
      set.config.realFits.native.groupBudgetMs], ["mission, signature", true, 1000]);
    for (const bad of ["", "mission,abyssal", "mission,mission"]) {
      const r = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_REAL_FITS_NATIVE_SITE_KINDS: bad } });
      assert.strictEqual(r.config.realFits.native.siteKinds, "anomaly", bad);
    }
    assert.strictEqual(siteWavesLine("wrapped", ["anomaly", "mission"], false),
      "realFits: site waves wrapped - fits in anomaly, mission (incursions off)");
    assert.strictEqual(siteWavesLine("off", [], false),
      "realFits: site waves off - realFits.native.sites is 0, site waves keep the EveJS hulls");
  });

  test("RFN12 probe: realFits consumes the ambient rat seam symbols", () => {
    const { GAME_MODULES } = require("../../lib/adapter/gameModules");
    const consumersOf = (rel, name) => GAME_MODULES.find((e) => e.path === rel).symbols
      .find((s) => s.name === name).consumers;
    for (const [rel, name] of [["space/npc/nativeNpcStore", "listNativeControllersForSystem"],
      ["space/npc/beltRatRuntime", "buildBeltRatSpawnPlan"], ["space/npc/npcService", "setBehaviorOverrides"],
      ["services/dungeon/dungeonUniverseSiteService", "_testing"]]) {
      assert.ok(consumersOf(rel, name).includes("realFits"), name);
    }
  });

  test("RFN13 hull types of fetch triggers, entity_killed triggers and objective targets stay vendor", () => {
    const hints = { fetchObjective: { mechanic: "container_on_trigger_kill", triggerEntity: { typeID: 3750 } },
      encounters: [{ key: "w1" }, { key: "w2", trigger: "entity_killed", triggerEntity: { typeID: 11 } }],
      completion: { objectiveTargets: [{ typeID: 12 }, { key: "boss" }] } };
    assert.deepStrictEqual([...guardTypeIdsOf(hints)].sort((a, b) => a - b), [11, 12, 3750]);
    assert.strictEqual(guardTypeIdsOf(null).size, 0);

    const rf = realFits(true, { sites: true });
    const pilots = { ...rf.nativePilots({ worldSeed: SEED }), pick: anyFit };
    const policy = () => ({ siteKinds: ALL_KINDS, incursions: false });
    const w = siteWrap(pilots, { fitPolicy: policy, readPopulationHints: (id) => (id === 4 ? hints : null) });
    const trigger = rat("guristas_trigger", "Trigger frigate", { shipTypeID: 3750 });
    const wave = { success: true, data: { selectionID: "wave", definitions: [trigger, VENDOR_RATS[0]] } };
    w.wrapped({ systemID: SYSTEM }, wave, waveOptions(4));
    const definitions = w.calls[0].args[1].data.definitions;
    assert.strictEqual(definitions[0], trigger, "the trigger hull keeps the vendor definition");
    assert.strictEqual(w.fittedOf(w.calls[0]).length, 1);
    assert.strictEqual(rf.stats()["native.guarded"], 1);

    const broken = siteWrap(fakePilots(anyFit), { fitPolicy: policy, readPopulationHints: () => {
      throw new Error("unreadable");
    } });
    broken.wrapped({ systemID: SYSTEM }, wave, waveOptions(4));
    assert.strictEqual(broken.calls[0].args[1], wave, "unreadable hints = vendor wave");

    const src = path.resolve(MOD_DIR, "..", "..", "server", "src", "services", "dungeon");
    if (!fs.existsSync(src)) return;
    const read = (name) => fs.readFileSync(path.join(src, name), "utf8").replace(/\r\n/g, "\n");
    const service = read("dungeonUniverseSiteService.js");
    for (const fact of ["const trigger = fetchObjective.triggerEntity;", "normalizedTrigger === \"entity_killed\"",
      "plan.triggerEntity,", "completion.objectiveTargets ||", "Math.max(0, toInt(target.typeID, 0));",
      "  resolvePopulationHints,\n"]) {
      assert.ok(service.includes(fact), fact);
    }
    assert.match(read("capturedSecurityLegacyScenes.json"),
      /"mechanic":"container_on_trigger_kill","triggerEntity":\{"typeID":\d+\},"triggerRule":"first_destroyed_npc_of_type_in_instance"/);
  });

  test("RFN15 adapter population hints: vendor resolver, fallback logged once, unknown instance, resolver error", () => {
    const { createAdapter } = require("../../lib/adapter");
    const srcDir = path.join(MOD_DIR, "fake-server-src");
    const key = (rel) => path.join(srcDir, `${rel}.js`);
    const fn = () => null;
    const instance = { templateID: "t1", spawnState: { populationHints: { own: 1 } } };
    const template = { populationHints: { template: 1 } };
    const build = (siteExports) => {
      const lines = [];
      const adapter = createAdapter({ moduleApi: { _cache: {
        [key("space/npc/nativeNpcService")]: { exports: { spawnNativeDefinitionsInContext: fn } },
        [key("services/dungeon/dungeonRuntime")]: { exports: { getInstanceSummary: fn,
          getInstanceRef: (id) => (id === 4 ? instance : null) } },
        [key("services/dungeon/dungeonAuthority")]: { exports: { getTemplateByIDReadOnly: (id) =>
          (id === "t1" ? template : null) } },
        [key("space/npc/beltRatRuntime")]: { exports: { resolveSecurityProfile: fn } },
        [key("services/dungeon/dungeonUniverseSiteService")]: { exports: siteExports },
      } }, logger: { log: (line) => lines.push(line) } });
      adapter.setServerSrc(srcDir);
      const tools = adapter.getSiteNavyTools();
      assert.strictEqual(tools.ok, true, JSON.stringify(tools));
      return { tools, lines };
    };

    const seen = [];
    const resolved = { derived: 1 };
    const vendor = build({ _testing: { resolvePopulationHints: (i, t) => {
      seen.push([i, t]);
      return resolved;
    } } });
    assert.strictEqual(vendor.tools.readPopulationHints(4), resolved);
    assert.deepStrictEqual(seen, [[instance, template]]);
    assert.strictEqual(vendor.tools.readPopulationHints(5), null, "unknown instance");
    assert.deepStrictEqual(vendor.lines, []);

    const bare = build({});
    assert.deepStrictEqual(bare.tools.readPopulationHints(4), { own: 1 });
    assert.deepStrictEqual(bare.tools.readPopulationHints(4), { own: 1 });
    assert.strictEqual(bare.lines.length, 1, "fallback logged once");
    assert.match(bare.lines[0], /vendor resolver missing/);

    const broken = build({ _testing: { resolvePopulationHints: () => {
      throw new Error("boom");
    } } });
    assert.throws(() => broken.tools.readPopulationHints(4), /boom/);
    assert.deepStrictEqual(broken.lines, []);
  });

  test("RFN16 tracked waves are evicted least recently used: a live wave keeps its seed offset", () => {
    const seeds = [];
    const pilots = fakePilots((q) => {
      seeds.push(q.seedKey);
      return anyFit();
    }, 5);
    const step = createSiteFitStep({ getPilots: () => pilots, buildNpcDefinition: fitDefinition,
      resolveNpcBounty: () => BOUNTY, resolveSecurityProfile: () => ({ band: "nullsec" }), maxTrackedWaves: 2 });
    for (const id of [1, 2, 1, 3, 1]) {
      step.fitSite({ systemID: SYSTEM }, { success: true, data: { definitions: [VENDOR_RATS[0]] } }, waveOptions(id),
        "anomaly");
    }
    assert.deepStrictEqual(seeds, ["native:site:instance:1:wave1:0", "native:site:instance:2:wave1:0",
      "native:site:instance:1:wave1:1", "native:site:instance:3:wave1:0", "native:site:instance:1:wave1:2"]);
  });

  test("RFN14 group budget spans the one-ship calls of a site wave", () => {
    let now = 0;
    const pilots = fakePilots(() => {
      now += 3;
      return anyFit();
    }, 3);
    pilots.groupBudgetMs = 5;
    const w = siteWrap(pilots, { clockMs: () => now });
    for (let i = 0; i < 4; i += 1) {
      w.wrapped({ systemID: SYSTEM }, { success: true, data: { selectionID: "wave", definitions: [VENDOR_RATS[0]] } },
        waveOptions(1));
    }
    assert.deepStrictEqual(w.calls.map((call) => w.fittedOf(call).length), [1, 1, 0, 0]);
    assert.deepStrictEqual(pilots.notes, ["selected", "sites.anomaly", "selected", "sites.anomaly", "budget"]);
  });
};
