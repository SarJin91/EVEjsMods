"use strict";

const assert = require("node:assert");
const fs = require("node:fs");

const { SCHEMA } = require("../../config");
const { OUT_FILE, buildGuide, sanitize, parseEnvExample, envDescription, descriptionSources } = require("../../tools/buildGuide");

const STALE = "docs/guide.html is stale: run node tools/buildGuide.js";
const POLISH_LETTERS = new RegExp(`[${String.fromCharCode(0x104, 0x105, 0x106, 0x107, 0x118, 0x119, 0x141, 0x142,
  0x143, 0x144, 0xd3, 0xf3, 0x15a, 0x15b, 0x179, 0x17a, 0x17b, 0x17c)}]`, "g");
const POLISH_WORDS = /\b(?:nie|oraz|jest|frakcji|frakcja|Aktywnosc|Ceny|Jity|tylko|gdy|albo|wylaczone|wlaczone|domyslnie|ustawienia|serwera|gracza|statki|bitwy)\b/g;
const BROKEN = /\b(?:from|by|since|of|as|than|per|with)\s*[).](?=[\s.,;]|$)|\(\s*\)|\(\s*[,;]|[,;]\s*\)/;

function descriptionsOf(text) {
  const out = [];
  for (const m of text.matchAll(/<tr id="k-([^"]+)">.*?<\/td><td>.*?<\/td><td>(.*?)<\/td><\/tr>/g)) {
    const plain = m[2].replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"")
      .replace(/&amp;/g, "&");
    out.push({ key: m[1], plain, html: m[2] });
  }
  return out;
}

module.exports = ({ test }) => {
  let built = null;
  const html = () => {
    if (built === null) built = buildGuide();
    return built;
  };

  test("GUIDE1 committed docs/guide.html equals the in-memory build", () => {
    assert.ok(fs.existsSync(OUT_FILE), STALE);
    assert.ok(fs.readFileSync(OUT_FILE, "utf8").replace(/\r\n/g, "\n") === html(), STALE);
  });

  test("GUIDE2 every SCHEMA key has exactly one reference row", () => {
    const counts = new Map();
    for (const m of html().matchAll(/<tr id="k-([^"]+)"/g)) counts.set(m[1], (counts.get(m[1]) || 0) + 1);
    const bad = SCHEMA.filter((row) => counts.get(row.key) !== 1).map((row) => `${row.key}:${counts.get(row.key) || 0}`);
    assert.deepStrictEqual(bad, []);
    assert.strictEqual(counts.size, SCHEMA.length, "rows without a SCHEMA key");
  });

  test("GUIDE3 no decision, warning or task refs and no Polish in the page", () => {
    const text = html();
    assert.deepStrictEqual(text.match(/\bD\d{2,}\b/g), null);
    assert.deepStrictEqual(text.match(/\bD-\d+\b|\bbrief step\b/g), null);
    assert.deepStrictEqual(text.match(/\bW\d{2,}\b/g), null);
    assert.deepStrictEqual(text.match(/\b(?:BUG|FEATURE|TASK|RESEARCH|EPIC|DOCS)-\d/g), null);
    assert.deepStrictEqual(text.match(POLISH_LETTERS), null);
    assert.deepStrictEqual(text.match(POLISH_WORDS), null);
    assert.strictEqual(sanitize("Feature flag (needs population.enabled, W246)"), "Feature flag (needs population.enabled)");
  });

  test("GUIDE5 a row without launcher text takes its .env.example comment before origin", () => {
    const schema = [{ key: "demo.enabled", type: "boolean", default: false, env: "EVEJS_LNE_DEMO_ENABLED",
      origin: "X-Eve xEveDemo=1" }, { key: "demo.other", type: "integer", default: 1, env: "EVEJS_LNE_DEMO_OTHER",
      origin: "fallback text" }];
    const envExample = "# demo.enabled - Turns the demo on (needs modules.world, W12).\n# Range: true/false. Default: false.\n"
      + "# EVEJS_LNE_DEMO_ENABLED=\n\n# A section intro line.\n# EVEJS_LNE_DEMO_OTHER=\n";
    const texts = parseEnvExample(envExample, schema);
    assert.strictEqual(envDescription(texts.get("EVEJS_LNE_DEMO_ENABLED")), "Turns the demo on (needs modules.world).");
    assert.strictEqual(texts.has("EVEJS_LNE_DEMO_OTHER"), false);
    assert.deepStrictEqual(descriptionSources(schema, envExample), { launcher: 0, envExample: 1, origin: 1 });
    assert.ok(!/X-Eve/.test(html()));
  });

  test("GUIDE6 reference descriptions have no dangling words, empty brackets or raw backticks", () => {
    const rows = descriptionsOf(html());
    assert.strictEqual(rows.length, SCHEMA.length);
    assert.deepStrictEqual(rows.filter((r) => BROKEN.test(r.plain)).map((r) => `${r.key}: ${r.plain}`), []);
    assert.deepStrictEqual(rows.filter((r) => r.html.includes("`")).map((r) => r.key), []);
    assert.deepStrictEqual(rows.filter((r) => /^[\s\d)(.,-]*$/.test(r.plain)).map((r) => `${r.key}: ${r.plain}`), []);
    assert.strictEqual(sanitize("Fleet flag (read by W12)."), "Fleet flag (read).");
  });

  test("GUIDE7 the .env.example Default of every boolean key equals the SCHEMA default", () => {
    const entries = parseEnvExample(fs.readFileSync(`${__dirname}/../../.env.example`, "utf8"), SCHEMA);
    const bad = [];
    for (const row of SCHEMA.filter((r) => r.type === "boolean")) {
      const m = /\bDefault:\s*(true|false|1|0)\b/.exec(entries.get(row.env) || "");
      if (m && (m[1] === "true" || m[1] === "1") !== (row.default === true)) bad.push(`${row.key}: ${m[1]}`);
    }
    assert.deepStrictEqual(bad, []);
  });

  test("GUIDE4 page has <html lang=\"en\"> and a <title>", () => {
    const text = html();
    assert.ok(text.includes("<html lang=\"en\">"));
    assert.ok(/<title>[^<]+<\/title>/.test(text));
  });
};
