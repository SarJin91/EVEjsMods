"use strict";

const assert = require("node:assert/strict");

module.exports = ({ test }) => {
  test("reader B reads the lazy value", () => {
    assert.equal(require("./lazyLib").lazyValue(), 7);
  });
};
