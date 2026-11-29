"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { startAffiliation } = require("../../lib/affiliation");
const { createRegistry } = require("../../lib/affiliation/registry");
const { createPresenter } = require("../../lib/affiliation/present");
const { buildRegionFactions } = require("../../lib/affiliation/rules");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { openStore } = require("../../lib/persistence/store");
const { seedDbFile } = require("../_support/dbTemplate");
const { loadDriver } = require("../notices/storeHelper");

const AMARR = 500003;
const CALDARI = 500001;
const REGION_A = 10000043;
const REGION_B = 10000002;
const STRIDE = 1048576;
const T0 = 1760000000000;
const TTL_MS = 60000;
const CHARS_A = Object.freeze([92000001, 92000002, 92000003]);
const CHARS_B = Object.freeze([92000011, 92000012, 92000013]);
const POOL = Object.freeze([...CHARS_A, ...CHARS_B]);
const SYS = 30002187;

const FACTIONS = Object.freeze([
  { factionId: CALDARI, kind: "empire", homeRegionIds: [REGION_B] },
  { factionId: AMARR, kind: "empire", homeRegionIds: [REGION_A] },
]);

function withFile(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-affpresent-"));
  try {
    return fn(path.join(tmp, "world.sqlite"));
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch (_err) {
    }
  }
}

function open(driver, file) {
  seedDbFile(driver, file, { migrations: MIGRATIONS, seed: 1 });
  const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
    busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5, randomSeed: () => 1,
    migrations: MIGRATIONS });
  assert.ok(opened.ok, JSON.stringify(opened));
  return opened;
}

const id = (r) => {
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  return r.orgId || r.pilotId;
};

function civCorp(reg, n, regionId, evejsId, chars) {
  const orgId = id(reg.createOrg({ orgKey: `vc:v:${n}:corp:0`, kind: "corporation", origin: "civilian",
    name: `Civic ${n}`, homeRegionId: regionId, evejsId, durable: true }));
  chars.forEach((charId, k) => id(reg.createPilot({ identityKey: `vc:v:${n}:corp:0:char:${k}`, origin: "character",
    name: `Civ ${n} Pilot ${k}`, orgId, evejsCharacterId: charId, durable: true })));
  return orgId;
}

function popPilot(reg, key, orgId, regionId) {
  return id(reg.createPilot({ identityKey: `pop:${key}`, origin: "population", name: `Pop Name ${key}`, orgId,
    homeRegionId: regionId, durable: false }));
}

function scene(opened) {
  const h = { t: T0, ready: { virtualCorps: true, population: true } };
  const clock = { now: () => h.t };
  const reg = createRegistry({ store: opened.store, settings: { maxOrgs: 100, maxPilots: 1000 }, clock,
    regionFaction: buildRegionFactions(FACTIONS) });
  assert.ok(reg.load().ok);
  civCorp(reg, 1, REGION_A, 98000101, CHARS_A);
  civCorp(reg, 2, REGION_B, 98000102, CHARS_B);
  const popA = id(reg.createOrg({ orgKey: "pop:corp:1", kind: "corporation", origin: "population",
    name: "Domain Movers", homeRegionId: REGION_A, durable: false }));
  const popB = id(reg.createOrg({ orgKey: "pop:corp:2", kind: "corporation", origin: "population",
    name: "Forge Movers", homeRegionId: REGION_B, durable: false }));
  popPilot(reg, 11, popA, REGION_A);
  popPilot(reg, 12, popB, REGION_B);
  h.reg = reg;
  h.presenter = createPresenter({ reader: reg.presentReader(), ready: () => h.ready, clock,
    bump: (name, n) => reg.note(name, n), isStopped: () => reg.isStopped(),
    settings: { presentTtlMs: TTL_MS, presentMemory: 4096 } });
  h.pass = (entries, taken = []) => h.presenter.presentPilots({ demand: [{ systemId: SYS,
    pilots: entries.map(([pilotId, populationKey]) => ({ pilotId, populationKey })) }], poolIds: POOL, taken });
  return h;
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `no SQLite driver: ${driver.detail}`);
  };

  needsDriver("AP1 faction tier, fallback, return memory, rebirth and the lease read", () => {
    withFile((file) => {
      const opened = open(driver, file);
      try {
        const h = scene(opened);
        const first = h.pass([[1, 11]]);
        assert.strictEqual(first.ok, true, JSON.stringify(first));
        const x = first.leases.get(1);
        assert.ok(CHARS_A.includes(x), `faction A character, got ${x}`);
        assert.deepStrictEqual([first.faction, first.fallback, first.assigned], [1, 0, 1]);
        assert.deepStrictEqual(first.bySystem.get(SYS), [x]);
        const lease = h.presenter.presentPilot({ populationKey: 11 });
        assert.deepStrictEqual([lease.leased, lease.exact, lease.characterId, lease.corporationId, lease.found],
          [true, false, x, 98000101, true]);
        assert.strictEqual(lease.name, `Civ 1 Pilot ${CHARS_A.indexOf(x)}`, "the name of the Local character");

        const blocked = h.pass([[1, 11]], CHARS_A);
        assert.ok(CHARS_B.includes(blocked.leases.get(1)), "faction A taken -> another character");
        assert.deepStrictEqual([blocked.fallback, blocked.faction, blocked.sticky], [1, 0, 0]);

        const other = h.pass([[2, 12]]);
        assert.ok(CHARS_B.includes(other.leases.get(2)));
        assert.strictEqual(h.presenter.presentPilot({ populationKey: 11 }).leased, false, "left Local");
        const back = h.pass([[1, 11]]);
        assert.strictEqual(back.remembered, 1);
        assert.notStrictEqual(back.leases.get(1), x, "the memory holds the last character of the pilot");
        h.pass([[1, 11]]);
        assert.strictEqual(h.pass([[1, 11]]).sticky, 1, "on Local: the same character");

        const fresh = scene(opened);
        fresh.pass([[1, 11]]);
        fresh.pass([[2, 12]]);
        const again = fresh.pass([[1, 11]]);
        assert.deepStrictEqual([again.leases.get(1), again.remembered], [x, 1], "back -> the same character");

        assert.deepStrictEqual(fresh.reg.closeBatch({ pilotKeys: ["pop:11"] }), { ok: true, closed: 0, retired: 1 });
        const heir = id(fresh.reg.createPilot({ identityKey: `pop:${11 + STRIDE}`, origin: "population",
          name: "Pop Heir", orgId: fresh.reg.chainOf({ orgKey: "pop:corp:1" }).corp.orgId, homeRegionId: REGION_A,
          durable: false }));
        assert.ok(heir > 0);
        const reborn = fresh.pass([[1, 11 + STRIDE]]);
        assert.deepStrictEqual([reborn.remembered, reborn.sticky, reborn.faction], [0, 0, 1]);
        assert.ok(CHARS_A.includes(reborn.leases.get(1)));
        assert.notStrictEqual(reborn.leases.get(1), x, "the heir does not inherit the character");
        const c = fresh.reg.getStatus().counters;
        assert.ok(c["present.passes"] >= 4 && c["present.remembered"] === 1 && c["present.noName"] === 0);
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });

  needsDriver("AP2 NOT_READY keeps the leases, an empty demand clears them, the lease expires after the TTL", () => {
    withFile((file) => {
      const opened = open(driver, file);
      try {
        const h = scene(opened);
        const x = h.pass([[1, 11]]).leases.get(1);
        h.ready = { virtualCorps: true, population: false };
        assert.deepStrictEqual(h.pass([[1, 11]]), { ok: false, reason: "NOT_READY" });
        assert.strictEqual(h.presenter.presentPilot({ populationKey: 11 }).characterId, x, "unchanged");
        assert.strictEqual(h.reg.getStatus().counters["present.notReady"], 1);
        h.ready = { virtualCorps: true, population: true };
        h.pass([[1, 11]]);
        h.t += TTL_MS;
        assert.strictEqual(h.presenter.presentPilot({ populationKey: 11 }).leased, true, "still live at the TTL");
        h.t += 1;
        assert.deepStrictEqual(h.presenter.presentPilot({ populationKey: 11 }),
          { ok: true, found: true, leased: false, name: "Pop Name 11" }, "expired");
        h.pass([[1, 11]]);
        const cleared = h.presenter.presentPilots({ demand: [], poolIds: [], taken: [] });
        assert.deepStrictEqual([cleared.ok, cleared.assigned], [true, 0]);
        assert.deepStrictEqual(h.presenter.presentPilot({ populationKey: 11 }),
          { ok: true, found: true, leased: false, name: "Pop Name 11" });
        assert.strictEqual(h.presenter.presentPilots({ demand: null, poolIds: [] }).reason, "BAD_INPUT");
        assert.deepStrictEqual(h.presenter.presentPilot({ populationKey: -1 }), { ok: false, reason: "BAD_REF" });
        const bad = h.presenter.presentPilots({ demand: [{ systemId: SYS, pilots: [{ pilotId: 0, populationKey: 11 }] },
          { systemId: SYS, pilots: [{ pilotId: 1, populationKey: 11 }] }], poolIds: POOL, taken: [] });
        assert.deepStrictEqual([bad.ok, bad.assigned, h.reg.getStatus().counters["present.badEntry"]], [true, 1, 1]);
        h.presenter.stop();
        assert.deepStrictEqual(h.presenter.presentPilot({ populationKey: 11 }), { ok: false, reason: "STOPPED" });

        const off = startAffiliation({ config: { enabled: true, modules: { world: { enabled: true } },
          affiliation: { enabled: true, maxPilots: 1000, maxOrgs: 100, presentTtlMs: TTL_MS, presentMemory: 0 } },
        persistence: opened, clock: { now: () => T0 }, logger: { log() {} }, regionFactions: FACTIONS });
        assert.ok(off.ok, JSON.stringify(off));
        assert.deepStrictEqual(off.affiliation.importReady(), { virtualCorps: false, population: false });
        const refused = off.affiliation.presentPilots({ demand: [{ systemId: SYS,
          pilots: [{ pilotId: 1, populationKey: 11 }] }], poolIds: POOL, taken: [] });
        assert.deepStrictEqual(refused, { ok: false, reason: "NOT_READY" });
        assert.deepStrictEqual(off.affiliation.getStatus().present,
          { leases: 0, memory: 0, atMs: null, lastMs: 0, maxMs: 0 });
        off.affiliation.stop();
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });
};
