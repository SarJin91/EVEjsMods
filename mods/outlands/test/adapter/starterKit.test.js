"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { cfg } = require("../helpers");
const { loadConfig } = require("../../config");
const { STARTER_TYPES, STARTER_CONSUMER, offerStarterKit, consumerState,
  starterKitLine } = require("../../lib/adapter/starterKit");

const MOD_DIR = path.join(__dirname, "..", "..");
const PACK_FILE = path.join(MOD_DIR, "..", "customTypes", "data", "outlands-stations.json");
const NO_OVERRIDE = path.join(MOD_DIR, "test", "no-such-override.json");
const BASE_ONLY = Object.freeze({ starterKitSurvivalEnabled: false, starterKitMiningEnabled: false });
const SURVIVAL_IDS = Object.freeze([2046, 523, 377, 399, 2454, 2486]);
const MINING_IDS = Object.freeze([32880, 483, 10246]);

function base(overrides = {}) {
  return cfg({ ...BASE_ONLY, ...overrides });
}

module.exports = function register({ test }) {
  test("starter kit fills the blueprintResearch mailbox and removes the entry when off", () => {
    const root = {};
    assert.deepEqual(offerStarterKit(root, base()), { ok: true, count: 2, consumer: "missing", parts: [] });
    assert.ok(root[STARTER_TYPES] instanceof Map);
    assert.deepEqual(root[STARTER_TYPES].get("outlands"), [37450, 341700]);

    root[STARTER_TYPES].set("otherMod", [443]);
    assert.deepEqual(offerStarterKit(root, base({ starterKitEnabled: false })),
      { ok: true, count: 0, consumer: "missing", parts: [] });
    assert.equal(root[STARTER_TYPES].has("outlands"), false);
    assert.deepEqual(root[STARTER_TYPES].get("otherMod"), [443]);

    offerStarterKit(root, base());
    assert.equal(offerStarterKit(root, base({ starterKitTypeIds: [] })).count, 0);
    assert.equal(root[STARTER_TYPES].has("outlands"), false);

    const foreign = { [STARTER_TYPES]: "not a map" };
    assert.equal(offerStarterKit(foreign, base()).ok, false);
    assert.equal(foreign[STARTER_TYPES], "not a map");
  });

  test("starter kit offers survival and mining blueprints by default", () => {
    const loaded = loadConfig({ env: {}, overrideFilePath: NO_OVERRIDE });
    const root = {};
    const offer = offerStarterKit(root, loaded.settings);
    assert.equal(offer.count, 11);
    assert.deepEqual(offer.parts, ["survival", "mining"]);
    assert.deepEqual(root[STARTER_TYPES].get("outlands"),
      [37450, 341700, 2046, 523, 377, 399, 2454, 2486, 32880, 483, 10246]);
  });

  test("starter kit part switches remove their blueprints", () => {
    const root = {};
    const has = (ids) => ids.some((id) => root[STARTER_TYPES].get("outlands").includes(id));
    offerStarterKit(root, cfg({ starterKitSurvivalEnabled: false }));
    assert.equal(has(SURVIVAL_IDS), false);
    assert.equal(has(MINING_IDS), true);
    offerStarterKit(root, cfg({ starterKitMiningEnabled: false }));
    assert.equal(has(MINING_IDS), false);
    assert.equal(has(SURVIVAL_IDS), true);
    offerStarterKit(root, cfg({ starterKitEnabled: false }));
    assert.equal(root[STARTER_TYPES].has("outlands"), false);
  });

  test("starter kit line names the enabled parts", () => {
    const active = { [STARTER_CONSUMER]: { version: 1, active: true, external: true } };
    const offer = offerStarterKit(active, cfg({ starterKitMiningEnabled: false }));
    assert.equal(starterKitLine(offer, consumerState(active)),
      "starter kit: 8 blueprints offered through blueprintResearch (survival on, mining off)");
  });

  test("starter kit reads the consumer marker and names it in the start line", () => {
    assert.equal(consumerState({}), "missing");
    assert.equal(consumerState({ [STARTER_CONSUMER]: { version: 1, active: true, external: true } }), "active");
    assert.equal(consumerState({ [STARTER_CONSUMER]: { version: 1, active: false, external: true } }), "inactive");
    assert.equal(consumerState({ [STARTER_CONSUMER]: { version: 1, active: true, external: false } }), "inactive");

    const root = { [STARTER_CONSUMER]: { version: 1, active: true, external: true } };
    const offer = offerStarterKit(root, base());
    assert.equal(offer.consumer, "active");
    assert.equal(starterKitLine(offer, consumerState(root)),
      "starter kit: 2 blueprints offered through blueprintResearch (survival off, mining off)");
    assert.equal(starterKitLine(offer, "missing"),
      "starter kit: blueprintResearch not loaded - install and enable it to get the starter blueprints");
    assert.match(starterKitLine(offer, "inactive"), /^starter kit: blueprintResearch starter types are off/);
    assert.equal(starterKitLine({ ok: true, count: 0 }, "active"), "starter kit: off");
  });

  test("manifest requires blueprintResearch", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(MOD_DIR, "evejs-launcher.mod.json"), "utf8"));
    assert.ok(Array.isArray(manifest.requires) && manifest.requires.includes("blueprintResearch"));
  });

  test("custom types pack resolves the Outlands Shelter blueprint", () => {
    const pack = JSON.parse(fs.readFileSync(PACK_FILE, "utf8"));
    const rows = Array.isArray(pack.blueprints) ? pack.blueprints : [];
    const row = rows.find((entry) => Number(entry.blueprintTypeID) === 341701);
    assert.ok(row, "blueprint 341701 missing in the pack");
    assert.equal(Number(row.productTypeID), 341700);
  });
};
