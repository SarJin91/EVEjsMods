"use strict";

const { AsyncLocalStorage } = require("node:async_hooks");

const storage = new AsyncLocalStorage();

function runScope(store, fn) {
  return storage.run(store, fn);
}

function currentScope() {
  return storage.getStore() || null;
}

module.exports = { runScope, currentScope };
