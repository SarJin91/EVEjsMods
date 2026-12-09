"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const modDir = path.resolve(__dirname, "..");
const i18nLib = require(path.join(modDir, "lib", "i18n.js"));
const variants = require(path.join(modDir, "lib", "variants.js"));
const configModule = require(path.join(modDir, "config.js"));
const loader = require(path.join(modDir, "loader.js"));

const I18N_DIR = path.join(modDir, "i18n");
const KEY_CALL_RE = /\b(?:t|tn)\(\s*[A-Za-z_$][\w$.]*\s*,\s*"([^"]+)"/g;

function loaded() {
  const result = i18nLib.loadCatalog(I18N_DIR);
  assert.strictEqual(result.ok, true, JSON.stringify(result));
  return result;
}

module.exports = ({ test }) => {
  test("i18n T1 checkCatalog: every language file has the en keys and placeholders; a broken catalog is reported", () => {
    const result = loaded();
    assert.deepStrictEqual(result.problems, []);
    assert.deepStrictEqual(Object.keys(result.catalog).sort(), [...i18nLib.LANGUAGES].sort());
    assert.deepStrictEqual(i18nLib.checkCatalog(result.catalog), { ok: true, problems: [] });
    const bad = i18nLib.checkCatalog({
      en: new Map([["notify.a.b", "x {item}"], ["notify.c.other", "{count} y"]]),
      de: new Map([["notify.a.b", "x {planet}"], ["notify.extra.key", "z"]]),
      pl: new Map([["notify.a.b", null], ["notify.c.other", "{count} y"]]),
    });
    assert.strictEqual(bad.ok, false);
    for (const fragment of ["de notify.a.b: placeholders", "de notify.c.other: missing", "de notify.extra.key: not in en",
      "pl notify.c: plural without .few", "pl notify.c: plural without .many"]) {
      assert.ok(bad.problems.some((problem) => problem.startsWith(fragment)), `${fragment} | ${bad.problems.join(" | ")}`);
    }
    assert.strictEqual(i18nLib.loadCatalog(path.join(modDir, "no-such-dir")).reason, "I18N_EN_MISSING");
  });

  test("i18n T2 checkManifest: own manifest passes launcher and project rules; header map and partial map fail", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(modDir, "evejs-launcher.mod.json"), "utf8"));
    assert.deepStrictEqual(i18nLib.checkManifest(manifest), { ok: true, problems: [] });
    const field = manifest.settings.fields.find((entry) => entry.id === "language");
    assert.strictEqual(field.type, "choice");
    assert.strictEqual(field.default, configModule.DEFAULTS.language);
    assert.deepStrictEqual(field.choices.map((choice) => choice.value), ["auto", ...i18nLib.LANGUAGES]);
    const broken = JSON.parse(JSON.stringify(manifest));
    broken.displayName = { en: "Planetary Drill" };
    broken.settings.fields[broken.settings.fields.findIndex((entry) => entry.id === "language")].label = { en: "Language", de: "Sprache" };
    const result = i18nLib.checkManifest(broken);
    assert.strictEqual(result.ok, false);
    assert.ok(result.problems.includes("displayName: must be plain text"), result.problems.join(" | "));
    assert.ok(result.problems.some((problem) => problem.startsWith("fields[language].label: missing languages")),
      result.problems.join(" | "));
  });

  test("i18n T3 resolveLanguage and the language config key: override > global > session > en", () => {
    const resolve = i18nLib.resolveLanguage;
    assert.strictEqual(resolve({ modOverride: "fr", globalOverride: "pl", sessionLanguageID: "DE" }), "fr");
    assert.strictEqual(resolve({ modOverride: "auto", globalOverride: "pl", sessionLanguageID: "DE" }), "pl");
    assert.strictEqual(resolve({ modOverride: "", globalOverride: "auto", sessionLanguageID: "DE" }), "de");
    assert.strictEqual(resolve({ sessionLanguageID: "ZH" }), "zh_CN");
    assert.strictEqual(resolve({ sessionLanguageID: "EN" }), "en");
    assert.strictEqual(resolve({ sessionLanguageID: "pt" }), "en");
    assert.strictEqual(resolve({ modOverride: "xx", sessionLanguageID: "RU" }), "ru");
    assert.strictEqual(resolve(), "en");
    const missing = path.join(modDir, "test", "missing-settings.json");
    const env = { EVEJS_DATA_ROOT: path.join(modDir, "test", "missing-data-root") };
    assert.strictEqual(configModule.load(modDir, env, { settingsPath: missing }).language, "auto");
    assert.strictEqual(configModule.load(modDir, { ...env, EVEJS_PDRILL_LANGUAGE: "DE" }, { settingsPath: missing }).language, "de");
    const bad = configModule.load(modDir, { ...env, EVEJS_PDRILL_LANGUAGE: "klingon" }, { settingsPath: missing });
    assert.strictEqual(bad.language, "auto");
    assert.deepStrictEqual(bad.problems, []);
    assert.strictEqual(bad.warnings.length, 1);
    assert.strictEqual(configModule.load(modDir, env, { overrideValues: { language: "ja" }, settingsPath: missing }).language, "ja");
  });

  test("i18n T4 every t()/tn() key literal in lib/ is in en.json", () => {
    const en = loaded().catalog.en;
    const found = [];
    for (const name of fs.readdirSync(path.join(modDir, "lib")).filter((file) => file.endsWith(".js"))) {
      const text = fs.readFileSync(path.join(modDir, "lib", name), "utf8");
      for (const match of text.matchAll(KEY_CALL_RE)) found.push(match[1]);
    }
    assert.ok(found.length >= 4, found.join(","));
    for (const key of found) assert.ok(en.has(key), key);
  });

  test("i18n refusalMessage in de from a DE session fills every placeholder; without a catalog the text is the built-in en", () => {
    const texts = loader._testing.createTexts({ cfg: { language: "auto" }, environment: {}, logFn: () => {}, logErrorFn: () => {} });
    assert.ok(texts && texts.i18n, "catalog loaded");
    const lang = texts.languageOf({ languageID: "DE" });
    assert.strictEqual(lang, "de");
    const variant = variants.variantOf(340103);
    const message = variants.refusalMessage({ variant, planetName: "Jita IV", reason: "P0_NOT_ON_PLANET", lang, i18n: texts.i18n });
    assert.ok(message.startsWith("Planetary Drill (Base Metals) kann bei Jita IV nicht gestartet werden"), message);
    assert.ok(message.includes("Planeten des Typs Gas, Lava, Barren, Storm und Plasma"), message);
    assert.ok(!/\{[a-zA-Z]+\}/.test(message), message);
    assert.deepStrictEqual(texts.i18n.stats(), { fallbacks: 0, missingKey: 0, missingParam: 0 });
    for (const reason of ["P0_TOO_POOR", "P0_NOT_ON_PLANET", "PRECHECK_UNAVAILABLE"]) {
      assert.strictEqual(variants.refusalMessage({ variant, planetName: "Jita IV", reason, lang: "en", i18n: texts.i18n }),
        variants.refusalMessage({ variant, planetName: "Jita IV", reason }), reason);
    }
    assert.strictEqual(variants.refusalMessage({ variant: null, planetName: "", reason: "X", lang: "en", i18n: texts.i18n }),
      variants.GENERIC_PRECHECK_TEXT);
  });
};
