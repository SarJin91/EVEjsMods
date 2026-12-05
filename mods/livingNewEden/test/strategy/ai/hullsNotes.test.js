"use strict";

const assert = require("node:assert");

const { createHullLedger } = require("../../../lib/strategy/ai/hulls");

const PARAMS = Object.freeze({ production: { mobilizeHulls: "required", freeHullGroups: [] } });
const CANDIDATES = Object.freeze([{ stationId: 1, systemId: 10 }, { stationId: 2, systemId: 20 }]);

function ledgerOf(stations) {
  return createHullLedger({ production: { mode: "ready", stations } }, PARAMS);
}

module.exports = ({ test }) => {
  test("HN1 group short in total -> NO_HULLS:<group>; with jobs in production -> NO_HULLS_IN_PRODUCTION:<group>", () => {
    const ledger = ledgerOf([{ stationId: 1, hulls: { cruiser: 1 } }, { stationId: 2, hulls: { cruiser: 1 } }]);
    const tpl = [{ hullGroup: "cruiser", count: 3 }];
    assert.deepStrictEqual(ledger.pickWithNote(tpl, CANDIDATES, {}), { picked: null, note: "NO_HULLS:cruiser" });
    assert.deepStrictEqual(ledger.pickWithNote(tpl, CANDIDATES, { cruiser: 2 }),
      { picked: null, note: "NO_HULLS_IN_PRODUCTION:cruiser" });
    const mixed = ledgerOf([{ stationId: 1, hulls: { cruiser: 2, frigate: 1 } }, { stationId: 2, hulls: { cruiser: 1 } }]);
    const tpl2 = [{ hullGroup: "cruiser", count: 3 }, { hullGroup: "frigate", count: 2 }];
    assert.strictEqual(mixed.pickWithNote(tpl2, CANDIDATES, {}).note, "NO_HULLS:frigate");
  });

  test("HN2 group complete only as a sum over two stations -> NO_HULLS_SCATTERED:<group>", () => {
    const ledger = ledgerOf([{ stationId: 1, hulls: { cruiser: 2 } }, { stationId: 2, hulls: { cruiser: 2 } }]);
    const r = ledger.pickWithNote([{ hullGroup: "cruiser", count: 3 }], CANDIDATES, { cruiser: 5 });
    assert.deepStrictEqual(r, { picked: null, note: "NO_HULLS_SCATTERED:cruiser" });
  });

  test("HN3 every group complete at a different station -> NO_HULLS_SCATTERED", () => {
    const ledger = ledgerOf([{ stationId: 1, hulls: { cruiser: 2 } }, { stationId: 2, hulls: { frigate: 2 } }]);
    const tpl = [{ hullGroup: "cruiser", count: 2 }, { hullGroup: "frigate", count: 2 }];
    assert.deepStrictEqual(ledger.pickWithNote(tpl, CANDIDATES, {}), { picked: null, note: "NO_HULLS_SCATTERED" });
  });

  test("HN4 forked ledger gives the same notes as the base ledger", () => {
    const stations = [{ stationId: 1, hulls: { cruiser: 2, frigate: 1 } }, { stationId: 2, hulls: { frigate: 2, cruiser: 1 } }];
    const base = ledgerOf(stations);
    const forked = base.fork();
    const cases = [
      [[{ hullGroup: "cruiser", count: 2 }, { hullGroup: "frigate", count: 2 }], {}],
      [[{ hullGroup: "cruiser", count: 3 }], {}],
      [[{ hullGroup: "cruiser", count: 4 }], { cruiser: 1 }],
      [[{ hullGroup: "battleship", count: 1 }], {}]
    ];
    for (const [tpl, inProduction] of cases) {
      assert.deepStrictEqual(forked.pickWithNote(tpl, CANDIDATES, inProduction),
        base.pickWithNote(tpl, CANDIDATES, inProduction), JSON.stringify(tpl));
    }
    assert.deepStrictEqual(cases.map(([tpl, p]) => base.pickWithNote(tpl, CANDIDATES, p).note),
      ["NO_HULLS_SCATTERED", "NO_HULLS_SCATTERED:cruiser", "NO_HULLS_IN_PRODUCTION:cruiser", "NO_HULLS:battleship"]);
  });
};
