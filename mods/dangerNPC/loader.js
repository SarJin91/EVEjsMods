"use strict";

const TAG = "[dangerNPC]";

let api = null;
try {
  api = require("./lib/boot").boot();
} catch (error) {
  console.warn(`${TAG} failed to load: ${(error && error.message) || error}`);
}

module.exports = { api };
