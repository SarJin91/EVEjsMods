"use strict";

const assert = require("node:assert");
const fs = require("node:fs");

const { PRESETS, EXTRA_FEATURES } = require("../../lib/presetTable");
const guideModule = require("../../tools/buildGuide");

function between(text, start, end) {
  const from = text.indexOf(start);
  assert.ok(from >= 0, start);
  const to = text.indexOf(end, from + start.length);
  assert.ok(to > from, end);
  return text.slice(from, to);
}

module.exports = ({ test }) => {
  test("guide recommended section comes from the preset table", () => {
    const html = guideModule.buildGuide();
    const section = between(html, "<section class=\"part\" id=\"recommended\">", "</section>");
    const more = section.indexOf("<h3>More features, not in the preset</h3>");
    assert.ok(more > 0);
    const presetPart = section.slice(0, more);
    const extraPart = section.slice(more);
    assert.ok(presetPart.includes("<pre>EVEJS_LNE_PRESET=recommended</pre>"));
    const keys = Object.keys(PRESETS.recommended);
    for (const key of keys) assert.ok(presetPart.includes(`href="#k-${key}"`), key);
    for (const item of EXTRA_FEATURES) assert.ok(extraPart.includes(`href="#k-${item.key}"`), item.key);
    assert.ok(html.includes(`<b>${keys.length}</b><span>recommended switches</span>`));
    const badged = [...html.matchAll(/<tr id="k-([^"]+)">(?:(?!<\/td>).)*<span class="bd ln">preset<\/span>/g)]
      .map((m) => m[1]);
    assert.deepStrictEqual(badged.sort(), [...keys].sort());
    assert.ok(!("RECOMMENDED" in guideModule));
    assert.ok(!/\bconst RECOMMENDED\b/.test(fs.readFileSync(require.resolve("../../tools/buildGuide"), "utf8")));
  });
};
