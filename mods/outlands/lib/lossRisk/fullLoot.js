"use strict";

const FULL_LOOT = Symbol.for("outlands.fullLoot");

function withFullDrop(fn) {
  const wrapped = function outlandsFullDrop(locationID, options) {
    if (options && options.forceAllDestroyed === true) return fn.apply(this, arguments);
    const args = Array.prototype.slice.call(arguments);
    args[1] = { ...(options || {}), forceAllDropped: true };
    return fn.apply(this, args);
  };
  wrapped[FULL_LOOT] = true;
  return wrapped;
}

module.exports = { FULL_LOOT, withFullDrop };
