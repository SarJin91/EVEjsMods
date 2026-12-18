"use strict";

const assert = require("node:assert");
const path = require("node:path");

const doctrines = require("../../lib/realFits/data/doctrines");
const { createPilotBook } = require("../../lib/realFits/pilotBook");
const { createRealFits } = require("../../lib/realFits/runtime");
const { wrapBeltSpawnForFits, createSiteFitStep } = require("../../lib/adapter/nativeFits");
const { wrapSiteSpawnForNavy } = require("../../lib/adapter/siteNavy");
const { setPilotBook } = require("../../lib/adapter/pilotLeases");
const liveLossHook = require("../../lib/adapter/liveLossHook");
const npcSpawn = require("../../lib/adapter/npcSpawn");
const liveProfiles = require("../../lib/adapter/data/liveProfiles");
const { createFitPilots } = require("../../lib/materialization/fitPilots");
const { startFitPilotBook } = require("../../lib/runtime/fitPilotBook");
const { resolveConfig } = require("../../config");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const GURISTAS = 500010;
const SYSTEM = 30002510;
const OTHER_SYSTEM = 30002511;
const SEED = 424242;
const BOUNTY = 18750;
const CORP = 98000555;
const ROLE_CORP = 1000127;
const T0 = 1_700_000_000_000;
const LIMITS = Object.freeze({ enabled: true, maxLeases: 400, maxProbe: 16, cooldownMs: 900_000, reserveTtlMs: 30_000,
  sweepEveryMs: 15_000, sweepBatch: 64, maxFittedEntities: 4096 });
const FIT = { fitKey: "1-a", shipTypeId: 1, hullGroup: "frigate", raceId: 1, factionId: 0, sizeClass: 1, tier: 1,
  prop: 1, modules: [{ typeId: 2000, flagId: 27 }], charges: [] };
const PROFILE = `lne_fit_${GURISTAS}_${FIT.fitKey}`;
const BAND = { hullGroups: "frigate", maxTier: 3, factionHullPermille: 0, maxDpsBySize: "0,0,0" };

function pilot(characterId, over = {}) {
  return { characterId, ownerKind: "faction", ownerId: GURISTAS, name: `Pilot ${characterId}`, corporationId: CORP,
    allianceId: null, ...over };
}

function makeBook(candidates, over = {}, limits = {}) {
  const clock = { at: T0, now: () => clock.at };
  const world = { version: 1, candidates };
  const counts = {};
  const book = createPilotBook({ candidates: () => ({ ok: true, version: world.version, candidates: world.candidates }),
    describe: () => null, shownIn: () => null, limits: { ...LIMITS, ...limits }, clock,
    telemetry: { count: (name, n) => { counts[name] = (counts[name] || 0) + n; }, gauge: () => {} }, ...over });
  book.sweep(() => ({ ok: false }), 64);
  return { book, clock, world, counts };
}

const ask = (over = {}) => ({ factionId: GURISTAS, seedKey: "s:1", systemId: SYSTEM, worldSeed: SEED, ...over });
const classify = (parts) => () => ({ ok: true, live: [], dormant: [], gone: [], ...parts });

function realFits(pilotsEnabled = true) {
  const rf = createRealFits({
    config: { enabled: true, profiles: { enabled: true, factions: String(GURISTAS), maxFitsPerGroup: 12, maxRows: 100,
      maxChargesPerModule: 10, minDpsPermille: 0 }, live: { enabled: true }, identity: { enabled: true },
    pilots: { enabled: pilotsEnabled }, ambient: { enabled: false },
    native: { enabled: true, replacePermille: { nullsec: 1000 }, maxPerGroup: 2, sites: true },
    band: { highsec: BAND, lowsec: BAND, nullsec: BAND, wormhole: BAND } },
    loadCatalog: () => ({ ok: true, catalog: { get: (key) => (key === FIT.fitKey ? FIT : null),
      list: (group) => (group === FIT.hullGroup ? [FIT] : []), hull: () => ({ name: "Hull" }),
      hullGroups: () => [FIT.hullGroup] } }),
    doctrines,
  });
  assert.strictEqual(rf.build().ok, true);
  return rf;
}

const envOf = (book) => ({ worldSeed: SEED, corporationForRole: () => ROLE_CORP, pilotBook: book });

function rat(id) {
  return { profile: { profileID: id, name: "Pithi frigate", factionID: GURISTAS, corporationID: ROLE_CORP, bounty: 0 },
    lootTable: null, loadout: { loadoutID: id } };
}

function fitDefinition(id) {
  return id === PROFILE ? { profile: { profileID: id, bounty: 1 }, lootTable: null, loadout: { loadoutID: id } } : null;
}

function spawner(failFrom = Infinity) {
  const calls = [];
  const spawn = function spawnNativeDefinitionsInContext(context, selection, options) {
    calls.push({ self: this, selection, options });
    if (calls.length >= failFrom) return { success: false, errorMsg: "NO_ROOM" };
    return { success: true, data: { spawned: selection.data.definitions.map((definition, i) => ({ definition,
      entity: { itemID: 9000 + calls.length * 10 + i, ...(options.runtimeEntityMetadata || {}) } })) } };
  };
  return { calls, spawn };
}

function spawnBelt(pilots, sp, { definitions = [rat("a"), rat("b")], beltOptions = {}, build = fitDefinition } = {}) {
  const vendor = (scene, session, ship, options) => options.spawnNativeDefinitionsInContext({ systemID: SYSTEM },
    { success: true, data: { selectionID: "belt_rat:guristas", definitions } }, { spawnSiteID: "belt:1:1",
      spawnDistanceMeters: 3000, formationSpacingMeters: 1250, ...beltOptions });
  return wrapBeltSpawnForFits(vendor, { getPilots: () => pilots,
    getNpcSpawnTools: () => ({ ok: true, buildNpcDefinition: build, resolveNpcBounty: () => BOUNTY,
      spawnNativeDefinitionsInContext: sp.spawn }),
    resolveSecurityProfile: () => ({ band: "nullsec" }) }).wrapped({ systemID: SYSTEM }, {}, {}, {});
}

function siteSpawner(pilots, sp) {
  const stub = () => null;
  const step = createSiteFitStep({ getPilots: () => pilots, buildNpcDefinition: fitDefinition,
    resolveNpcBounty: () => BOUNTY, resolveSecurityProfile: () => ({ band: "nullsec" }), maxTrackedWaves: 4 });
  return wrapSiteSpawnForNavy(sp.spawn, { enabled: () => false, readInstanceRef: stub, readTemplate: stub,
    readSummary: () => ({ siteFamily: "combat", siteKind: "anomaly", templateID: "t1",
      runtimeFlags: { universeSeeded: true } }), readController: stub, resolveSecurityProfile: stub,
    buildNpcDefinition: fitDefinition, resolveNpcBounty: () => BOUNTY, decideSite: stub, getAggroSink: stub,
    nowMs: () => T0, navyProfiles: {}, navyTypeIds: new Set([1]), maxTrackedSites: 4, fitSite: step.fitSite }).wrapped;
}

const siteOptions = (extra = {}) => ({ entityScopeMetadata: { dungeonMaterializedSiteContent: true,
  dungeonSiteInstanceID: 7, dungeonEncounterKey: "instance:7:wave1" }, slimNameOverride: undefined,
ownerIDOverride: undefined, ...extra });

function withBook(book, fn) {
  setPilotBook(book);
  try {
    return fn();
  } finally {
    setPilotBook(null);
  }
}

module.exports = ({ test }) => {
  test("FPB1 one candidate: the second reservation is NONE_FREE, release gives the character back", () => {
    const { book, counts } = makeBook([pilot(90000001), pilot(90000002, { ownerKind: "capsuleer" })]);
    const first = book.reserve(ask());
    assert.deepStrictEqual(first, { ok: true, lease: { leaseId: 1, characterId: 90000001, factionId: GURISTAS,
      corporationId: CORP, allianceId: null, name: "Pilot 90000001", state: "RESERVED", entityId: null,
      systemId: SYSTEM, atMs: T0 } });
    assert.strictEqual(book.isFlying(90000001), SYSTEM);
    assert.strictEqual(book.reserve(ask({ seedKey: "s:2" })).reason, "NONE_FREE");
    assert.deepStrictEqual(book.boundIn(SYSTEM), [], "reserved is not bound");
    assert.deepStrictEqual(book.release(1, "SPAWN_FAILED"), { ok: true });
    assert.strictEqual(book.release(1, "SPAWN_FAILED").reason, "NO_LEASE", "second release changes nothing");
    assert.strictEqual(book.release(1, "OTHER").reason, "INVALID_INPUT");
    assert.strictEqual(book.isFlying(90000001), null);
    assert.strictEqual(book.reserve(ask()).lease.characterId, 90000001);
    assert.strictEqual(book.reserve(ask({ factionId: 500011 })).reason, "NO_POOL");
    assert.deepStrictEqual(counts, { "realFits.pilots.reserved": 2, "realFits.pilots.noneFree": 1,
      "realFits.pilots.released": 1, "realFits.pilots.noPool": 1 });
  });

  test("FPB2 death starts the cooldown, dormant stays, gone frees at once, RESERVED expires after its time", () => {
    const { book, clock } = makeBook([pilot(90000001)]);
    book.bind(book.reserve(ask()).lease.leaseId, 501);
    assert.deepStrictEqual(book.boundIn(SYSTEM), [90000001]);
    assert.strictEqual(book.ofEntity({ itemID: 501 }).characterId, 90000001, "found without the mark");
    assert.strictEqual(book.ofEntity({ itemID: 502 }), null);
    assert.strictEqual(book.ofEntity({ itemID: 502, lneFitPilot: { leaseId: 1 } }), null, "mark of another ship");
    clock.at += LIMITS.reserveTtlMs * 10;
    assert.deepStrictEqual(book.sweep(classify({ dormant: [501] }), 64), { released: 0 });
    assert.deepStrictEqual(book.sweep(() => { throw new Error("boom"); }, 64), { released: 0 });
    assert.deepStrictEqual(book.sweep(classify({ gone: [501] }), 64), { released: 1 });
    const again = book.reserve(ask());
    assert.strictEqual(again.ok, true, "no cooldown after a ship is gone");

    book.bind(again.lease.leaseId, 502);
    book.release(again.lease.leaseId, "KILLED");
    assert.strictEqual(book.reserve(ask()).reason, "NONE_FREE");
    clock.at += LIMITS.cooldownMs - 1;
    assert.strictEqual(book.reserve(ask()).reason, "NONE_FREE");
    clock.at += 1;
    assert.strictEqual(book.reserve(ask()).ok, true);

    clock.at += LIMITS.reserveTtlMs - 1;
    assert.deepStrictEqual(book.sweep(classify({}), 64), { released: 0 });
    clock.at += 1;
    assert.deepStrictEqual(book.sweep(classify({}), 64), { released: 1 });
    assert.strictEqual(book.bind(3, 503).reason, "NO_LEASE", "expired reservation cannot be bound");
    assert.strictEqual(book.getStatus().leases, 0);
  });

  test("FPB3 same seedKey in the cooldown probes on; limits, Local of another system and a chosen character", () => {
    const pool = [pilot(90000001), pilot(90000002), pilot(90000003)];
    const { book, world } = makeBook(pool);
    const first = book.reserve(ask()).lease;
    book.release(first.leaseId, "KILLED");
    const second = book.reserve(ask()).lease;
    assert.notStrictEqual(second.characterId, first.characterId);
    assert.strictEqual(makeBook(pool).book.reserve(ask()).lease.characterId, first.characterId, "same start per seed");
    assert.strictEqual(book.reserve(ask({ characterId: second.characterId })).reason, "CONFLICT");
    world.candidates = [pilot(90000009)];
    assert.notStrictEqual(book.reserve(ask()).lease.characterId, 90000009, "the pool waits for the sweep");
    world.version = 2;
    book.sweep(classify({}), 64);
    assert.strictEqual(book.reserve(ask()).lease.characterId, 90000009);

    assert.strictEqual(makeBook(pool, {}, { maxLeases: 0 }).book.reserve(ask()).reason, "LIMIT");
    assert.strictEqual(makeBook(pool, {}, { enabled: false }).book.reserve(ask()).reason, "DISABLED");
    const shown = makeBook([pilot(90000001)], { shownIn: () => OTHER_SYSTEM }).book;
    assert.strictEqual(shown.reserve(ask()).reason, "NONE_FREE");
    assert.strictEqual(shown.reserve(ask({ systemId: OTHER_SYSTEM })).ok, true, "shown in the same system");

    let described = 0;
    const nameless = makeBook([pilot(90000001, { name: null })], { describe: () => {
      described += 1;
      return { name: "Ivo Kask", corporationId: 1, allianceId: 2 };
    } }).book;
    for (let i = 0; i < 2; i += 1) {
      const { lease } = nameless.reserve(ask());
      assert.deepStrictEqual([lease.name, lease.corporationId], ["Ivo Kask", CORP]);
      nameless.release(lease.leaseId, "GONE");
    }
    assert.strictEqual(described, 1, "described once");
    assert.strictEqual(makeBook([pilot(90000001, { name: "<b>" })]).book.reserve(ask()).reason, "NONE_FREE");
  });

  test("FPB4 sweep batch walks every lease", () => {
    const { book } = makeBook([1, 2, 3, 4, 5].map((i) => pilot(90000000 + i)));
    for (let i = 1; i <= 5; i += 1) book.bind(book.reserve(ask({ seedKey: `s:${i}` })).lease.leaseId, 500 + i);
    const asked = [];
    for (let i = 0; i < 3; i += 1) {
      book.sweep((systemId, ids) => {
        asked.push(ids);
        return { ok: true, gone: [] };
      }, 2);
    }
    assert.deepStrictEqual(asked, [[501, 502], [503, 504], [505, 501]]);
  });

  test("FPB5 belt: the mark joins existing metadata, name and owner are the character's, the ship is bound", () => {
    const { book } = makeBook([pilot(90000001), pilot(90000002)]);
    const sp = spawner();
    withBook(book, () => spawnBelt(realFits().nativePilots(envOf(book)), sp,
      { beltOptions: { runtimeEntityMetadata: { slimGraphicID: 55 } } }));
    assert.strictEqual(sp.calls.length, 2);
    for (const { options, selection } of sp.calls) {
      const { leaseId } = options.runtimeEntityMetadata.lneFitPilot;
      const lease = book.ofEntity({ itemID: 9000 + 10 * leaseId, lneFitPilot: { leaseId } });
      assert.strictEqual(options.runtimeEntityMetadata.slimGraphicID, 55);
      assert.deepStrictEqual([options.slimNameOverride, options.ownerIDOverride, lease.state],
        [lease.name, CORP, "BOUND"]);
      assert.strictEqual(selection.data.definitions[0].profile.profileID, PROFILE);
      assert.ok(!("characterID" in options.runtimeEntityMetadata));
      assert.ok(!("pilotCharacterID" in options.runtimeEntityMetadata));
    }
    assert.deepStrictEqual(book.boundIn(SYSTEM).sort(), [90000001, 90000002]);
  });

  test("FPB6 failed spawn, thrown spawn and rejected profile free the characters", () => {
    const pool = [pilot(90000001), pilot(90000002)];
    const partial = makeBook(pool).book;
    const sp = spawner(2);
    const res = withBook(partial, () => spawnBelt(realFits().nativePilots(envOf(partial)), sp));
    assert.strictEqual(res.data.spawned.length, 1);
    assert.deepStrictEqual([partial.getStatus().bound, partial.getStatus().reserved], [1, 0]);

    const thrown = makeBook(pool).book;
    assert.throws(() => withBook(thrown, () => spawnBelt(realFits().nativePilots(envOf(thrown)),
      { spawn: () => { throw new Error("boom"); } })), /boom/);
    assert.strictEqual(thrown.getStatus().leases, 0);

    const rejected = makeBook(pool).book;
    withBook(rejected, () => spawnBelt(realFits().nativePilots(envOf(rejected)), spawner(), { build: () => null }));
    assert.deepStrictEqual([rejected.getStatus().leases, rejected.getStatus().counters.reserved], [0, 2]);

    const unplaced = makeBook(pool).book;
    const batch = spawner();
    withBook(unplaced, () => spawnBelt(realFits().nativePilots(envOf(unplaced)), batch,
      { beltOptions: { formationSpacingMeters: undefined } }));
    assert.strictEqual(batch.calls.length, 1, "no distances = one batch");
    assert.ok(!("runtimeEntityMetadata" in batch.calls[0].options));
    assert.strictEqual(unplaced.getStatus().leases, 0);
  });

  test("FPB7 anomaly: one ship per call gets its character; a wave without distances frees them", () => {
    const { book } = makeBook([pilot(90000001), pilot(90000002), pilot(90000003)]);
    const sp = spawner();
    const self = { tag: "native" };
    withBook(book, () => {
      const spawn = siteSpawner(realFits().nativePilots(envOf(book)), sp);
      spawn.call(self, { systemID: SYSTEM }, { success: true, data: { definitions: [rat("a")] } },
        siteOptions({ spawnStateOverride: { position: { x: 1, y: 2, z: 3 } } }));
      spawn({ systemID: SYSTEM }, { success: true, data: { definitions: [rat("b"), rat("c")] } },
        siteOptions({ formationSpacingMeters: 2500 }));
    });
    const [one, wave] = sp.calls;
    assert.strictEqual(one.self, self);
    assert.deepStrictEqual(one.options.runtimeEntityMetadata, { lneFitPilot: { leaseId: 1 } });
    assert.match(one.options.slimNameOverride, /^Pilot 9000000\d$/);
    assert.strictEqual(one.options.ownerIDOverride, CORP);
    assert.deepStrictEqual(one.options.spawnStateOverride, { position: { x: 1, y: 2, z: 3 } });
    assert.strictEqual(sp.calls.length, 2);
    assert.ok(!("runtimeEntityMetadata" in wave.options));
    assert.strictEqual(wave.options.slimNameOverride, undefined);
    assert.deepStrictEqual([book.getStatus().bound, book.getStatus().reserved], [1, 0]);

    const spaced = makeBook([pilot(90000001), pilot(90000002)]).book;
    const each = spawner();
    withBook(spaced, () => siteSpawner(realFits().nativePilots(envOf(spaced)), each)({ systemID: SYSTEM },
      { success: true, data: { definitions: [rat("b"), rat("c")] } },
      siteOptions({ spawnDistanceMeters: 1000, formationSpacingMeters: 2500 })));
    assert.deepStrictEqual(each.calls.map((c) => c.options.spawnDistanceMeters), [1000, 3500]);
    assert.strictEqual(spaced.getStatus().bound, 2);
  });

  test("FPB8 no candidates, a broken book and the switch off keep the generated name and owner", () => {
    const spawnWith = (rf, book) => {
      const sp = spawner();
      withBook(book, () => spawnBelt(rf.nativePilots(envOf(book)), sp));
      return sp.calls.map((c) => c.options);
    };
    const { book } = makeBook([pilot(90000001)]);
    const off = spawnWith(realFits(false), book);
    assert.strictEqual(book.getStatus().counters.reserved, 0, "switch off = the book is not asked");
    assert.ok(off.every((o) => o.ownerIDOverride === ROLE_CORP && !("runtimeEntityMetadata" in o)));
    const empty = spawnWith(realFits(), makeBook([]).book);
    const broken = spawnWith(realFits(), { reserve: () => { throw new Error("boom"); },
      bind: () => { throw new Error("boom"); }, release: () => { throw new Error("boom"); } });
    for (const options of [empty, broken]) {
      assert.deepStrictEqual(options, off.map((o) => ({ ...o, runtimeEntityMetadata: { lneFitPilot: { leaseId: 0 } } })));
    }
    const site = spawner();
    const none = makeBook([]).book;
    withBook(none, () => siteSpawner(realFits().nativePilots(envOf(none)), site)({ systemID: SYSTEM },
      { success: true, data: { definitions: [rat("a")] } }, siteOptions()));
    assert.deepStrictEqual([site.calls[0].options.slimNameOverride, site.calls[0].options.ownerIDOverride],
      [undefined, undefined], "an anomaly ship without a character keeps the vendor name");
  });

  test("FPB9 LNE ships: specFor takes the character of the seat, spawnShip marks and binds, failure frees", () => {
    const { book } = makeBook([pilot(90000001), pilot(90000002)]);
    const glue = createFitPilots({ getLivePilots: () => realFits().livePilots(envOf(book)) });
    const spec = glue.specFor({ profileId: PROFILE, anchorDescriptor: { kind: "stargate", itemID: 1 }, ownerId: 7 },
      { factionId: GURISTAS, seedKey: "h:m0", systemId: SYSTEM, characterId: 90000002 });
    assert.deepStrictEqual(spec.pilot, { slimName: "Pilot 90000002", chaseTier: "small", leaseId: 1 });
    assert.strictEqual(spec.ownerId, 7, "the owner of the caller stays");
    const taken = glue.specFor({ profileId: PROFILE }, { factionId: GURISTAS, seedKey: "h:m1", systemId: SYSTEM,
      characterId: 90000002 });
    assert.deepStrictEqual([taken.pilot.leaseId, taken.ownerId], [0, ROLE_CORP], "taken character = generated name");

    const calls = [];
    let fail = false;
    const byPath = {
      [npcSpawn.MODULE_PATHS.native]: { spawnNativeNpcEntityInSystem: (systemId, options) => {
        calls.push(options);
        return fail ? { success: false, errorMsg: "NO_ROOM" } : { success: true, data: { entity: { itemID: 801 } } };
      } },
      [npcSpawn.MODULE_PATHS.runtime]: { isSolarSystemSceneLoaded: () => true, scenes: new Map([[SYSTEM, {}]]) },
    };
    const seam = npcSpawn.createNpcSpawn({ data: liveProfiles, navyProfiles: {}, slimGraphicOf: () => 77,
      requireGame: (rel) => (byPath[rel] ? { ok: true, exports: byPath[rel] } : { ok: false, reason: "none" }) });
    withBook(book, () => {
      assert.deepStrictEqual(seam.spawnShip(SYSTEM, { ...spec, keepMaterialized: true }), { ok: true, entityId: 801 });
      assert.deepStrictEqual(calls[0].runtimeEntityMetadata, { slimGraphicID: 77, lneFitPilot: { leaseId: 1 } });
      assert.deepStrictEqual(book.boundIn(SYSTEM), [90000002]);
      for (const system of [SYSTEM, 0]) {
        fail = true;
        const next = glue.specFor({ profileId: PROFILE, anchorDescriptor: {} }, { factionId: GURISTAS,
          seedKey: "h:m2", systemId: SYSTEM });
        assert.ok(next.pilot.leaseId > 0);
        assert.strictEqual(seam.spawnShip(system, next).ok, false);
        assert.strictEqual(book.isFlying(90000001), null, "failed spawn frees the character");
      }
    });
  });

  test("FPB10 runtime wiring: first pass at once, death in the loss hook frees, names from the memory record", () => {
    const timers = [];
    const gone = [];
    const ctx = { clock: { now: () => T0 }, logger: { logError: (m) => { throw new Error(m); } },
      telemetry: { count: () => {}, gauge: () => {} },
      virtualCorps: { listPilotCandidates: () => ({ ok: true, version: 1,
        candidates: [pilot(90000001, { name: null, corporationId: null })] }) },
      adapter: { peekCharacterRecord: () => ({ ok: true, record: { characterName: "Ivo Kask", corporationID: CORP,
        allianceID: 0 } }), getAmbientRatTools: () => ({ ok: true, seam: { classifyIds: (systemId, ids) => {
        gone.push([systemId, ids]);
        return { ok: true, live: [], dormant: [], gone: ids };
      } } }) } };
    const { book, stop } = startFitPilotBook(ctx, LIMITS, { setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return { cancel: () => {} };
    } });
    try {
      assert.deepStrictEqual(timers.map((t) => t.ms), [LIMITS.sweepEveryMs, 0]);
      timers[1].fn();
      const { lease } = book.reserve(ask());
      assert.deepStrictEqual([lease.name, lease.corporationId, lease.allianceId], ["Ivo Kask", CORP, null]);
      book.bind(lease.leaseId, 701);
      const killmails = { recordKillmailFromDestruction: (entity) => {
        if (entity.itemID === 701) {
          assert.strictEqual(book.ofEntity(entity).leaseId, lease.leaseId, "the lease is alive for the killmail");
        }
        return { killID: 1 };
      } };
      liveLossHook.install(killmails);
      const ship = { itemID: 701, nativeNpc: true, characterID: 0, pilotCharacterID: 0 };
      killmails.recordKillmailFromDestruction(ship, { success: false });
      assert.strictEqual(book.isFlying(90000001), SYSTEM, "a failed destruction changes nothing");
      killmails.recordKillmailFromDestruction(ship, { success: true });
      assert.strictEqual(book.isFlying(90000001), null);
      assert.strictEqual(book.reserve(ask()).reason, "NONE_FREE", "cooldown after death");
      assert.deepStrictEqual(gone, [], "nothing bound in the first pass");
      const plain = { itemID: 702, nativeNpc: true, characterID: 0, pilotCharacterID: 0 };
      assert.deepStrictEqual(book.markFitted(702, SYSTEM), { ok: true });
      killmails.recordKillmailFromDestruction(plain, { success: false });
      assert.strictEqual(book.isFitted(plain), true, "a failed destruction keeps the fitted entry");
      killmails.recordKillmailFromDestruction(plain, { success: true });
      assert.strictEqual(book.isFitted(plain), false, "death removes the fitted entry");
    } finally {
      stop();
    }
  });

  test("FPB12 refused sweep seam keeps the BOUND lease, counts, logs once and marks the book degraded", () => {
    const logs = [];
    const tools = { ok: false, reason: "SEAM_UNAVAILABLE" };
    const ctx = { clock: { now: () => T0 }, logger: { log: (m) => logs.push(m), logError: (m) => { throw new Error(m); } },
      telemetry: { count: () => {}, gauge: () => {} },
      virtualCorps: { listPilotCandidates: () => ({ ok: true, version: 1, candidates: [pilot(90000001)] }) },
      adapter: { getAmbientRatTools: () => tools } };
    const timers = [];
    const { book, stop } = startFitPilotBook(ctx, LIMITS, { setTimer: (fn, ms) => {
      timers.push(fn);
      return { cancel: () => {} };
    } });
    try {
      timers[1]();
      book.bind(book.reserve(ask()).lease.leaseId, 801);
      assert.strictEqual(book.getStatus().state, "ok", "nothing bound in the first pass");
      timers[1]();
      timers[1]();
      const st = book.getStatus();
      assert.deepStrictEqual([st.state, st.bound, st.counters.sweepUnavailable], ["degraded", 1, 2]);
      assert.strictEqual(logs.filter((m) => m.includes("pilot sweep degraded (SEAM_UNAVAILABLE)")).length, 1);
      Object.assign(tools, { ok: true, seam: { classifyIds: () => ({ ok: true, live: [801], dormant: [], gone: [] }) } });
      timers[1]();
      assert.deepStrictEqual([book.getStatus().state, book.getStatus().bound], ["ok", 1]);
    } finally {
      stop();
    }
  });

  test("FPB15 a throwing classify seam is logged once with its reason and counted", () => {
    const logs = [];
    const ctx = { clock: { now: () => T0 }, logger: { log: (m) => logs.push(m), logError: (m) => { throw new Error(m); } },
      telemetry: { count: () => {}, gauge: () => {} },
      virtualCorps: { listPilotCandidates: () => ({ ok: true, version: 1, candidates: [pilot(90000001)] }) },
      adapter: { getAmbientRatTools: () => ({ ok: true, seam: { classifyIds: () => { throw new Error("boom"); } } }) } };
    const timers = [];
    const { book, stop } = startFitPilotBook(ctx, LIMITS, { setTimer: (fn) => {
      timers.push(fn);
      return { cancel: () => {} };
    } });
    try {
      timers[1]();
      book.bind(book.reserve(ask()).lease.leaseId, 801);
      timers[1]();
      timers[1]();
      const st = book.getStatus();
      assert.deepStrictEqual([st.state, st.bound, st.counters.sweepUnavailable], ["degraded", 1, 2]);
      assert.strictEqual(logs.filter((m) => m.includes("pilot sweep degraded (SEAM_THREW)")).length, 1);
    } finally {
      stop();
    }
  });

  test("FPB16 degraded holds until a full round of the cursor passes without a refusal", () => {
    const { book } = makeBook([pilot(90000001), pilot(90000002), pilot(90000003)], {}, { sweepBatch: 1 });
    const systems = [SYSTEM, OTHER_SYSTEM, OTHER_SYSTEM + 1];
    systems.forEach((systemId, i) => {
      const r = book.reserve(ask({ systemId, seedKey: `s:${i}` }));
      book.bind(r.lease.leaseId, 801 + i);
    });
    let refuseFirst = true;
    const seam = (systemId) => (refuseFirst && systemId === SYSTEM ? { ok: false, reason: "NOT_READY" }
      : { ok: true, live: [], dormant: [], gone: [] });
    const states = [];
    for (let i = 0; i < 4; i += 1) {
      book.sweep(seam, 1);
      states.push(book.getStatus().state);
    }
    refuseFirst = false;
    for (let i = 0; i < 3; i += 1) {
      book.sweep(seam, 1);
      states.push(book.getStatus().state);
    }
    assert.deepStrictEqual(states, ["degraded", "degraded", "degraded", "degraded", "degraded", "degraded", "ok"]);
    assert.strictEqual(book.getStatus().bound, 3);
  });

  test("FPB13 a failed identity read is not remembered, the next reservation reads again", () => {
    let reads = 0;
    const { book } = makeBook([pilot(90000001, { name: null })], { describe: () => {
      reads += 1;
      if (reads === 1) throw new Error("busy");
      return { name: "Ivo Kask", corporationId: CORP, allianceId: null };
    } });
    assert.strictEqual(book.reserve(ask()).reason, "NONE_FREE");
    assert.strictEqual(book.reserve(ask()).lease.name, "Ivo Kask");
  });

  test("FPB14 probe: realFits consumes the native controller read and both killmail symbols", () => {
    const { GAME_MODULES } = require("../../lib/adapter/gameModules");
    const consumersOf = (rel, name) => GAME_MODULES.find((e) => e.path === rel).symbols
      .find((s) => s.name === name).consumers;
    assert.ok(consumersOf("space/npc/nativeNpcStore", "getNativeController").includes("realFits"));
    for (const name of ["enqueueKillmailFromDestruction", "recordKillmailFromDestruction"]) {
      assert.ok(consumersOf("space/combat/killmailTracker", name).includes("realFits"), name);
    }
  });

  test("FPB17 standIn gives the same lowest character twice and reserves nothing", () => {
    const { book } = makeBook([pilot(90000003), pilot(90000001), pilot(90000002)]);
    const first = book.standIn(GURISTAS);
    assert.deepStrictEqual(first, { characterId: 90000001, corporationId: CORP, allianceId: null });
    assert.strictEqual(book.standIn(GURISTAS), first);
    assert.strictEqual(book.standIn(500011), null);
    const leased = [1, 2, 3].map((n) => book.reserve(ask({ seedKey: `s:${n}` })));
    assert.ok(leased.every((r) => r.ok), JSON.stringify(leased));
    assert.deepStrictEqual(leased.map((r) => r.lease.characterId).sort(), [90000001, 90000002, 90000003]);
    assert.strictEqual(book.standIn(GURISTAS), first);
  });

  test("FPB18 a fitted ship without a character is remembered by itemID until the sweep finds it gone", () => {
    const { book } = makeBook([pilot(90000001)], {}, { maxFittedEntities: 2 });
    assert.deepStrictEqual([book.markFitted(701, SYSTEM), book.markFitted(702, OTHER_SYSTEM)], [{ ok: true }, { ok: true }]);
    assert.deepStrictEqual(book.markFitted(703, SYSTEM), { ok: false, reason: "LIMIT" });
    assert.strictEqual(book.getStatus().counters.fittedLimit, 1);
    assert.deepStrictEqual(book.markFitted(701, SYSTEM), { ok: true });
    assert.strictEqual(book.getStatus().counters.fittedLimit, 1, "a known ship takes no new slot");
    assert.deepStrictEqual(book.markFitted(0, SYSTEM), { ok: false, reason: "INVALID_INPUT" });
    assert.deepStrictEqual([book.isFitted({ itemID: 701 }), book.isFitted({ itemID: "702" }),
      book.isFitted({ itemID: 703 })], [true, true, false]);
    const asked = [];
    book.sweep((systemId, ids) => {
      asked.push([systemId, ids]);
      return { ok: true, live: [], dormant: systemId === SYSTEM ? ids : [], gone: systemId === SYSTEM ? [] : ids };
    }, 64);
    assert.deepStrictEqual(asked, [[SYSTEM, [701]], [OTHER_SYSTEM, [702]]]);
    assert.deepStrictEqual([book.isFitted({ itemID: 701 }), book.isFitted({ itemID: 702 }), book.getStatus().fitted],
      [true, false, 1]);
    assert.strictEqual(book.unmarkFitted(701), true);
    assert.strictEqual(book.isFitted({ itemID: 701 }), false);
    const off = makeBook([], {}, { enabled: false }).book;
    assert.deepStrictEqual(off.markFitted(701, SYSTEM), { ok: false, reason: "DISABLED" });
  });

  test("FPB19 the fitted sweep cursor moves on past an entry that was just removed", () => {
    const { book } = makeBook([pilot(90000001)], {}, { maxFittedEntities: 8 });
    for (const id of [701, 702, 703, 704]) book.markFitted(id, SYSTEM);
    const asked = [];
    const classify = (systemId, ids) => {
      asked.push(ids);
      return { ok: true, live: [], dormant: ids.filter((id) => id !== 702), gone: ids.filter((id) => id === 702) };
    };
    book.sweep(classify, 2);
    book.sweep(classify, 2);
    book.sweep(classify, 2);
    assert.deepStrictEqual(asked, [[701, 702], [703, 704], [701, 703]]);
    assert.strictEqual(book.getStatus().fitted, 3);
  });

  test("FPB11 config: defaults, clamps and env names", () => {
    const base = resolveConfig({ modDir: MOD_DIR, env: {} }).config.realFits.pilots;
    assert.deepStrictEqual(base, { ...LIMITS, slimSecurityStatus: -10 });
    const over = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_REAL_FITS_PILOTS_ENABLED: "0",
      EVEJS_LNE_REAL_FITS_PILOTS_MAX_LEASES: "9999", EVEJS_LNE_REAL_FITS_PILOTS_SWEEP_BATCH: "0" } }).config;
    assert.deepStrictEqual([over.realFits.pilots.enabled, over.realFits.pilots.maxLeases,
      over.realFits.pilots.sweepBatch], [false, 4096, 1]);
  });
};
