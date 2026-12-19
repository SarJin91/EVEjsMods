"use strict";

const INSURANCE_REFUSAL_NOTICE = "Ship insurance is not available in Outlands.";
const SUPPRESSED_REASON = "outlands";

function messageOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function say(logger, level, message) {
  try {
    if (logger && typeof logger[level] === "function") logger[level](message);
  } catch (_ignored) {
  }
}

function shipIdOf(context) {
  const shipID = Number(context && (context.shipID || context.itemID));
  return Number.isSafeInteger(shipID) && shipID > 0 ? shipID : 0;
}

function makeNoPayout(original, deps) {
  const { voidContract, logger } = deps;
  return function outlandsNoInsurancePayout(context) {
    const args = Array.prototype.slice.call(arguments);
    let shipID;
    try {
      args[0] = { ...(context || {}), skipInsurance: true, insuranceSuppressedReason: SUPPRESSED_REASON };
      shipID = shipIdOf(context);
    } catch (err) {
      say(logger, "logError", `insurance: payout guard failed, loss passed to EveJS - ${messageOf(err)}`);
      return original.apply(this, arguments);
    }
    const result = original.apply(this, args);
    if (shipID) {
      try {
        voidContract(shipID);
      } catch (err) {
        say(logger, "logError", `insurance: contract of ship ${shipID} not voided - ${messageOf(err)}`);
      }
      say(logger, "debug", `insurance: payout skipped ship=${shipID}`);
    }
    return result;
  };
}

function makeInsureRefusal(_original, deps) {
  return function outlandsInsureRefusal() {
    return deps.refuse(INSURANCE_REFUSAL_NOTICE);
  };
}

module.exports = { INSURANCE_REFUSAL_NOTICE, SUPPRESSED_REASON, makeNoPayout, makeInsureRefusal };
