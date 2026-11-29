"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { SCHEMA } = require("../../config");
const { startAffiliation } = require("../../lib/affiliation");
const virtualCorps = require("../../lib/virtualCorps");
const { buildImportRows } = require("../../lib/virtualCorps/ownerIndex");
const { identityKey } = require("../../lib/population/lifecycle/schema");
const { MIGRATIONS } = require("../../lib/persistence/migrations");
const { openStore } = require("../../lib/persistence/store");
const { seedDbFile } = require("../_support/dbTemplate");
const { loadDriver } = require("../notices/storeHelper");

const CALDARI = 500001;
const MINMATAR = 500002;
const GURISTAS = 500010;
const CAPSULEERS = 500018;
const REGION_FORGE = 10000002;
const REGION_HEIMATAR = 10000030;
const REGION_EMPTY = 10000099;
const SYS_JITA = 30000142;
const SYS_RENS = 30002510;
const SYS_EMPTY = 30009999;
const T0 = 1760000000000;
const RESYNC_MS = 300000;
const STEP_MS = 2000;
const RETENTION_MS = 21600000;
const MAX_STEPS = 500;

const FACTIONS = Object.freeze([
  { factionId: CALDARI, kind: "empire", homeRegionIds: [REGION_FORGE] },
  { factionId: MINMATAR, kind: "empire", homeRegionIds: [REGION_HEIMATAR] },
]);
const SYSTEMS = new Map([[SYS_JITA, { regionId: REGION_FORGE }], [SYS_RENS, { regionId: REGION_HEIMATAR }],
  [SYS_EMPTY, { regionId: REGION_EMPTY }]]);

const linked = (kind, ownerKind, ownerId, evejsId, key, name, ticker = null) => ({ kind, owner_kind: ownerKind,
  owner_id: ownerId, evejs_id: evejsId, identity_key: key, name, ticker });

function linkedRows() {
  return [
    linked("alliance", "faction", CALDARI, 99000001, "f:500001:alliance", "Caldari Alliance", "CALA"),
    linked("corporation", "faction", CALDARI, 98000001, "f:500001:corp:0", "Caldari Wing", "CWNG"),
    linked("character", "faction", CALDARI, 91000001, "f:500001:corp:0:char:0", "Kaido Tanaka"),
    linked("corporation", "civilian", 1, 98000010, "v:1:corp:0", "Civic Haulers", "CIVH"),
    linked("character", "civilian", 1, 91000010, "v:1:corp:0:char:0", "Civ Pilot"),
    linked("corporation", "free", 7, 98000007, "i:7:corp:0", "Free Seven", "FSEV"),
    linked("character", "free", 7, 91000007, "i:7:corp:0:char:0", "Free Pilot"),
    linked("corporation", "outlaw", 3, 98000030, "o:3:corp:0", "Gang Three", "GNG3"),
    linked("corporation", "capsuleer", 1, 98000040, "c:1:corp:0", "Capsuleer Corp", "CAPS"),
  ];
}

function world() {
  return {
    linked: linkedRows(),
    version: 1,
    gang: { ok: true, found: true, factionId: GURISTAS },
    corps: [
      { corpId: 1, name: "Forge Miners", ticker: "FMIN", state: "ACTIVE", homeSystemId: SYS_JITA, regionId: REGION_FORGE },
      { corpId: 2, name: "Free Seven", ticker: "FSVN", state: "ACTIVE", homeSystemId: SYS_RENS,
        regionId: REGION_HEIMATAR },
    ],
    pilots: [
      { pilotId: 1, gen: 0, corpId: 1, homeSystemId: SYS_JITA },
      { pilotId: 2, gen: 0, corpId: 1, homeSystemId: SYS_JITA },
      { pilotId: 3, gen: 0, corpId: 0, homeSystemId: SYS_EMPTY },
    ],
    popRefuses: null,
  };
}

function owners(w) {
  const page = (list, idOf, after, limit) => {
    const rest = list.filter((x) => idOf(x) > after).sort((a, b) => idOf(a) - idOf(b));
    const rows = rest.slice(0, limit);
    return { rows, nextAfter: rows.length > 0 ? idOf(rows[rows.length - 1]) : after, done: rest.length <= limit };
  };
  return {
    vc: { listImportRows: () => ({ ok: true, version: w.version, ...buildImportRows(w.linked) }) },
    population: {
      listAffiliationCorps: (after, limit) => ({ ok: true, ...page(w.corps, (c) => c.corpId, after, limit) }),
      listAffiliations(after, limit, needName) {
        if (w.popRefuses) return { ok: false, reason: w.popRefuses };
        const p = page(w.pilots, (x) => x.pilotId, after, limit);
        const rows = p.rows.map((x) => {
          const key = identityKey(x.pilotId, x.gen);
          const row = { pilotId: x.pilotId, identityKey: key, corpId: x.corpId, homeSystemId: x.homeSystemId };
          if (needName(key)) row.name = `Pop Pilot ${key}`;
          return row;
        });
        return { ok: true, rows, nextAfter: p.nextAfter, done: p.done };
      },
    },
    bounty: { gangFactionOf: () => w.gang },
    highsecLife: { civilianHomes: () => ({ ok: true, rows: [{ slot: 1, systemId: SYS_JITA, regionId: REGION_FORGE }] }) },
    freeCorps: { corpHomes: () => ({ ok: true, rows: [{ corpId: 7, homeSystemId: SYS_RENS }], truncated: false }) },
    graph: { getGraph: () => ({ ok: true, graph: { getSystem: (id) => SYSTEMS.get(id) || null } }) },
  };
}

function cfg(extra = {}) {
  return { enabled: true, modules: { world: { enabled: true } }, persistence: { maxRowsPerTransaction: 500 },
    affiliation: { enabled: true, maxPilots: 20000, maxOrgs: 1000, importEnabled: true, importBatch: 500,
      importEveryMs: STEP_MS, resyncEveryMs: RESYNC_MS, retiredRetentionMs: RETENTION_MS, sweepMaxRetirePermille: 500,
      closedRetentionMs: 0, presentTtlMs: 60000, presentMemory: 4096, ...extra } };
}

function withFiles(n, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-affsync-"));
  try {
    return fn(Array.from({ length: n }, (_, i) => path.join(tmp, `world${i}.sqlite`)));
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch (_err) {
    }
  }
}

function open(driver, file, seed = true) {
  if (seed) seedDbFile(driver, file, { migrations: MIGRATIONS, seed: 1 });
  const opened = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
    busyTimeoutMs: 0, maxRowsPerTransaction: 1000, maxWriteMsPerPass: 5, randomSeed: () => 1,
    migrations: MIGRATIONS });
  assert.ok(opened.ok, JSON.stringify(opened));
  return opened;
}

function boot(opened, o, extra, clockAt = T0, top = {}) {
  const h = { t: clockAt, timers: [], txNames: [], logs: [], timerCalls: 0 };
  const store = { ...opened.store, transaction: (name, fn) => {
    h.txNames.push(name);
    return opened.store.transaction(name, fn);
  } };
  const r = startAffiliation({ config: { ...cfg(extra), ...top }, persistence: { ...opened, store },
    clock: { now: () => h.t },
    logger: { log: (line) => h.logs.push(line) }, regionFactions: FACTIONS, capsuleerFactionId: CAPSULEERS,
    setTimer: (fn) => {
      h.timerCalls += 1;
      h.timers.push(fn);
      return { cancel() {} };
    },
    getVirtualCorps: () => o.vc, getPopulation: () => o.population, getBounty: () => o.bounty,
    getHighsecLife: () => o.highsecLife, getFreeCorps: () => o.freeCorps, getGraph: () => o.graph });
  assert.ok(r.ok, JSON.stringify(r));
  h.aff = r.affiliation;
  h.step = () => {
    assert.ok(h.timers.length > 0, "the sync timer is armed");
    h.timers.shift()();
  };
  h.cycle = () => {
    const before = h.aff.getStatus().sync.cycles;
    for (let i = 0; i < MAX_STEPS; i += 1) {
      h.step();
      if (h.aff.getStatus().sync.cycles > before) return;
    }
    assert.fail(`no full cycle in ${MAX_STEPS} steps: ${JSON.stringify(h.aff.getStatus().sync)}`);
  };
  h.nextCycle = () => {
    h.t += RESYNC_MS;
    h.cycle();
  };
  return h;
}

function dump(opened) {
  const r = opened.store.transaction("test.read", (db) => ({
    orgs: db.prepare("SELECT org_id, org_key, kind, origin, name, name_key, ticker, alliance_org_id, faction_id, "
      + "relation, home_region_id, home_system_id, evejs_id, durable, state, version FROM lne_aff_orgs ORDER BY org_id")
      .all(),
    pilots: db.prepare("SELECT pilot_id, identity_key, origin, name, name_key, org_id, faction_id, relation, "
      + "home_region_id, evejs_character_id, durable, state, version FROM lne_aff_pilots ORDER BY pilot_id").all(),
  }));
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}

const syncTx = (h) => h.txNames.filter((n) => n === "affiliation.sync").length;

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `no SQLite driver: ${driver.detail}`);
  };

  needsDriver("AS1 first cycle imports every owner with its chain and faction; the second cycle writes nothing", () => {
    withFiles(1, ([file]) => {
      const opened = open(driver, file);
      try {
        const w = world();
        const h = boot(opened, owners(w));
        assert.deepStrictEqual(h.aff.getStatus().import, { virtualCorps: "pending", population: "pending" });
        h.cycle();
        const aff = h.aff;
        const member = aff.chainOf({ characterId: 91000001 });
        assert.strictEqual(member.found, true);
        assert.deepStrictEqual([member.factionId, member.relation, member.corp.orgKey, member.alliance.orgKey],
          [CALDARI, "MEMBER", "vc:f:500001:corp:0", "vc:f:500001:alliance"]);
        const civ = aff.chainOf({ identityKey: "vc:v:1:corp:0:char:0" });
        assert.deepStrictEqual([civ.factionId, civ.relation, civ.corp.homeSystemId], [CALDARI, "ALIGNED", SYS_JITA]);
        const free = aff.chainOf({ characterId: 91000007 });
        assert.deepStrictEqual([free.factionId, free.relation, free.corp.homeRegionId],
          [MINMATAR, "ALIGNED", REGION_HEIMATAR]);
        const gang = aff.chainOf({ evejsCorporationId: 98000030 });
        assert.deepStrictEqual([gang.factionId, gang.relation], [GURISTAS, "MEMBER"]);
        const caps = aff.chainOf({ orgKey: "vc:c:1:corp:0" });
        assert.deepStrictEqual([caps.factionId, caps.relation], [CAPSULEERS, "MEMBER"]);
        const pop1 = aff.chainOf({ identityKey: "pop:1" });
        assert.deepStrictEqual([pop1.corp.orgKey, pop1.factionId, pop1.relation, pop1.pilot.name],
          ["pop:corp:1", CALDARI, "ALIGNED", "Pop Pilot 1"]);
        const pop3 = aff.chainOf({ identityKey: "pop:3" });
        assert.deepStrictEqual([pop3.corp, pop3.factionId, pop3.relation], [null, 0, "NONE"]);
        assert.deepStrictEqual(aff.membersOf(aff.chainOf({ orgKey: "pop:corp:1" }).corp.orgId).total, 2);
        const d = dump(opened);
        assert.strictEqual(d.orgs.length, 8);
        assert.strictEqual(d.pilots.length, 6);
        for (const row of [...d.orgs, ...d.pilots]) {
          const key = row.org_key || row.identity_key;
          assert.strictEqual(row.durable, key.startsWith("vc:") ? 1 : 0, `durable of ${key}`);
        }
        const clash = d.orgs.find((r) => r.org_key === "pop:corp:2");
        assert.deepStrictEqual([clash.name, clash.name_key], ["Free Seven", null]);
        assert.strictEqual(d.orgs.find((r) => r.org_key === "vc:i:7:corp:0").name_key, "free seven");
        const st = aff.getStatus();
        assert.strictEqual(st.counters.nameClash, 1);
        assert.deepStrictEqual(st.import, { virtualCorps: "done", population: "done" });
        assert.strictEqual(st.sync.state, "idle");
        assert.ok(st.approxBytes > 0);
        assert.ok(h.logs.some((l) => l.startsWith("affiliation: sync cycle orgs+=8 pilots+=6")), h.logs.join("\n"));
        const txBefore = syncTx(h);
        assert.ok(txBefore > 0);
        h.nextCycle();
        assert.strictEqual(syncTx(h), txBefore, "an unchanged world opens no sync transaction");
        assert.ok(aff.getStatus().counters["sync.noop"] >= 14);
        assert.deepStrictEqual(dump(opened), d);
        aff.stop();
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });

  needsDriver("AS2 a stop after the first batch and a restart end with the same rows as an uninterrupted run", () => {
    withFiles(2, ([fileA, fileB]) => {
      let a = open(driver, fileA);
      const b = open(driver, fileB);
      try {
        const small = { importBatch: 2 };
        const first = boot(a, owners(world()), small);
        first.step();
        assert.strictEqual(syncTx(first), 1);
        assert.strictEqual(first.aff.getStatus().import.virtualCorps, "pending");
        first.aff.stop();
        a.store.close("test_cleanup");
        a = open(driver, fileA, false);
        const again = boot(a, owners(world()), small);
        assert.strictEqual(again.aff.getStatus().pilots + again.aff.getStatus().orgs, 1);
        again.cycle();
        const whole = boot(b, owners(world()), small);
        whole.cycle();
        assert.deepStrictEqual(dump(a), dump(b));
        assert.deepStrictEqual(again.aff.getStatus().import, { virtualCorps: "done", population: "done" });
        again.aff.stop();
        whole.aff.stop();
      } finally {
        a.store.close("test_cleanup");
        b.store.close("test_cleanup");
      }
    });
  });

  needsDriver("AS3 owner changes reach the registry next cycle; retired rows are purged after retention", () => {
    withFiles(1, ([file]) => {
      const opened = open(driver, file);
      try {
        const w = world();
        const h = boot(opened, owners(w));
        h.cycle();
        const aff = h.aff;
        w.pilots[1].corpId = 2;
        w.pilots[0].gen = 1;
        w.pilots[0].corpId = 0;
        w.corps[0].state = "DISSOLVED";
        w.linked.find((r) => r.identity_key === "v:1:corp:0").name = "Civic Freight";
        w.linked = w.linked.filter((r) => r.identity_key !== "i:7:corp:0:char:0");
        w.gang = { ok: true, found: false, factionId: 0 };
        h.nextCycle();
        assert.strictEqual(aff.chainOf({ identityKey: "pop:2" }).corp.orgKey, "pop:corp:2");
        assert.strictEqual(aff.chainOf({ identityKey: "pop:1" }).pilot.state, "RETIRED");
        const reborn = aff.chainOf({ identityKey: `pop:${identityKey(1, 1)}` });
        assert.deepStrictEqual([reborn.found, reborn.pilot.state, reborn.corp], [true, "ACTIVE", null]);
        assert.strictEqual(aff.chainOf({ orgKey: "pop:corp:1" }).corp.state, "CLOSED");
        const renamed = dump(opened).orgs.find((r) => r.org_key === "vc:v:1:corp:0");
        assert.deepStrictEqual([renamed.name, renamed.name_key], ["Civic Freight", "civic freight"]);
        assert.strictEqual(aff.chainOf({ evejsCorporationId: 98000030 }).factionId, GURISTAS, "unknown gang keeps it");
        assert.strictEqual(aff.chainOf({ characterId: 91000007 }).pilot.state, "RETIRED", "released identity");
        const c = aff.getStatus().counters;
        assert.strictEqual(c["sync.retired"], 2);
        assert.strictEqual(c["sync.closed"], 0);
        h.t += RETENTION_MS;
        h.nextCycle();
        assert.strictEqual(aff.chainOf({ identityKey: "pop:1" }).found, false, "the retired pilot is purged");
        assert.strictEqual(aff.chainOf({ orgKey: "pop:corp:1" }).found, false, "its closed corporation too");
        assert.strictEqual(aff.chainOf({ characterId: 91000007 }).pilot.state, "RETIRED", "durable row kept");
        assert.strictEqual(aff.getStatus().counters["sync.purged"], 2);
        aff.stop();
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });

  needsDriver("AS4 flag off starts no timer; a refusing source keeps its rows and status; an empty population is "
    + "not swept", () => {
    withFiles(1, ([file]) => {
      const opened = open(driver, file);
      try {
        const off = boot(opened, owners(world()), { importEnabled: false });
        assert.strictEqual(off.timerCalls, 0);
        assert.deepStrictEqual(off.txNames, ["affiliation.load"]);
        assert.deepStrictEqual(off.aff.getStatus().sync, { state: "off" });
        off.aff.stop();
        const w = world();
        w.popRefuses = "NOT_RUNNING";
        const h = boot(opened, owners(w));
        h.cycle();
        let st = h.aff.getStatus();
        assert.deepStrictEqual(st.import, { virtualCorps: "done", population: "pending" });
        assert.strictEqual(st.counters["sync.sourceRefused"], 1);
        assert.strictEqual(st.counters["sync.retired"] + st.counters["sync.closed"], 0);
        assert.strictEqual(h.aff.chainOf({ identityKey: "pop:1" }).found, false);
        assert.match(st.sync.detail, /population: NOT_RUNNING/);
        h.t += STEP_MS;
        h.cycle();
        assert.strictEqual(h.aff.getStatus().sync.cycles, 2, "a pending source retries after importEveryMs");
        w.popRefuses = null;
        h.t += STEP_MS;
        h.cycle();
        assert.strictEqual(h.aff.getStatus().import.population, "done");
        w.pilots = [];
        w.corps = [];
        h.nextCycle();
        st = h.aff.getStatus();
        assert.strictEqual(st.counters["sync.sweepRefused"], 2, "both tables refused");
        assert.strictEqual(h.aff.chainOf({ identityKey: "pop:1" }).pilot.state, "ACTIVE");
        assert.strictEqual(h.aff.chainOf({ orgKey: "pop:corp:1" }).corp.state, "ACTIVE");
        assert.ok(h.logs.some((l) => l.includes("population sweep refused for orgs - would close 2 of 2")),
          h.logs.join("\n"));
        assert.ok(h.logs.some((l) => l.includes("population sweep refused for pilots - would retire 3 of 3")),
          h.logs.join("\n"));
        h.aff.stop();
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });

  needsDriver("AS6 a dissolved population corporation purged after retention is not inserted again", () => {
    withFiles(1, ([file]) => {
      const opened = open(driver, file);
      try {
        const w = world();
        const h = boot(opened, owners(w));
        h.cycle();
        w.corps[0].state = "DISSOLVED";
        w.pilots[0].corpId = 2;
        w.pilots[1].corpId = 2;
        h.nextCycle();
        assert.strictEqual(h.aff.chainOf({ orgKey: "pop:corp:1" }).corp.state, "CLOSED");
        h.t += RETENTION_MS;
        h.nextCycle();
        assert.strictEqual(h.aff.chainOf({ orgKey: "pop:corp:1" }).found, false, "purged");
        const inserted = h.aff.getStatus().counters["sync.inserted"];
        const skipped = h.aff.getStatus().counters["sync.closedSkipped"];
        const tx = syncTx(h);
        h.nextCycle();
        const c = h.aff.getStatus().counters;
        assert.strictEqual(c["sync.inserted"], inserted, "0 inserts");
        assert.ok(c["sync.closedSkipped"] > skipped, `closedSkipped ${c["sync.closedSkipped"]}`);
        assert.strictEqual(syncTx(h), tx, "no transaction for the closed corporation");
        assert.strictEqual(h.aff.chainOf({ orgKey: "pop:corp:1" }).found, false);
        assert.ok(!dump(opened).orgs.some((r) => r.org_key === "pop:corp:1"));
        h.aff.stop();
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });

  needsDriver("AS7 the sweep guard counts orgs and pilots apart; a refused pilot sweep keeps population "
    + "pending", () => {
    withFiles(1, ([file]) => {
      let opened = open(driver, file);
      try {
        const w = world();
        const first = boot(opened, owners(w));
        first.cycle();
        first.aff.stop();
        opened.store.close("test_cleanup");
        opened = open(driver, file, false);
        w.corps = [];
        w.pilots = w.pilots.slice(0, 2);
        const h = boot(opened, owners(w));
        h.cycle();
        let st = h.aff.getStatus();
        assert.strictEqual(st.counters["sync.sweepRefused"], 1, "orgs only");
        assert.strictEqual(h.aff.chainOf({ orgKey: "pop:corp:1" }).corp.state, "ACTIVE");
        assert.strictEqual(h.aff.chainOf({ identityKey: "pop:3" }).pilot.state, "RETIRED");
        assert.strictEqual(st.import.population, "done");
        assert.match(st.sync.detail, /sweep refused orgs 2 of 2/);
        h.aff.stop();
        opened.store.close("test_cleanup");

        opened = open(driver, file, false);
        const big = world();
        big.pilots.push({ pilotId: 4, gen: 0, corpId: 1, homeSystemId: SYS_JITA },
          { pilotId: 5, gen: 0, corpId: 2, homeSystemId: SYS_RENS });
        big.pilots[2] = { pilotId: 3, gen: 1, corpId: 0, homeSystemId: SYS_EMPTY };
        const grow = boot(opened, owners(big));
        grow.cycle();
        assert.strictEqual(grow.aff.getStatus().import.population, "done");
        grow.aff.stop();
        opened.store.close("test_cleanup");

        opened = open(driver, file, false);
        big.pilots = big.pilots.slice(0, 2);
        const cut = boot(opened, owners(big));
        cut.cycle();
        st = cut.aff.getStatus();
        assert.strictEqual(st.counters["sync.sweepRefused"], 1, "pilots only");
        assert.strictEqual(cut.aff.chainOf({ identityKey: "pop:4" }).pilot.state, "ACTIVE", "not retired");
        assert.strictEqual(st.import.population, "pending");
        assert.ok(cut.logs.some((l) => l.includes("population sweep refused for pilots - would retire 3 of 5")),
          cut.logs.join("\n"));
        cut.aff.stop();
        opened.store.close("test_cleanup");

        opened = open(driver, file, false);
        const open1000 = boot(opened, owners(big), { sweepMaxRetirePermille: 1000 });
        open1000.cycle();
        st = open1000.aff.getStatus();
        assert.strictEqual(open1000.aff.chainOf({ identityKey: "pop:4" }).pilot.state, "RETIRED");
        assert.strictEqual(st.import.population, "done");
        open1000.aff.stop();
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });

  needsDriver("AS5 scale: 12000 population pilots and 300 corporations, full cycle and restart (measurement)", () => {
    withFiles(1, ([file]) => {
      let opened = open(driver, file);
      try {
        const w = { linked: [], version: 1, gang: { ok: true, found: false, factionId: 0 }, popRefuses: null,
          corps: Array.from({ length: 300 }, (_, i) => ({ corpId: i + 1, name: `Scale Corp ${i + 1}`, ticker: "SCL",
            state: "ACTIVE", homeSystemId: SYS_JITA, regionId: REGION_FORGE })),
          pilots: Array.from({ length: 12000 }, (_, i) => ({ pilotId: i + 1, gen: 0, corpId: (i % 300) + 1,
            homeSystemId: i % 2 === 0 ? SYS_JITA : SYS_RENS })) };
        const batch = { importBatch: SCHEMA.find((r) => r.key === "affiliation.importBatch").default };
        const heap0 = process.memoryUsage().heapUsed;
        const t0 = Date.now();
        const h = boot(opened, owners(w), batch);
        h.cycle();
        const importMs = Date.now() - t0;
        const st = h.aff.getStatus();
        assert.strictEqual(st.pilots, 12000);
        assert.strictEqual(st.orgs, 300);
        const heapMb = ((process.memoryUsage().heapUsed - heap0) / 1048576).toFixed(1);
        h.aff.stop();
        opened.store.close("test_cleanup");
        opened = open(driver, file, false);
        const again = boot(opened, owners(w), batch);
        const loadMs = again.aff.getStatus().loadMs;
        again.cycle();
        assert.strictEqual(syncTx(again), 0, "after restart the cycle is all noop");
        const noop = again.aff.getStatus().sync;
        console.log(`AS5 importBatch=${batch.importBatch} importMs=${importMs} loadMs=${loadMs} `
          + `maxBatchMs=${st.sync.maxBatchMs} lastCycleMs=${st.sync.lastCycleMs} noopMaxBatchMs=${noop.maxBatchMs} `
          + `noopCycleMs=${noop.lastCycleMs} approxBytes=${st.approxBytes} heapUsedDeltaMb=${heapMb} `
          + `seenPeak=${st.sync.seenPeak}`);
        assert.ok(importMs < 5000, `import ${importMs} ms`);
        assert.ok(loadMs < 1000, `load ${loadMs} ms`);
        again.aff.stop();
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });

  needsDriver("AS8 stored character rows carry no name: the import takes the EveJS name, a character without one is "
    + "counted as unnamed, not as a bad spec", () => {
    const stored = (kind, ownerKind, ownerId, evejsId, key, name, ticker = null) => ({ identity_key: key,
      founding_op: `seed:${key}`, kind, owner_kind: ownerKind, owner_id: ownerId, evejs_id: evejsId, state: "linked",
      name, ticker, race_id: kind === "character" ? 1 : null, bloodline_id: kind === "character" ? 3 : null,
      gender: null, created_at: T0, updated_at: T0, version: 3, reason: null });
    const rows = [
      stored("alliance", "faction", CALDARI, 99000001, "f:500001:alliance", "Caldari Alliance", "CALA"),
      stored("corporation", "faction", CALDARI, 98000001, "f:500001:corp:0", "Caldari Wing", "CWNG"),
      stored("character", "faction", CALDARI, 91000001, "f:500001:corp:0:char:0", null),
      stored("character", "faction", CALDARI, 91000002, "f:500001:corp:0:char:1", null),
      stored("corporation", "capsuleer", 10, 98000100, "c:10:corp:0", "Capsuleer Ten", "CAPT"),
      stored("character", "capsuleer", 10, 91000100, "c:10:corp:0:char:0", null),
    ];
    const scan = [{ characterId: 91000001, lneIdentityKey: "f:500001:corp:0:char:0", name: "Kaido Tanaka" },
      { characterId: 91000100, lneIdentityKey: "c:10:corp:0:char:0", name: "Rin Ostrom" }];
    withFiles(1, ([file]) => {
      const opened = open(driver, file);
      virtualCorps.stopVirtualCorps();
      try {
        virtualCorps.setRepoForTest({ readByState: (state) => ({ ok: true, rows: state === "linked" ? rows : [] }) },
          { scanVirtualCharacters: () => ({ ok: true, characters: scan }) });
        const listed = virtualCorps.listImportRows();
        assert.deepStrictEqual(listed.characters.map((c) => c.name), ["Kaido Tanaka", null, "Rin Ostrom"]);
        const h = boot(opened, { ...owners(world()), vc: virtualCorps });
        h.cycle();
        const aff = h.aff;
        assert.strictEqual(aff.chainOf({ characterId: 91000001 }).pilot.name, "Kaido Tanaka");
        assert.strictEqual(aff.chainOf({ identityKey: "vc:c:10:corp:0:char:0" }).pilot.name, "Rin Ostrom");
        assert.strictEqual(aff.chainOf({ characterId: 91000002 }).found, false);
        assert.strictEqual(aff.getStatus().counters["sync.unnamed"], 1);
        const line = h.logs.find((l) => l.startsWith("affiliation: sync cycle"));
        assert.match(line, /badSpec=0 unnamed=1 /);
        aff.stop();
      } finally {
        virtualCorps.stopVirtualCorps();
        opened.store.close("test_cleanup");
      }
    });
  });

  needsDriver("FW5 free bind-only: a closed free corporation stays closed, a moved character keeps its org, the "
    + "sweep spares free orgs, only open corporations are inserted; flag off reopens and restores", () => {
    const run = (bindOnly) => withFiles(1, ([file]) => {
      const opened = open(driver, file);
      try {
        const w = world();
        w.linked.push(linked("corporation", "free", 8, 98000008, "i:8:corp:0", "Free Eight", "FEIG"),
          linked("corporation", "free", 10, 98000011, "i:10:corp:0", "Free Ten", "FTEN"));
        const o = owners(w);
        o.freeCorps = { corpHomes: () => ({ ok: true, rows: [{ corpId: 7, homeSystemId: SYS_RENS },
          { corpId: 10, homeSystemId: SYS_RENS }], truncated: false }) };
        const top = bindOnly ? { freeCorps: { enabled: true, registryWrite: true } } : {};
        const h = boot(opened, o, {}, T0, top);
        h.cycle();
        const aff = h.aff;
        assert.strictEqual(aff.chainOf({ orgKey: "vc:i:10:corp:0" }).found, true);
        assert.strictEqual(aff.chainOf({ orgKey: "vc:i:8:corp:0" }).found, !bindOnly);
        const claim = aff.freeCorpsWriter();
        assert.strictEqual(claim.ok, true, JSON.stringify(claim));
        const writer = claim.writer;
        let res = null;
        const wr = writer.withStage((stage) => opened.store.transaction("test.free", (tx) => {
          res = writer.writeInTx(tx, stage, { rowBudget: 10,
            corps: [{ corpId: 7, open: false }, { corpId: 9, open: true, name: "Free Nine", ticker: "FNIN",
              homeSystemId: SYS_RENS, homeRegionId: REGION_HEIMATAR, corporationId: 0, ceoCharacterId: 0 }],
            members: [{ characterId: 91000007, corpId: 9 }] });
          return res;
        }));
        assert.strictEqual(wr.ok, true, JSON.stringify(wr));
        assert.deepStrictEqual([res.rows, res.written], [3, { created: 1, bound: 0, closed: 1, assigned: 1 }]);
        assert.strictEqual(aff.chainOf({ characterId: 91000007 }).corp.orgKey, "vc:i:9:corp:0");
        h.nextCycle();
        const c = aff.getStatus().counters;
        return { seven: aff.chainOf({ orgKey: "vc:i:7:corp:0" }).corp.state,
          nine: aff.chainOf({ orgKey: "vc:i:9:corp:0" }).corp.state,
          pilotOrg: aff.chainOf({ characterId: 91000007 }).corp.orgKey, reopened: c["sync.reopened"],
          held: c["sync.bindOnlyHeld"], skipped: c["sync.bindOnlySkipped"],
          freeBindOnly: aff.getStatus().sync.freeBindOnly === true };
      } finally {
        opened.store.close("test_cleanup");
      }
    });
    const on = run(true);
    assert.deepStrictEqual([on.seven, on.nine, on.pilotOrg, on.reopened, on.freeBindOnly],
      ["CLOSED", "ACTIVE", "vc:i:9:corp:0", 0, true]);
    assert.ok(on.held >= 2 && on.skipped >= 2, JSON.stringify(on));
    const off = run(false);
    assert.deepStrictEqual([off.seven, off.nine, off.pilotOrg, off.held, off.skipped, off.freeBindOnly],
      ["ACTIVE", "CLOSED", "vc:i:7:corp:0", 0, 0, false]);
    assert.ok(off.reopened >= 1, JSON.stringify(off));
  });

  needsDriver("AFP1 bind-only: a purged closed free org is not recreated by the next sync cycle", () => {
    withFiles(1, ([file]) => {
      const opened = open(driver, file);
      try {
        const o = owners(world());
        let homes = [{ corpId: 7, homeSystemId: SYS_RENS }];
        o.freeCorps = { corpHomes: () => ({ ok: true, rows: homes, truncated: false }) };
        const keep = 3600000;
        const h = boot(opened, o, { closedRetentionMs: keep }, T0,
          { freeCorps: { enabled: true, registryWrite: true } });
        h.cycle();
        const aff = h.aff;
        assert.strictEqual(aff.chainOf({ orgKey: "vc:i:7:corp:0" }).corp.state, "ACTIVE");
        const writer = aff.freeCorpsWriter().writer;
        const wr = writer.withStage((stage) => opened.store.transaction("test.free", (tx) => writer.writeInTx(tx,
          stage, { rowBudget: 10, corps: [{ corpId: 7, open: false }], members: [{ characterId: 91000007, corpId: 0 }] })));
        assert.strictEqual(wr.ok, true, JSON.stringify(wr));
        homes = [];
        h.nextCycle();
        assert.strictEqual(aff.chainOf({ orgKey: "vc:i:7:corp:0" }).corp.state, "CLOSED");
        h.t += keep;
        h.cycle();
        assert.strictEqual(aff.chainOf({ orgKey: "vc:i:7:corp:0" }).found, false, "purged after the retention");
        assert.ok(aff.getStatus().counters["sync.purgedClosed"] >= 1);
        const skipped = aff.getStatus().counters["sync.bindOnlySkipped"];
        h.nextCycle();
        assert.strictEqual(aff.chainOf({ orgKey: "vc:i:7:corp:0" }).found, false, "bind-only does not recreate it");
        assert.ok(aff.getStatus().counters["sync.bindOnlySkipped"] > skipped);
        assert.ok(!dump(opened).orgs.some((r) => r.org_key === "vc:i:7:corp:0"));
        aff.stop();
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });
};
