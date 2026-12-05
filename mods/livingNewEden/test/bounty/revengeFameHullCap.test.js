"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const RV = require("../../lib/bounty/revenge");
const RR = require("../../lib/bounty/revengeRepository");
const { parseHullCaps, applyHullCap } = require("../../lib/bounty/hullCaps");
const { TYPES } = require("../../lib/battle/data/strengthCatalog");
const { LEVELS } = require("../../lib/bounty/data/levels");
const { createJournal } = require("../../lib/persistence/journal");
const { loadDriver, withStore } = require("../notices/storeHelper");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = 1760000000000;
const C1 = 90000001;
const GURISTAS = 500010;
const SYS = 4;
const RIFTER = 587;
const FRIGATE_GROUP = 25;
const RANK = ["frigate", "destroyer", "cruiser", "battlecruiser", "battleship"];

function cfg() {
  const r = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() }, settings: {}, envFile: {} });
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  return r.config;
}

function line() {
  return {
    getSystem: (id) => (Number.isInteger(id) && id >= 1 && id <= 10 ? { id, secClass: "nullsec", regionId: 10000001,
      constellationId: 20000001 } : null),
    getNeighbors: (id) => [id - 1, id + 1].filter((n) => n >= 1 && n <= 10),
    getSystemIds: () => Array.from({ length: 10 }, (_v, i) => i + 1),
    findRoute: (a, b) => ({ ok: true, jumps: Math.abs(a - b) }),
  };
}

function run(opened, C, fameHullCaps, extraHunt) {
  const P = { ...C.bountyHunters, enabled: true, liveEnabled: true, revengeEnabled: true, revengeMaxLive: 4 };
  const journal = createJournal({ clock: { now: () => T0 }, maxPayloadBytes: 4096, maxRows: 500 });
  const cids = [C1, C1 + 1, C1 + 2];
  const hunt = {
    readPlayerShips: () => ({ ok: true, ships: cids.map((cid) => ({ characterId: cid, entityId: 900000 + cid,
      typeId: RIFTER, groupId: FRIGATE_GROUP, position: { x: 0, y: 0, z: 0 }, inWarp: false, cloaked: false,
      capsule: false, signatureRadius: 100 })) }),
    readShips: () => ({ ok: true, ships: [] }),
    readAggressors: () => ({ ok: true, aggressors: [] }), setSearch: () => ({ ok: true, failed: [] }),
    warpShips: (_s, ids) => ({ ok: true, warped: ids.length, failed: [] }),
    attackTargets: () => ({ ok: true, failed: [] }),
    ...(extraHunt || {}),
  };
  let next = 6000000000;
  const spawns = new Map();
  const scene = {
    spawnGroup: (spec) => {
      spawns.set(spec.seedKey, { boss: spec.boss, escorts: spec.escorts.map((e) => e.hullClass) });
      const bossId = (next += 1);
      return { ok: true, bossId, escortIds: spec.escorts.map(() => (next += 1)), anchorPoint: { x: 1e9, y: 0, z: 0 } };
    },
    despawn: () => ({ ok: true }), markShips: () => ({ ok: true }), forgetShips: () => ({ ok: true }),
  };
  const presence = { observedSystems: () => [SYS], getSystemPresence: () => ({ systemId: SYS,
    characters: cids.map((characterId) => ({ characterId, state: "space" })) }) };
  const bumps = [];
  const vc = { getOwnerIdentity: (_kind, gangId) => ({ ok: true, state: "LINKED", characterIds: [7000 + gangId * 10,
    7001 + gangId * 10, 7002 + gangId * 10], memberIndexes: [0, 1, 2], memberNames: [null, "Ana", "Bo"],
  name: "Guristas Gang" }) };
  const step = RV.createRevengeStep({ settings: P, store: opened.store, worldSeed: 7, journal,
    getPresence: () => presence, getGraph: () => line(), bump: (n) => bumps.push(n), log() {}, onStale() {},
    levels: LEVELS, getScene: () => scene, getHuntScene: () => hunt, getHuntParams: () => C.playerHunt,
    getVirtualCorps: () => vc, sendCharacterSystemLine: () => ({ ok: true }),
    nemesisSquadOf: () => ({ commanderId: 7011, slimName: null }), fameHullCaps });
  const killedAt = T0 - P.revengeDelayMs - 1000;
  const base = { factionId: GURISTAS, gangId: 1, bossCharacterId: 7010, targetLevel: 6, killSystemId: SYS, killedAt,
    delayMs: P.revengeDelayMs, windowMs: P.revengeWindowMs };
  const made = opened.store.transaction("rfh.create", (tx) => [
    step.createFameInTx(tx, { wantedId: `fame:${C1}:${GURISTAS}:1`, characterId: C1, factionId: GURISTAS, level: 6,
      systemId: SYS, at: killedAt, delayMs: P.revengeDelayMs, windowMs: P.revengeWindowMs },
    { gangId: 1, bossCharacterId: 7010 }),
    RR.createRevengeInTx(tx, { ...base, wantedId: "bnt:1:1", characterId: C1 + 1, seed: 4 }, killedAt),
    RR.createRevengeInTx(tx, { ...base, wantedId: `fame:${C1 + 2}:${GURISTAS}:1`, characterId: C1 + 2, seed: 5,
      nemesisId: "nem:1" }, killedAt)]);
  assert.ok(made.ok && made.value[0].outcome === "created" && made.value[1].created && made.value[2].created,
    JSON.stringify(made));
  const read = opened.store.transaction("rfh.read", (tx) => step.readInTx(tx, T0, false));
  step.load(read.value.rows);
  for (let i = 0; i < 4; i += 1) step.step(T0 + i);
  step.stop();
  const count = (name) => bumps.filter((n) => n === name).length;
  return { spawns, capped: count("fameHullCapped"), raised: count("fameHullCapSmbRaised"),
    failed: count("fameHullCapSmbFailed") };
}

function fameSpawnOf(result) {
  const key = [...result.spawns.keys()].find((k) => k.includes(`fame:${C1}:`));
  return result.spawns.get(key);
}

function storedShips(ships, calls) {
  return { readStoredShips: (shipId, ownerId) => {
    calls.push([shipId, ownerId]);
    return { ok: true, ships };
  } };
}

function assertActiveCap(result) {
  const fame = fameSpawnOf(result);
  assert.deepStrictEqual(fame.boss, { kind: "hull", hullClass: "destroyer" });
  assert.ok(fame.escorts.length <= 2, JSON.stringify(fame));
  assert.ok(fame.escorts.every((h) => RANK.indexOf(h) <= RANK.indexOf("destroyer")), JSON.stringify(fame));
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("RFH1 fame hunter squad cut to the player's frigate", `better-sqlite3 unavailable (${driver.detail})`);
    return;
  }
  test("RFH1 fame hunter squad cut to the player's frigate; gang and nemesis rows untouched; flag off unchanged",
    () => {
      const C = cfg();
      const caps = parseHullCaps(C.fame.bountyHullCaps).caps;
      let on;
      let off;
      withStore(driver, (opened) => {
        on = run(opened, C, caps);
      });
      withStore(driver, (opened) => {
        off = run(opened, C, null);
      });
      assert.strictEqual(on.spawns.size, 3, JSON.stringify([...on.spawns]));
      const keys = [...on.spawns.keys()];
      const fameKey = keys.find((k) => k.includes(`fame:${C1}:`));
      const gangKey = keys.find((k) => k.includes("bnt:1:1"));
      const nemKey = keys.find((k) => k.includes(`fame:${C1 + 2}:`));
      const fame = on.spawns.get(fameKey);
      assert.ok(fame.escorts.length <= 2, JSON.stringify(fame));
      assert.ok(fame.escorts.every((h) => RANK.indexOf(h) <= RANK.indexOf("destroyer")), JSON.stringify(fame));
      assert.deepStrictEqual(fame.boss, { kind: "hull", hullClass: "destroyer" });
      assert.strictEqual(on.capped, 1);
      assert.deepStrictEqual(on.spawns.get(gangKey), off.spawns.get(gangKey), "gang revenge: no cut");
      assert.deepStrictEqual(on.spawns.get(nemKey), off.spawns.get(nemKey), "nemesis row: no cut");
      assert.strictEqual(off.spawns.get(fameKey).boss.kind, "commander", "flag off: level boss");
      assert.ok(off.spawns.get(fameKey).escorts.length > 2);
      assert.strictEqual(off.capped, 0);
    });

  test("SMB1 a bigger assembled ship in the maintenance bay sizes the fame squad, read once for the fame row", () => {
    const C = cfg();
    const caps = parseHullCaps(C.fame.bountyHullCaps).caps;
    const battleship = Object.values(TYPES).find((t) => t && t.hullGroup === "battleship");
    assert.ok(battleship, "catalog has a battleship");
    const calls = [];
    let on;
    let off;
    withStore(driver, (opened) => {
      on = run(opened, C, caps, storedShips([{ itemId: 1, typeId: battleship.typeId, groupId: battleship.groupId }],
        calls));
    });
    withStore(driver, (opened) => {
      off = run(opened, C, null);
    });
    const plain = fameSpawnOf(off);
    const want = applyHullCap(plain.boss, plain.escorts.map((hullClass) => ({ hullClass })), caps.get("battleship"));
    const fame = fameSpawnOf(on);
    assert.deepStrictEqual(fame.boss, want.boss);
    assert.deepStrictEqual(fame.escorts, want.escorts.map((e) => e.hullClass));
    assert.notDeepStrictEqual(fame.boss, { kind: "hull", hullClass: "destroyer" });
    assert.strictEqual(on.raised, 1);
    assert.deepStrictEqual(calls, [[900000 + C1, C1]]);
  });

  test("SMB2 an empty bay or a bay with a frigate keeps the active hull cap", () => {
    const C = cfg();
    const caps = parseHullCaps(C.fame.bountyHullCaps).caps;
    for (const ships of [[], [{ itemId: 2, typeId: RIFTER, groupId: FRIGATE_GROUP }]]) {
      let on;
      withStore(driver, (opened) => {
        on = run(opened, C, caps, storedShips(ships, []));
      });
      assertActiveCap(on);
      assert.strictEqual(on.raised, 0);
      assert.strictEqual(on.capped, 1);
    }
  });

  test("SMB3 a failed bay read keeps the active hull cap without throwing", () => {
    const C = cfg();
    const caps = parseHullCaps(C.fame.bountyHullCaps).caps;
    const variants = [
      { readStoredShips: () => ({ ok: false, reason: "READ_FAILED" }) },
      { readStoredShips: () => { throw new Error("bay read boom"); } },
    ];
    for (const extra of variants) {
      let on;
      withStore(driver, (opened) => {
        on = run(opened, C, caps, extra);
      });
      assertActiveCap(on);
      assert.strictEqual(on.failed, 1);
      assert.strictEqual(on.raised, 0);
    }
  });
};
