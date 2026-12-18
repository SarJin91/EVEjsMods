"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { createNavyWatch, startNavyWatch, navyWatchSettingsOf } = require("../../lib/npcHostility/navyWatch");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SYSTEM = 30000142;
const OTHER_SYSTEM = 30000144;
const CALDARI = 500001;
const GURISTAS = 500010;
const VIRTUAL_CORP = 98000001;
const PIRATES = new Set([GURISTAS, 500011]);

function defaultSettings() {
  const r = resolveConfig({ env: {}, settings: {}, envFile: {}, modDir: MOD_DIR });
  const parsed = navyWatchSettingsOf(r.config);
  assert.ok(parsed.ok, parsed.detail);
  return { config: r.config, settings: parsed.settings };
}

function factionOfCandidate(c) {
  if (c.ownerId === VIRTUAL_CORP) return GURISTAS;
  if (Number.isSafeInteger(c.factionId) && c.factionId > 0) return c.factionId;
  return Number.isSafeInteger(c.vendorFactionId) ? c.vendorFactionId : 0;
}

function bc(entityId, x, extra) {
  return { entityId, position: { x, y: 0, z: 0 }, liveKind: "beltNavy", profileId: "state_bc",
    ownerId: 1000180, corporationId: 1000180, vendorFactionId: 0, navyFactionId: CALDARI, foreignOrder: false,
    lneSide: false, playerTarget: false, ...extra };
}

function rig(opts) {
  const calls = { read: [], scan: [], sync: [], release: [] };
  const counts = {};
  const state = { systems: opts.systems || [SYSTEM], ships: opts.ships || {}, hostiles: opts.hostiles || {},
    owners: opts.owners || {} };
  const hostility = {
    scan: (input) => {
      calls.scan.push(input);
      return { ok: true, hostiles: (state.hostiles[input.systemId] || []).map((h) => ({ ...h })) };
    },
    sync: (input) => {
      calls.sync.push(JSON.parse(JSON.stringify(input)));
      return { ok: true, engaged: input.attackers.filter((a) => a.targetId > 0).map((a) => a.entityId), refused: [] };
    },
    releaseOwner: (ownerKey) => {
      calls.release.push(ownerKey);
      return { ok: true, released: 0 };
    },
    ownerOf: (id) => (Object.hasOwn(state.owners, id) ? state.owners[id] : null),
    getStatus: () => ({ state: "ready" }),
  };
  const scene = {
    readArmedNpcs: (systemId, o) => {
      calls.read.push({ systemId, opts: o });
      const ships = state.ships[systemId];
      if (ships && ships.ok === false) return ships;
      return { ok: true, ships: (ships || []).map((s) => ({ ...s })), skipped: {} };
    },
  };
  const lines = [];
  const watch = createNavyWatch({ config: opts.settings, getNpcHostility: () => hostility,
    presence: { observedSystems: () => state.systems }, scene, factionOfCandidate, pirateFactionIds: PIRATES,
    telemetry: { count: (name, n) => { counts[name] = (counts[name] || 0) + n; }, observe() {} },
    log: (line) => lines.push(line), now: () => 0 });
  return { watch, calls, counts, state, lines, hostility, scene };
}

module.exports = ({ test }) => {
  test("NW1 navy watch: State battlecruisers split a plain and a matched Guristas in one sync", () => {
    const { settings } = defaultSettings();
    const r = rig({ settings, ships: { [SYSTEM]: [bc(101, 0), bc(102, 1000)] },
      hostiles: { [SYSTEM]: [
        { entityId: 9001, distanceMeters: 30000, factionId: GURISTAS, attackingId: 0 },
        { entityId: 9002, distanceMeters: 40000, factionId: 0, ownerId: VIRTUAL_CORP, vendorFactionId: GURISTAS,
          attackingId: 0 },
      ] } });
    const pass = r.watch.runPass();
    assert.deepStrictEqual(pass, { ok: true, systems: 1, watchers: 2, engaged: 2 });
    assert.strictEqual(r.calls.scan.length, 1, "one cluster, one scan");
    assert.strictEqual(r.calls.sync.length, 1);
    assert.deepStrictEqual(r.calls.sync[0], { ownerKey: `navyWatch:${SYSTEM}`, systemId: SYSTEM,
      attackers: [{ entityId: 101, targetId: 9001 }, { entityId: 102, targetId: 9002 }], replaceOrders: false,
      strictOrders: true, factionId: CALDARI });
    assert.ok(r.lines.some((l) => l === `npcHostility: navy watch 101 in ${SYSTEM} kind=beltNavy profile=state_bc `
      + `faction=${CALDARI} -> engaged 9001`), r.lines.join("\n"));
  });

  test("NW2 navy watch: a ship owned by another driver and a non-navy ship get no order; empire NPC is no target",
    () => {
      const { settings } = defaultSettings();
      const r = rig({ settings,
        ships: { [SYSTEM]: [bc(101, 0), bc(103, 500), bc(104, 800, { vendorFactionId: GURISTAS, navyFactionId: 0 })] },
        owners: { 103: "beltNavy:7" },
        hostiles: { [SYSTEM]: [
          { entityId: 9100, distanceMeters: 5000, factionId: CALDARI, attackingId: 0 },
          { entityId: 9001, distanceMeters: 30000, factionId: GURISTAS, attackingId: 0 },
        ] } });
      r.watch.runPass();
      assert.deepStrictEqual(r.calls.sync[0].attackers, [{ entityId: 101, targetId: 9001 }]);
      assert.deepStrictEqual(r.calls.scan[0].excludeIds, [101]);
      assert.strictEqual(r.counts["npcHostility.navyWatch.skipped"], 1);

      const attacked = rig({ settings, ships: { [SYSTEM]: [bc(101, 0)] },
        hostiles: { [SYSTEM]: [{ entityId: 9200, distanceMeters: 8000, factionId: 500002, attackingId: 101 }] } });
      attacked.watch.runPass();
      assert.deepStrictEqual(attacked.calls.sync[0].attackers, [{ entityId: 101, targetId: 9200 }],
        "an NPC attacking the watcher is a target");
    });

  test("NW3 navy watch: default scan skips site content, the scene read gets skipKinds from config", () => {
    const { config, settings } = defaultSettings();
    assert.strictEqual(config.npcHostility.navyWatch.enabled, true);
    assert.strictEqual(settings.rangeMeters, 100000);
    const r = rig({ settings, ships: { [SYSTEM]: [bc(101, 0)] },
      hostiles: { [SYSTEM]: [{ entityId: 9001, distanceMeters: 30000, factionId: GURISTAS, attackingId: 0 }] } });
    r.watch.runPass();
    assert.strictEqual(r.calls.scan[0].skipSiteContent, true);
    assert.strictEqual(r.calls.scan[0].rangeMeters, 100000);
    assert.strictEqual(r.calls.scan[0].selfFactionId, CALDARI);
    assert.deepStrictEqual(r.calls.read[0].opts, { maxScanEntities: config.npcHostility.maxScanEntities,
      excludeKinds: ["lneAmbient", "lneBounty", "lneTraffic", "lne-duel", "lneHeavyEvent", "lneMiningWave",
        "lneSituation", "lneOfficer", "lneSiteReinf", "gateCustoms"], skipSiteContent: true });
  });

  test("NW4 navy watch: same state keeps the targets; a system that left presence is released", () => {
    const { settings } = defaultSettings();
    const r = rig({ settings, ships: { [SYSTEM]: [bc(101, 0), bc(102, 1000)] },
      hostiles: { [SYSTEM]: [
        { entityId: 9001, distanceMeters: 30000, factionId: GURISTAS, attackingId: 0 },
        { entityId: 9002, distanceMeters: 40000, factionId: GURISTAS, attackingId: 0 },
      ] } });
    r.watch.runPass();
    r.state.hostiles[SYSTEM] = [
      { entityId: 9002, distanceMeters: 20000, factionId: GURISTAS, attackingId: 0 },
      { entityId: 9001, distanceMeters: 35000, factionId: GURISTAS, attackingId: 0 },
    ];
    r.watch.runPass();
    assert.strictEqual(r.calls.sync.length, 2, "one sync per pass");
    assert.deepStrictEqual(r.calls.sync[1], r.calls.sync[0]);
    assert.deepStrictEqual(r.calls.release, []);
    r.state.systems = [];
    r.watch.runPass();
    assert.deepStrictEqual(r.calls.release, [`navyWatch:${SYSTEM}`]);
    assert.strictEqual(r.calls.sync.length, 2);
    r.watch.runPass();
    assert.deepStrictEqual(r.calls.release, [`navyWatch:${SYSTEM}`], "released once");
  });

  test("NW5 navy watch: a failed scene read counts failed and the pass goes on to the next system", () => {
    const { settings } = defaultSettings();
    const r = rig({ settings, systems: [SYSTEM, OTHER_SYSTEM],
      ships: { [SYSTEM]: { ok: false, reason: "READ_FAILED" }, [OTHER_SYSTEM]: [bc(201, 0)] },
      hostiles: { [OTHER_SYSTEM]: [{ entityId: 9301, distanceMeters: 10000, factionId: GURISTAS, attackingId: 0 }] } });
    const pass = r.watch.runPass();
    assert.strictEqual(pass.ok, true);
    assert.strictEqual(r.counts["npcHostility.navyWatch.failed"], 1);
    assert.deepStrictEqual(r.calls.sync.map((s) => s.systemId), [OTHER_SYSTEM]);
    assert.deepStrictEqual(r.calls.sync[0].attackers, [{ entityId: 201, targetId: 9301 }]);
  });

  test("NW7 navy watch: foreign orders, LNE sides and player fights are no watchers; scan asks for pirates", () => {
    const { settings } = defaultSettings();
    const ownerKey = `navyWatch:${SYSTEM}`;
    const r = rig({ settings,
      ships: { [SYSTEM]: [bc(101, 0), bc(102, 100, { foreignOrder: true }), bc(103, 200, { lneSide: true }),
        bc(104, 300, { playerTarget: true }), bc(105, 400, { lneSide: true }),
        bc(106, 500, { foreignOrder: undefined })] },
      owners: { 105: ownerKey },
      hostiles: { [SYSTEM]: [{ entityId: 9001, distanceMeters: 30000, factionId: GURISTAS, attackingId: 0 }] } });
    r.watch.runPass();
    assert.deepStrictEqual(r.calls.sync[0].attackers.map((a) => a.entityId), [101, 105]);
    assert.strictEqual(r.counts["npcHostility.navyWatch.skipped"], 4);
    assert.deepStrictEqual(r.calls.scan[0].targetFactionIds, [...PIRATES].sort((a, b) => a - b));
    assert.strictEqual(r.calls.sync[0].strictOrders, true);
  });

  test("NW6 navy watch start: either flag off or a scene without readArmedNpcs arms no timer", () => {
    const { config } = defaultSettings();
    const timers = [];
    const setTimer = (fn, ms) => {
      timers.push(ms);
      return { cancel() {}, hasRef: () => false };
    };
    const base = { getNpcHostility: () => ({ getStatus: () => ({ state: "ready" }) }),
      presence: { observedSystems: () => [] }, factionOfCandidate, pirateFactionIds: PIRATES, setTimer,
      now: () => 0 };
    const cases = [
      [{ ...config, npcHostility: { ...config.npcHostility, enabled: false } }, { readArmedNpcs() {} },
        "npcHostility: navy watch off (npcHostility.enabled=false)"],
      [{ ...config, npcHostility: { ...config.npcHostility, enabled: true,
        navyWatch: { ...config.npcHostility.navyWatch, enabled: false } } }, { readArmedNpcs() {} },
      "npcHostility: navy watch off (npcHostility.navyWatch.enabled=false)"],
      [{ ...config, npcHostility: { ...config.npcHostility, enabled: true } }, {},
        "npcHostility: navy watch off (scene has no readArmedNpcs)"],
    ];
    for (const [cfg, scene, line] of cases) {
      const lines = [];
      const started = startNavyWatch({ ...base, config: cfg, scene, logger: { log: (l) => lines.push(l) } });
      assert.strictEqual(started.ok, false);
      assert.deepStrictEqual(lines, [line]);
    }
    assert.deepStrictEqual(timers, []);
    const lines = [];
    const on = startNavyWatch({ ...base, config: { ...config, npcHostility: { ...config.npcHostility, enabled: true } },
      scene: { readArmedNpcs() {} }, logger: { log: (l) => lines.push(l) } });
    assert.strictEqual(on.ok, true);
    assert.deepStrictEqual(timers, [5000]);
    assert.deepStrictEqual(lines, ["npcHostility: navy watch running (factions=500001,500002,500003,500004 "
      + "range=100000)"]);
    on.navyWatch.stop();
  });
};
