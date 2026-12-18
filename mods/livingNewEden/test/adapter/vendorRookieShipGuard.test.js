"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../lib/adapter/locator");

const MOD_DIR = path.resolve(__dirname, "..", "..");

module.exports = ({ test }) => {
  test("vendor fact: ensureCharacterActiveShipItem returns before the starter ship when accountId is null", () => {
    const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
    assert.ok(found.ok, JSON.stringify(found));
    const text = fs.readFileSync(path.join(found.srcDir, "services", "inventory", "itemStore.js"), "utf8")
      .replace(/\r\n/g, "\n");
    const at = text.indexOf("function ensureCharacterActiveShipItem(");
    assert.ok(at > 0, "ensureCharacterActiveShipItem not found in itemStore.js");
    const next = text.indexOf("\nfunction ", at + 1);
    const body = text.slice(at, next < 0 ? text.length : next);
    const guard = /if \([^)]*record\.accountId === null[^)]*\) \{\n\s*return null;/.exec(body);
    const spawn = body.search(/spawnRookieShip|createRookieShip|Provision/);
    assert.ok(guard && (spawn < 0 || guard.index < spawn),
      "itemStore.ensureCharacterActiveShipItem lost the accountId === null guard: virtual LNE characters "
      + "would get starter ships again");
  });
};
