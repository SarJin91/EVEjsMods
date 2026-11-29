"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { trafficSettingsOf, miningFleetSettingsOf, FLEET_ORG_ORIGINS } = require("../../lib/highsecLife/schema");
const { createTraffic } = require("../../lib/highsecLife/traffic/service");
const { pickFleetOrg, planCrew } = require("../../lib/highsecLife/traffic/fleetCorp");
const CIV = require("../../lib/adapter/data/civilianLiveProfiles");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = Date.UTC(2026, 10, 28, 20, 0, 0);
const SYS = 30000144;
const BELT_X = 3e8;
const ORG_A = 11;
const ORG_B = 12;
const ORG_C = 13;

const BASE = resolveConfig({ modDir: MOD_DIR, env: {} }).config.highsecLife.traffic;
const ALL_CIV = CIV.civilianDataOf({ fleetHulls: true, escortHulls: true });
const HULLS = ALL_CIV.CIVILIAN_HULLS.map((h) => ({ key: h.key, profileId: CIV.civilianProfileId(h.key),
  shipTypeId: h.shipTypeId, roles: h.roles, weight: h.weight }));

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

const ORGS = new Map([[ORG_A, { origin: "civilian", evejsId: 98000011, factionId: 500001 }],
  [ORG_B, { origin: "free", evejsId: 98000012, factionId: 0 }],
  [ORG_C, { origin: "faction", evejsId: 1000125, factionId: 500002 }]]);

function fakeRegistry(orgOfChar) {
  const reg = { calls: 0, ready: { virtualCorps: true, population: true } };
  reg.affiliation = {
    importReady: () => {
      reg.calls += 1;
      return reg.ready;
    },
    chainOf: (ref) => {
      reg.calls += 1;
      const orgId = ref.characterId !== undefined ? orgOfChar.get(ref.characterId) : ref.orgId;
      const o = ORGS.get(orgId);
      if (!o) return { ok: true, found: false };
      return { ok: true, found: true, pilot: null, alliance: null, factionId: o.factionId,
        relation: o.factionId > 0 ? "MEMBER" : "NONE",
        corp: { orgId, kind: "corporation", origin: o.origin, evejsId: o.evejsId, state: "ACTIVE" } };
    },
    presentPilot: () => {
      reg.calls += 1;
      return { ok: true, found: false, leased: false, name: null };
    },
  };
  return reg;
}

const node = (itemId, x) => ({ itemId, position: { x, y: 0, z: 0 }, radius: 5000 });
const NODES = Object.freeze({ gates: [node(50001, 0), node(50002, 1e9)], stations: [node(60001, 5e8)],
  belts: [node(40001, BELT_X)] });

function harness(o) {
  const opts = o || {};
  const clock = { t: T0, now() { return clock.t; } };
  const presence = { observedSystems: () => [SYS], getSystemPresence: () => ({ space: 1 }) };
  const alive = new Map();
  const calls = [];
  const spawned = [];
  let next = 9000;
  const note = (name, args) => calls.push([name, JSON.stringify(args)]);
  const scene = {
    readNodes: (...a) => {
      note("readNodes", a);
      return { ok: true, ...NODES };
    },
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
  const speakers = { ids: (opts.speakers || []).slice() };
  const made = createTraffic({ settings: opts.settings || T(), scene, clock, rng: opts.rng || (() => 0),
    getPresence: () => presence, describeSystem: () => ({ secClass: "highsec" }), wantedOf: () => 0,
    profiles: [{ profileId: "vendor", weight: 1 }], getGovernor: () => ({ admits: () => true }), nowMs: () => 0,
    speakersOf: () => ({ ok: true, civilians: speakers.ids.slice(), residents: [] }),
    readCharacterNames: (ids) => ({ ok: true, names: new Map(ids.map((id) => [id, `Pilot ${id}`])) }),
    miningFleet: { settings: opts.fleet || F({ bargesMin: 3, bargesMax: 3 }), hulls: HULLS },
    ...(opts.registry ? { getAffiliation: () => opts.registry.affiliation } : {}) });
  assert.ok(made.ok, JSON.stringify(made));
  const step = (ms) => {
    clock.t += ms;
    made.traffic.tick();
  };
  return { traffic: made.traffic, step, calls, spawned, speakers, alive,
    mf: () => made.traffic.status().miningFleets };
}

const cand = (characterId, orgId, origin) => ({ characterId, name: `Pilot ${characterId}`,
  org: orgId ? Object.freeze({ orgId, corporationId: 0, origin, factionId: 0, relation: "NONE", source: "fleet" })
    : null });

module.exports = ({ test }) => {
  test("FC1 pickFleetOrg and planCrew: the biggest allowed organization wins, the tie hangs on the salt only, "
    + "too few is refused with the best count, tiers in order; the crew keeps boost, minimums, then the rest", () => {
    const list = [cand(1, ORG_B, "free"), cand(2, ORG_A, "civilian"), cand(3, ORG_C, "faction"), cand(4, ORG_A,
      "civilian"), cand(5, ORG_C, "faction"), cand(6, ORG_A, "civilian"), cand(7, ORG_C, "faction"),
    cand(8, ORG_B, "free"), cand(9, ORG_C, "faction"), cand(10, ORG_A, "civilian"), cand(11, ORG_C, "faction"),
    cand(12, 0)];
    const a = pickFleetOrg({ candidates: list, tiers: [FLEET_ORG_ORIGINS], minMembers: 3, salt: 7 });
    assert.strictEqual(a.ok, true);
    assert.deepStrictEqual([a.org.orgId, a.members.map((c) => c.characterId), a.considered],
      [ORG_A, [2, 4, 6, 10], 11]);

    const tie = [cand(1, ORG_A, "civilian"), cand(2, ORG_B, "free"), cand(3, ORG_A, "civilian"),
      cand(4, ORG_B, "free")];
    const winners = new Set();
    for (let salt = 0; salt < 64; salt += 1) {
      const r1 = pickFleetOrg({ candidates: tie, tiers: [FLEET_ORG_ORIGINS], minMembers: 2, salt });
      const r2 = pickFleetOrg({ candidates: tie.slice().reverse(), tiers: [FLEET_ORG_ORIGINS], minMembers: 2, salt });
      assert.strictEqual(r1.org.orgId, r2.org.orgId, `salt ${salt}`);
      winners.add(r1.org.orgId);
    }
    assert.deepStrictEqual([...winners].sort(), [ORG_A, ORG_B], "both organizations win for some salt");

    assert.deepStrictEqual(pickFleetOrg({ candidates: list, tiers: [FLEET_ORG_ORIGINS], minMembers: 5, salt: 7 }),
      { ok: false, reason: "TOO_FEW", best: 4 });
    assert.deepStrictEqual(pickFleetOrg({ candidates: list, tiers: [["outlaw"]], minMembers: 1, salt: 7 }),
      { ok: false, reason: "NO_ORG", best: 0 });
    assert.deepStrictEqual(pickFleetOrg({ candidates: [cand(1, 0)], tiers: [FLEET_ORG_ORIGINS], minMembers: 1,
      salt: 7 }), { ok: false, reason: "NO_CANDIDATES", best: 0 });
    const tiered = pickFleetOrg({ candidates: list, tiers: [["free"], ["civilian"]], minMembers: 3, salt: 7 });
    assert.strictEqual(tiered.org.orgId, ORG_A, "free has 2 < 3, the civilian tier decides");
    const first = pickFleetOrg({ candidates: list, tiers: [["free"], ["civilian"]], minMembers: 2, salt: 7 });
    assert.strictEqual(first.org.orgId, ORG_B, "the first tier that holds minMembers wins");

    const hull = { profileId: "x" };
    const members = [{ hull, slot: "BOOST" }, ...Array.from({ length: 5 }, () => ({ hull, slot: "BARGE" })),
      { hull, slot: "ESCORT" }, { hull, slot: "ESCORT" }];
    const crew = [1, 2, 3, 4, 5].map((id) => cand(id, ORG_A, "civilian"));
    const plan = planCrew({ members, crew, bargesMin: 2, escortMin: 1 });
    assert.strictEqual(plan.ok, true);
    assert.deepStrictEqual([plan.members.map((m) => m.slot), plan.members.map((m) => m.crew.characterId),
      plan.trimmed], [["BOOST", "BARGE", "BARGE", "BARGE", "ESCORT"], [1, 2, 3, 5, 4], 3]);
    assert.deepStrictEqual(planCrew({ members, crew: crew.slice(0, 3), bargesMin: 2, escortMin: 1 }),
      { ok: false, reason: "CREW_SHORT", need: 4, have: 3 });
  });

  test("FC2 flag on: every fleet member and the hauler carry a character of one registry corporation and the "
    + "same presented organization; a smaller organization trims the fleet, never a foreign member", () => {
    const orgOfChar = new Map([[501, ORG_A], [502, ORG_A], [503, ORG_A], [504, ORG_B], [505, ORG_B],
      [506, ORG_C], [507, ORG_C], [508, ORG_C], [509, ORG_C], [510, ORG_C], [511, ORG_A]]);
    const reg = fakeRegistry(orgOfChar);
    const fleet = F({ bargesMin: 2, bargesMax: 4, spawnPermille: 1000, stayMinMs: 3600000, stayMaxMs: 3600000,
      haulerEnabled: true, haulerDockMs: 10000, haulerCycleMs: 60000 });
    const h = harness({ registry: reg, fleet, rng: () => 0.99, settings: T({ registryFleetCorp: true }),
      speakers: [504, 506, 501, 505, 507, 502, 508, 503, 509, 510] });
    h.step(0);
    h.step(fleet.checkIntervalMs);
    const members = h.spawned.slice();
    const mf = h.mf();
    assert.deepStrictEqual([members.length, mf.counters.corpPicked, mf.counters.corpTrimmed, mf.counters.corpShort],
      [3, 1, 2, 0], JSON.stringify(mf.counters));
    const views = members.map((m) => h.traffic.presentedOf(m.entityId));
    assert.ok(views.every((v) => v.found === true && v.orgId === ORG_A && v.factionId === 500001 && v.fleetId === 1
      && v.corporationId === 98000011 && v.source === "fleet"), JSON.stringify(views));
    assert.deepStrictEqual(views.map((v) => v.characterId).sort(), [501, 502, 503]);
    assert.ok(views.every((v) => reg.affiliation.chainOf({ characterId: v.characterId }).corp.orgId === ORG_A));
    assert.deepStrictEqual(members.map((m) => m.spec.slimName).sort(), ["Pilot 501", "Pilot 502", "Pilot 503"]);

    h.step(10000);
    assert.strictEqual(h.spawned.length, 3, "no free character of the organization: the hauler waits");
    assert.strictEqual(h.mf().hauler.counters.noCrew, 1);
    h.speakers.ids.push(511);
    h.step(60000);
    const hauler = h.spawned[3];
    assert.ok(hauler, "the hauler undocks once a character of the organization is on Local");
    const hv = h.traffic.presentedOf(hauler.entityId);
    assert.deepStrictEqual([hauler.spec.slimName, hv.characterId, hv.orgId, hv.fleetId], ["Pilot 511", 511, ORG_A, 1]);
    assert.deepStrictEqual(h.traffic.presentedOf(424242), { ok: true, found: false });
    assert.deepStrictEqual(h.traffic.presentedOf("x"), { ok: false, reason: "BAD_ID" });
  });

  test("FC3 flag off and refusals: the same scene calls without registry, no presented records; registry not "
    + "ready = the old path with corpLegacy; too few characters = no fleet spawn; the rng is used the same", () => {
    const orgOfChar = new Map([[501, ORG_A], [502, ORG_A], [503, ORG_A], [504, ORG_A], [505, ORG_B]]);
    const SPK = [505, 501, 502, 503, 504];
    const run = (settings, registry, speakers) => {
      let draws = 0;
      const h = harness({ settings, registry, speakers: speakers || SPK, rng: () => {
        draws += 1;
        return 0;
      } });
      h.step(0);
      h.step(0);
      return { h, draws, calls: JSON.stringify(h.calls), counters: h.mf().counters };
    };
    const plain = run(T(), null);
    const off = run(T(), fakeRegistry(orgOfChar));
    assert.strictEqual(off.calls, plain.calls, "flag off: scene calls bit for bit");
    assert.strictEqual(plain.h.spawned.length, 4);
    assert.ok(off.h.spawned.every((s) => off.h.traffic.presentedOf(s.entityId).found === false));

    const notReadyReg = fakeRegistry(orgOfChar);
    notReadyReg.ready = { virtualCorps: false, population: true };
    const notReady = run(T({ registryFleetCorp: true }), notReadyReg);
    assert.strictEqual(notReady.calls, plain.calls, "registry not ready: the old path");
    assert.deepStrictEqual([notReady.counters.corpLegacy, notReady.counters.corpPicked], [1, 0]);

    const short = run(T({ registryFleetCorp: true }), fakeRegistry(orgOfChar), [505, 501, 502, 503]);
    assert.deepStrictEqual([short.h.spawned.length, short.counters.corpShort, short.counters.aborted], [0, 1, 0]);

    const on = run(T({ registryFleetCorp: true }), fakeRegistry(orgOfChar));
    assert.deepStrictEqual([on.h.spawned.length, on.counters.corpPicked, on.counters.corpTrimmed], [4, 1, 0]);
    assert.deepStrictEqual(on.h.spawned.map((s) => s.spec.profileId), plain.h.spawned.map((s) => s.spec.profileId));
    assert.strictEqual(on.draws, plain.draws, "the same rng draws with the flag on");
    assert.ok(on.h.spawned.every((s) => on.h.traffic.presentedOf(s.entityId).orgId === ORG_A));
  });
};
