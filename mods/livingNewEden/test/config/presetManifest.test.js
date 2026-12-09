"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { SCHEMA } = require("../../config");
const { PRESETS } = require("../../lib/presetTable");
const { LANGUAGES } = require("../../lib/i18n.js");
const { MANIFEST_FILE, TEXTS_DIR, buildManifest, renderManifest } = require("../../tools/buildManifest");

function readManifest() {
  return JSON.parse(fs.readFileSync(MANIFEST_FILE, "utf8"));
}

function field(id, type, def) {
  return { id, label: "", description: "", group: "", type, default: def, restart: "game_server", file: "settings",
    key: [id] };
}

module.exports = ({ test }) => {
  test("preset manifest field: first, choice none/recommended, nine languages, other fields unchanged", () => {
    const next = JSON.parse(renderManifest());
    const preset = next.settings.fields[0];
    assert.strictEqual(preset.id, "preset");
    assert.strictEqual(preset.type, "choice");
    assert.strictEqual(preset.default, "recommended");
    assert.deepStrictEqual(preset.choices.map((c) => c.value), ["none", "recommended"]);
    assert.ok(preset.choices.some((c) => c.value === preset.default));
    const langs = [...LANGUAGES].sort();
    for (const text of [preset.label, preset.description, preset.group, ...preset.choices.map((c) => c.label)]) {
      assert.deepStrictEqual(Object.keys(text).sort(), langs);
      assert.ok(Object.values(text).every((v) => typeof v === "string" && v !== ""));
    }
    assert.ok(preset.description.en.endsWith(" Default: recommended."), preset.description.en);
    assert.strictEqual(preset.step, undefined);
    const presetKeys = new Set(Object.keys(PRESETS.recommended));
    for (const f of next.settings.fields.filter((x) => presetKeys.has(x.id))) {
      assert.strictEqual(f.default, true, f.id);
      assert.ok(f.description.en.endsWith(" Default: true."), f.id);
      for (const lang of LANGUAGES.filter((l) => l !== "en")) {
        const doc = JSON.parse(fs.readFileSync(path.join(TEXTS_DIR, `${lang}.json`), "utf8"));
        const own = doc.fields && doc.fields[f.id] && doc.fields[f.id].description;
        const suffix = own ? doc.defaultSuffix : "Default: {value}.";
        assert.ok(f.description[lang].endsWith(` ${suffix.replace("{value}", "true")}`), `${f.id} ${lang}`);
      }
    }
    assert.deepStrictEqual(next.settings.fields.filter((f) => f.advanced !== true).map((f) => f.id),
      ["preset", "modules.materialization.enabled", "fleetExposure.enabled", "fleetExposure.presence.enabled",
        "observer.enabled"]);

    const current = readManifest();
    const before = { ...current, settings: { ...current.settings,
      fields: current.settings.fields.filter((f) => f.id !== "preset") } };
    const schemaBefore = SCHEMA.map((row) => (row.key === "preset" ? { ...row, launcher: undefined } : row));
    const old = JSON.parse(renderManifest({ manifest: before, schema: schemaBefore })).settings.fields;
    assert.strictEqual(next.settings.fields.length, old.length + 1);
    assert.deepStrictEqual(next.settings.fields.slice(1), old);
  });

  test("manifest generator: a choice row without position joins its group, a first row moves to index 0", () => {
    const choices = [{ value: "x", label: "X" }, { value: "y", label: "Y" }];
    const schema = [
      { key: "a", type: "boolean", default: false, launcher: { group: "G1", label: "A", description: "a" } },
      { key: "b", type: "boolean", default: false, launcher: { group: "G2", label: "B", description: "b" } },
      { key: "c", type: "string", default: "x", launcher: { group: "G1", label: "C", description: "c", choices } },
      { key: "p", type: "string", default: "x",
        launcher: { group: "S", label: "P", description: "p", position: "first", choices } },
    ];
    const manifest = { settings: { files: [{ id: "settings" }],
      fields: [field("a", "boolean", false), field("b", "boolean", false), field("p", "choice", "x")] } };
    const fields = buildManifest(manifest, schema, {}).settings.fields;
    assert.deepStrictEqual(fields.map((f) => f.id), ["p", "a", "c", "b"]);
    const c = fields[2];
    assert.strictEqual(c.type, "choice");
    assert.deepStrictEqual(c.choices.map((x) => [x.value, x.label.en, x.label.pl]), [["x", "X", "X"], ["y", "Y", "Y"]]);
    assert.strictEqual(c.step, undefined);

    const added = buildManifest({ settings: { files: [{ id: "settings" }], fields: [field("a", "boolean", false)] } },
      schema, { pl: { fields: { p: { choices: { y: "Igrek" } } } } }).settings.fields;
    assert.deepStrictEqual(added.map((f) => f.id), ["p", "a", "c", "b"]);
    assert.strictEqual(added[0].choices[1].label.pl, "Igrek");
    assert.strictEqual(added[0].choices[0].label.pl, "X");
  });

  test("manifest texts: every language has the preset label, description, choices and the Start here group", () => {
    for (const lang of LANGUAGES.filter((l) => l !== "en")) {
      const doc = JSON.parse(fs.readFileSync(path.join(TEXTS_DIR, `${lang}.json`), "utf8"));
      const preset = doc.fields && doc.fields.preset;
      assert.ok(preset, lang);
      const values = [preset.label, preset.description, preset.choices && preset.choices.none,
        preset.choices && preset.choices.recommended, doc.groups && doc.groups["Start here"]];
      assert.ok(values.every((v) => typeof v === "string" && v.trim() !== ""), lang);
    }
  });
};
