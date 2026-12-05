"use strict";

const assert = require("node:assert");

const { siteCandidates } = require("../../../lib/stations/civil/sites");
const { loadDriver, withStore } = require("../../notices/storeHelper");
const F = require("./fixture");

const STABLE = "STABLE";

function world() {
  return F.fakeWorld([
    [30000600, { controller: F.ANGEL, state: STABLE }],
    [30000601, { controller: F.ANGEL, state: STABLE }],
    [30000602, { controller: F.ANGEL, state: STABLE }],
    [30000603, { controller: F.ANGEL, state: STABLE }],
    [30000604, { controller: F.ANGEL, state: "CONTESTED" }],
    [30000605, { controller: F.ANGEL, state: "INVASION" }],
    [30000610, { controller: F.ANGEL, state: STABLE }],
    [30000500, { controller: F.ANGEL, state: STABLE }],
    [30000700, { controller: F.SERPENTIS, state: STABLE }],
    [30000701, { controller: F.SERPENTIS, state: STABLE }],
    [30000702, { controller: F.SERPENTIS, state: STABLE }],
    [30000703, { controller: F.ANGEL, state: STABLE }],
    [30000800, { controller: F.ANGEL, state: STABLE }],
    [30000801, { controller: F.SERPENTIS, state: STABLE }],
    [30000802, { controller: F.ANGEL, state: STABLE }],
  ]);
}

const ANGEL_SITES = [30000600, 30000601, 30000602, 30000603, 30000800, 30000802];
const SERPENTIS_SITES = [30000700, 30000701, 30000702, 30000801];

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => (driver.ok ? test(name, fn) : skip(name, `no sqlite driver: ${driver.detail}`));

  test("civil-pirate sites only in stable controlled nullsec home systems", () => {
    const graph = F.fakeGraph();
    const w = world();
    const sitesOf = (factionId, homeRegionIds, excluded = new Set()) => {
      const r = siteCandidates({ factionId, kind: "pirate", graph, homeRegionIds, homeRows: new Map([...w.rows]
        .map(([id, r]) => [id, { controllerFactionId: r.controller, occupationState: r.state }])),
      excludeSystemIds: excluded });
      assert.ok(r.ok, JSON.stringify(r));
      return r.candidates;
    };
    const angel = sitesOf(F.ANGEL, [F.ANGEL_REGION, F.SHARED_REGION]);
    assert.deepStrictEqual(angel.map((c) => c.systemId), ANGEL_SITES);
    assert.ok(angel.every((c) => c.band === "nullsec"));
    assert.deepStrictEqual(sitesOf(F.SERPENTIS, [F.SERPENTIS_REGION, F.SHARED_REGION]).map((c) => c.systemId),
      SERPENTIS_SITES, "a home system held by a friendly pirate is not a site");
    assert.deepStrictEqual(sitesOf(F.ANGEL, [F.ANGEL_REGION], new Set([30000600])).map((c) => c.systemId),
      [30000601, 30000602, 30000603]);
  });

  needsDriver("civil-pirate service builds up to perFaction, shares no system, one world read per faction", () =>
    withStore(driver, (opened) => {
      const w = world();
      const { svc, txNames } = F.pirateRig(opened, w, { settings: { maxPerSystem: 1 } });
      let passes = 0;
      for (let i = 0; i < 30; i += 1) {
        const before = w.calls.length;
        const r = svc.runPass(F.T0 + i * 13 * F.HOUR);
        assert.ok(r.ok, JSON.stringify(r));
        passes += 1;
        const calls = w.calls.slice(before);
        assert.strictEqual(calls.length, 3, "one world read per pirate faction");
        assert.ok(calls.every((c) => c.includeInfluence === false && c.ids.length <= 400));
      }
      const live = F.civilRows(opened.store).filter((r) => r.state !== "DESTROYED");
      const angel = live.filter((r) => r.f === F.ANGEL);
      const serp = live.filter((r) => r.f === F.SERPENTIS);
      assert.deepStrictEqual([angel.length, serp.length], [4, 4], "perFaction limit");
      assert.ok(angel.every((r) => ANGEL_SITES.includes(r.sys) && r.band === "nullsec"), JSON.stringify(angel));
      assert.deepStrictEqual(serp.map((r) => r.sys).sort(), SERPENTIS_SITES);
      const perSystem = new Map();
      for (const r of live) perSystem.set(r.sys, (perSystem.get(r.sys) || 0) + 1);
      assert.ok([...perSystem.values()].every((n) => n <= 1), "maxPerSystem holds across the friendly pair");
      assert.ok(live.filter((r) => r.f === F.EMPIRE_A || r.f === F.EMPIRE_B).every((r) => r.band !== "nullsec"));

      const steady = txNames.length;
      svc.runPass(F.T0 + passes * 13 * F.HOUR);
      assert.ok(!txNames.slice(steady).includes("civil.plan"), "no plan transaction without room or deficit");
      assert.ok(svc.getStatus().counters.noRoom > 0, "the pirate without home systems has no room");

      const capped = F.fakeWorld(w.rows);
      const small = F.pirateRig(opened, capped, { settings: { pirate: Object.freeze({ enabled: true, perFaction: 4,
        maxHomeSystems: 5 }) } });
      small.svc.runPass(F.T0 + 40 * 13 * F.HOUR);
      assert.ok(capped.calls.length === 3 && capped.calls.every((c) => c.ids.length <= 5), JSON.stringify(capped.calls));
    }));

  needsDriver("civil-pirate failed world read: reason in the log once per faction, counter every pass", () =>
    withStore(driver, (opened) => {
      const failing = { calls: [], getSystems(db, ids) {
        this.calls.push(ids.length);
        return { ok: false, reason: "BATCH_TOO_LARGE" };
      } };
      const { svc, logs } = F.pirateRig(opened, failing);
      assert.ok(svc.runPass(F.T0).ok);
      assert.ok(svc.runPass(F.T0 + 13 * F.HOUR).ok);
      const pirates = failing.calls.length / 2;
      assert.ok(pirates > 0, "the rig has pirate factions");
      assert.strictEqual(svc.getStatus().counters.pirateWorldReadFailed, 2 * pirates);
      const lines = logs.filter((l) => l.includes("world rows unavailable"));
      assert.strictEqual(lines.length, pirates, lines.join("\n"));
      assert.ok(lines.every((l) => l.includes("(BATCH_TOO_LARGE)")), lines.join("\n"));
    }));

  needsDriver("civil-pirate online refineries count for the pirate like for an empire", () =>
    withStore(driver, (opened) => {
      const repo = require("../../../lib/stations/civil/repository");
      const S = require("../../../lib/stations/civil/schema");
      const rec = (factionId, seq, role) => ({ factionId, seq, corporationId: 1000001, systemId: 30000600,
        band: "nullsec", role, family: "athanor", typeId: 35835, state: S.ONLINE, now: F.T0 });
      const r = opened.store.transaction("t", (db) => {
        for (const x of [rec(F.ANGEL, 1, "refinery"), rec(F.ANGEL, 2, "industry")]) {
          const ins = repo.insert(db, x);
          assert.ok(ins.ok, JSON.stringify(ins));
        }
        return repo.countForUpkeep(db, F.ANGEL);
      });
      assert.deepStrictEqual(r.value, { ok: true, online: 2, anchoring: 0, refineries: 1 });
    }));

  test("civil-pirate maxTotal warning adds the pirate targets only when pirate sites are on", () => {
    const path = require("node:path");
    const config = require("../../../config");
    const { FACTIONS_V1 } = require("../../../lib/strategy/data/factions");
    const empires = FACTIONS_V1.filter((f) => f.kind === "empire").length;
    const pirates = FACTIONS_V1.filter((f) => f.kind === "pirate").length;
    assert.ok(pirates > 0, "the faction table has pirates");
    const modDir = path.resolve(__dirname, "..", "..", "..");
    const base = config.resolveConfig({ modDir, env: {} }).config.civilStructures.empire;
    const empireTotal = (base.highsecPerFaction + base.lowsecPerFaction) * empires;
    const warn = (pirateOn) => (config.resolveConfig({ modDir, env: { EVEJS_LNE_CIVIL_STRUCTURES_ENABLED: "1",
      EVEJS_LNE_CIVIL_STRUCTURES_MAX_TOTAL: String(empireTotal),
      EVEJS_LNE_CIVIL_STRUCTURES_PIRATE_ENABLED: pirateOn ? "1" : "0",
      EVEJS_LNE_CIVIL_STRUCTURES_PIRATE_PER_FACTION: "1" } }).warnings || [])
      .filter((w) => w.includes("civilStructures.maxTotal="));
    assert.deepStrictEqual(warn(false), []);
    const on = warn(true);
    assert.strictEqual(on.length, 1, JSON.stringify(on));
    assert.ok(on[0].includes(`+ 1 x ${pirates} pirates`), on[0]);
  });
};
