"use strict";

const assert = require("node:assert");

const { printableText, cutCodePoints } = require("../../lib/util/text");

const ch = (code) => String.fromCharCode(code);
const EMOJI = String.fromCodePoint(0x1f680);

module.exports = ({ test }) => {
  test("U1 printableText: pl/ru/zh_CN/ja pass unchanged, control/bidi/zero-width/BOM/lone surrogate -> '?', max in "
    + "code points without splitting a pair", () => {
    for (const s of ["Zażółć gęślą jaźń", "Мировой босс", "世界首领", "ワールドボス", "월드 보스", "a <b> & c"]) {
      assert.strictEqual(printableText(s, 200), s);
    }
    for (const bad of [ch(0x07), ch(0x202e), ch(0x200b), ch(0xfeff), ch(0xd800), ch(0x85), ch(0x2028), ch(0x2067)]) {
      assert.strictEqual(printableText(`a${bad}b`, 10), "a?b", bad.charCodeAt(0).toString(16));
    }
    assert.strictEqual(printableText(null, 5), "");
    assert.strictEqual(printableText("Мировой", 3), "Мир");
    assert.strictEqual(printableText(`ab${EMOJI}cd`, 3), `ab${EMOJI}`);
    assert.strictEqual(printableText(`ab${EMOJI}cd`, 2), "ab");
    assert.strictEqual(cutCodePoints(`${EMOJI}${EMOJI}`, 1), EMOJI);
    assert.strictEqual(cutCodePoints("abc", 10), "abc");
  });
};
