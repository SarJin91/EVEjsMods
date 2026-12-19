"use strict";

const WRAPPED = Symbol.for("blueprintResearch.market");
const ALL_REGIONS_WRAPPED = Symbol.for("evejs.marketAllRegions.wrapped");
const DAEMON_MODULE = "services/market/marketDaemonClient";
const CLASS_NAME = "MarketDaemonClient";
const METHOD = "call";

function wrapMarketDaemon(exportsObject, handler) {
  const cls = exportsObject && exportsObject[CLASS_NAME];
  const proto = typeof cls === "function" ? cls.prototype : null;
  if (!proto || typeof proto[METHOD] !== "function") return { ok: false, reason: "SYMBOL_MISSING" };
  const previous = proto[METHOD];
  if (previous[WRAPPED] === true) return { ok: false, reason: "ALREADY_WRAPPED" };
  const wrapsAllRegions = previous[ALL_REGIONS_WRAPPED] === true;
  const wrapper = function call(method, params, _options) {
    let filter = false;
    try {
      filter = handler.shouldFilter(method) === true;
    } catch (err) {
      reportError(handler, err);
    }
    if (!filter) return previous.apply(this, arguments);
    return Promise.resolve(previous.apply(this, arguments)).then((result) => {
      try {
        return handler.apply(method, params, result);
      } catch (err) {
        reportError(handler, err);
        return result;
      }
    });
  };
  for (const symbol of Object.getOwnPropertySymbols(previous)) {
    if (symbol !== WRAPPED) {
      Object.defineProperty(wrapper, symbol, { value: previous[symbol], configurable: true });
    }
  }
  Object.defineProperty(wrapper, WRAPPED, { value: true });
  proto[METHOD] = wrapper;
  return { ok: true, wrapsAllRegions };
}

function reportError(handler, err) {
  try {
    if (typeof handler.onError === "function") handler.onError(err);
  } catch (_err) {
  }
}

module.exports = { WRAPPED, ALL_REGIONS_WRAPPED, DAEMON_MODULE, CLASS_NAME, wrapMarketDaemon };
