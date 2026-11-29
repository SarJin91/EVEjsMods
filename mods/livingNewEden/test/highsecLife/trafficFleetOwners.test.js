"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { trafficSettingsOf, miningFleetSettingsOf } = require("../../lib/highsecLife/schema");
const { createTraffic } = require("../../lib/highsecLife/traffic/service");
const { planGroupFleet } = require("../../lib/highsecLife/traffic/fleetGroup");
const CIV = require("../../lib/adapter/data/civilianLiveProfiles");
const { rig } = require("./trafficPilots.test");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = Date.UTC(2026, 10, 28, 21, 0, 0);
const SYS = 30000144;
const BELT_X = 3e8;
const ORG_P = 21;
const ORG_P2 = 22;
const ORG_F = 23;
const ORG_C = 24;
const LEASE = 700;
const VENTURE = 32880;
const RETRIEVER = 17478;
const ORCA = 28606;
const CATALYST = 16240;
const BADGER = 648;

const BASE = resolveConfig({ modDir: MOD_DIR, env: {} }).config.highsecLife.traffic;
const ALL_CIV = CIV.civilianDataOf({ fleetHulls: true, escortHulls: true });
const HULLS = ALL_CIV.CIVILIAN_HULLS.map((h) => ({ key: h.key, profileId: CIV.civilianProfileId(h.key),
  shipTypeId: h.shipTypeId, roles: h.roles, weight: h.weight }));

function T(over) {
  const r = trafficSettingsOf({ highsecLife: { traffic: { ...BASE, namesEnabled: true, maxShipsPerSystem: 10,
    maxShipsGlobal: 20, registryFleetCorp: true, ...(over || {}) }, civilianHullsEnabled: true } });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

function F(over) {
  const r = miningFleetSettingsOf({ highsecLife: { traffic: { miningFleet: { ...BASE.miningFleet, enabled: true,
    bargesMin: 3, bargesMax: 3, ownersEnabled: true, ...(over || {}) } } } }, ALL_CIV.CIVILIAN_HULLS);
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

const ORGS = new Map([[ORG_P, { origin: "population", evejsId: 0, factionId: 500001 }],
  [ORG_P2, { origin: "population", evejsId: 0, factionId: 500001 }],
  [ORG_F, { origin: "free", evejsId: 98000023, factionId: 0 }],
  [ORG_C, { origin: "civilian", evejsId: 98000024, factionId: 500001 }]]);

function fakeRegistry(charOrg, popOrg) {
  const affiliation = {
    importReady: () => ({ virtualCorps: true, population: true }),
    chainOf: (ref) => {
      const orgId = ref.characterId !== undefined ? charOrg.get(ref.characterId)
        : ref.identityKey !== undefined ? popOrg.get(ref.identityKey) : ref.orgId;
      const o = ORGS.get(orgId);
      if (!o) return { ok: true, found: false };
      return { ok: true, found: true, pilot: null, alliance: null, factionId: o.factionId, relation: "NONE",
        corp: { orgId, kind: "corporation", origin: o.origin, evejsId: o.evejsId, state: "ACTIVE" } };
    },
    presentPilot: () => ({ ok: true, found: false, leased: false, name: null }),
  };
  return { affiliation };
}

function population(cands, opts = {}) {
  const pop = rig.fakePopulation(cands, "running", opts.groups ? { groups: opts.groups } : {});
  pop.calls.local = 0;
  pop.localIds = opts.localIds || [];
  pop.localIdsIn = (_systemId, limit) => {
    pop.calls.local += 1;
    return pop.localIds.slice(0, limit);
  };
  pop.identityKeyOf = (id) => id + 100;
  if (opts.groups) {
    const base = pop.liveGroupOf;
    pop.liveGroupOf = (...a) => {
      const g = base(...a);
      return g.ok ? { ...g, kind: opts.kind || "MINING_OP" } : g;
    };
  }
  return pop;
}

const node = (itemId, x) => ({ itemId, position: { x, y: 0, z: 0 }, radius: 5000 });
const NODES = Object.freeze({ gates: [node(50001, 0), node(50002, 1e9)], stations: [node(60001, 5e8)],
  belts: [node(40001, BELT_X), node(40002, -BELT_X)] });

function withRecords(fn) {
  const seen = new Set();
  const orig = Map.prototype.set;
  Map.prototype.set = function set(k, v) {
    if (v && typeof v === "object" && (Number.isSafeInteger(v.entityId) || Array.isArray(v.bargeIds))) seen.add(v);
    return orig.call(this, k, v);
  };
  const records = () => {
    const all = [...seen];
    return { ships: all.filter((v) => Number.isSafeInteger(v.systemId) && typeof v.state === "string"),
      fleets: all.filter((v) => Array.isArray(v.bargeIds)) };
  };
  try {
    const out = fn(records);
    return { out, ...records() };
  } finally {
    Map.prototype.set = orig;
  }
}

function harness(o) {
  const clock = { t: T0, now() { return clock.t; } };
  const presence = { observedSystems: () => [SYS], getSystemPresence: () => ({ space: 1 }) };
  const alive = new Map();
  const calls = [];
  const spawned = [];
  let next = 9000;
  const note = (name, args) => calls.push([name, JSON.stringify(args)]);
  const scene = {
    readNodes: () => ({ ok: true, ...NODES }),
    readPlayers: () => ({ ok: true, ships: [{ characterId: 1, entityId: 1e9, position: { x: BELT_X, y: 0, z: 0 },
      inWarp: false }] }),
    spawnCivilian: (systemId, spec) => {
      note("spawnCivilian", [systemId, spec]);
      next += 1;
      alive.set(next, { x: 0, y: 0, z: 0 });
      spawned.push({ entityId: next, spec });
      return { ok: true, entityId: next };
    },
    warpTo: (systemId, entityId, point) => {
      note("warpTo", [systemId, entityId, point]);
      alive.set(entityId, point);
      return { ok: true, warped: true };
    },
    readShips: (_id, ids) => ({ ok: true, sceneLoaded: true,
      live: ids.filter((e) => alive.has(e)).map((e) => ({ entityId: e, position: alive.get(e), inWarp: false })),
      gone: ids.filter((e) => !alive.has(e)) }),
    despawn: (systemId, ids) => {
      note("despawn", [systemId, ids]);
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
  };
  const speakers = (o.speakers || []).slice();
  const made = createTraffic({ settings: o.settings || T(), scene, clock, rng: () => 0,
    getPresence: () => presence, describeSystem: () => ({ secClass: "highsec" }), wantedOf: () => 0,
    profiles: [{ profileId: "vendor", weight: 1 }], getGovernor: () => ({ admits: () => true }), nowMs: () => 0,
    speakersOf: () => ({ ok: true, civilians: speakers.slice(), residents: [] }),
    readCharacterNames: (ids) => ({ ok: true, names: new Map(ids.map((id) => [id, `Pilot ${id}`])) }),
    miningFleet: { settings: o.fleet, hulls: HULLS }, getAffiliation: () => o.registry.affiliation,
    ...(o.pop ? { populationLive: { settings: rig.LIVE_ON, getPopulation: () => o.pop,
      leaseOf: (id) => ({ ok: true, characterId: LEASE + id }),
      ...(o.groupSpawn ? { groupSpawn: o.groupSpawn } : {}) } } : {}) });
  assert.ok(made.ok, JSON.stringify(made));
  const step = (ms) => {
    clock.t += ms;
    made.traffic.tick();
  };
  return { traffic: made.traffic, step, calls, spawned, alive, speakers, clock,
    mf: () => made.traffic.status().miningFleets, counters: () => made.traffic.status().counters };
}

const LOCAL_CHARS = [801, 802, 803, 804, 701, 702, 703, 704, 901, 902, 903, 904, 905];
const CHAR_ORG = new Map([[801, ORG_F], [802, ORG_F], [803, ORG_F], [804, ORG_F], [701, ORG_C], [702, ORG_C],
  [703, ORG_C], [704, ORG_C], [901, ORG_C], [902, ORG_C], [903, ORG_C], [904, ORG_C], [905, ORG_C]]);
const POP_ORG = new Map([["pop:101", ORG_P], ["pop:102", ORG_P], ["pop:103", ORG_P], ["pop:104", ORG_P],
  ["pop:111", ORG_P], ["pop:112", ORG_P], ["pop:113", ORG_P], ["pop:114", ORG_P2]]);

function fleetRun(fleet, localIds) {
  const pop = population([], { localIds });
  const rec = withRecords(() => {
    const h = harness({ fleet, pop, registry: fakeRegistry(CHAR_ORG, POP_ORG), speakers: LOCAL_CHARS });
    h.step(0);
    h.step(0);
    return h;
  });
  const h = rec.out;
  const views = h.spawned.map((s) => h.traffic.presentedOf(s.entityId));
  return { h, pop, rec, views, counters: h.mf().counters };
}

const MINER_LEADER = { ...rig.cand(1, "MINER", "NONE", 0, 0), shipTypeId: VENTURE };
const gm = (pilotId, shipTypeId) => ({ pilotId, shipTypeId });
const GROUP = [gm(11, RETRIEVER), gm(12, ORCA), gm(13, VENTURE), gm(14, VENTURE)];

function groupRun(fleet, members, kind, settings) {
  const pop = population([MINER_LEADER], { groups: new Map([[1, members]]), kind });
  const h = harness({ fleet, pop, registry: fakeRegistry(CHAR_ORG, POP_ORG), groupSpawn: { spacingMeters: 500 },
    ...(settings ? { settings } : {}) });
  h.step(0);
  return { h, pop, views: h.spawned.map((s) => h.traffic.presentedOf(s.entityId)) };
}

const GROUP_FLEET = { bargesMin: 2, bargesMax: 4, spawnPermille: 0 };

module.exports = ({ test }) => {
  test("MO1 planGroupFleet: leader and member slots by hull rows, foreign organization and hull without a slot out, "
    + "the room keeps boost then barges then escorts, too few barges refused", () => {
    const rows = HULLS;
    const a = planGroupFleet({ leader: { shipTypeId: VENTURE }, rows, escort: { max: 2 }, bargesMin: 2, room: 10,
      members: [{ pilotId: 11, shipTypeId: RETRIEVER, sameOrg: true }, { pilotId: 12, shipTypeId: ORCA, sameOrg: true },
        { pilotId: 13, shipTypeId: CATALYST, sameOrg: true }, { pilotId: 14, shipTypeId: BADGER, sameOrg: true },
        { pilotId: 15, shipTypeId: VENTURE, sameOrg: false }] });
    assert.deepStrictEqual([a.ok, a.leaderSlot, a.members.map((m) => [m.pilotId, m.slot, m.escortProfileId]), a.dropped],
      [true, "BARGE", [[11, "BARGE", null], [12, "BOOST", null], [13, "ESCORT", CIV.civilianProfileId("guard_catalyst")]],
        { otherOrg: 1, noSlot: 1, capped: 0 }]);
    const orca = planGroupFleet({ leader: { shipTypeId: ORCA }, rows, escort: null, bargesMin: 2, room: 4,
      members: [{ pilotId: 11, shipTypeId: RETRIEVER, sameOrg: true }, { pilotId: 12, shipTypeId: VENTURE, sameOrg: true },
        { pilotId: 13, shipTypeId: ORCA, sameOrg: true }, { pilotId: 14, shipTypeId: CATALYST, sameOrg: true }] });
    assert.deepStrictEqual([orca.leaderSlot, orca.members.map((m) => m.slot), orca.dropped.noSlot],
      ["BOOST", ["BARGE", "BARGE"], 2], "a second boost hull and a catalyst without escort have no slot");
    const room = planGroupFleet({ leader: { shipTypeId: VENTURE }, rows, escort: { max: 2 }, bargesMin: 2, room: 2,
      members: [{ pilotId: 11, shipTypeId: RETRIEVER, sameOrg: true }, { pilotId: 12, shipTypeId: CATALYST, sameOrg: true },
        { pilotId: 13, shipTypeId: RETRIEVER, sameOrg: true }, { pilotId: 14, shipTypeId: ORCA, sameOrg: true }] });
    assert.deepStrictEqual([room.members.map((m) => [m.pilotId, m.slot]), room.dropped.capped],
      [[[11, "BARGE"], [14, "BOOST"]], 2]);
    assert.deepStrictEqual(planGroupFleet({ leader: { shipTypeId: VENTURE }, rows, escort: null, bargesMin: 2,
      room: 5, members: [{ pilotId: 11, shipTypeId: BADGER, sameOrg: true }] }),
    { ok: false, reason: "TOO_FEW", barges: 1 });
    assert.deepStrictEqual(planGroupFleet({ leader: { shipTypeId: BADGER }, rows, escort: null, bargesMin: 1, room: 5,
      members: [] }), { ok: false, reason: "LEADER_NO_SLOT", barges: 0 });
  });

  test("MO2 origin order: population pilots on Local crew the fleet first, a small population corporation gives way "
    + "to free, the configured order picks civilian; crewed pilots get no second ship; docked hauler crew is reserved",
  () => {
    const def = fleetRun(F(), [1, 2, 3, 4]);
    assert.strictEqual(def.h.spawned.length, 4);
    assert.ok(def.views.every((v) => v.orgId === ORG_P && v.corporationId === 0 && v.origin === "population"
      && v.fleetId === 1), JSON.stringify(def.views));
    assert.deepStrictEqual(def.views.map((v) => v.characterId).sort(), [701, 702, 703, 704]);
    assert.deepStrictEqual(def.rec.ships.map((s) => s.crewPilotId).sort(), [1, 2, 3, 4]);
    assert.deepStrictEqual([def.counters.corpOriginPopulation, def.counters.corpOriginFree], [1, 0]);
    def.pop.cands = [rig.cand(2, "HAULER", "STATION", 0, 0)];
    def.h.step(rig.LIVE_ON.spawnGapMs);
    assert.ok(def.h.counters().pilotCrewed >= 1, JSON.stringify(def.h.counters()));
    assert.ok(!def.pop.calls.claim.includes(2), "a pilot whose character crews the fleet stays virtual");

    const small = fleetRun(F(), [1, 2]);
    assert.ok(small.views.every((v) => v.orgId === ORG_F), JSON.stringify(small.views));
    assert.ok(small.rec.ships.every((s) => s.crewPilotId === undefined));
    assert.strictEqual(small.counters.corpOriginFree, 1);
    const civ = fleetRun(F({ ownerOrigins: "civilian,free" }), [1, 2, 3, 4]);
    assert.ok(civ.views.every((v) => v.orgId === ORG_C), JSON.stringify(civ.views));
    assert.strictEqual(civ.counters.corpOriginCivilian, 1);

    const hauled = F({ bargesMin: 2, bargesMax: 2, maxPerSystem: 2, maxGlobal: 2, spawnPermille: 1000,
      stayMinMs: 3600000, stayMaxMs: 3600000, haulerEnabled: true, haulerDockMs: 10000, haulerCycleMs: 60000,
      ownersEnabled: false });
    withRecords((records) => {
      const h = harness({ fleet: hauled, registry: fakeRegistry(CHAR_ORG, POP_ORG),
        speakers: [901, 902, 903, 904, 905, 701, 702, 703, 704] });
      h.step(0);
      h.step(0);
      const [one] = records().fleets;
      Object.assign(one.hauler, { characterId: 904, undockAt: Number.MAX_SAFE_INTEGER });
      h.step(hauled.checkIntervalMs);
      const second = h.spawned.map((s) => h.traffic.presentedOf(s.entityId)).filter((v) => v.fleetId === 2);
      assert.deepStrictEqual(second.map((v) => v.characterId).sort(), [701, 702, 905],
        "the docked hauler keeps its character out of a new fleet");
      const two = records().fleets.find((f) => f.fleetId === 2);
      two.hauler.undockAt = Number.MAX_SAFE_INTEGER;
      Object.assign(one.hauler, { characterId: 905, undockAt: h.clock.t });
      const before = h.spawned.length;
      h.step(1000);
      const hv = h.traffic.presentedOf(h.spawned[before].entityId);
      assert.deepStrictEqual([h.spawned.length - before, hv.fleetId, hv.characterId, hv.orgId], [1, 1, 904, ORG_C]);
      assert.strictEqual(h.mf().hauler.counters.crewSwapped, 1);
    });
  });

  test("MO3 a population MINING_OP group near a player spawns as one runner fleet of the leader corporation, the "
    + "foreign member stays virtual; member death and leader death keep the group release paths", () => {
    const { h, pop, views } = groupRun(F(GROUP_FLEET), GROUP);
    assert.strictEqual(h.spawned.length, 4);
    assert.ok(views.every((v) => v.found && v.fleetId === 1 && v.orgId === ORG_P), JSON.stringify(views));
    const c = h.counters();
    assert.deepStrictEqual([h.mf().fleets, h.mf().ships, c.groupFleets, c.groupFleetOtherOrg, h.traffic.status().pilots],
      [1, 4, 1, 1, 4]);
    assert.deepStrictEqual(pop.calls.group, [1], "one group read per leader spawn");
    const [leader, m11] = h.spawned.map((s) => s.entityId);
    const token = pop.owned.get(1);
    h.alive.delete(m11);
    h.step(5000);
    assert.deepStrictEqual(pop.calls.memberRelease, [[11, 1, token, true]]);
    h.alive.delete(leader);
    h.step(5000);
    assert.deepStrictEqual(pop.calls.claim, [1, 12, 13]);
    assert.deepStrictEqual([h.counters().groupMembersReclaimed, h.mf().fleets], [2, 1]);
  });

  test("MO4 fallback: too few barges after the filters and a group of another kind spawn loose members with the "
    + "same scene calls as the flag off, the foreign member included", () => {
    const thin = [gm(11, BADGER), gm(14, VENTURE)];
    const off = groupRun(F({ ...GROUP_FLEET, ownersEnabled: false }), thin);
    const on = groupRun(F(GROUP_FLEET), thin);
    assert.strictEqual(JSON.stringify(on.h.calls), JSON.stringify(off.h.calls));
    assert.deepStrictEqual([on.h.spawned.length, on.h.mf().fleets, on.h.counters().groupFleetFallback,
      on.h.counters().groupMemberSpawned], [3, 0, 1, 2]);
    const convoyOff = groupRun(F({ ...GROUP_FLEET, ownersEnabled: false }), GROUP, "CONVOY");
    const convoy = groupRun(F(GROUP_FLEET), GROUP, "CONVOY");
    assert.strictEqual(JSON.stringify(convoy.h.calls), JSON.stringify(convoyOff.h.calls));
    assert.deepStrictEqual([convoy.h.mf().fleets, convoy.h.counters().groupFleetKind], [0, 1]);
  });

  test("MO5 flag off: the sub4 organization pick without population reads or crew marks, the group as loose ships; "
    + "config check of ownerOrigins and W307", () => {
    const off = fleetRun(F({ ownersEnabled: false }), [1, 2, 3, 4]);
    assert.ok(off.views.every((v) => v.orgId === ORG_C), JSON.stringify(off.views));
    assert.ok(off.rec.ships.every((s) => !("crewPilotId" in s)));
    assert.strictEqual(off.pop.calls.local, 0);
    assert.strictEqual(off.counters.corpOriginCivilian + off.counters.corpOriginPopulation, 0);
    const loose = groupRun(F({ ...GROUP_FLEET, ownersEnabled: false }), GROUP);
    assert.deepStrictEqual([loose.h.spawned.length, loose.h.mf().fleets, loose.views.every((v) => v.found === false),
      loose.pop.calls.group.length], [5, 0, true, 1]);

    const env0 = { EVEJS_DATA_ROOT: os.tmpdir() };
    const K = "EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_";
    const def = resolveConfig({ modDir: MOD_DIR, env: env0 });
    assert.deepStrictEqual([def.config.highsecLife.traffic.miningFleet.ownersEnabled,
      def.config.highsecLife.traffic.miningFleet.ownerOrigins], [false, "population,free,civilian"]);
    assert.ok(!def.warnings.some((w) => /W307/.test(w)));
    for (const bad of ["population,population", "outlaw"]) {
      const r = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [`${K}OWNER_ORIGINS`]: bad } });
      assert.ok(r.warnings.some((w) => /OWNER_ORIGINS.* is not distinct registry origins .* - ignored/.test(w)),
        `${bad}: ${JSON.stringify(r.warnings)}`);
      assert.strictEqual(r.config.highsecLife.traffic.miningFleet.ownerOrigins, "population,free,civilian");
    }
    const w307 = (extra) => resolveConfig({ modDir: MOD_DIR, env: { ...env0, [`${K}OWNERS_ENABLED`]: "1", ...extra } })
      .warnings.filter((w) => /W307/.test(w));
    assert.deepStrictEqual(w307({}).map((w) => /no effect/.test(w)), [true]);
    const wired = { [`${K}ENABLED`]: "1", EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_REGISTRY_FLEET_CORP: "1",
      EVEJS_LNE_AFFILIATION_ENABLED: "1", EVEJS_LNE_AFFILIATION_IMPORT_ENABLED: "1" };
    const bc = w307(wired);
    assert.ok(bc.length === 2 && /gives no crew/.test(bc[0]) && /no group fleets/.test(bc[1]), bc.join(" | "));
    assert.deepStrictEqual(w307({ ...wired, EVEJS_LNE_POPULATION_LIVE_TRAFFIC_ENABLED: "1",
      EVEJS_LNE_POPULATION_GROUPS_ENABLED: "1", EVEJS_LNE_POPULATION_GROUPS_LIVE_SPAWN_ENABLED: "1" }), []);
  });
};

module.exports.harness = { harness, population, fakeRegistry, withRecords, F, CHAR_ORG, POP_ORG, LOCAL_CHARS, VENTURE,
  RETRIEVER, gm, rig };
