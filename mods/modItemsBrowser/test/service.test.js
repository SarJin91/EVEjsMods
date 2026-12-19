"use strict";

const assert = require("node:assert/strict");
const { DEFAULTS } = require("../config");
const { createBrowserService } = require("../lib/service");
const { API_SYMBOL, createSource } = require("../lib/adapter/customTypesSource");
const { loadedModIds } = require("../lib/adapter/modsScan");
const loader = require("../loader");
const { catalogFixture } = require("./fixtures");

const OWNERS_TEXT = JSON.stringify({ version: 1, packs: {
  "fuel-station": { mods: ["livingNewEden"] },
  "outlands-stations": { mods: ["outlands"] },
} });

function quietLog(lines = []) {
  return { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} };
}

function scanFixture(counter) {
  return () => {
    counter.scans += 1;
    return { manifests: [{ id: "outlands", displayName: "Outlands" }], loadedIds: new Set(["outlands"]),
      owners: { ok: true, text: OWNERS_TEXT } };
  };
}

function fakeModuleApi() {
  const original = function originalLoad() { return {}; };
  return { _load: original, _cache: {}, original };
}

module.exports = function register({ test }) {
  test("MIB-SVC1 no Custom Types API gives a refusal and enabled=false installs no hook", () => {
    const counter = { scans: 0 };
    const session = { characterID: 90000001, languageID: "EN" };
    const make = (globalObj) => createBrowserService({ config: { ...DEFAULTS, rpcMinIntervalMs: 0 },
      source: createSource(globalObj), scan: scanFixture(counter), log: quietLog() });
    assert.deepEqual(make({}).getPage(session, null), { ok: false, reason: "NO_CUSTOM_TYPES" });
    assert.deepEqual(make({ [API_SYMBOL]: { version: "1.7.0" } }).getItem(session, 340560),
      { ok: false, reason: "CUSTOM_TYPES_TOO_OLD" });
    assert.equal(counter.scans, 0);

    const lines = [];
    const disabledApi = fakeModuleApi();
    const off = loader.install({ env: {}, settings: { ...DEFAULTS, enabled: false }, moduleApi: disabledApi,
      logger: quietLog(lines), isMainThread: true, globalObj: {} });
    assert.equal(off.reason, "disabled");
    assert.equal(disabledApi._load, disabledApi.original);
    assert.deepEqual(lines, ["off - enabled=false"]);

    const onApi = fakeModuleApi();
    const on = loader.install({ env: {}, settings: { ...DEFAULTS }, moduleApi: onApi, logger: quietLog(),
      isMainThread: true, globalObj: {} });
    assert.equal(on.ok, true);
    assert.notEqual(onApi._load, onApi.original);

    const skipped = fakeModuleApi();
    assert.equal(loader.install({ env: { [loader.NO_INSTALL_ENV]: "1" }, moduleApi: skipped }).reason,
      "no_install_env");
    assert.equal(skipped._load, skipped.original);
  });

  test("MIB-SVC2 labels by session language, rate limit, index built once after NOT_PLANNED", () => {
    let clock = 1000;
    const counter = { scans: 0, catalogs: 0 };
    const results = [{ ok: false, reason: "NOT_PLANNED" }, catalogFixture()];
    const source = {
      readCatalog() {
        counter.catalogs += 1;
        return results.length > 1 ? results.shift() : results[0];
      },
      readType: (typeID) => ({ ok: true, type: { ...catalogFixture().types.find((t) => t.typeID === typeID),
        description: "Refuels ships.", descriptions: { en: "Refuels ships." }, basePrice: 1.5, volume: 50,
        capacity: 3000, attributes: [{ attributeID: 162, name: "radius", value: 1200 }], effects: [], activities: null,
        maxProductionLimit: null } }),
    };
    const lines = [];
    const service = createBrowserService({ config: { ...DEFAULTS, rpcMinIntervalMs: 250 }, source,
      scan: scanFixture(counter), now: () => clock, i18n: loader.readI18n(), log: quietLog(lines) });
    const pl = { characterID: 90000001, languageID: "PL" };
    const en = { characterID: 90000002, languageID: "EN" };

    const first = service.getPage(pl, new Map([["labels", true]]));
    assert.equal(first.reason, "NOT_PLANNED");
    assert.equal(first.labels.window.title, "Przedmioty z modów");

    clock += 100;
    assert.deepEqual(service.getPage(pl, null), { ok: false, reason: "RATE_LIMIT", retryMs: 150 });

    clock += 150;
    const page = service.getPage(pl, new Map([["labels", true], ["mod", "outlands"]]));
    assert.equal(page.ok, true);
    assert.equal(page.code, "abc123");
    assert.equal(page.labels.kinds.structure, "Struktury");
    assert.equal(page.total, 3);

    const english = service.getPage(en, { labels: true });
    assert.equal(english.labels.window.title, "Mod Items");
    assert.equal(english.rows.find((row) => row.typeId === 360001).mods[0], "customTypes");

    assert.deepEqual([counter.catalogs, counter.scans], [2, 1]);
    assert.equal(lines.filter((line) => line.startsWith("catalog: 6 types from 3 packs (1 packs without")).length, 1);

    clock += 1000;
    const item = service.getItem(en, 340560);
    assert.equal(item.ok, true);
    assert.deepEqual(item.item.packAttributes, [{ attributeId: 162, name: "radius", value: 1200 }]);
    assert.equal(item.item.blueprintName, "Fuel Station Blueprint");

    assert.equal(service.getPage({ languageID: "EN" }, null).reason, "NO_CHARACTER");
    clock += 1000;
    assert.equal(service.getPage(en, { page: -1 }).reason, "BAD_FILTER");
    const stats = service.stats();
    assert.deepEqual([stats.catalog.types, stats.rpc.rateLimited, stats.rpc.refused.NOT_PLANNED], [6, 1, 1]);
  });

  test("MIB-SVC2 loaded mod ids come from Docker and Windows module paths", () => {
    const loaded = loadedModIds([
      "/app/mods/outlands/loader.js",
      "C:\\Games\\EveJS\\mods\\shipWing\\lib\\adapter\\index.js",
      "/app/server/node_modules/better-sqlite3/lib/index.js",
      "/app/server/src/services/baseService.js",
    ]);
    assert.deepEqual([...loaded].sort(), ["outlands", "shipWing"]);
  });
};
