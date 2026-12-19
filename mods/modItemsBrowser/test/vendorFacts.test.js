"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

function findServerDir(start) {
  let dir = start;
  for (;;) {
    const candidate = path.join(dir, "server", "bootstrap.js");
    if (fs.existsSync(candidate)) return path.join(dir, "server");
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

module.exports = function register({ test }) {
  test("MIB-VF1 EveJS boot, service and session facts", () => {
    const serverDir = findServerDir(__dirname);
    if (serverDir === null) return { skip: "server/ not found" };
    const read = (rel) => fs.readFileSync(path.join(serverDir, rel), "utf8");

    const bootstrap = read("bootstrap.js");
    assert.match(bootstrap, /async function bootWorld\s*\(/);
    assert.match(bootstrap, /module\.exports\s*=\s*\{[^}]*\bbootWorld\b/);

    const baseService = read(path.join("src", "services", "baseService.js"));
    assert.match(baseService, /class BaseService\b/);
    assert.match(baseService, /module\.exports\s*=\s*BaseService\b/);

    const manager = read(path.join("src", "services", "serviceManager.js"));
    assert.match(manager, /^\s*register\(service\)\s*\{/m);
    assert.match(manager, /^\s*lookup\(name\b/m);

    const session = read(path.join("src", "network", "clientSession.js"));
    assert.match(session, /this\.languageID\s*=\s*handshakeData\.languageId\s*\|\|\s*"EN"/);
    assert.match(session, /this\.characterID\s*=/);
    return undefined;
  });
};
