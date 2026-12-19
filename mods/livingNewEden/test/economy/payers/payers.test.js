"use strict";

const assert = require("node:assert");
const path = require("node:path");
const fs = require("node:fs");

const S = require("../../../lib/economy/fuelDepots/schema");

const DEPOTS_DIR = path.resolve(__dirname, "..", "..", "..", "lib", "economy", "fuelDepots");
const TREASURY_CALLS = /\b(?:settleMarketInTx|refundMarketBuyInTx|readMarketSettledInDb)\b/;

function jsFilesUnder(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...jsFilesUnder(full));
    else if (entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

module.exports = ({ test }) => {
  test("payers: fuel depot code reaches the treasury only through payers", () => {
    const files = jsFilesUnder(DEPOTS_DIR);
    assert.ok(files.length > 0);
    const hits = files.filter((f) => TREASURY_CALLS.test(fs.readFileSync(f, "utf8")))
      .map((f) => path.relative(DEPOTS_DIR, f));
    assert.deepStrictEqual(hits, []);
  });

  test("payers: every sale id prefix has its own delivery route, no prefix starts another, unknown is null", () => {
    const table = [
      [S.playerSaleId(90000001, "AB12"), S.ROUTE_PLAYER],
      [S.fleetSaleId(500019, "fleet-1", 0), S.ROUTE_TANK],
      [S.reserveSaleId(500019, 1760000000000, 7), S.ROUTE_RESERVE],
      ["c:venture-1", S.ROUTE_NONE],
      ["pc:9:7:1", S.ROUTE_NONE],
      ["x:1", null],
      ["", null],
      [null, null],
    ];
    assert.deepStrictEqual(table.map(([id]) => S.saleRouteOf(id)), table.map(([, route]) => route));
    const prefixes = S.SALE_ROUTES.map((r) => r.prefix);
    for (const a of prefixes) {
      for (const b of prefixes) if (a !== b) assert.ok(!b.startsWith(a), `${a} starts ${b}`);
    }
  });
};
