"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const modDir = path.resolve(__dirname, "..");
const i18nLib = require(path.join(modDir, "lib", "i18n.js"));
const { createTexts, CLIENT_PREFIX } = require(path.join(modDir, "lib", "texts.js"));
const { createChatChannel } = require(path.join(modDir, "lib", "channels", "chat.js"));
const { loadConfig } = require(path.join(modDir, "config.js"));

const I18N_DIR = path.join(modDir, "i18n");
const KEY_CALL_RE = /\b(?:t|tn|text)\(\s*[A-Za-z_$][\w$.]*\s*,\s*"([^"]+)"/g;
const VENDOR_SESSION = path.resolve(modDir, "..", "..", "server", "src", "network", "clientSession.js");

function loaded() {
  const result = i18nLib.loadCatalog(I18N_DIR);
  assert.strictEqual(result.ok, true, JSON.stringify(result));
  return result;
}

function jsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...jsFiles(full));
    else if (entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

function pyDictBody(text, name) {
  const start = text.indexOf(`${name} = {`);
  assert.ok(start >= 0, name);
  let i = text.indexOf("{", start);
  let depth = 0;
  let quote = null;
  for (let j = i; j < text.length; j += 1) {
    const ch = text[j];
    if (quote) {
      if (ch === "\\") j += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === "\"") quote = ch;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(i + 1, j);
    }
  }
  throw new Error(`unclosed ${name}`);
}

function pyPairs(body) {
  return [...body.matchAll(/'([^'\\]+)'\s*:\s*'((?:[^'\\]|\\.)*)'/g)].map((m) => [m[1], m[2]]);
}

function fakeCore() {
  return {
    listWing: (charId) => ({ characterId: charId, hostShipId: 1000000400, limit: 2, deployedCount: 1, refusal: null,
      ships: [{ shipItemId: 501, typeId: 22544, name: "Hulk A", state: "ACTIVE", eligible: true, refusal: null,
        entityId: 9001, distanceM: 1200, targetId: null }] }),
    orderCopy: () => ({ ok: true, state: "ACTIVE" }),
  };
}

module.exports = ({ test }) => {
  test("i18n T1 checkCatalog: every language file has the en keys, placeholders and plural forms", () => {
    const result = loaded();
    assert.deepStrictEqual(result.problems, []);
    assert.deepStrictEqual(Object.keys(result.catalog).sort(), [...i18nLib.LANGUAGES].sort());
    assert.deepStrictEqual(i18nLib.checkCatalog(result.catalog), { ok: true, problems: [] });
    for (const lang of i18nLib.LANGUAGES) {
      for (const [key, value] of result.catalog[lang]) assert.notStrictEqual(value, null, `${lang} ${key}`);
    }
  });

  test("i18n T2 checkManifest: the manifest passes and the language field offers auto and every language", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(modDir, "evejs-launcher.mod.json"), "utf8"));
    assert.deepStrictEqual(i18nLib.checkManifest(manifest), { ok: true, problems: [] });
    const field = manifest.settings.fields.find((entry) => entry.id === "language");
    assert.strictEqual(field.type, "choice");
    assert.strictEqual(field.default, "auto");
    assert.deepStrictEqual(field.choices.map((choice) => choice.value), ["auto", ...i18nLib.LANGUAGES]);
    const env = { EVEJS_SHIPWING_LANGUAGE: "DE" };
    assert.strictEqual(loadConfig({ env, modDir, readFile: () => { throw Object.assign(new Error("x"), { code: "ENOENT" }); } })
      .config.language, "de");
    const bad = loadConfig({ env: { EVEJS_SHIPWING_LANGUAGE: "klingon" }, modDir,
      readFile: () => { throw Object.assign(new Error("x"), { code: "ENOENT" }); } });
    assert.strictEqual(bad.config.language, "auto");
    assert.ok(bad.warnings.some((line) => line.includes("EVEJS_SHIPWING_LANGUAGE")), bad.warnings.join(" | "));
  });

  test("i18n T3 !wing status answers in the session language; an unknown language falls back to en", () => {
    const catalog = createTexts();
    const channel = createChatChannel({ core: fakeCore(), trigger: "!wing", characterIdOf: (s) => s.characterID,
      languageOf: (session) => catalog.langOf(session) });
    const en = channel.handle({ characterID: 90000001, languageID: "EN" }, "!wing status");
    const de = channel.handle({ characterID: 90000001, languageID: "DE" }, "!wing status");
    const xx = channel.handle({ characterID: 90000001, languageID: "XX" }, "!wing status");
    assert.ok(en.startsWith("Ship Wing"), en);
    assert.notStrictEqual(de, en);
    assert.strictEqual(xx, en);
    assert.ok(!/\{[a-zA-Z]+\}/.test(de), de);
    assert.deepStrictEqual(catalog.clientTexts("en"), {});
    const client = catalog.clientTexts("de");
    assert.ok(Object.keys(client).length > 20 && Object.keys(client).every((key) => key.startsWith(CLIENT_PREFIX)));
  });

  test("i18n T4 every t()/tn() key literal in lib/ is in en.json", () => {
    const en = loaded().catalog.en;
    const found = [];
    for (const file of jsFiles(path.join(modDir, "lib"))) {
      const text = fs.readFileSync(file, "utf8");
      for (const match of text.matchAll(KEY_CALL_RE)) found.push(match[1]);
    }
    assert.ok(found.length >= 20, found.join(","));
    for (const key of found) {
      assert.ok(en.has(key) || ["one", "few", "many", "other"].some((form) => en.has(`${key}.${form}`)), key);
    }
  });

  test("i18n T5 the wing.py text tables equal the client.wing keys of en.json", () => {
    const wing = fs.readFileSync(path.join(modDir, "client", "wing.py"), "utf8");
    const tables = pyDictBody(wing, "_SW_TABLES");
    const entries = new Map();
    for (const [, prefix, name] of tables.matchAll(/'(\w+)'\s*:\s*(_SW_\w+)/g)) {
      for (const [code, value] of pyPairs(pyDictBody(wing, name))) entries.set(`${CLIENT_PREFIX}${prefix}.${code}`, value);
    }
    const en = loaded().catalog.en;
    const catalogEntries = new Map([...en].filter(([key]) => key.startsWith(CLIENT_PREFIX)));
    assert.deepStrictEqual([...entries.keys()].sort(), [...catalogEntries.keys()].sort());
    for (const [key, value] of entries) assert.strictEqual(catalogEntries.get(key), value, key);
  });

  test("i18n vendor fact: the session languageID comes from the handshake languageId", () => {
    const text = fs.readFileSync(VENDOR_SESSION, "utf8");
    assert.ok(text.includes("this.languageID = handshakeData.languageId"), "clientSession languageID");
  });
};
