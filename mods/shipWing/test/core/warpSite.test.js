"use strict";

const assert = require("node:assert");
const { classifyWarpSite } = require("../../lib/core/warpSite");

module.exports = ({ test }) => {
  test("WS1 classifyWarpSite: NONE without destination keys, OPEN for an anomaly and a gated site seen from afar, "
    + "ROOM inside the instance or by its gate, PRIVATE for a mission or private instance, UNKNOWN without an "
    + "instance", () => {
    const base = { hasDestinationKeys: true, instanceId: 7, hostCurrentInstanceId: null, nearInstanceGate: false };
    const anomaly = { instanceID: 7, siteKind: "anomaly", siteFamily: "combat" };
    assert.strictEqual(classifyWarpSite({ ...base, hasDestinationKeys: false, instance: anomaly }), "NONE");
    assert.strictEqual(classifyWarpSite({ ...base, instance: anomaly }), "OPEN");
    assert.strictEqual(classifyWarpSite({ ...base, instance: { instanceID: 7, siteKind: "signature" } }), "OPEN");
    assert.strictEqual(classifyWarpSite({ ...base, instance: anomaly, hostCurrentInstanceId: 7 }), "ROOM");
    assert.strictEqual(classifyWarpSite({ ...base, instance: anomaly, nearInstanceGate: true }), "ROOM");
    assert.strictEqual(classifyWarpSite({ ...base, instance: { runtimeFlags: { missionRuntime: true } } }),
      "PRIVATE");
    assert.strictEqual(classifyWarpSite({ ...base, instance: { instanceScope: "private" } }), "PRIVATE");
    assert.strictEqual(classifyWarpSite({ ...base, instance: null }), "UNKNOWN");
    assert.strictEqual(classifyWarpSite({ ...base, instanceId: null, instance: anomaly }), "UNKNOWN");
    assert.strictEqual(classifyWarpSite(null), "NONE");
  });
};
