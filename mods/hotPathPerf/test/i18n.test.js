"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const modDir = path.resolve(__dirname, "..");
const { LANGUAGES, checkManifest, localizedText } = require(path.join(modDir, "lib", "i18n.js"));

module.exports = ({ test }) => {
  test("i18n T2 checkManifest: every field label and description is a map of all languages, header is plain text", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(modDir, "evejs-launcher.mod.json"), "utf8"));
    assert.deepStrictEqual(checkManifest(manifest), { ok: true, problems: [] });
    for (const field of manifest.settings.fields) {
      assert.deepStrictEqual(Object.keys(field.label), [...LANGUAGES], field.id);
      assert.notStrictEqual(localizedText(field.label, "en"), "", field.id);
    }
  });
};
