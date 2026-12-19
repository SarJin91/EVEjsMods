"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parseOwners, modInfoFrom } = require("../lib/catalog/owners");

const MOD_DIR = path.resolve(__dirname, "..");
const MODS_DIR = path.resolve(MOD_DIR, "..");
const PACKS_DIR = path.join(MODS_DIR, "customTypes", "data");
const OWNERS_FILE = path.join(MOD_DIR, "data", "pack-owners.json");

module.exports = function register({ test }) {
  test("MIB-OWN1 every Custom Types pack has an owner entry and every owner mod exists", () => {
    const parsed = parseOwners(fs.readFileSync(OWNERS_FILE, "utf8"));
    assert.equal(parsed.ok, true, parsed.detail);
    const packFiles = fs.readdirSync(PACKS_DIR).filter((name) => name.endsWith(".json"));
    assert.ok(packFiles.length > 0, "no Custom Types packs found");
    for (const file of packFiles) {
      const { packID } = JSON.parse(fs.readFileSync(path.join(PACKS_DIR, file), "utf8"));
      assert.ok(parsed.owners.has(packID), `pack ${packID} has no owner entry in data/pack-owners.json`);
    }
    for (const [packID, mods] of parsed.owners) {
      for (const id of mods) {
        assert.ok(fs.existsSync(path.join(MODS_DIR, id, "evejs-launcher.mod.json")),
          `pack ${packID}: mod ${id} has no mods/${id}/evejs-launcher.mod.json`);
      }
    }

    assert.equal(parseOwners({ version: 1, packs: { a: { mods: [] } } }).reason, "BAD_OWNERS");
    assert.equal(parseOwners({ version: 2, packs: {} }).reason, "BAD_OWNERS");
    assert.equal(parseOwners({ version: 1, packs: { a: { mods: ["../x"] } } }).reason, "BAD_OWNERS");

    const info = modInfoFrom([{ id: "outlands", displayName: "Outlands" }, { id: "solo", displayName: null }],
      new Set(["outlands", "extra"]));
    assert.deepEqual(info.get("outlands"), { label: "Outlands", active: true });
    assert.deepEqual(info.get("solo"), { label: "solo", active: false });
    assert.deepEqual(info.get("extra"), { label: "extra", active: true });
  });
};
