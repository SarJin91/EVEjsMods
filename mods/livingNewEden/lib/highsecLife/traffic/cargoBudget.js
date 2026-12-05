"use strict";

function limitOf(value) {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function createCargoBudget(opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const windowMs = Number.isSafeInteger(o.windowMs) && o.windowMs > 0 ? o.windowMs : 0;
  const perKeyMax = limitOf(o.perKeyMax);
  const globalMax = limitOf(o.globalMax);
  const used = new Map();
  let window = null;
  let global = 0;

  const windowOf = (nowMs) => (windowMs > 0 && Number.isFinite(nowMs) ? Math.floor(nowMs / windowMs) : null);

  function remaining(key, nowMs) {
    const w = windowOf(nowMs);
    if (w === null) return 0;
    if (window === null || w > window) return Math.min(perKeyMax, globalMax);
    return Math.max(0, Math.min(perKeyMax - (used.get(key) || 0), globalMax - global));
  }

  function commit(key, amount, nowMs) {
    const w = windowOf(nowMs);
    if (w === null || !(Number.isFinite(amount) && amount > 0)) return;
    if (window === null || w > window) {
      window = w;
      used.clear();
      global = 0;
    }
    used.set(key, (used.get(key) || 0) + amount);
    global += amount;
  }

  function snapshot() {
    return { window, global, keys: used.size };
  }

  return Object.freeze({ remaining, commit, snapshot });
}

module.exports = { createCargoBudget };
