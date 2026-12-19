"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { buildDerivedIceRows, unitHash } = require("../../lib/ice/anomalySystems");
const { wrapIceAuthority, locateWorldData, describeIceAnomalies, READS } = require("../../lib/adapter/iceAuthorityWrap");
const { buildHooks, installModuleHook } = require("../../loader");
const { createRuntime } = require("../../lib/runtime");
const { cfg } = require("../helpers");

const SILENT = Object.freeze({ log() {}, logError() {}, debug() {} });
const RESPAWN_MINUTES = 360;
const WORMHOLE_IDS = Object.freeze([31000001, 31000002]);

function bandOf(system) {
  if (system.solarSystemID >= 31000000 && system.solarSystemID <= 31999999) return "wormhole";
  const security = system.securityStatus != null ? system.securityStatus : system.security;
  if (security >= 0.45) return "highsec";
  if (security >= 0) return "lowsec";
  return "nullsec";
}

function fakeSystems() {
  const systems = [];
  for (let index = 0; index < 20; index += 1) {
    const band = index % 3;
    systems.push({
      solarSystemID: 30000001 + index,
      solarSystemName: `System ${index}`,
      regionID: 10000001 + (index % 4),
      constellationID: 20000001 + index,
      factionID: index % 2 === 0 ? 500001 : 500002,
      securityStatus: band === 0 ? 0.9 : band === 1 ? 0.3 : -0.4,
      securityClass: band === 0 ? "B" : band === 1 ? "C" : "D",
    });
  }
  for (const id of WORMHOLE_IDS) {
    systems.push({ solarSystemID: id, solarSystemName: `J${id}`, regionID: 11000001, constellationID: 21000001,
      securityStatus: -0.99 });
  }
  return systems;
}

function vendorRow(system, sourceDungeonID) {
  return Object.freeze({
    authorityKey: `ice:test:${system.solarSystemID}`,
    authorityScope: "empire_space",
    source: "vendor",
    solarSystemID: system.solarSystemID,
    solarSystemName: system.solarSystemName,
    regionID: system.regionID,
    constellationID: system.constellationID,
    factionID: system.factionID,
    security: system.securityStatus,
    securityClass: system.securityClass,
    securityBand: bandOf(system),
    slotCount: 2,
    respawnDelayMinutes: RESPAWN_MINUTES,
    sourceDungeonID,
    templateID: `client-dungeon:${sourceDungeonID}`,
    iceTypeNames: Object.freeze([`Ice ${sourceDungeonID}`]),
    iceTypeIDs: Object.freeze([sourceDungeonID + 1]),
    siteFamily: "ice",
    siteKind: "anomaly",
    siteOrigin: "generatedmining",
  });
}

function fakeVendorRows(systems) {
  return [vendorRow(systems[0], 101), vendorRow(systems[3], 102), vendorRow(systems[6], 103),
    vendorRow(systems[1], 201)];
}

function fakeAuthority(systems) {
  const rows = Object.freeze(fakeVendorRows(systems).sort((a, b) => a.solarSystemID - b.solarSystemID));
  const byID = new Map(rows.map((row) => [row.solarSystemID, row]));
  const calls = { clearCache: 0 };
  const exportsObject = {
    getSecurityBandForSystem: bandOf,
    listIceSystemAuthorityRows(systemIDs = null) {
      if (!Array.isArray(systemIDs) || systemIDs.length <= 0) return [...rows];
      const filter = new Set(systemIDs.map(Number));
      return rows.filter((row) => filter.has(row.solarSystemID));
    },
    getIceSystemAuthorityRow: (id) => byID.get(Math.trunc(Number(id))) || null,
    isIceSystem: (id) => byID.has(Math.trunc(Number(id))),
    listIceSystemIDs(systemIDs = null) { return exportsObject.listIceSystemAuthorityRows(systemIDs).map((r) => r.solarSystemID); },
    getSourceDungeonIDForSystem: (id) => (byID.get(Number(id)) || { sourceDungeonID: null }).sourceDungeonID,
    getRespawnDelayMsForSystem: (id) => (byID.has(Number(id)) ? RESPAWN_MINUTES * 60000 : null),
    clearCache() { calls.clearCache += 1; },
  };
  return { exportsObject, rows, calls };
}

function build(overrides = {}) {
  const systems = fakeSystems();
  return buildDerivedIceRows({ systems, vendorRows: fakeVendorRows(systems), bandOf, density: 0.5, seed: "1",
    slotsPerSystem: 1, ...overrides });
}

function ids(result) {
  return result.rows.map((row) => row.solarSystemID);
}

function capture() {
  const lines = [];
  return { lines, logger: { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} } };
}

module.exports = ({ test }) => {
  test("ice anomalies same seed same systems, other seed other systems", () => {
    const first = build();
    const second = build();
    assert.equal(first.ok, true);
    assert.deepEqual(ids(first), ids(second));
    assert.ok(ids(first).length > 0);
    assert.notDeepEqual(ids(build({ seed: "2" })), ids(first));
    const hash = unitHash("1", "system:30000002");
    assert.ok(hash >= 0 && hash < 1);
    assert.equal(hash, unitHash("1", "system:30000002"));
  });

  test("ice anomalies density 0 adds nothing, density 1 adds every k-space system with a donor", () => {
    const none = build({ density: 0 });
    assert.deepEqual({ ok: none.ok, rows: none.rows.length, skipped: none.skippedNoDonor },
      { ok: true, rows: 0, skipped: 0 });
    const systems = fakeSystems();
    const vendor = fakeVendorRows(systems);
    const noNullsecDonor = vendor.filter((row) => row.securityBand !== "nullsec");
    const all = buildDerivedIceRows({ systems, vendorRows: noNullsecDonor, bandOf, density: 1, seed: "1",
      slotsPerSystem: 3 });
    const vendorIDs = new Set(noNullsecDonor.map((row) => row.solarSystemID));
    const expected = systems.filter((s) => s.regionID < 11000000 && !vendorIDs.has(s.solarSystemID)
      && bandOf(s) !== "nullsec").map((s) => s.solarSystemID);
    assert.deepEqual(ids(all), expected);
    assert.equal(all.skippedNoDonor, systems.filter((s) => s.regionID < 11000000 && bandOf(s) === "nullsec").length);
    assert.ok(ids(all).every((id) => !WORMHOLE_IDS.includes(id)));
    for (const row of all.rows) {
      assert.equal(row.slotCount, 3);
      assert.equal(row.syntheticAuthority, true);
      assert.equal(row.authorityKey, `outlands-ice:${row.solarSystemID}`);
      const donor = noNullsecDonor.find((v) => v.sourceDungeonID === row.sourceDungeonID);
      assert.equal(donor.securityBand, row.securityBand);
      assert.deepEqual(row.iceTypeIDs, donor.iceTypeIDs);
      assert.ok(Object.isFrozen(row));
    }
    const lowsec = all.rows.find((row) => row.securityBand === "lowsec");
    assert.equal(lowsec.sourceDungeonID, 201);
    assert.deepEqual(buildDerivedIceRows({ ...{ systems, vendorRows: vendor, bandOf, seed: "1", slotsPerSystem: 1 },
      density: 2 }), { ok: false, reason: "DENSITY_INVALID" });
  });

  test("ice anomalies wrapper serves a derived system in all six reads", () => {
    const systems = fakeSystems();
    const { exportsObject, rows, calls } = fakeAuthority(systems);
    const { lines, logger } = capture();
    const wrapped = wrapIceAuthority(exportsObject, { settings: cfg({ iceAnomalyDensity: 1 }), logger,
      worldData: () => ({ getSolarSystems: () => systems }) });
    assert.equal(wrapped.ok, true);
    assert.equal(wrapped.stats().built, false);
    const derivedID = 30000005;
    const row = exportsObject.getIceSystemAuthorityRow(derivedID);
    assert.ok(row && row.syntheticAuthority === true);
    assert.equal(exportsObject.isIceSystem(derivedID), true);
    assert.equal(exportsObject.isIceSystem(String(derivedID)), true);
    assert.ok(exportsObject.listIceSystemIDs().includes(derivedID));
    assert.equal(exportsObject.listIceSystemAuthorityRows([derivedID])[0], row);
    assert.equal(exportsObject.getSourceDungeonIDForSystem(derivedID), row.sourceDungeonID);
    assert.equal(exportsObject.getRespawnDelayMsForSystem(derivedID), RESPAWN_MINUTES * 60000);
    assert.equal(exportsObject.getIceSystemAuthorityRow(rows[0].solarSystemID), rows[0]);
    assert.equal(exportsObject.isIceSystem(WORMHOLE_IDS[0]), false);
    assert.equal(exportsObject.getRespawnDelayMsForSystem(WORMHOLE_IDS[0]), null);
    assert.deepEqual(exportsObject.listIceSystemIDs([rows[1].solarSystemID, derivedID, 0, "x"]),
      [rows[1].solarSystemID, derivedID].sort((a, b) => a - b));
    const all = exportsObject.listIceSystemIDs();
    assert.deepEqual(all, [...all].sort((a, b) => a - b));
    assert.deepEqual(exportsObject.listIceSystemIDs([]), all);
    assert.equal(wrapped.stats().built, true);
    assert.equal(wrapped.stats().derived, all.length - rows.length);
    assert.deepEqual(lines, [`ice anomalies: ${wrapped.stats().derived} systems added (density 1, seed 1, `
      + `${wrapped.stats().skippedNoDonor} without donor)`]);
    exportsObject.clearCache();
    assert.equal(calls.clearCache, 1);
    assert.equal(wrapped.stats().built, false);
    assert.equal(exportsObject.isIceSystem(derivedID), true);
  });

  test("ice anomalies wrapper falls back to the vendor when world data is missing", () => {
    const systems = fakeSystems();
    const { exportsObject } = fakeAuthority(systems);
    const { lines, logger } = capture();
    const wrapped = wrapIceAuthority(exportsObject, { settings: cfg({ iceAnomalyDensity: 1 }), logger,
      worldData: () => null });
    assert.equal(exportsObject.isIceSystem(30000005), false);
    assert.equal(exportsObject.listIceSystemIDs().length, 4);
    assert.deepEqual(lines, ["ice anomalies: off - WORLD_DATA_UNAVAILABLE"]);
    assert.equal(wrapped.stats().built, false);
    const fresh = fakeAuthority(systems).exportsObject;
    const missing = wrapIceAuthority({ ...fresh, clearCache: undefined }, { settings: cfg(), logger,
      worldData: () => null });
    assert.deepEqual([missing.ok, missing.reason], [false, "export_missing: clearCache"]);
  });

  test("ice anomalies loader hook off, armed and first load missed", () => {
    const names = (settings, moduleApi) => buildHooks({ settings: cfg(settings), logger: SILENT, moduleApi })
      .map((hook) => hook.name);
    assert.ok(!names({ iceAnomaliesEnabled: false }).includes("iceAuthority"));
    assert.ok(!names({ iceAnomalyDensity: 0 }).includes("iceAuthority"));
    assert.ok(names({}, { _cache: {} }).includes("iceAuthority"));

    const authorityFile = path.resolve("/srv/server/src/services/mining/iceSystemAuthority.js");
    const missedCtx = { settings: cfg(), logger: capture().logger, moduleApi: { _cache: { [authorityFile]: {} } } };
    assert.ok(!buildHooks(missedCtx).map((hook) => hook.name).includes("iceAuthority"));
    assert.deepEqual(missedCtx.iceAnomalies, { ok: false, reason: "FIRST_LOAD_MISSED" });

    const systems = fakeSystems();
    const { exportsObject } = fakeAuthority(systems);
    const worldFile = path.resolve("/srv/server/src/space/worldData.js");
    const moduleApi = {
      _cache: { [worldFile]: { exports: { getSolarSystems: () => systems } } },
      _load: () => exportsObject,
      _resolveFilename: () => authorityFile,
    };
    const ctx = { settings: cfg({ iceAnomalyDensity: 1 }), logger: SILENT, moduleApi, iceAnomalies: null };
    installModuleHook(moduleApi, buildHooks(ctx).filter((hook) => hook.name === "iceAuthority"), SILENT);
    const loaded = moduleApi._load("./iceSystemAuthority", { filename: "/srv/server/src/services/mining/x.js" });
    assert.equal(loaded, exportsObject);
    assert.equal(ctx.iceAnomalies.ok, true);
    assert.equal(exportsObject.isIceSystem(30000005), true);
    for (const name of READS) assert.equal(typeof exportsObject[name], "function");
    assert.equal(locateWorldData({ moduleApi, authorityFile })().getSolarSystems().length, systems.length);
  });

  test("ice anomalies start line says off when a vendor read is missing", () => {
    const authorityFile = path.resolve("/srv/server/src/services/mining/iceSystemAuthority.js");
    const { exportsObject } = fakeAuthority(fakeSystems());
    delete exportsObject.isIceSystem;
    const moduleApi = { _cache: {}, _load: () => exportsObject, _resolveFilename: () => authorityFile };
    const ctx = { settings: cfg(), logger: SILENT, moduleApi, iceAnomalies: null };
    installModuleHook(moduleApi, buildHooks(ctx).filter((hook) => hook.name === "iceAuthority"), SILENT);
    moduleApi._load("./iceSystemAuthority", { filename: "/srv/server/src/services/mining/x.js" });
    assert.equal(ctx.iceAnomalies, null);
    assert.equal(exportsObject.listIceSystemIDs().length, 4);
    assert.equal(describeIceAnomalies(ctx.settings, ctx.iceAnomalies, false),
      "ice anomalies: off - SEAM_UNAVAILABLE: probe");
    assert.equal(describeIceAnomalies(ctx.settings, ctx.iceAnomalies, true), "ice anomalies: off - NOT_INSTALLED");
    assert.equal(describeIceAnomalies(ctx.settings, { ok: true }, true), "ice anomalies: on");
  });

  test("ice anomalies first load missed is logged once at start", () => {
    const authorityFile = path.resolve("/srv/server/src/services/mining/iceSystemAuthority.js");
    const { lines, logger } = capture();
    const ctx = { settings: cfg(), logger, moduleApi: { _cache: { [authorityFile]: {} } } };
    buildHooks(ctx);
    const runtime = createRuntime({ settings: cfg({ industrySpeedOverride: "off", stationsEnabled: false }), logger,
      iceAnomalies: () => ctx.iceAnomalies });
    runtime.start({ runProbe: () => ({ passed: true, pillars: {}, problems: [] }), moduleCount: 1,
      pillarState: () => "ok" });
    assert.deepEqual(lines.filter((line) => line.startsWith("ice anomalies")),
      ["ice anomalies: off - FIRST_LOAD_MISSED"]);
  });

  test("ice anomalies wrap failure is logged once at start", () => {
    const authorityFile = path.resolve("/srv/server/src/services/mining/iceSystemAuthority.js");
    const { exportsObject } = fakeAuthority(fakeSystems());
    delete exportsObject.clearCache;
    const { lines, logger } = capture();
    const moduleApi = { _cache: {}, _load: () => exportsObject, _resolveFilename: () => authorityFile };
    const ctx = { settings: cfg(), logger, moduleApi, iceAnomalies: null };
    installModuleHook(moduleApi, buildHooks(ctx).filter((hook) => hook.name === "iceAuthority"), SILENT);
    moduleApi._load("./iceSystemAuthority", { filename: "/srv/server/src/services/mining/x.js" });
    assert.equal(ctx.iceAnomalies.reason, "export_missing: clearCache");
    const runtime = createRuntime({ settings: cfg({ industrySpeedOverride: "off", stationsEnabled: false }), logger,
      iceAnomalies: () => ctx.iceAnomalies });
    runtime.start({ runProbe: () => ({ passed: true, pillars: {}, problems: [] }), moduleCount: 1,
      pillarState: () => "ok" });
    assert.deepEqual(lines.filter((line) => line.startsWith("ice anomalies")),
      ["ice anomalies: off - export_missing: clearCache"]);
  });
};
