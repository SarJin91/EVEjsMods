"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const config = require("../../../config");
const { planCivil, bootstrapRemaining } = require("../../../lib/stations/civil/planner");
const { siteCandidates } = require("../../../lib/stations/civil/sites");
const { civilSettingsOf, STRUCTURE_TYPE_IDS } = require("../../../lib/stations/civil/schema");
const { CIVIL_ROLES } = require("../../../lib/stations/civil/data/roles");
const F = require("./fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..", "..");

const P = F.settings();
const PARAMS = Object.freeze({ bands: P.bands, targets: P.targets, maxPerSystem: P.maxPerSystem,
  maxAnchoringPerFaction: P.maxAnchoringPerFaction, maxTotal: P.maxTotal, rebuildCooldownMs: P.rebuildCooldownMs,
  largePermille: P.largePermille, bootstrapPermille: P.bootstrapPermille, minResourceUnits: P.minResourceUnits,
  planMs: P.planMs, worldSeed: 77 });
const graph = F.fakeGraph();

function candidatesOf(factionId, excluded = P.excludeSystemIds) {
  const r = siteCandidates({ factionId, kind: "empire", bands: P.bands, graph, excludeSystemIds: excluded });
  assert.ok(r.ok, JSON.stringify(r));
  return r.candidates;
}

function counts(hs = [0, 0], ls = [0, 0]) {
  return { highsec: { online: hs[0], anchoring: hs[1] }, lowsec: { online: ls[0], anchoring: ls[1] },
    nullsec: { online: 0, anchoring: 0 } };
}

function snap(o = {}) {
  return { factionId: F.EMPIRE_A, kind: "empire", mode: "plan", counts: o.counts || counts(),
    candidates: o.candidates || candidatesOf(F.EMPIRE_A), occupied: o.occupied || new Map(),
    lostAt: o.lostAt || new Map(), totalLive: o.totalLive || 0, nextSeq: o.nextSeq || 1, now: F.T0,
    maxIntents: o.maxIntents === undefined ? 1 : o.maxIntents,
    budget: o.budget || { unpaid: 0, resourceUnits: 1000 },
    lastCreatedAt: o.lastCreatedAt === undefined ? null : o.lastCreatedAt, ...(o.extra || {}) };
}

module.exports = ({ test }) => {
  test("civil-planner deterministic plan, band by deficit, caps, hub exclusion and rebuild cooldown", () => {
    const first = planCivil(snap(), PARAMS);
    assert.deepStrictEqual(planCivil(snap(), PARAMS), first, "same seed, same intents");
    assert.strictEqual(first.intents.length, 1);
    const it = first.intents[0];
    assert.deepStrictEqual([it.type, it.factionId, it.seq, it.band, it.onlineNow], ["CIVIL_PLAN", F.EMPIRE_A, 1,
      "highsec", false]);
    assert.strictEqual(STRUCTURE_TYPE_IDS[it.family], it.typeId);
    const seeds = new Set([1, 2, 3, 4, 5].map((s) => planCivil(snap(), { ...PARAMS, worldSeed: s }).intents[0].systemId));
    assert.ok(seeds.size > 1, "different world seeds pick different systems");

    assert.strictEqual(planCivil(snap({ counts: counts([8, 0], [1, 0]) }), PARAMS).intents[0].band, "lowsec");
    assert.strictEqual(planCivil(snap({ counts: counts([2, 0], [0, 0]) }), PARAMS).intents[0].band, "highsec");
    const full = planCivil(snap({ counts: counts([8, 0], [4, 0]) }), PARAMS);
    assert.deepStrictEqual([full.intents, full.notes, full.skipped], [[], ["AT_TARGET"], null]);

    assert.strictEqual(planCivil(snap({ counts: counts([0, 1], [0, 1]) }), PARAMS).skipped, "FACTION_CAP");
    assert.strictEqual(planCivil(snap({ totalLive: 50 }), PARAMS).skipped, "TOTAL_CAP");
    assert.strictEqual(planCivil(snap({ budget: { unpaid: 1, resourceUnits: 1000 } }), PARAMS).skipped, "BUDGET");
    assert.strictEqual(planCivil(snap({ budget: { unpaid: 0, resourceUnits: 49 } }), PARAMS).skipped, "BUDGET");
    const paced = planCivil(snap({ lastCreatedAt: F.T0 - 1000 }), PARAMS);
    assert.deepStrictEqual([paced.intents, paced.notes, paced.skipped], [[], ["PACED"], null]);
    assert.strictEqual(planCivil(snap({ lastCreatedAt: F.T0 - F.HOUR }), PARAMS).intents.length, 1);
    assert.strictEqual(planCivil(snap({ maxIntents: 5 }), PARAMS).intents.length, 1, "plan mode: one per faction");

    const all = candidatesOf(F.EMPIRE_A);
    assert.ok(!all.some((c) => c.systemId === F.HUB), "hub is never a candidate");
    assert.ok(candidatesOf(F.EMPIRE_A, new Set()).some((c) => c.systemId === F.HUB));
    assert.ok(all.every((c) => graph.getSystem(c.systemId).factionId === F.EMPIRE_A));
    for (let seq = 1; seq <= 200; seq += 1) {
      const p = planCivil(snap({ nextSeq: seq }), PARAMS);
      assert.notStrictEqual(p.intents[0].systemId, F.HUB);
    }
    assert.deepStrictEqual(siteCandidates({ factionId: F.PIRATE, kind: "faction", bands: P.bands, graph,
      excludeSystemIds: new Set() }), { ok: false, reason: "KIND_UNSUPPORTED" });
    assert.deepStrictEqual(siteCandidates({ factionId: F.ANGEL, kind: "pirate", graph, homeRegionIds: [F.ANGEL_REGION],
      excludeSystemIds: new Set() }), { ok: false, reason: "WORLD_NOT_READY" });

    const highsec = all.filter((c) => c.band === "highsec").map((c) => c.systemId);
    const occupied = new Map(highsec.slice(1).map((id) => [id, 1]));
    assert.strictEqual(planCivil(snap({ occupied }), PARAMS).intents[0].systemId, highsec[0]);
    const lostRecent = new Map([[highsec[0], F.T0 - F.DAY]]);
    const fallback = planCivil(snap({ occupied, lostAt: lostRecent }), PARAMS);
    assert.strictEqual(fallback.intents[0].band, "lowsec", "full and cooling highsec falls back to lowsec");
    const lostOld = new Map([[highsec[0], F.T0 - 8 * F.DAY]]);
    assert.strictEqual(planCivil(snap({ occupied, lostAt: lostOld }), PARAMS).intents[0].systemId, highsec[0]);
    const noSite = planCivil(snap({ occupied: new Map(all.map((c) => [c.systemId, 1])) }), PARAMS);
    assert.deepStrictEqual([noSite.intents, noSite.notes, noSite.skipped], [[], ["NO_ROOM"], null],
      "all systems taken and none cooling: no room, not a skip");
    const waiting = planCivil(snap({ occupied: new Map(all.filter((c) => c.systemId !== highsec[0])
      .map((c) => [c.systemId, 1])), lostAt: lostRecent }), PARAMS);
    assert.deepStrictEqual([waiting.intents, waiting.notes, waiting.skipped], [[], [], "NO_SITE"],
      "a cooling site is a skip");

    const boot = planCivil(snap({ extra: { mode: "bootstrap" }, maxIntents: 16, budget: { unpaid: 5 },
      lastCreatedAt: F.T0 }), { ...PARAMS, maxAnchoringPerFaction: 0 });
    assert.strictEqual(bootstrapRemaining(counts(), PARAMS), 3);
    assert.deepStrictEqual(boot.intents.map((i) => [i.band, i.onlineNow]), [["highsec", true], ["highsec", true],
      ["lowsec", true]]);
    assert.strictEqual(new Set(boot.intents.map((i) => i.systemId)).size, 3, "one structure per system");
    assert.deepStrictEqual(boot.intents.map((i) => i.seq), [1, 2, 3]);

    const roles = new Map();
    for (let seq = 1; seq <= 400; seq += 1) {
      const p = planCivil(snap({ nextSeq: seq, counts: counts([8, 0], [0, 0]) }), PARAMS).intents[0];
      roles.set(p.role, (roles.get(p.role) || 0) + 1);
      assert.ok(CIVIL_ROLES.find((r) => r.role === p.role).weights.lowsec > 0);
    }
    assert.ok(!roles.has("research"), "research has no lowsec weight");
    assert.ok(roles.get("refinery") > 100 && roles.get("citadel") > 100, JSON.stringify([...roles]));

    const base = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } }).config;
    const resolved = civilSettingsOf(base);
    assert.ok(resolved.ok, JSON.stringify(resolved));
    assert.deepStrictEqual([resolved.settings.enabled, resolved.settings.maxTotal, [...resolved.settings.bands],
      resolved.settings.targets, resolved.settings.excludeSystemIds.size, resolved.settings.planMs], [false, 5000,
      ["highsec", "lowsec"], { highsec: 300, lowsec: 200 }, 5, 3600000]);
    const civ = base.civilStructures;
    assert.strictEqual(civilSettingsOf({ civilStructures: { ...civ, empire: { ...civ.empire, bands: "nullsec" } } })
      .ok, false);
    assert.strictEqual(civilSettingsOf({}).reason, "CIVIL_SETTINGS_INVALID");
  });
};
