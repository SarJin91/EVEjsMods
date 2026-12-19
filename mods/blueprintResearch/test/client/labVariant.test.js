"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const deliveryApi = require("../../lib/adapter/clientDelivery");
const { createItemAccess } = require("../../lib/adapter/itemAccess");
const { createRuntime } = require("../../lib/runtime");
const loader = require("../../loader");
const { sqliteDatabase, cfg, tempDir, removeDir } = require("../helpers");

const MOD_DIR = path.join(__dirname, "..", "..");
const CLIENT_SOURCE = path.join(MOD_DIR, "client", "blueprintResearch.py");
const HOB = 2454;

class FakeBaseService {
  constructor(name) {
    this.name = name;
  }
}

function runtimeAdapter() {
  const modules = {
    "services/industry/industryStaticData": { listBlueprintDefinitions: () => [{ blueprintTypeID: HOB + 100000,
      productTypeID: HOB, maxProductionLimit: 300,
      activities: { manufacturing: { products: [{ typeID: HOB, quantity: 1 }] } } }] },
    "services/inventory/itemTypeRegistry": { resolveItemByTypeID: (typeID) => ({ typeID, published: true,
      categoryID: 7, name: `type ${typeID}` }), listItemTypes: () => [] },
    "services/inventory/blueprintRewardState": { isBlueprintCopyRewardType: () => true },
    "services/baseService": FakeBaseService,
  };
  return {
    runProbe: () => ({ passed: true, problems: [], pillars: { core: "ok", claim: "drift", discovery: "drift",
      market: "drift", noPoints: "drift", client: "ok", analysis: "ok" } }),
    moduleCount: 1,
    getServerSrc: () => "/srv",
    requireGame: (relPath) => (modules[relPath] ? { ok: true, exports: modules[relPath] }
      : { ok: false, reason: "not_in_game_modules" }),
  };
}

function shippedSource(settings, itemAccess) {
  const root = tempDir("lab-variant");
  try {
    const source = fs.readFileSync(CLIENT_SOURCE, "utf8");
    const built = loader.buildClientPayloads(source, settings);
    const delivery = deliveryApi.createClientDelivery({ encoded: built.payload.encoded,
      variants: loader.clientVariants(built, deliveryApi) });
    const services = new Map();
    const world = { serviceManager: { register: (s) => services.set(s.name, s), lookup: (n) => services.get(n) } };
    const runtime = createRuntime({ settings, dataDir: root,
      logger: { log() {}, logError() {}, debug() {} },
      resolveDriver: () => ({ ok: true, Database: sqliteDatabase() }), now: () => 9000000, bootId: "boot-variant",
      clientDelivery: { delivery, hook: { ok: true } }, itemAccess, noPointsWrapped: () => false });
    runtime.start(runtimeAdapter(), world);
    try {
      const login = Buffer.from([0x74, 4, 0, 0, 0, 0x62, 0x61, 0x73, 0x65]);
      const shipped = delivery.compose(login, 77).toString("ascii");
      const encoded = shipped.match(/'_bpr_b': '([A-Za-z0-9+/=]+)'/)[1];
      return { pillars: { ...runtime.pillars },
        text: zlib.inflateSync(Buffer.from(encoded, "base64")).toString("ascii") };
    } finally {
      runtime.stop();
    }
  } finally {
    removeDir(root);
  }
}

module.exports = ({ test }) => {
  test("client gets the lab menu only while the lab runs", () => {
    const base = { discoveryEnabled: false, claimEnabled: false, marketFilterEnabled: false, noPointsEnabled: false,
      labEnabled: true };
    const broken = createItemAccess({ loadStore: () => null, loadCustody: () => null });
    const drift = shippedSource(cfg({ ...base, analysisEnabled: false }), broken);
    assert.equal(drift.pillars.lab, "drift");
    assert.match(drift.text, /^ {4}LAB_MENU = False\r?$/m);
    assert.match(drift.text, /^ {4}ANALYSIS_MENU = False\r?$/m);

    const game = { itemStore: { ITEM_FLAGS: { HANGAR: 4 }, findItemById: () => null, listContainerItems: () => [] },
      custody: { transfer() {}, getCommittedReceipt() {}, CUSTODY_REASON: { INDUSTRY_MATERIAL_COMMIT: "x" },
        custodyRef: { ownerLocation() {}, void() {} } } };
    const working = createItemAccess({ loadStore: () => game.itemStore, loadCustody: () => game.custody });
    const running = shippedSource(cfg({ ...base, analysisEnabled: true }), working);
    assert.deepEqual([running.pillars.lab, running.pillars.analysis], ["on", "drift"]);
    assert.match(running.text, /^ {4}LAB_MENU = True\r?$/m);
    assert.match(running.text, /^ {4}ANALYSIS_MENU = False\r?$/m);
  });

  test("loader version matches the manifest", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(MOD_DIR, "evejs-launcher.mod.json"), "utf8"));
    assert.equal(loader.MOD_VERSION, manifest.version, "bump MOD_VERSION together with the manifest");
  });
};
