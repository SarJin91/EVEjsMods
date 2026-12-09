"use strict";

const fs = require("node:fs");
const path = require("node:path");

let cached = null;

function lazyValue() {
  if (cached === null) cached = JSON.parse(fs.readFileSync(path.join(__dirname, "data", "lazy.json"), "utf8"));
  return cached.value;
}

module.exports = { lazyValue };
