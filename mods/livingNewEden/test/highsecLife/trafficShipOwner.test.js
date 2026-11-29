"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { trafficSettingsOf, miningFleetSettingsOf } = require("../../lib/highsecLife/schema");
const { createTraffic } = require("../../lib/highsecLife/traffic/service");
const { ownerCandidateOf, createOwnerGate } = require("../../lib/highsecLife/traffic/shipOwner");
const CIV = require("../../lib/adapter/data/civilianLiveProfiles");
const { rig } = require("./trafficPilots.test");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = Date.UTC(2026, 10, 29, 12, 0, 0);
const SYS = 30000144;
const BELT_X = 3e8;
const ORG_A = 31;
const ORG_Z = 32;
const CORP = 98000031;
const LEASE_CORP = 98000555;

const BASE = resolveConfig({ modDir: MOD_DIR, env: {} }).config.highsecLife.traffic;
const ALL_CIV = CIV.civilianDataOf({ fleetHulls: true, escortHulls: true });
const HULLS = ALL_CIV.CIVILIAN_HULLS.map((h) => ({ key: h.key, profileId: CIV.civilianProfileId(h.key),
  shipTypeId: h.shipTypeId, roles: h.roles, weight: h.weight }));
const ORGS = new Map([[ORG_A, { origin: "civilian", evejsId: CORP, factionId: 500001 }],
  [ORG_Z, { origin: "free", evejsId: 0, factionId: 0 }]]);
const OK = Object.freeze({ ok: true, usable: true, reason: "OK" });

function T(over) {
  const r = trafficSettingsOf({ highsecLife: { traffic: { ...BASE, namesEnabled: true, maxShipsPerSystem: 10,
    maxShipsGlobal: 20, ...(over || {}) }, civilianHullsEnabled: true } });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

function F(over) {
  const r = miningFleetSettingsOf({ highsecLife: { traffic: { miningFleet: { ...BASE.miningFleet, enabled: true,
    ...(over || {}) } } } }, ALL_CIV.CIVILIAN_HULLS);
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

function registry(orgOfChar, leases) {
  const affiliation = {
    importReady: () => ({ virtualCorps: true, population: true }),
    chainOf: (ref) => {
      const orgId = ref.characterId !== undefined ? orgOfChar.get(ref.characterId) : ref.orgId;
      const o = ORGS.get(orgId);
      if (!o) return { ok: true, found: false };
      return { ok: true, found: true, pilot: null, alliance: null, factionId: o.factionId,
        relation: o.factionId > 0 ? "MEMBER" : "NONE",
        corp: { orgId, kind: "corporation", origin: o.origin, evejsId: o.evejsId, state: "ACTIVE" } };
    },
    presentPilot: (ref) => {
      const l = leases ? leases.get(ref.populationKey) : null;
      return l ? { ok: true, found: true, leased: true, exact: false, atMs: T0, ...l }
        : { ok: true, found: false, leased: false, name: null };
    },
  };
  return affiliation;
}

function withOwner(scene, verdicts) {
  const reads = [];
  const spawn = scene.spawnCivilian;
  scene.spawnCivilian = (systemId, spec) => {
    const r = spawn(systemId, spec);
    if (!r || r.ok !== true || spec.ownerId === undefined) return r;
    return { ...r, owner: { applied: true, ...(spec.corporationId !== undefined ? { corporation: true } : {}) } };
  };
  scene.readTrafficOwner = (id) => {
    reads.push(id);
    return verdicts.get(id) || { ok: true, usable: false, reason: "NO_CORPORATION" };
  };
  return reads;
}

const spawns = (h) => h.log.filter((e) => e[0] === "spawn").map((e) => e[1]);
const strip = (spec) => {
  const { ownerId, corporationId, ...rest } = spec;
  return rest;
};

function civilians(over) {
  const f = rig.fakeScene();
  const reads = withOwner(f.scene, new Map([[CORP, OK]]));
  const h = rig.harness({ scene: f, settings: T({ registryPresent: true, ...(over || {}) }), extra: {
    getAffiliation: () => registry(new Map([[501, ORG_A], [502, ORG_Z]])),
    speakersOf: () => ({ ok: true, civilians: [501, 502], residents: [] }),
    readCharacterNames: (ids) => ({ ok: true, names: new Map(ids.map((id) => [id, `Pilot ${id}`])) }) } });
  h.tick(3);
  return { h, reads };
}

function pilots(over) {
  const pop = rig.fakePopulation([rig.cand(1, "HAULER", "GATE", rig.FROM, rig.NEXT),
    rig.cand(2, "HAULER", "GATE", rig.FROM, rig.NEXT)], "running",
  { groups: new Map([[1, [{ pilotId: 11, shipTypeId: 648 }]]]) });
  pop.identityKeyOf = (id) => id + 100;
  const leases = new Map([[101, { characterId: 92000001, corporationId: CORP, orgId: ORG_A, name: "Lead One" }],
    [111, { characterId: 92000011, corporationId: CORP, orgId: ORG_A, name: "Member One" }],
    [102, { characterId: 92000002, corporationId: LEASE_CORP, orgId: ORG_Z, name: "Lease Two" }]]);
  const f = rig.fakeScene();
  const reads = withOwner(f.scene, new Map([[CORP, OK]]));
  const h = rig.harness({ pop, scene: f, groupSpawn: { spacingMeters: 500 },
    settings: T({ registryPresent: true, ...(over || {}) }),
    plExtra: { leaseOf: (id) => ({ ok: true, characterId: 92000100 + id }) },
    extra: { getAffiliation: () => registry(new Map(), leases),
      readCharacterNames: (ids) => ({ ok: true, names: new Map(ids.map((id) => [id, `Lease ${id}`])) }) } });
  h.tick();
  return { h, reads };
}

const node = (itemId, x) => ({ itemId, position: { x, y: 0, z: 0 }, radius: 5000 });
const NODES = Object.freeze({ gates: [node(50001, 0), node(50002, 1e9)], stations: [node(60001, 5e8)],
  belts: [node(40001, BELT_X)] });

function fleetRun(settings) {
  const clock = { t: T0, now() { return clock.t; } };
  const presence = { observedSystems: () => [SYS], getSystemPresence: () => ({ space: 1 }) };
  const alive = new Map();
  const spawned = [];
  let next = 9000;
  const scene = {
    readNodes: () => ({ ok: true, ...NODES }),
    readPlayers: () => ({ ok: true, ships: [{ characterId: 1, entityId: 1e9, position: { x: BELT_X, y: 0, z: 0 },
      inWarp: false }] }),
    spawnCivilian: (_systemId, spec) => {
      next += 1;
      alive.set(next, { x: 0, y: 0, z: 0 });
      spawned.push({ entityId: next, spec });
      return { ok: true, entityId: next };
    },
    warpTo: (_systemId, entityId, point) => {
      alive.set(entityId, point);
      return { ok: true, warped: true };
    },
    readShips: (_id, ids) => ({ ok: true, sceneLoaded: true,
      live: ids.filter((e) => alive.has(e)).map((e) => ({ entityId: e, position: alive.get(e), inWarp: false })),
      gone: ids.filter((e) => !alive.has(e)) }),
    despawn: (_systemId, ids) => {
      for (const e of ids) alive.delete(e);
      return { ok: true, removed: ids.length, missing: 0 };
    },
    listTrafficIds: () => ({ ok: true, ids: [] }),
    dockPointOf: () => ({ ok: false, reason: "NO_STATION" }),
    presentMiningBeams: (_systemId, req) => ({ ok: true, started: [], stopped: req.stop.length, noRock: [],
      skipped: [], busy: [], approaching: [], released: (req.release || []).slice(), fxSent: 0, ordersSent: 0,
      budgetCut: 0, refused: 0 }),
    readBeltRocks: () => ({ ok: true, rocks: [] }),
    presentPatrolOrbit: () => ({ ok: true, orbiting: true }),
    releasePatrolMotion: () => ({ ok: true, released: true }),
    readFleetThreats: (_systemId, o) => ({ ok: true, hits: [], locks: [], rats: [], skipped: { concord: 0, own: 0 },
      escorts: o.escortIds.map((id) => ({ entityId: id, alive: alive.has(id), ours: false, orderTargetId: 0,
        lastAggressorId: 0, aggressedAt: 0 })) }),
    orderEscortAttack: (_systemId, orders) => ({ ok: true, issued: orders, refused: [] }),
    releaseEscort: (_systemId, releases) => ({ ok: true, released: releases.map((r) => r.escortId), untouched: [],
      failed: [] }),
  };
  const reads = withOwner(scene, new Map([[CORP, OK]]));
  const speakers = [501, 502, 503, 504, 505, 506];
  const fleet = F({ bargesMin: 2, bargesMax: 2, spawnPermille: 1000, stayMinMs: 3600000, stayMaxMs: 3600000,
    escortEnabled: true, escortMin: 1, escortMax: 1, haulerEnabled: true, haulerDockMs: 10000,
    haulerCycleMs: 60000 });
  const made = createTraffic({ settings, scene, clock, rng: () => 0.99,
    getPresence: () => presence, describeSystem: () => ({ secClass: "highsec" }), wantedOf: () => 0,
    profiles: [{ profileId: "vendor", weight: 1 }], getGovernor: () => ({ admits: () => true }), nowMs: () => 0,
    speakersOf: () => ({ ok: true, civilians: speakers.slice(), residents: [] }),
    readCharacterNames: (ids) => ({ ok: true, names: new Map(ids.map((id) => [id, `Pilot ${id}`])) }),
    miningFleet: { settings: fleet, hulls: HULLS },
    getAffiliation: () => registry(new Map(speakers.map((id) => [id, ORG_A]))) });
  assert.ok(made.ok, JSON.stringify(made));
  const step = (ms) => {
    clock.t += ms;
    made.traffic.tick();
  };
  step(0);
  step(fleet.checkIntervalMs);
  step(fleet.hauler.haulerDockMs);
  const fleetShips = spawned.filter((s) => s.spec.profileId !== "vendor");
  return { traffic: made.traffic, spawned, fleetShips, reads };
}

module.exports = ({ test }) => {
  test("TSO3 flag on: a civilian of a bound organization gets the owner, an organization without an EveJS "
    + "corporation none; a population pilot never takes the lease corporation as owner", () => {
    const on = civilians({ ownerFromRegistry: true });
    const specs = spawns(on.h);
    const bound = specs.find((s) => s.slimName === "Pilot 501");
    const loose = specs.find((s) => s.slimName === "Pilot 502");
    assert.ok(bound && loose, JSON.stringify(specs.map((s) => s.slimName)));
    assert.strictEqual(bound.ownerId, CORP);
    assert.ok(!("corporationId" in bound), "corpFromRegistry off");
    assert.ok(!("ownerId" in loose));
    const ids = on.h.log.filter((e) => e[0] === "spawn").map((_e, i) => 9001 + i);
    const views = ids.map((id) => on.h.traffic.presentedOf(id)).filter((v) => v.found === true);
    assert.deepStrictEqual(views.map((v) => [v.orgId, v.ownerId]).sort(), [[ORG_A, CORP], [ORG_Z, null]]);
    const c = on.h.traffic.status().counters;
    assert.deepStrictEqual([c.ownerApplied, c.ownerUnbound, c.ownerSpawnRefused], [1, 1, 0]);

    const corp = civilians({ ownerFromRegistry: true, corpFromRegistry: true });
    const both = spawns(corp.h).find((s) => s.slimName === "Pilot 501");
    assert.deepStrictEqual([both.ownerId, both.corporationId], [CORP, CORP]);
    assert.strictEqual(corp.h.traffic.status().counters.corpApplied, 1);

    const pop = pilots({ ownerFromRegistry: true });
    const ps = spawns(pop.h);
    assert.deepStrictEqual(ps.map((s) => [s.slimName, s.ownerId]),
      [["Lead One", CORP], ["Member One", CORP], ["Lease Two", undefined]]);
    const pc = pop.h.traffic.status().counters;
    assert.deepStrictEqual([pc.ownerApplied, pc.ownerUnbound, pc.groupMemberSpawned], [2, 1, 1]);
    assert.deepStrictEqual(pop.reads, [CORP], "one owner read for both ships of the corporation");
  });

  test("TSO4 a mining fleet with boost, barges and escort plus its hauler share the fleet owner; flag off = the "
    + "spawn specs of all five paths without ownerId and otherwise the same", () => {
    const on = fleetRun(T({ registryFleetCorp: true, ownerFromRegistry: true }));
    const profiles = on.fleetShips.map((s) => s.spec.profileId);
    for (const key of ["orca", "guard_", "retriever|procurer|covetor|venture", "bestower|badger|mammoth"]) {
      assert.ok(profiles.some((p) => new RegExp(key).test(p)), `${key} in ${profiles.join(",")}`);
    }
    assert.ok(on.fleetShips.length >= 5, profiles.join(","));
    assert.ok(on.fleetShips.every((s) => s.spec.ownerId === CORP), JSON.stringify(on.fleetShips.map((s) => s.spec)));
    assert.ok(on.fleetShips.every((s) => on.traffic.presentedOf(s.entityId).ownerId === CORP
      || on.traffic.presentedOf(s.entityId).found === false));
    assert.deepStrictEqual(on.reads, [CORP]);

    const off = fleetRun(T({ registryFleetCorp: true }));
    assert.ok(off.spawned.every((s) => !("ownerId" in s.spec) && !("corporationId" in s.spec)));
    assert.deepStrictEqual(off.spawned.map((s) => s.spec), on.spawned.map((s) => strip(s.spec)));
    assert.deepStrictEqual(off.reads, []);

    for (const run of [civilians, pilots]) {
      const a = run({ ownerFromRegistry: true });
      const b = run({});
      assert.ok(spawns(b.h).every((s) => !("ownerId" in s)), run.name);
      assert.deepStrictEqual(spawns(b.h), spawns(a.h).map(strip), run.name);
      assert.deepStrictEqual(b.reads, [], run.name);
      assert.ok(!("ownerId" in b.h.traffic.presentedOf(9001)), `${run.name}: presentedOf unchanged`);
    }
  });

  test("TSO5 owner gate: one read per corporation, NO_CORPORATION and failures read again, a character is never "
    + "the owner, a full cache is cleared; config W327", () => {
    assert.deepStrictEqual([ownerCandidateOf({ evejsCorporationId: CORP, corporationId: LEASE_CORP }),
      ownerCandidateOf({ corporationId: LEASE_CORP }), ownerCandidateOf(null)], [CORP, 0, 0]);
    const verdicts = new Map([[CORP, OK], [140000001, { ok: true, usable: false, reason: "OWNER_IS_CHARACTER" }],
      [98000002, { ok: true, usable: false, reason: "NO_CORPORATION" }],
      [98000003, { ok: false, reason: "READ_FAILED" }]]);
    const reads = [];
    const counts = {};
    const gate = createOwnerGate({ cacheMax: 2, bump: (name) => { counts[name] = (counts[name] || 0) + 1; },
      read: (id) => {
        reads.push(id);
        return verdicts.get(id);
      } });
    assert.deepStrictEqual([gate.check(CORP), gate.check(CORP)], [CORP, CORP]);
    assert.deepStrictEqual([gate.check(98000002), gate.check(98000002)], [0, 0]);
    assert.deepStrictEqual([gate.check(98000003), gate.check(98000003)], [0, 0]);
    assert.deepStrictEqual([gate.check(140000001), gate.check(140000001)], [0, 0]);
    assert.deepStrictEqual(reads, [CORP, 98000002, 98000002, 98000003, 98000003, 140000001]);
    assert.deepStrictEqual(counts, { ownerNoCorporation: 2, ownerUnverified: 2, ownerCharacter: 2 });
    assert.strictEqual(gate.size(), 2);
    assert.strictEqual(gate.check(98000004), 0, "no verdict: unverified, not cached");
    verdicts.set(98000005, OK);
    assert.strictEqual(gate.check(98000005), 98000005);
    assert.deepStrictEqual([counts.ownerCacheCleared, gate.size()], [1, 1]);
    const thrower = createOwnerGate({ cacheMax: 16, bump: (name) => { counts[name] = (counts[name] || 0) + 1; },
      read: () => { throw new Error("x"); } });
    assert.strictEqual(thrower.check(CORP), 0);
    assert.strictEqual(counts.ownerUnverified, 4);

    const cfg = (env) => resolveConfig({ modDir: MOD_DIR, env }).warnings;
    assert.ok(!cfg({}).some((w) => /W327/.test(w)));
    const only = cfg({ EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_CORP_FROM_REGISTRY: "1" });
    assert.ok(only.some((w) => /corpFromRegistry without highsecLife\.traffic\.ownerFromRegistry.*W327/.test(w)));
    const owner = cfg({ EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_OWNER_FROM_REGISTRY: "1", EVEJS_LNE_CORP_MEMORY_ENABLED: "1" });
    for (const re of [/ownerFromRegistry without highsecLife\.traffic\.registryPresent.*no effect \(W327\)/,
      /ownerFromRegistry without corpMemory\.registryEnabled.*npc_corp.*\(W327\)/,
      /highsecLife\.traffic\.ownerFromRegistry without affiliation\.enabled.*\(W312\)/]) {
      assert.ok(owner.some((w) => re.test(w)), `${re} in ${owner.join(" | ")}`);
    }
    assert.deepStrictEqual([BASE.ownerFromRegistry, BASE.corpFromRegistry, BASE.ownerCacheMax], [false, false, 4096]);
  });
};
