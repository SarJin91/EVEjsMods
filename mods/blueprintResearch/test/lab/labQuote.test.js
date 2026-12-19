"use strict";

const assert = require("node:assert/strict");
const F = require("./fixture");

function byItem(lines) {
  return Object.fromEntries(lines.map((line) => [line.itemId, line.ok
    ? `units=${line.units} gain=${line.gain}` : line.reason]));
}

module.exports = ({ test }) => {
  test("lab quote uses part of a stack, keeps no-points stock and refuses the target and spent days", () => {
    const env = F.labSetup({ labDailyPointsPerType: 40 });
    env.game.put(701, { typeID: F.MAT_B, stacksize: 100 });
    env.game.put(702, { typeID: F.TARGET.productTypeId, stacksize: 1 });
    env.game.put(703, { typeID: F.MAT_A, stacksize: 5 });
    env.game.put(704, { typeID: F.HOB.productTypeId, stacksize: 3 });
    env.game.put(705, { typeID: F.DEAR, stacksize: 2 });
    assert.equal(env.store.addNoPoints({ eventKey: "bought:1", characterId: F.CHAR,
      productTypeId: F.MAT_B, quantity: 100, source: "market" }).ok, true);

    const quoted = env.lab.quote(env.session, F.TARGET.productTypeId, [701, 702, 703, 704, 705]);
    assert.equal(quoted.ok, true, quoted.reason);
    assert.deepEqual(byItem(quoted.lines), {
      701: "units=4 gain=40",
      702: "USE_ANALYSIS",
      703: "DAILY_LIMIT",
      704: "NOT_ACCEPTED",
      705: "DAILY_LIMIT",
    });
    assert.equal(env.store.getNoPoints(F.CHAR, F.MAT_B).stock, 100);

    const small = F.labSetup({ labRecipeEfficiency: 0.001 });
    small.game.put(801, { typeID: F.MAT_A, stacksize: 1 });
    assert.deepEqual(byItem(small.lab.quote(small.session, F.TARGET.productTypeId, [801]).lines),
      { 801: "BELOW_ONE_POINT" });
    assert.equal(small.lab.quote(small.session, F.HOB.productTypeId + 1, [801]).reason, "NOT_IN_CATALOG");
    assert.equal(F.labSetup({ labEnabled: false }).lab.quote(small.session, F.TARGET.productTypeId, [801]).reason,
      "DISABLED");
  });
};
