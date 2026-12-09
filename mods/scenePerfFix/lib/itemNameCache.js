"use strict";

function cacheKey(query, options) {
  let opts = "";
  if (options && typeof options === "object" && Object.keys(options).length > 0) {
    try {
      opts = JSON.stringify(options);
    } catch (_error) {
      return null;
    }
  }
  return `${String(query)}\u0000${opts}`;
}

function cloneValue(value) {
  return Array.isArray(value) ? value.slice() : value;
}

function settleData(target, key, value) {
  Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
}

// Vendor misses carry a lazy `suggestions` getter that scans the whole type catalogue; reading it here would run that scan on every miss.
function defineLazyCopy(target, key, getter) {
  let computed = false;
  let value;
  Object.defineProperty(target, key, {
    enumerable: true,
    configurable: true,
    get() {
      if (!computed) {
        value = getter.call({});
        computed = true;
      }
      const own = cloneValue(value);
      settleData(this, key, own);
      return own;
    },
    set(next) {
      settleData(this, key, next);
    },
  });
}

function copyResult(result) {
  if (!result || typeof result !== "object") return result;
  const copy = {};
  for (const key of Object.keys(result)) {
    const descriptor = Object.getOwnPropertyDescriptor(result, key);
    if (typeof descriptor.get === "function") defineLazyCopy(copy, key, descriptor.get);
    else copy[key] = cloneValue(descriptor.value);
  }
  return copy;
}

function createCachedResolver(original, config, stats) {
  const cache = new Map();
  return function resolveItemByNameScenePerf(query, options) {
    const key = cacheKey(query, options);
    if (key === null) return original.apply(this, arguments);
    if (cache.has(key)) {
      stats.hits += 1;
      return copyResult(cache.get(key));
    }
    const result = original.apply(this, arguments);
    stats.misses += 1;
    if (cache.size >= config.itemNameCacheMax) {
      cache.clear();
      stats.clears += 1;
    }
    cache.set(key, copyResult(result));
    return result;
  };
}

module.exports = { createCachedResolver, cacheKey, copyResult };
