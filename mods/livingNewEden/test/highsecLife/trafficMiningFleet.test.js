"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { trafficSettingsOf, miningFleetSettingsOf } = require("../../lib/highsecLife/schema");
const { createTraffic } = require("../../lib/highsecLife/traffic/service");
const { planBeams } = require("../../lib/util/miningBeamPlan");
const { planComposition, compositionListsOf } = require("../../lib/highsecLife/traffic/fleetPlan");
const mb = require("../../lib/adapter/miningBeams");
const fp = require("../../lib/adapter/factionProfiles");
const DATA = require("../../lib/adapter/data/factionLiveProfiles");
const CIV = require("../../lib/adapter/data/civilianLiveProfiles");
const { createRng } = require("../../lib/util/rng");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const T0 = Date.UTC(2026, 10, 28, 20, 0, 0);
const SYS = 30000144;
const BELT = 40001;
const BELT_X = 3e8;
const GATE = 50001;

const BASE = resolveConfig({ modDir: MOD_DIR, env: {} }).config.highsecLife.traffic;
const FLEET_CIV = CIV.civilianDataOf({ fleetHulls: true });
const runnerHullsOf = (civ) => civ.CIVILIAN_HULLS.map((h) => ({ key: h.key, profileId: CIV.civilianProfileId(h.key),
  shipTypeId: h.shipTypeId, roles: h.roles, weight: h.weight }));
const HULLS = runnerHullsOf(FLEET_CIV);
const BAND_CIV = CIV.civilianDataOf({ fleetHulls: true, bandFleetHulls: true });
const BAND_HULLS = runnerHullsOf(BAND_CIV);

function T(over) {
  const r = trafficSettingsOf({ highsecLife: { traffic: { ...BASE, ...(over || {}) }, civilianHullsEnabled: true } });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

function F(over, civ) {
  const r = miningFleetSettingsOf({ highsecLife: { traffic: { miningFleet: { ...BASE.miningFleet, enabled: true,
    ...(over || {}) } } } }, (civ || FLEET_CIV).CIVILIAN_HULLS);
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

const node = (itemId, x) => ({ itemId, position: { x, y: 0, z: 0 }, radius: 5000 });
const NODES = Object.freeze({ gates: [node(GATE, 0), node(50002, 1e9)], stations: [node(60001, 5e8)],
  belts: [node(BELT, BELT_X)] });
const ROCKS = Object.freeze(Array.from({ length: 10 }, (_v, i) => Object.freeze({ itemId: 701 + i,
  position: Object.freeze({ x: BELT_X + 5000 + (i - 5) * 1500, y: 0, z: 1000 }), radius: 500 })));

function harness(o) {
  const opts = o || {};
  const clock = { t: T0, now() { return clock.t; } };
  const presence = { observedSystems: () => [SYS], getSystemPresence: () => ({ space: 1 }) };
  const alive = new Map();
  const inWarp = new Set();
  const calls = [];
  const specs = [];
  const despawned = [];
  const beams = [];
  const orbits = [];
  let next = 9000;
  let spawnNo = 0;
  let band = opts.secClass || "highsec";
  const note = (name, args) => calls.push([name, JSON.stringify(args)]);
  const scene = {
    readNodes: (...a) => {
      note("readNodes", a);
      if ("spawnBand" in opts) band = opts.spawnBand;
      return { ok: true, ...NODES };
    },
    readPlayers: (...a) => {
      note("readPlayers", a);
      return { ok: true, ships: [{ characterId: 1, entityId: 1e9, position: { x: BELT_X, y: 0, z: 0 }, inWarp: false }] };
    },
    spawnCivilian: (systemId, spec) => {
      note("spawnCivilian", [systemId, spec]);
      spawnNo += 1;
      specs.push(spec);
      if (opts.failSpawn && opts.failSpawn(spawnNo, spec)) return { ok: false, reason: "SPAWN_FAILED", detail: "x" };
      next += 1;
      alive.set(next, { x: 0, y: 0, z: 0 });
      return { ok: true, entityId: next };
    },
    warpTo: (systemId, entityId, point) => {
      note("warpTo", [systemId, entityId, point]);
      alive.set(entityId, point);
      return { ok: true, warped: true };
    },
    readShips: (_id, ids) => ({ ok: true, sceneLoaded: true,
      live: ids.filter((e) => alive.has(e)).map((e) => ({ entityId: e, position: alive.get(e), inWarp: inWarp.has(e) })),
      gone: ids.filter((e) => !alive.has(e)) }),
    despawn: (systemId, ids) => {
      note("despawn", [systemId, ids]);
      despawned.push(ids.slice());
      for (const e of ids) alive.delete(e);
      return { ok: true, removed: ids.length, missing: 0 };
    },
    listTrafficIds: () => ({ ok: true, ids: [] }),
    dockPointOf: () => ({ ok: false, reason: "NO_STATION" }),
    presentMiningBeams: (systemId, req) => {
      note("presentMiningBeams", [systemId, req]);
      beams.push(req);
      let left = req.maxFx;
      const stops = Math.min(left, req.stop.length);
      left -= stops;
      const started = [];
      let cut = req.stop.length - stops;
      for (const s of req.start) {
        if (left <= 0) {
          cut += 1;
          continue;
        }
        left -= 1;
        started.push({ entityId: s.entityId, rockId: s.rockId || 700 });
      }
      return { ok: true, started, stopped: stops, noRock: [], skipped: [], busy: [], approaching: [],
        released: (req.release || []).slice(), fxSent: stops + started.length, ordersSent: 0, budgetCut: cut,
        refused: 0, ...(req.start.some((s) => s.rockId) ? { preferredMissed: [] } : {}) };
    },
    readBeltRocks: (...a) => {
      note("readBeltRocks", a);
      return { ok: true, rocks: ROCKS.map((r) => ({ ...r, position: { ...r.position } })) };
    },
    presentPatrolOrbit: (...a) => {
      note("presentPatrolOrbit", a);
      orbits.push(a);
      return { ok: true, orbiting: true };
    },
    releasePatrolMotion: (...a) => {
      note("releasePatrolMotion", a);
      return { ok: true, released: true };
    },
  };
  const settings = opts.settings || T();
  const fleet = opts.fleet === null ? {} : { miningFleet: { settings: opts.fleet || F(), hulls: opts.hulls || HULLS } };
  const made = createTraffic({ settings, scene, clock, rng: opts.rng || (() => 0), getPresence: () => presence,
    describeSystem: () => ({ secClass: band }), wantedOf: () => (opts.wanted === undefined ? 0 : opts.wanted),
    profiles: [{ profileId: "vendor", weight: 1 }], getGovernor: () => ({ admits: () => true }), nowMs: () => 0,
    ...fleet });
  assert.ok(made.ok, JSON.stringify(made));
  const step = (ms) => {
    clock.t += ms;
    made.traffic.tick();
  };
  const fleetSpecs = () => specs.filter((s) => s.profileId !== "vendor");
  const fleetIds = () => [...alive.keys()].filter((id) => id > 9000);
  return { traffic: made.traffic, clock, step, calls, specs, fleetSpecs, despawned, beams, orbits, alive, inWarp,
    settings, fleetIds, mf: () => made.traffic.status().miningFleets };
}

function toBelt(h) {
  h.step(0);
  h.step(0);
  h.step(h.settings.departDelayMs);
  h.step(1);
}

module.exports = ({ test }) => {
  test("MF1 flag on: one pass spawns one Orca and bargesMin..bargesMax barges at one gate with landing slots of "
    + "their own, every ship counts to the traffic caps; no room -> noRoom and the plain traffic keeps spawning", () => {
    const h = harness({ fleet: F({ bargesMin: 3, bargesMax: 3 }) });
    h.step(0);
    assert.strictEqual(h.fleetSpecs().length, 0, "the first try only arms the check timer");
    h.step(0);
    const specs = h.fleetSpecs();
    assert.deepStrictEqual(specs.map((s) => s.profileId), ["lne_civ_orca", "lne_civ_retriever", "lne_civ_retriever",
      "lne_civ_retriever"]);
    assert.ok(specs.every((s) => s.gateId === GATE && s.stationId === undefined));
    assert.deepStrictEqual(specs.map((s) => s.spawnOffsetMeters), [3000, 3400, 3800, 4200]);
    const mf = h.mf();
    assert.deepStrictEqual([mf.fleets, mf.ships, mf.counters.spawned, mf.counters.ships, mf.counters.checks],
      [1, 4, 1, 4, 1]);
    assert.deepStrictEqual([h.traffic.status().ships, h.traffic.status().counters.spawned], [4, 4]);
    h.step(h.settings.departDelayMs);
    const warps = h.calls.filter(([n]) => n === "warpTo").map(([, a]) => JSON.parse(a)[2]);
    assert.strictEqual(warps.length, 4);
    assert.strictEqual(new Set(warps.map((p) => `${p.x},${p.z}`)).size, 4, "four landing slots");
    assert.deepStrictEqual(h.mf().fleets, 1, "members still carry the fleet id after the sweep");

    const tight = harness({ settings: T({ maxShipsPerSystem: 4 }), wanted: 45 });
    tight.step(0);
    const plain = tight.traffic.status().counters.spawned;
    assert.strictEqual(plain, 2);
    tight.step(0);
    assert.deepStrictEqual([tight.mf().fleets, tight.mf().counters.noRoom, tight.fleetSpecs().length], [0, 1, 0]);
    tight.step(tight.settings.spawnIntervalMs);
    assert.ok(tight.traffic.status().counters.spawned > plain, "plain traffic keeps spawning");
  });

  test("MF2 all or nothing: a failed barge below bargesMin despawns the Orca and the first barge, no fleet left", () => {
    const h = harness({ fleet: F({ bargesMin: 2, bargesMax: 2 }), failSpawn: (n) => n === 3 });
    h.step(0);
    h.step(0);
    assert.strictEqual(h.fleetSpecs().length, 3);
    assert.deepStrictEqual(h.despawned, [[9001, 9002]]);
    const mf = h.mf();
    assert.deepStrictEqual([mf.fleets, mf.ships, mf.counters.aborted, mf.counters.spawned, h.traffic.status().ships],
      [0, 0, 1, 0, 0]);
    const noBoost = harness({ fleet: F({ bargesMin: 2, bargesMax: 2 }), failSpawn: (n) => n === 1 });
    noBoost.step(0);
    noBoost.step(0);
    assert.deepStrictEqual([noBoost.fleetSpecs().length, noBoost.mf().counters.aborted, noBoost.despawned],
      [1, 1, []], "a failed Orca stops the spawn at once");
  });

  test("MF3 on the belt: barges beam different rocks with the approach, the Orca orbits barge 0; after the swap "
    + "time new rocks replace the old beams and the Orca moves to barge 1; the beam budget cuts", () => {
    const S = T({ miningBeamRefreshMs: 600000 });
    const fleet = F({ bargesMin: 3, bargesMax: 3 });
    const h = harness({ settings: S, fleet });
    toBelt(h);
    const [orca, ...barges] = h.fleetIds();
    assert.strictEqual(h.beams.length, 1);
    const first = h.beams[0];
    const rocks1 = first.start.map((s) => s.rockId);
    assert.deepStrictEqual(first.start.map((s) => s.entityId), barges);
    assert.strictEqual(new Set(rocks1).size, 3, "a rock of its own for each barge");
    assert.deepStrictEqual([first.approach, first.maxFx], [{ startMeters: S.miningBeamStartMeters,
      followMeters: S.miningBeamApproachMeters }, S.miningBeamMaxFxPerPass]);
    assert.deepStrictEqual(h.orbits, [[SYS, orca, barges[0], { meters: fleet.boostOrbitMeters,
      speedFraction: fleet.boostOrbitSpeedPermille / 1000 }]]);
    assert.strictEqual(h.calls.filter(([n]) => n === "readBeltRocks").length, 1);

    h.step(fleet.boostRepositionMs);
    const swap = h.beams[h.beams.length - 1];
    const rocks2 = swap.start.map((s) => s.rockId);
    assert.deepStrictEqual(swap.stop, barges.map((entityId, i) => ({ entityId, rockId: rocks1[i] })));
    assert.ok(rocks2.every((r, i) => r !== rocks1[i]) && new Set(rocks2).size === 3, JSON.stringify(rocks2));
    assert.deepStrictEqual(h.orbits.map((o) => o[2]), [barges[0], barges[1]]);
    const c = h.mf().counters;
    assert.deepStrictEqual([c.rockSwaps, c.boostOrbits, c.rockReads], [6, 2, 2]);

    const cut = harness({ settings: T({ miningBeamMaxFxPerPass: 2 }), fleet });
    toBelt(cut);
    assert.strictEqual(cut.beams[0].maxFx, 2);
    assert.deepStrictEqual([cut.mf().counters.beamFx, cut.mf().counters.beamBudgetCut], [2, 1]);
  });

  test("MF4 departure: one mineUntil for the whole fleet, all warp out together, the Orca orbit is released "
    + "before its warp, then the beams stop and the fleet record ends", () => {
    const fleet = F({ bargesMin: 2, bargesMax: 2 });
    const h = harness({ fleet });
    h.step(0);
    h.step(0);
    h.step(h.settings.departDelayMs);
    const [orca, b1, b2] = h.fleetIds();
    h.inWarp.add(b2);
    h.step(1);
    const arrivedAt = h.clock.t;
    h.inWarp.delete(b2);
    h.step(1);
    const before = h.calls.length;
    h.step(arrivedAt + fleet.stayMinMs - h.clock.t - 1);
    assert.ok(!h.calls.slice(before).some(([n]) => n === "warpTo"), "nobody leaves before mineUntil");
    const mark = h.calls.length;
    h.step(1);
    const out = h.calls.slice(mark);
    const warped = out.filter(([n]) => n === "warpTo").map(([, a]) => JSON.parse(a)[1]);
    assert.deepStrictEqual(warped.sort(), [orca, b1, b2].sort(), "the late barge leaves with the fleet");
    const release = out.findIndex(([n, a]) => n === "releasePatrolMotion" && JSON.parse(a)[1] === orca);
    const orcaWarp = out.findIndex(([n, a]) => n === "warpTo" && JSON.parse(a)[1] === orca);
    assert.ok(release >= 0 && release < orcaWarp, "orbit released before the warp");
    h.step(1);
    const stops = h.beams.flatMap((r) => r.stop).filter((s) => s.entityId === b1 || s.entityId === b2);
    assert.ok(stops.length >= 2, "the beams are stopped");
    const mf = h.mf();
    assert.deepStrictEqual([mf.fleets, mf.counters.ended], [0, 1]);
  });

  test("MF5 flag off = the same scene calls and status; civilian data and profile rows; planBeams and presentBeams "
    + "with and without rockId; vendor fact of the scripted order", () => {
    const S = T({ minerEnabled: true, minerPermille: 500, miningBeamsEnabled: true });
    const run = (fleet) => {
      const h = harness({ settings: S, fleet, wanted: 45, rng: createRng(7).nextFloat });
      for (let i = 0; i < 12; i += 1) h.step(i === 0 ? 0 : 9000);
      return h;
    };
    const none = run(null);
    const off = run({ ...F(), enabled: false });
    assert.deepStrictEqual(off.calls, none.calls);
    assert.deepStrictEqual(off.traffic.status(), none.traffic.status());
    assert.ok(!("miningFleets" in none.traffic.status()));
    assert.ok(none.calls.length > 20 && !none.calls.some(([n]) => n === "readBeltRocks"));

    assert.strictEqual(CIV.civilianDataOf({}), CIV);
    assert.strictEqual(CIV.civilianDataOf({ pilotHulls: false, fleetHulls: false }), CIV);
    assert.ok(!CIV.civilianDataOf({ pilotHulls: true }).CIVILIAN_HULLS.some((h) => h.key === "orca"));
    assert.strictEqual(CIV.civilianDataOf({ fleetHulls: true }), FLEET_CIV, "one frozen copy");
    const orca = FLEET_CIV.CIVILIAN_HULLS.find((h) => h.key === "orca");
    assert.deepStrictEqual([orca.shipTypeId, orca.presentationTypeId, orca.roles, orca.selfPresented],
      [28606, 28606, ["FLEET_BOOST"], true]);
    const rows = fp.buildFactionProfileRows({ data: DATA, includeFactions: false, civilianRows: true,
      civilianData: FLEET_CIV });
    assert.strictEqual(rows.ok, true);
    const row = rows.rows.npcProfiles.find((r) => r.profileID === "lne_civ_orca");
    assert.deepStrictEqual([row.shipTypeID, row.presentationTypeID], [28606, 28606]);
    const bad = { ...CIV.CIVILIAN_HULLS[0], presentationTypeId: CIV.CIVILIAN_HULLS[0].shipTypeId };
    assert.deepStrictEqual(fp.buildFactionProfileRows({ data: DATA, civilianRows: true,
      civilianData: { ...CIV, CIVILIAN_HULLS: [...CIV.CIVILIAN_HULLS.slice(1), bad] } }),
    { ok: false, reason: "INVALID_INPUT" }, "presentation = hull without selfPresented");
    assert.strictEqual(fp.buildFactionProfileRows({ data: DATA, civilianRows: true,
      civilianData: { ...CIV, CIVILIAN_HULLS: [...CIV.CIVILIAN_HULLS.slice(1), { ...bad, selfPresented: "yes" }] } })
      .ok, false);

    const p = { x: 0, y: 0, z: 0 };
    const viewer = [{ characterId: 1, position: p, inWarp: false }];
    const state = { shown: new Map([[11, 700]]), viewers: new Set([1]), nextAt: 1e12, approaching: new Map([[12, 801]]),
      retryAt: 1e12 };
    const base = { now: 1000, players: viewer, state, viewMeters: 1000, refreshMs: 30000, retryMs: 5000 };
    const plain = planBeams({ ...base, miners: [{ entityId: 11, position: p, beltId: BELT },
      { entityId: 12, position: p, beltId: BELT }] });
    assert.deepStrictEqual([plain.start, plain.stop], [[], []]);
    const moved = planBeams({ ...base, miners: [{ entityId: 11, position: p, beltId: BELT, rockId: 701 },
      { entityId: 12, position: p, beltId: BELT, rockId: 802 }] });
    assert.deepStrictEqual([moved.start, moved.stop], [[{ entityId: 11, beltId: BELT, rockId: 701 },
      { entityId: 12, beltId: BELT, rockId: 802 }], [{ entityId: 11, rockId: 700 }]]);
    const same = planBeams({ ...base, miners: [{ entityId: 11, position: p, beltId: BELT, rockId: 700 }] });
    assert.deepStrictEqual([same.start, same.stop], [[], []]);

    const rock = (itemID, x) => ({ kind: "asteroid", itemID, position: { x, y: 0, z: 0 }, radius: 100, beltID: BELT });
    const statics = [rock(901, 1000), rock(902, 90000), rock(903, 2000)];
    const fx = [];
    const sc = { staticEntities: statics, staticEntitiesByID: new Map(statics.map((e) => [e.itemID, e])),
      getEntityByID: (id) => (id === 5001 ? { itemID: 5001, position: p, mode: "STOP" } : null),
      broadcastSpecialFx: (...a) => fx.push(a) };
    const req = { stop: [], rockRangeMeters: 10000, maxFx: 10 };
    const aimed = mb.presentBeams(sc, { ...req, start: [{ entityId: 5001, beltId: BELT, rockId: 902 }] });
    assert.deepStrictEqual([aimed.started, aimed.preferredMissed], [[{ entityId: 5001, rockId: 902 }], []]);
    const missed = mb.presentBeams(sc, { ...req, start: [{ entityId: 5001, beltId: BELT, rockId: 999 }] });
    assert.deepStrictEqual([missed.started, missed.preferredMissed], [[{ entityId: 5001, rockId: 901 }], [999]]);
    const bare = mb.presentBeams(sc, { ...req, start: [{ entityId: 5001, beltId: BELT }] });
    assert.ok(!("preferredMissed" in bare) && bare.started[0].rockId === 901);
    assert.deepStrictEqual(mb.presentBeams(sc, { ...req, start: [{ entityId: 5001, rockId: 0 }] }),
      { ok: false, reason: "INVALID_INPUT" });
    sc.staticEntitiesByID.delete(903);
    assert.deepStrictEqual(mb.beltRocksOf(sc, BELT, 8).map((r) => r.itemId), [901, 902]);

    const loop = fs.readFileSync(path.join(SERVER_SRC, "space", "npc", "npcBehaviorLoop.js"), "utf8")
      .replace(/\r\n/g, "\n");
    assert.ok(/manualOrder\.type === "scripted"\) \{\n\s*scheduleNextThink\([^)]*\);\n\s*return;/.test(loop),
      "vendor fact: a scripted order only schedules the next think");
  });

  test("MF6 band hull rows: Covetor, Procurer, Hulk, Mackinaw and Rorqual self-presented, Porpoise as the diamond "
    + "Porpoise; all rows pass the validator only with bandFleetHulls, without it the rows are unchanged", () => {
    const civRows = (civ) => {
      const r = fp.buildFactionProfileRows({ data: DATA, includeFactions: false, civilianRows: true, civilianData: civ });
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      return r.rows.npcProfiles.filter((row) => row.profileID.startsWith(CIV.CIVILIAN_PROFILE_PREFIX));
    };
    const fleetRows = civRows(FLEET_CIV);
    const bandRows = civRows(BAND_CIV);
    assert.strictEqual(bandRows.length, CIV.CIVILIAN_HULLS.length + CIV.FLEET_HULLS.length + 6);
    assert.strictEqual(fleetRows.length, CIV.CIVILIAN_HULLS.length + CIV.FLEET_HULLS.length);
    const look = (key) => {
      const row = bandRows.find((r) => r.profileID === `lne_civ_${key}`);
      const hull = BAND_CIV.CIVILIAN_HULLS.find((h) => h.key === key);
      return [row.shipTypeID, row.presentationTypeID, hull.selfPresented === true, hull.roles.join(",")];
    };
    assert.deepStrictEqual(look("porpoise"), [42244, 90005, false, "FLEET_BOOST"]);
    assert.deepStrictEqual(look("rorqual"), [28352, 28352, true, "FLEET_BOOST"]);
    for (const [key, typeId] of [["covetor", 17476], ["procurer", 17480], ["hulk", 22544], ["mackinaw", 22548]]) {
      assert.deepStrictEqual(look(key), [typeId, typeId, true, "MINER"], key);
    }
    assert.deepStrictEqual(civRows(CIV.civilianDataOf({ fleetHulls: true, bandFleetHulls: false })), fleetRows);
    assert.strictEqual(CIV.civilianDataOf({ fleetHulls: true, bandFleetHulls: false }), FLEET_CIV);
    assert.ok(!civRows(CIV).some((r) => r.profileID === "lne_civ_porpoise"));
  });

  test("MF7 composition by band: lowsec Porpoise with lowsec barges, nullsec Rorqual or Porpoise by weight with "
    + "nullsec barges, an unknown band at spawn time falls back to the base lists and counts bandFallback", () => {
    const S = T({ bands: "highsec,lowsec,nullsec" });
    const fleet = F({ bandHullsEnabled: true, bargesMin: 3, bargesMax: 3 }, BAND_CIV);
    assert.deepStrictEqual(fleet.bandHulls.nullsec, { bargeHulls: ["hulk", "skiff"],
      boostHulls: ["rorqual", "porpoise"] });
    const spawned = (o) => {
      const h = harness({ settings: S, fleet, hulls: BAND_HULLS, ...o });
      h.step(0);
      h.step(0);
      return h;
    };
    const low = spawned({ secClass: "lowsec" });
    assert.deepStrictEqual(low.fleetSpecs().map((s) => s.profileId), ["lne_civ_porpoise", "lne_civ_procurer",
      "lne_civ_procurer", "lne_civ_procurer"]);
    const nul = spawned({ secClass: "nullsec" });
    assert.deepStrictEqual(nul.fleetSpecs().map((s) => s.profileId), ["lne_civ_rorqual", "lne_civ_hulk",
      "lne_civ_hulk", "lne_civ_hulk"]);
    assert.strictEqual(nul.mf().counters.bandFallback, 0);
    const lost = spawned({ secClass: "highsec", spawnBand: null });
    assert.deepStrictEqual(lost.fleetSpecs().map((s) => s.profileId), ["lne_civ_orca", "lne_civ_retriever",
      "lne_civ_retriever", "lne_civ_retriever"]);
    assert.strictEqual(lost.mf().counters.bandFallback, 1);

    const lists = compositionListsOf(fleet, "nullsec");
    const rng = createRng(11).nextFloat;
    let porpoise = 0;
    const N = 300;
    for (let i = 0; i < N; i += 1) {
      const c = planComposition({ F: fleet, hulls: BAND_HULLS, room: 10, rng, lists });
      assert.ok(c.ok && c.barges.every((b) => b.key === "hulk" || b.key === "skiff"));
      if (c.boost.key === "porpoise") porpoise += 1;
    }
    assert.ok(porpoise > N * 0.55 && porpoise < N * 0.78, String(porpoise));
    assert.deepStrictEqual(planComposition({ F: fleet, hulls: BAND_HULLS.filter((h) => h.key !== "rorqual"
      && h.key !== "porpoise"), room: 10, rng, lists }), { ok: false, reason: "NO_HULL" });
    assert.strictEqual(planComposition({ F: fleet, hulls: BAND_HULLS.filter((h) => h.key !== "rorqual"), room: 10,
      rng, lists }).boost.key, "porpoise");
  });

  test("MF8 an invalid band list turns off only the band table: bandHulls null with the detail, a config warning, "
    + "the fleet spawns from the base lists", () => {
    const fleet = F({ bandHullsEnabled: true, bargeHullsLowsec: "hulk,nope", bargesMin: 2, bargesMax: 2 }, BAND_CIV);
    assert.strictEqual(fleet.bandHulls, null);
    assert.ok(fleet.bandHullsInvalid.includes("bargeHullsLowsec:nope"), fleet.bandHullsInvalid);
    const h = harness({ settings: T({ bands: "highsec,lowsec,nullsec" }), fleet, hulls: BAND_HULLS,
      secClass: "lowsec" });
    h.step(0);
    h.step(0);
    assert.deepStrictEqual(h.fleetSpecs().map((s) => s.profileId), ["lne_civ_orca", "lne_civ_retriever",
      "lne_civ_retriever"]);
    assert.strictEqual(h.mf().counters.bandFallback, 0);
    const warnings = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_ENABLED: "1",
      EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_BAND_HULLS_ENABLED: "1",
      EVEJS_LNE_HIGHSEC_LIFE_TRAFFIC_MINING_FLEET_BARGE_HULLS_LOWSEC: "hulk,nope" } }).warnings.join("\n");
    assert.ok(warnings.includes("invalid band hull settings (bargeHullsLowsec:nope) - the fleet uses bargeHulls"),
      warnings);
  });

  test("MF9 bandHullsEnabled off bit for bit: the settings, spawn calls and RNG state equal a fleet without the "
    + "band keys", () => {
    const sub1 = { ...BASE.miningFleet, spawnPermille: 1000 };
    for (const k of ["bandHullsEnabled", "bargeHullsHighsec", "boostHullsHighsec", "bargeHullsLowsec",
      "boostHullsLowsec", "bargeHullsNullsec", "boostHullsNullsec"]) delete sub1[k];
    const old = miningFleetSettingsOf({ highsecLife: { traffic: { miningFleet: { ...sub1, enabled: true } } } },
      FLEET_CIV.CIVILIAN_HULLS);
    assert.ok(old.ok);
    const now = F({ spawnPermille: 1000 });
    assert.deepStrictEqual(now, old.settings);
    assert.strictEqual(now.bandHulls, null);
    const run = (fleet) => {
      const rng = createRng(7).nextFloat;
      const h = harness({ settings: T({ minerEnabled: true, minerPermille: 500 }), fleet, wanted: 45, rng });
      for (let i = 0; i < 4; i += 1) h.step(i === 0 ? 0 : fleet.checkIntervalMs);
      return { spawns: h.calls.filter(([n]) => n === "spawnCivilian"), next: rng(), counters: h.mf().counters };
    };
    const a = run(old.settings);
    const b = run(now);
    assert.deepStrictEqual(b.spawns, a.spawns);
    assert.strictEqual(b.next, a.next);
    assert.ok(a.spawns.some(([, s]) => s.includes("lne_civ_orca")), "the fleet spawned");
    assert.strictEqual(b.counters.bandFallback, 0);
    let draws = 0;
    const counted = () => {
      draws += 1;
      return 0.5;
    };
    const c = planComposition({ F: now, hulls: HULLS, room: 10, rng: counted });
    assert.deepStrictEqual([c.boost.key, draws], ["orca", 1 + c.barges.length], "one draw per barge plus the count");
  });
};
