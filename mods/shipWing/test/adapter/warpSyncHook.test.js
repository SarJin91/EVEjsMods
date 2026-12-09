"use strict";

const assert = require("node:assert");
const { createWarpSyncHook, installWarpSyncHookFromGame, queuedOrderOf, warpOrderKey, WRAPPED } =
  require("../../lib/adapter/warpSyncHook");

module.exports = ({ test }) => {
  test("SY1 warp sync hook: the vendor gate and warpToPoint run first with the same this, arguments and result, "
    + "then the wing callback; a throwing callback is counted and does not break the tick; uninstall restores both "
    + "descriptors; a second install is refused; no probe, no hook", () => {
    const order = [];
    const queued = { success: true, queued: true, data: { rawDestination: { x: 3e9, y: 0, z: 0 }, stopDistance: 0,
      targetPoint: { x: 3e9, y: 0, z: 0 }, warpSpeedAU: 3 } };
    class Scene {
      gateAligningWarps(...args) {
        order.push(["vendor", this.sceneKey, args.length]);
        return "vendor-result";
      }

      warpToPoint(session, point, options) {
        order.push(["warpToPoint", this.sceneKey, session.characterID, point.x, options.a]);
        return session.characterID === 7 ? queued : { success: false, errorMsg: "WARP_SCRAMBLED" };
      }
    }
    const before = Object.getOwnPropertyDescriptor(Scene.prototype, "gateAligningWarps");
    const beforeOrder = Object.getOwnPropertyDescriptor(Scene.prototype, "warpToPoint");
    let errors = 0;
    let fail = false;
    const wing = {
      onDestinyPreTick(scene) {
        order.push(["wing", scene.sceneKey]);
        if (fail) throw new Error("boom");
      },
      onPilotWarpQueued(scene, got) {
        order.push(["queued", scene.sceneKey, got.characterId, got.orderKey]);
        if (fail) throw new Error("boom");
      },
      noteWarpSyncError: () => {
        errors += 1;
      },
    };
    const hook = createWarpSyncHook({ proto: Scene.prototype, wing });
    assert.deepStrictEqual(hook.install(), { ok: true });
    assert.strictEqual(Scene.prototype.gateAligningWarps[WRAPPED], true);
    assert.strictEqual(Scene.prototype.warpToPoint[WRAPPED], true);
    const scene = new Scene();
    scene.sceneKey = "system:1";
    assert.strictEqual(scene.gateAligningWarps(), "vendor-result");
    assert.strictEqual(scene.warpToPoint({ characterID: 7 }, { x: 1 }, { a: 2 }), queued);
    assert.deepStrictEqual(scene.warpToPoint({ characterID: 8 }, { x: 1 }, { a: 2 }),
      { success: false, errorMsg: "WARP_SCRAMBLED" });
    assert.deepStrictEqual(order, [["vendor", "system:1", 0], ["wing", "system:1"],
      ["warpToPoint", "system:1", 7, 1, 2], ["queued", "system:1", 7, "3000000000:0:0:0"],
      ["warpToPoint", "system:1", 8, 1, 2]]);
    fail = true;
    assert.strictEqual(scene.gateAligningWarps(), "vendor-result");
    assert.strictEqual(scene.warpToPoint({ characterID: 7 }, { x: 1 }, { a: 2 }), queued);
    assert.strictEqual(errors, 2);
    assert.deepStrictEqual(createWarpSyncHook({ proto: Scene.prototype, wing }).install(),
      { ok: false, reason: "SYNC_ALREADY_INSTALLED" });
    assert.deepStrictEqual(hook.install(), { ok: false, reason: "SYNC_ALREADY_INSTALLED" });
    assert.strictEqual(hook.uninstall(), true);
    assert.deepStrictEqual(Object.getOwnPropertyDescriptor(Scene.prototype, "gateAligningWarps"), before);
    assert.deepStrictEqual(Object.getOwnPropertyDescriptor(Scene.prototype, "warpToPoint"), beforeOrder);
    assert.strictEqual(hook.uninstall(), false);
    assert.deepStrictEqual(createWarpSyncHook({ proto: { gateAligningWarps() {} }, wing }).install(),
      { ok: false, reason: "SYNC_SEAM_UNAVAILABLE" });
    assert.deepStrictEqual(installWarpSyncHookFromGame({ isConsumerAvailable: () => false }, { wing }),
      { ok: false, reason: "probe_wingWarpSync_unavailable" });
  });

  test("SY2 queued warp order: only a queued success with a request and a character gives an order; the order key "
    + "is the same for the queued request and the applied warpDestination", () => {
    const request = { rawDestination: { x: 1000.4, y: -2.6, z: 5e9 }, stopDistance: 2500,
      targetPoint: { x: 1000, y: -2, z: 5e9 - 2500 }, warpSpeedAU: 4.5, destinationStaticInstanceID: 77 };
    const got = queuedOrderOf({ characterID: 90 }, { success: true, queued: true, data: request });
    assert.deepStrictEqual(got, { characterId: 90, orderKey: "1000:-3:5000000000:2500",
      targetPoint: { x: 1000, y: -2, z: 5e9 - 2500 }, rawDestination: { x: 1000.4, y: -2.6, z: 5e9 },
      warpSpeedAU: 4.5, dungeonInstanceId: 77, hasDestinationKeys: true });
    const applied = { rawDestination: { ...request.rawDestination }, stopDistance: 2500, requestedAtMs: 123 };
    assert.strictEqual(warpOrderKey(applied), got.orderKey);
    for (const [session, result] of [
      [{ characterID: 90 }, { success: true, data: request }],
      [{ characterID: 90 }, { success: true, queued: true, redundant: true, data: null }],
      [{ characterID: 90 }, { success: false, queued: true, data: request }],
      [{ characterID: 0 }, { success: true, queued: true, data: request }],
      [null, { success: true, queued: true, data: request }],
      [{ characterID: 90 }, { success: true, queued: true, data: { ...request, rawDestination: null } }],
    ]) {
      assert.strictEqual(queuedOrderOf(session, result), null);
    }
  });
};
