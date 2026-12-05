"use strict";

function scrambledOf(scene, entity) {
  if (!scene || typeof scene.isShipWarpScrambled !== "function") return null;
  try {
    return scene.isShipWarpScrambled(entity) === true;
  } catch (_err) {
    return null;
  }
}

module.exports = { scrambledOf };
