"use strict";

const HOUR = 3600000;
const DAY = 24 * HOUR;
const T0 = 1760000000000;
const EMPIRE_A = 500001;
const EMPIRE_B = 500003;
const PIRATE = 500010;
const CORP_A = 1000035;
const CORP_B = 1000049;
const HUB = 30000142;
const ANGEL = 500011;
const SERPENTIS = 500020;
const CORP_ANGEL = 1000138;
const CORP_SERPENTIS = 1000135;
const EMPIRE_REGION = 10000002;
const ANGEL_REGION = 10000012;
const SERPENTIS_REGION = 10000041;
const SHARED_REGION = 10000060;
const OTHER_REGION = 10000070;

const range = (from, n) => Array.from({ length: n }, (_, i) => from + i);

const LAYOUT = Object.freeze([
  { factionId: EMPIRE_A, secClass: "highsec", regionId: EMPIRE_REGION, ids: [HUB, ...range(30000100, 10)] },
  { factionId: EMPIRE_A, secClass: "lowsec", regionId: EMPIRE_REGION, ids: range(30000200, 6) },
  { factionId: EMPIRE_B, secClass: "highsec", regionId: EMPIRE_REGION, ids: range(30000300, 8) },
  { factionId: EMPIRE_B, secClass: "lowsec", regionId: EMPIRE_REGION, ids: range(30000400, 4) },
  { factionId: PIRATE, secClass: "lowsec", regionId: EMPIRE_REGION, ids: range(30000450, 3) },
  { factionId: null, secClass: "nullsec", regionId: OTHER_REGION, ids: range(30000500, 3) },
  { factionId: null, secClass: "nullsec", regionId: ANGEL_REGION, ids: range(30000600, 6) },
  { factionId: null, secClass: "lowsec", regionId: ANGEL_REGION, ids: [30000610] },
  { factionId: null, secClass: "nullsec", regionId: SERPENTIS_REGION, ids: range(30000700, 4) },
  { factionId: null, secClass: "nullsec", regionId: SHARED_REGION, ids: range(30000800, 3) },
]);

const ANGEL_HOME = Object.freeze([...range(30000600, 6), ...range(30000800, 3)]);
const SERPENTIS_HOME = Object.freeze([...range(30000700, 4), ...range(30000800, 3)]);

function fakeGraph() {
  const systems = new Map();
  const bySec = new Map();
  const byRegion = new Map();
  for (const row of LAYOUT) {
    for (const id of row.ids) {
      systems.set(id, Object.freeze({ id, name: `S${id}`, secClass: row.secClass, factionId: row.factionId,
        regionId: row.regionId }));
      if (!bySec.has(row.secClass)) bySec.set(row.secClass, []);
      bySec.get(row.secClass).push(id);
      if (!byRegion.has(row.regionId)) byRegion.set(row.regionId, []);
      byRegion.get(row.regionId).push(id);
    }
  }
  return Object.freeze({
    getSystem: (id) => systems.get(id) || null,
    getSystemsBySecClass: (c) => Object.freeze([...(bySec.get(c) || [])].sort((a, b) => a - b)),
    getSystemsInRegion: (r) => Object.freeze([...(byRegion.get(r) || [])].sort((a, b) => a - b)),
  });
}

function fakeWorld(controllers) {
  const rows = new Map(controllers);
  const calls = [];
  return {
    rows,
    calls,
    getSystems(db, ids, opts) {
      calls.push({ ids: [...ids], includeInfluence: opts && opts.includeInfluence });
      if (!db || typeof db.prepare !== "function") return { ok: false, reason: "TX_REQUIRED" };
      const systems = [];
      const missing = [];
      for (const id of ids) {
        const r = rows.get(id);
        if (r) systems.push({ systemId: id, controllerFactionId: r.controller, occupationState: r.state });
        else missing.push(id);
      }
      return { ok: true, systems, missing };
    },
  };
}

function settings(over = {}) {
  return Object.freeze({ enabled: true, planMs: HOUR, maxBuildsPerPass: 4, maxAnchoringPerFaction: 2,
    maxTransitionsPerPass: 32, anchoringMs: 12 * HOUR, maxPerSystem: 1, maxTotal: 50, rebuildCooldownMs: 7 * DAY,
    minResourceUnits: 50, largePermille: 60, bootstrapPermille: 250, bootstrapMaxPerPass: 16,
    excludeSystemIds: new Set([HUB]), bands: Object.freeze(["highsec", "lowsec"]),
    targets: Object.freeze({ highsec: 8, lowsec: 4 }), ...over });
}

function fakeRegistry() {
  const factions = [
    { factionId: EMPIRE_A, kind: "empire", ownerCorporationId: CORP_A },
    { factionId: EMPIRE_B, kind: "empire", ownerCorporationId: CORP_B },
    { factionId: PIRATE, kind: "pirate", ownerCorporationId: 1000124 },
    { factionId: ANGEL, kind: "pirate", ownerCorporationId: CORP_ANGEL,
      homeRegionIds: [ANGEL_REGION, SHARED_REGION] },
    { factionId: SERPENTIS, kind: "pirate", ownerCorporationId: CORP_SERPENTIS,
      homeRegionIds: [SERPENTIS_REGION, SHARED_REGION] },
  ];
  return Object.freeze({
    listActiveFactions: () => factions,
    getFaction: (f) => factions.find((x) => x.factionId === Number(f)) || null,
  });
}

function pirateRig(opened, world, over = {}) {
  const { createCivilService } = require("../../../lib/stations/civil/service");
  const { createJournal } = require("../../../lib/persistence/journal");
  const { createManualClock } = require("../../../lib/util/clock");
  const journal = over.journal || createJournal({ clock: createManualClock(T0), maxPayloadBytes: 4096,
    maxRows: 500 });
  const registry = fakeRegistry();
  const txNames = [];
  const logs = [];
  const store = { transaction: (name, fn) => {
    txNames.push(name);
    return opened.store.transaction(name, fn);
  } };
  const graph = fakeGraph();
  const svc = createCivilService({ store, journal, registry, worldSeed: opened.worldSeed,
    settings: settings({ maxTotal: 80, maxAnchoringPerFaction: 4,
      pirate: Object.freeze({ enabled: true, perFaction: 4, maxHomeSystems: 400 }), ...(over.settings || {}) }),
    getGraph: () => graph, corporationOf: (f) => registry.getFaction(f).ownerCorporationId,
    getFaction: () => ({ ok: true, record: { upkeepUnpaidPeriods: 0, resourceUnits: 1000 } }),
    getWorldRepository: () => world, logger: { log: (m) => logs.push(m) }, nowMs: () => 0 });
  return { svc, journal, txNames, logs };
}

function civilRows(store) {
  const S = require("../../../lib/stations/civil/schema");
  const r = store.transaction("t", (db) => db.prepare(`SELECT civil_id, owner_faction_id, system_id, band, state, `
    + `lost_reason, updated_at, version FROM ${S.TABLE_NAME} ORDER BY civil_id`).all().map((x) => ({
    id: x.civil_id, f: Number(x.owner_faction_id), sys: Number(x.system_id), band: x.band, state: x.state,
    reason: x.lost_reason, at: Number(x.updated_at), v: Number(x.version) })));
  if (!r.ok) throw new Error(`civil rows read failed: ${r.reason}`);
  return r.value;
}

module.exports = { pirateRig, civilRows, HOUR, DAY, T0, EMPIRE_A, EMPIRE_B, PIRATE, CORP_A, CORP_B, HUB, ANGEL, SERPENTIS, CORP_ANGEL,
  CORP_SERPENTIS, ANGEL_REGION, SERPENTIS_REGION, SHARED_REGION, ANGEL_HOME, SERPENTIS_HOME, LAYOUT, fakeGraph,
  fakeWorld, settings, fakeRegistry };
