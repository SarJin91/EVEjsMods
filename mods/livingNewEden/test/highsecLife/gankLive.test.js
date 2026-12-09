"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { gankSettingsOf } = require("../../lib/highsecLife/schema");
const { planGank } = require("../../lib/highsecLife/gank/plan");
const { createGank, V2_FIELD_PREFIX, v2Key } = require("../../lib/highsecLife/gank/service");
const { slotNameOf } = require("../../lib/highsecLife/gank/gangs");
const { gangCorpSpecOf, tickerOf, GANKER_OWNER_KIND } = require("../../lib/highsecLife/gank/corps");
const { CONCORD, liveStep, playerCandidatesOf, liveCrewOf } = require("../../lib/highsecLife/gank/liveStep");
const { createGankRepository } = require("../../lib/highsecLife/gank/repository");
const { startWrecks } = require("../../lib/world/wrecks");
const { MIGRATIONS, validateMigrations } = require("../../lib/persistence/migrations");
const { TABLE_POLICY } = require("../../lib/persistence/worldReset");
const { OWNER_KINDS, OWNER_PREFIXES } = require("../../lib/virtualCorps/schema");
const civilianHulls = require("../../lib/adapter/data/civilianLiveProfiles");
const { createViewRegistry } = require("../../lib/observer/views");
const { createRng } = require("../../lib/util/rng");
const H = require("../battle/settlement.test").harness;

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SYS = 30002768;
const FLAT = Object.freeze(Array.from({ length: 24 }, () => 1000));
const SEED = 424242;
const CORP = 98000001;
const PLAYER = Object.freeze({ characterId: 90000001, entityId: 1000001, position: { x: 0, y: 0, z: 0 },
  inWarp: false, cloaked: false, capsule: false, typeId: 20185, groupId: 513 });
const WRECKS = Object.freeze({ enabled: true, fieldTtlMs: 604800000, decayFloor: 0.25, maxFieldsPerSystem: 3,
  maxFieldsGlobal: 2000, minShipsLost: 1, maxCompositionEntries: 64, salvageYieldFactor: 1, lootYieldFactor: 1 });
const OBSERVER = Object.freeze({ galaxyEnabled: false, galaxyWrecksEnabled: false, galaxyWrecksMaxSystems: 1000,
  galaxyWrecksMaxLines: 6, galaxyWrecksRefreshMs: 60000, galaxyWrecksTierMediumUnits: 50,
  galaxyWrecksTierLargeUnits: 400 });

function G(over) {
  const base = resolveConfig({ modDir: MOD_DIR, env: {} }).config.highsecLife.gank;
  const r = gankSettingsOf({ highsecLife: { gank: { ...base, enabled: true, chancePermille: 1000,
    systemIds: String(SYS), fieldTtlMs: 3600000, v2Enabled: true, liveEnabled: true, liveTargetPlayers: true,
    livePlayerPermille: 1000, ...(over || {}) } } });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

const facts = (over) => ({ sceneLoaded: true, victimAlive: true, victimInCapsule: false, gankersAlive: [11, 12],
  victimPosition: { x: 0, y: 0, z: 0 }, lead: { x: 1, y: 0, z: 0 }, ...(over || {}) });
const gankOf = (over) => ({ victimKind: "PILOT", victimEntityId: 7, concord: CONCORD.WAIT, concordAt: 1000,
  leaveAt: 0, deadlineAt: 100000, settled: false, ...(over || {}) });
const L = Object.freeze({ leaveMs: 500 });
const LOGS = [];
const types = (r) => r.actions.map((a) => (a.type === "settle" ? `settle:${a.outcome}` : a.type));

const withLiveStore = (driver, fn) => H.withStore(driver, fn);

function bootWrecks(env, shared) {
  const config = { ...H.CONFIG, modules: { ...H.CONFIG.modules, world: { enabled: true } }, wrecks: { ...WRECKS },
    observer: { ...OBSERVER } };
  const r = startWrecks({ config, persistence: { ok: true, store: env.store, journal: env.journal },
    clock: shared.clock, scheduler: env.scheduler, views: createViewRegistry(), nowMs: () => 0 });
  assert.ok(r.ok, JSON.stringify(r));
  return r.wrecks;
}

function fakeScene(opts) {
  const calls = { spawn: [], attack: [], warp: [], despawn: [] };
  const alive = new Set();
  let next = 5000;
  const scene = {
    calls,
    alive,
    readShips: (sys, ids) => ({ ok: true, sceneLoaded: true,
      live: ids.filter((id) => alive.has(id)).map((entityId) => ({ entityId, position: { x: 1, y: 0, z: 0 },
        inWarp: false })), gone: ids.filter((id) => !alive.has(id)) }),
    readPlayers: () => ({ ok: true, ships: opts.players() }),
    readNodes: () => ({ ok: true, gates: [{ itemId: 1, position: { x: 9, y: 9, z: 9 }, radius: 1 }], stations: [],
      belts: [] }),
    despawn: (sys, ids) => {
      calls.despawn.push(ids.slice());
      for (const id of ids) alive.delete(id);
      return { ok: true };
    },
    spawnGankers: (sys, spec) => {
      calls.spawn.push(spec);
      if (opts.spawnRefusal) return { ok: false, reason: opts.spawnRefusal, leftover: [] };
      const ids = [];
      for (let i = 0; i < spec.count; i += 1) {
        next += 1;
        ids.push(next);
        alive.add(next);
      }
      return { ok: true, entityIds: ids };
    },
    orderGankAttack: (sys, attackers, targets) => calls.attack.push([attackers.slice(), targets.slice()]),
    warpGankers: (sys, ids, point) => calls.warp.push([ids.slice(), point]),
    armPilotTarget: () => ({ ok: true, borrowed: [] }),
    disarmPilotTarget: () => ({ ok: true }),
  };
  return scene;
}

const fakeTraffic = () => ({ gankVictimsIn: () => [], holdForGank: () => ({ ok: true }),
  gankHoldState: () => ({ state: "NONE" }), releaseGankHold: () => ({ ok: true }) });

function fakeVc(state) {
  const ensured = [];
  return { ensured, getOwnerIdentity: (kind, id) => (state === "LINKED"
    ? { ok: true, state, corporationId: CORP + id - 1, ceoCharacterId: 1 } : { ok: true, state }),
  ensureOwnerIdentity: (spec) => ensured.push(spec) > 0 && { ok: true, queued: true } };
}

function liveService(S, env, wrecks, extra) {
  const made = createGank({ settings: S, worldSeed: SEED, hourCurvePermille: FLAT,
    describeSystem: () => ({ secClass: "highsec" }), empireFactionOf: () => ({ ok: true, factionId: 500001 }),
    getWrecks: () => wrecks, onRumour: () => true, nowMs: () => 0,
    getPopulation: () => ({ getStatus: () => ({ state: "running" }), gankCandidatesIn: () => [] }),
    getStore: () => env.store, systemSecMilliOf: () => 500, getJournal: () => env.journal,
    concordResponseDelayMs: () => ({ ok: true, ms: 19000 }), civilianHulls,
    getPresence: () => ({ isObserved: () => true }), getTraffic: fakeTraffic,
    logger: { log: (line) => LOGS.push(line) },
    homeStations: () => [{ stationId: 60000001, corporationId: 1000001, systemId: SYS }],
    bloodlinesOf: () => [1, 2], getSystem: () => ({ constellationId: 20000001, regionId: 10000001 }),
    ...extra });
  assert.ok(made.ok, JSON.stringify(made));
  assert.strictEqual(typeof made.gank.runLivePass, "function", JSON.stringify(made.gank.getStatus().liveError));
  return made.gank;
}

function insertGang(env, gangId) {
  const repo = createGankRepository();
  env.tx((db) => {
    const r = repo.insertGangInTx(db, { gang_id: gangId, name: `Gang ${gangId}`, base_system_id: SYS,
      empire_faction_id: 500001, sec_milli: 0, sec_at: 0, standing_milli: 0, ganks: 0, kills: 0, state: "ACTIVE",
      retired_at: null, created_at: 0, updated_at: 0 });
    assert.ok(r.ok, JSON.stringify(r));
    return r;
  });
}

const liveRows = (env) => env.tx((db) => db.prepare("SELECT * FROM hs_gank_live ORDER BY gank_key").all());

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  test("GL1 liveStep (pure): attack while waiting, CONCORD at concordAt, warp out after the fight, one settle per "
    + "kill, player without a capsule escapes, unloaded scene aborts, deadline settles; player candidates", () => {
    assert.deepStrictEqual(types(liveStep(gankOf(), facts(), 0, L)), ["attack"]);
    assert.deepStrictEqual(types(liveStep(gankOf(), facts(), 1000, L)), ["spawnConcord", "attack"]);
    const fight = liveStep(gankOf({ concord: CONCORD.FIGHT, leaveAt: 2000 }), facts(), 2000, L);
    assert.deepStrictEqual([types(fight), fight.next.concord, fight.next.leaveAt], [["warpOut"], "LEAVE", 2500]);
    assert.deepStrictEqual(types(liveStep(gankOf({ concord: CONCORD.FIGHT, leaveAt: 3000 }), facts(), 2000, L)),
      ["concordAttack"]);
    const killed = liveStep(gankOf(), facts({ victimAlive: false }), 10, L);
    assert.deepStrictEqual(types(killed), ["settle:VICTIM_KILLED"]);
    assert.deepStrictEqual(types(liveStep(killed.next, facts({ victimAlive: false }), 20, L)), []);
    assert.deepStrictEqual(types(liveStep(gankOf({ victimKind: "PLAYER" }), facts({ victimAlive: false }), 10, L)),
      ["settle:VICTIM_ESCAPED"]);
    assert.deepStrictEqual(types(liveStep(gankOf({ victimKind: "PLAYER" }),
      facts({ victimAlive: false, victimInCapsule: true }), 10, L)), ["settle:VICTIM_KILLED"]);
    assert.deepStrictEqual(types(liveStep(gankOf(), { sceneLoaded: false }, 10, L)), ["abort", "end"]);
    assert.deepStrictEqual(types(liveStep(gankOf({ settled: true }), { sceneLoaded: false }, 10, L)), ["end"]);
    assert.deepStrictEqual(types(liveStep(gankOf(), facts(), 100000, L)), ["settle:VICTIM_SURVIVED", "end"]);
    assert.deepStrictEqual(types(liveStep(gankOf({ concord: CONCORD.LEAVE, leaveAt: 50 }), facts(), 60, L)),
      ["settle:VICTIM_SURVIVED", "end"]);
    assert.deepStrictEqual(types(liveStep(gankOf(), facts({ gankersAlive: [] }), 10, L)),
      ["settle:VICTIM_SURVIVED", "end"]);

    const groups = new Set([513, 902]);
    const players = [{ ...PLAYER, characterId: 3 }, { ...PLAYER, characterId: 2, groupId: 25 },
      { ...PLAYER, characterId: 4, capsule: true }, { ...PLAYER, characterId: 5, inWarp: true },
      { ...PLAYER, characterId: 6, cloaked: true }, { ...PLAYER, characterId: 1 }, { ...PLAYER, characterId: 7 }];
    assert.deepStrictEqual(playerCandidatesOf(players, groups, (id) => id === 7).map((p) => p.characterId), [1, 3]);
    const crew = { gankersFreighterMin: 10, gankersFreighterMax: 14, gankersHaulerMin: 2, gankersHaulerMax: 3,
      maxLiveGankers: 8 };
    assert.strictEqual(liveCrewOf("FREIGHTER", createRng(1), crew), 8);
    assert.ok([2, 3].includes(liveCrewOf("INDUSTRIAL", createRng(1), crew)));
  });

  test("GL6 probe consumers: every game symbol of the CONCORD spawn names the live gank consumer", () => {
    const { GAME_MODULES } = require("../../lib/adapter/gameModules");
    const { PATHS } = require("../../lib/adapter/concordResponse");
    const has = (p, name) => GAME_MODULES.some((e) => e.path === p
      && e.symbols.some((s) => s.name === name && s.consumers.includes("highsecLife.gankLive")));
    for (const [p, name] of [[PATHS.npcRuntime, "spawnGroupInSystem"], [PATHS.entityConstants, "ENTITY_TYPE"],
      [PATHS.runtime, "isSolarSystemSceneLoaded"], ["space/worldData", "getSolarSystemByID"],
      ["services/security/crimewatchState", "getConcordResponseDelayMsForSystem"],
      ["space/npc/nativeNpcService", "spawnNativeNpcEntityInSystem"], ["space/npc/npcService", "setBehaviorOverrides"],
      ["space/npc/npcService", "issueManualOrder"], ["space/npc/npcService", "wakeNpcController"],
      ["space/npc/npcService", "destroyNpcControllerByEntityID"], ["space/npc/npcRuntime", "warpToPoint"]]) {
      assert.ok(has(p, name), `${p}.${name}`);
    }
    const { probeModules } = require("../../lib/adapter/probe");
    const entry = GAME_MODULES.find((e) => e.path === PATHS.entityConstants);
    const exportsObject = {};
    for (const s of entry.symbols) {
      if (s.name === "ENTITY_TYPE") continue;
      const type = s.valueType || "function";
      exportsObject[s.name] = type === "function" ? () => {} : type === "object" ? {} : type === "number" ? 1 : "x";
    }
    const report = probeModules([entry], { load: () => ({ ok: true, exports: exportsObject }) });
    assert.strictEqual(report.disabledModules["highsecLife.gankLive"], `drift:${PATHS.entityConstants}.ENTITY_TYPE`);
  });

  test("GL5 gang corporation facts (pure): stable distinct slot names, tickers, corporation spec, ganker owner "
    + "kind and hull row", () => {
    const names = Array.from({ length: 16 }, (_, i) => slotNameOf(SEED, i + 1));
    assert.strictEqual(new Set(names).size, 16);
    assert.deepStrictEqual(names, Array.from({ length: 16 }, (_, i) => slotNameOf(SEED, i + 1)));
    assert.deepStrictEqual([slotNameOf(SEED, 0), slotNameOf(SEED, 1.5)], [null, null]);
    for (let s = 1; s <= 64; s += 1) {
      const t = tickerOf(slotNameOf(SEED, s), s);
      assert.ok(/^[A-Z0-9]{2,5}$/.test(t), t);
    }
    const p = { slot: 3, slots: 16, worldSeed: SEED, stations: [{ stationId: 60000001, corporationId: 1000001,
      systemId: SYS }], getSystem: () => ({ constellationId: 20000001, regionId: 10000001 }),
    bloodlineIds: [1, 2, 3], securityRating: 0 };
    const spec = gangCorpSpecOf(p);
    assert.ok(spec.ok, JSON.stringify(spec));
    assert.deepStrictEqual([spec.spec.ownerKind, spec.spec.ownerId, spec.spec.members, spec.spec.stationId,
      spec.spec.corporation.name], [GANKER_OWNER_KIND, 3, 1, 60000001, slotNameOf(SEED, 3)]);
    assert.deepStrictEqual(gangCorpSpecOf(p), spec);
    assert.deepStrictEqual([gangCorpSpecOf({ ...p, stations: [] }).reason,
      gangCorpSpecOf({ ...p, bloodlineIds: [] }).reason, gangCorpSpecOf({ ...p, getSystem: () => null }).reason,
      gangCorpSpecOf({ ...p, slot: 17 }).reason], ["NO_STATION", "NO_BLOODLINES", "NO_SYSTEM", "INVALID_INPUT"]);
    assert.deepStrictEqual([OWNER_KINDS.GANKER, OWNER_PREFIXES.ganker], ["ganker", "g"]);
    assert.ok(validateMigrations(MIGRATIONS).ok);
    const m = MIGRATIONS.find((x) => x.name === "highsec-gank-live");
    assert.deepStrictEqual([m && m.version, MIGRATIONS.indexOf(m) + 1], [135, 135]);
    assert.strictEqual(TABLE_POLICY.hs_gank_live, "WIPE");
    const row = civilianHulls.GANKER_HULLS.find((r) => r.key === "ganker_catalyst");
    assert.ok(row && row.roles.includes("GANKER"));
    assert.strictEqual(typeof civilianHulls.civilianProfileId("ganker_catalyst"), "string");
  });

  needsDriver("GL4 live gank on a player: slot and LINKED corporation, spawn with identity, claim, attack, refused "
    + "CONCORD warps out, settle once; same bucket again -> duplicate; virtual field of the key -> duplicate; old "
    + "OPEN row -> STALE", () => withLiveStore(driver, async (reopen) => {
    const shared = H.sharedOf();
    const env = H.boot(reopen(), shared);
    const wrecks = bootWrecks(env, shared);
    insertGang(env, 1);
    const S = G();
    const bucket = Math.floor(shared.clock.now() / S.bucketMs) + 1;
    const plan = planGank(SYS, bucket, SEED, FLAT, S);
    const scene = fakeScene({ players: () => [PLAYER] });
    const concord = [];
    const extra = { getTrafficScene: () => scene, getVirtualCorps: () => fakeVc("LINKED"),
      spawnConcordAgainst: (...a) => concord.push(a) > 0 && { ok: false, reason: "NO_CONCORD" } };
    const gank = liveService(S, env, wrecks, extra);
    const t0 = plan.at;
    gank.runPass(t0);
    assert.strictEqual(gank.getStatus().counters.livePending, 1);
    gank.runLivePass(t0);
    assert.strictEqual(scene.calls.spawn.length, 1);
    const spec = scene.calls.spawn[0];
    assert.deepStrictEqual([spec.identity.corporationId, spec.identity.ownerMode, spec.anchorEntityId],
      [CORP, "npcOwner", PLAYER.entityId]);
    assert.ok(spec.count >= 1 && spec.count <= S.maxLiveGankers, String(spec.count));
    let rows = liveRows(env);
    assert.deepStrictEqual(rows.map((r) => [r.gank_key, r.state, r.victim_kind, Number(r.victim_character_id),
      r.victim_class]), [[v2Key(SYS, bucket), "OPEN", "PLAYER", PLAYER.characterId, "FREIGHTER"]]);
    const gangRow = env.tx((db) => db.prepare("SELECT ganks, kills, corp_slot FROM hs_gank_gangs").get());
    assert.deepStrictEqual([Number(gangRow.ganks), Number(gangRow.kills), Number(gangRow.corp_slot)], [1, 0, 1]);
    assert.deepStrictEqual(scene.calls.attack[0][1], [PLAYER.entityId]);
    let c = gank.getStatus().counters;
    assert.deepStrictEqual([c.liveOpened, c.livePlayerTargets, c.liveGangSlotAssigned], [1, 1, 1]);

    gank.runLivePass(t0 + 20000);
    assert.strictEqual(concord.length, 1);
    assert.strictEqual(scene.calls.warp.length, 1);
    assert.strictEqual(gank.getStatus().counters.liveConcordRefused, 1);
    gank.runLivePass(t0 + 20000 + S.leaveMs);
    rows = liveRows(env);
    assert.deepStrictEqual([rows[0].state, rows[0].outcome], ["SETTLED", "VICTIM_SURVIVED"], LOGS.join("\n"));
    assert.strictEqual(scene.alive.size, 0, "gankers despawned");
    assert.strictEqual(env.tx((db) => db.prepare("SELECT COUNT(*) AS n FROM hs_gank_events").get()).n, 0);
    c = gank.getStatus().counters;
    assert.strictEqual(c["liveSettled.VICTIM_SURVIVED"], 1);
    assert.strictEqual(gank.getStatus().live.active, 0);

    const again = liveService(S, env, wrecks, extra);
    again.runPass(t0 + 1);
    again.runLivePass(t0 + 1);
    assert.strictEqual(again.getStatus().counters.liveDuplicate, 1);
    assert.strictEqual(scene.calls.spawn.length, 1, "no spawn for a settled key");
    assert.strictEqual(scene.alive.size, 0);
    const field = wrecks.placeGankFieldWith({ key: v2Key(SYS, bucket), payload: { systemId: SYS, bucket, at: plan.at,
      v: 2 }, systemId: SYS, bucket, at: plan.at, factionId: 500001, fieldIdPrefix: V2_FIELD_PREFIX,
    blockFieldId: `wf:hg:${SYS}:${bucket}`, victim: null, gankers: { hullGroup: "frigate", typeId: 16240, count: 2 },
    ttlMs: 3600000 }, () => ({ ok: true }));
    assert.deepStrictEqual([field.ok, field.duplicate], [true, true]);

    const repo = createGankRepository();
    env.tx((db) => repo.insertLiveInTx(db, { gank_key: v2Key(SYS, bucket + 1), system_id: SYS, bucket: bucket + 1,
      at: 0, gang_id: 1, victim_kind: "PLAYER", victim_pilot_id: null, victim_identity_key: null,
      victim_character_id: 90000002, victim_type_id: 20185, victim_class: "FREIGHTER", escorts: 0, gankers: 2,
      value_isk: 0, opened_at: 0, deadline_at: S.liveMaxMs }));
    again.runLivePass(t0 + 2 + S.liveRecoverIntervalMs);
    rows = liveRows(env);
    const stale = rows.find((r) => r.gank_key === v2Key(SYS, bucket + 1));
    assert.deepStrictEqual([stale.state, stale.end_reason], ["ABORTED", "STALE"]);
    assert.strictEqual(again.getStatus().counters.liveRecovered, 1);
  }));

  needsDriver("GL2 live gank on a population pilot: hold, arm, claim; traffic reports KILLED -> one settle, one "
    + "LIVE event row, one kill on the gang; the pilot hold is released", () => withLiveStore(driver, async (reopen) => {
    const shared = H.sharedOf();
    const env = H.boot(reopen(), shared);
    const wrecks = bootWrecks(env, shared);
    insertGang(env, 1);
    const S = G({ liveTargetPlayers: false });
    const bucket = Math.floor(shared.clock.now() / S.bucketMs) + 1;
    const plan = planGank(SYS, bucket, SEED, FLAT, S);
    const scene = fakeScene({ players: () => [] });
    const VICTIM = 2000001;
    scene.alive.add(VICTIM);
    const holds = new Map();
    const released = [];
    const traffic = { gankVictimsIn: () => [{ entityId: VICTIM, pilotId: 9001, profileId: "p" }],
      holdForGank: (id) => holds.set(id, { state: "HELD" }) && { ok: true },
      gankHoldState: (id) => holds.get(id) || { state: "NONE" },
      releaseGankHold: (id) => released.push(id) > 0 && holds.delete(id) && { ok: true } };
    const views = [];
    const population = { getStatus: () => ({ state: "running" }), gankCandidatesIn: () => [],
      liveGankViewOf: (pilotId, systemId, opts) => views.push([pilotId, systemId, opts.factionId]) > 0
        && { ok: true, view: { pilotId, seq: 4, identityKey: 77, shipTypeId: 648, hullClass: "INDUSTRIAL", escorts: 0,
          standing: 0 } } };
    const gank = liveService(S, env, wrecks, { getTrafficScene: () => scene, getVirtualCorps: () => fakeVc("LINKED"),
      getTraffic: () => traffic, getPopulation: () => population,
      spawnConcordAgainst: () => ({ ok: true, entityIds: [7001] }) });
    gank.runPass(plan.at);
    gank.runLivePass(plan.at);
    assert.deepStrictEqual(views[0], [9001, SYS, 500001]);
    assert.deepStrictEqual(holds.get(VICTIM), { state: "HELD" });
    let rows = liveRows(env);
    assert.deepStrictEqual(rows.map((r) => [r.state, r.victim_kind, Number(r.victim_pilot_id),
      Number(r.victim_identity_key)]), [["OPEN", "PILOT", 9001, 77]]);
    holds.set(VICTIM, { state: "ENDED", outcome: "KILLED" });
    scene.alive.delete(VICTIM);
    gank.runLivePass(plan.at + 1000);
    gank.runLivePass(plan.at + 2000);
    rows = liveRows(env);
    assert.deepStrictEqual([rows[0].state, rows[0].outcome], ["SETTLED", "VICTIM_KILLED"], LOGS.join("\n"));
    const ev = env.tx((db) => db.prepare("SELECT mode, outcome, field_id FROM hs_gank_events").all());
    assert.deepStrictEqual(ev.map((e) => [e.mode, e.outcome, e.field_id]), [["LIVE", "VICTIM_KILLED", null]]);
    const g = env.tx((db) => db.prepare("SELECT ganks, kills FROM hs_gank_gangs").get());
    assert.deepStrictEqual([Number(g.ganks), Number(g.kills)], [1, 1]);
    assert.strictEqual(gank.getStatus().counters["liveSettled.VICTIM_KILLED"], 1);
  }));

  needsDriver("GL4 fallback: identity refused by the adapter keeps the gank pending, a gang without a LINKED "
    + "corporation never spawns, after liveWaitMs the bucket settles VIRTUAL with the same key; live off -> no "
    + "live API", () => withLiveStore(driver, async (reopen) => {
    const shared = H.sharedOf();
    const env = H.boot(reopen(), shared);
    const wrecks = bootWrecks(env, shared);
    insertGang(env, 1);
    const S = G();
    const bucket = Math.floor(shared.clock.now() / S.bucketMs) + 1;
    const plan = planGank(SYS, bucket, SEED, FLAT, S);
    const refused = fakeScene({ players: () => [PLAYER], spawnRefusal: "GANKER_IDENTITY" });
    const first = liveService(S, env, wrecks, { getTrafficScene: () => refused,
      getVirtualCorps: () => fakeVc("LINKED") });
    first.runPass(plan.at);
    first.runLivePass(plan.at);
    assert.strictEqual(first.getStatus().counters["liveSpawnRefused.GANKER_IDENTITY"], 1);
    assert.strictEqual(first.getStatus().live.pending, 1);
    assert.deepStrictEqual(liveRows(env), []);
    first.stop();

    const scene = fakeScene({ players: () => [PLAYER] });
    const vc = fakeVc("PENDING");
    const gank = liveService(S, env, wrecks, { getTrafficScene: () => scene, getVirtualCorps: () => vc });
    gank.runPass(plan.at + 1);
    gank.runLivePass(plan.at + 1);
    gank.runLivePass(plan.at + 2);
    assert.strictEqual(scene.calls.spawn.length, 0);
    assert.strictEqual(vc.ensured.length, 1);
    assert.strictEqual(vc.ensured[0].ownerKind, "ganker");
    assert.strictEqual(gank.getStatus().counters.liveNoGangCorp, 1);
    gank.runLivePass(plan.at + 1 + S.liveWaitMs);
    const c = gank.getStatus().counters;
    assert.strictEqual(c.liveFallbackVirtual, 1);
    assert.strictEqual(c.noVictim, 1, "virtual path ran on the same bucket");
    assert.strictEqual(gank.getStatus().live.pending, 0);

    const off = createGank({ settings: G({ liveEnabled: false }), worldSeed: SEED, hourCurvePermille: FLAT,
      describeSystem: () => ({ secClass: "highsec" }), empireFactionOf: () => ({ ok: true, factionId: 500001 }),
      getWrecks: () => wrecks, onRumour: () => true, nowMs: () => 0, getStore: () => env.store,
      getPopulation: () => null, systemSecMilliOf: () => 500, civilianHulls });
    assert.ok(off.ok, JSON.stringify(off));
    assert.strictEqual(off.gank.runLivePass, undefined);
    assert.strictEqual(off.gank.getStatus().live, undefined);
  }));

  needsDriver("GL3 no spawn before the claim: key already in the journal after a restart -> duplicate with zero "
    + "spawns; player on cooldown -> zero spawns, the bucket settles VIRTUAL; effect refusal -> VIRTUAL fallback; "
    + "retryable fallback stays pending", () => withLiveStore(driver, async (reopen) => {
    const shared = H.sharedOf();
    const env = H.boot(reopen(), shared);
    const wrecks = bootWrecks(env, shared);
    insertGang(env, 1);
    const S = G();
    const base = Math.floor(shared.clock.now() / S.bucketMs) + 1;
    const fieldOf = (bucket, at) => wrecks.placeGankFieldWith({ key: v2Key(SYS, bucket), payload: { systemId: SYS,
      bucket, at, v: 2 }, systemId: SYS, bucket, at, factionId: 500001, fieldIdPrefix: V2_FIELD_PREFIX,
    blockFieldId: `wf:hg:${SYS}:${bucket}`, victim: null, gankers: { hullGroup: "frigate", typeId: 16240, count: 2 },
    ttlMs: 3600000 }, () => ({ ok: true }));

    const p1 = planGank(SYS, base, SEED, FLAT, S);
    assert.strictEqual(fieldOf(base, p1.at).ok, true);
    const scene = fakeScene({ players: () => [PLAYER] });
    const restarted = liveService(S, env, wrecks, { getTrafficScene: () => scene,
      getVirtualCorps: () => fakeVc("LINKED") });
    restarted.runPass(p1.at);
    restarted.runLivePass(p1.at);
    let c = restarted.getStatus().counters;
    assert.deepStrictEqual([c.livePending, c.liveDuplicate, scene.calls.spawn.length,
      restarted.getStatus().live.pending], [1, 1, 0, 0]);
    assert.deepStrictEqual(liveRows(env), []);

    const p2 = planGank(SYS, base + 1, SEED, FLAT, S);
    const repo = createGankRepository();
    env.tx((db) => repo.insertLiveInTx(db, { gank_key: "hsgank2:1:1", system_id: 1, bucket: 1, at: 0, gang_id: 1,
      victim_kind: "PLAYER", victim_pilot_id: null, victim_identity_key: null,
      victim_character_id: PLAYER.characterId, victim_type_id: 20185, victim_class: "FREIGHTER", escorts: 0,
      gankers: 2, value_isk: 0, opened_at: p2.at - 1, deadline_at: p2.at + S.liveMaxMs }));
    const cooled = liveService(S, env, wrecks, { getTrafficScene: () => scene,
      getVirtualCorps: () => fakeVc("LINKED") });
    cooled.runPass(p2.at);
    cooled.runLivePass(p2.at);
    assert.strictEqual(scene.calls.spawn.length, 0, "player on cooldown is not a target");
    assert.strictEqual(cooled.getStatus().live.pending, 1);
    cooled.runLivePass(p2.at + S.liveWaitMs);
    c = cooled.getStatus().counters;
    assert.deepStrictEqual([c.liveFallbackVirtual, c.noVictim, scene.calls.spawn.length], [1, 1, 0]);

    const p3 = planGank(SYS, base + 2, SEED, FLAT, S);
    const refusing = { ...wrecks, claimGankKeyWith: () => ({ ok: false, reason: "APPLY_FAILED", stage: "effect" }) };
    const other = fakeScene({ players: () => [{ ...PLAYER, characterId: 90000003 }] });
    const refused = liveService(S, env, refusing, { getTrafficScene: () => other,
      getVirtualCorps: () => fakeVc("LINKED") });
    refused.runPass(p3.at);
    refused.runLivePass(p3.at);
    c = refused.getStatus().counters;
    assert.deepStrictEqual([c["liveClaimRefused.OTHER"], c.liveFallbackVirtual, refused.getStatus().live.pending,
      other.alive.size], [1, 1, 0, 0]);

    const p4 = planGank(SYS, base + 3, SEED, FLAT, S);
    let busy = true;
    const flaky = { ...wrecks, placeGankFieldWith: (...a) => {
      if (busy) {
        busy = false;
        return { ok: false, reason: "BUSY", stage: "tx" };
      }
      return wrecks.placeGankFieldWith(...a);
    } };
    const pop = { getStatus: () => ({ state: "running" }), killVirtual: () => ({ ok: true, applied: true }),
      gankCandidatesIn: () => [{ pilotId: 9001, seq: 1, identityKey: 0, shipTypeId: 648, hullClass: "INDUSTRIAL",
        escorts: 0, standing: 0 }] };
    const retry = liveService(S, env, flaky, { getTrafficScene: () => fakeScene({ players: () => [] }),
      getVirtualCorps: () => fakeVc("PENDING"), getPopulation: () => pop });
    retry.runPass(p4.at);
    retry.runLivePass(p4.at + S.liveWaitMs);
    assert.deepStrictEqual([retry.getStatus().live.pending, retry.getStatus().counters.liveFallbackVirtual], [1, 0]);
    retry.runLivePass(p4.at + S.liveWaitMs + 1);
    c = retry.getStatus().counters;
    assert.deepStrictEqual([retry.getStatus().live.pending, c.liveFallbackVirtual, c.created], [0, 1, 1],
      LOGS.join("\n"));
  }));
};
