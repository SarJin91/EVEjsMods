"use strict";

const { stableHash32 } = require("../util/rng");

const CHANNEL_CONTRACT = "CONTRACT";
const CHANNEL_MARKET = "MARKET";
const SHARE_SCALE = 1000;
const TAX_SCALE = 1000n;
const BROKER_SCALE = 100000n;
const CENTS = 100n;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isPositive = (v) => Number.isSafeInteger(v) && v > 0;

function ceilDiv(a, b) {
  return (a + b - 1n) / b;
}

function safeNumber(big) {
  return big <= MAX_SAFE ? Number(big) : null;
}

function unitPriceCents(priceIsk, quantity) {
  if (!isPositive(priceIsk) || !isPositive(quantity)) return null;
  const unit = ceilDiv(BigInt(priceIsk) * CENTS, BigInt(quantity));
  return safeNumber(unit < 1n ? 1n : unit);
}

function brokerFeeIsk(unitCents, quantity, brokerFeePermille) {
  if (!isPositive(unitCents) || !isPositive(quantity) || !isCount(brokerFeePermille)) return null;
  if (brokerFeePermille === 0) return 0;
  return safeNumber(ceilDiv(BigInt(unitCents) * BigInt(quantity) * BigInt(brokerFeePermille), BROKER_SCALE));
}

function proceedsAt(unitCents, sold, taxPermille) {
  const gross = (BigInt(unitCents) * BigInt(sold)) / CENTS;
  const tax = (gross * BigInt(taxPermille)) / TAX_SCALE;
  return { gross, tax, net: gross - tax };
}

function proceedsDelta(unitCents, soldBefore, soldAfter, taxPermille) {
  if (!isPositive(unitCents) || !isCount(soldBefore) || !isCount(soldAfter) || soldAfter < soldBefore
    || !isCount(taxPermille) || taxPermille > 1000) {
    return null;
  }
  const a = proceedsAt(unitCents, soldBefore, taxPermille);
  const b = proceedsAt(unitCents, soldAfter, taxPermille);
  const grossIsk = safeNumber(b.gross - a.gross);
  const taxIsk = safeNumber(b.tax - a.tax);
  const netIsk = safeNumber(b.net - a.net);
  if (grossIsk === null || taxIsk === null || netIsk === null) return null;
  return { grossIsk, taxIsk, netIsk };
}

function shareHit(contractKey, sharePermille) {
  return stableHash32("fcmkt", contractKey) % SHARE_SCALE < sharePermille;
}

function visibleOnMarket(visibleOk) {
  if (typeof visibleOk === "function") {
    try {
      return visibleOk() !== false;
    } catch (_err) {
      return true;
    }
  }
  return visibleOk !== false;
}

function chooseChannel({ contractKey, kind, lotIsk, priceIsk, quantity, corpIsk, openForCorp, openAtStation, M,
  seamOk, durationOk, cleanup, hubOk, visibleOk } = {}) {
  const contract = (reason) => ({ channel: CHANNEL_CONTRACT, reason });
  const m = M || {};
  if (m.marketOrdersEnabled !== true || cleanup === true || kind !== "WTS") return contract("OFF");
  if (seamOk !== true) return contract("SEAM");
  if (!visibleOnMarket(visibleOk)) return contract("EMPIRE_MARKET");
  if (durationOk !== true) return contract("DURATION");
  if (!shareHit(contractKey, m.marketSharePermille)) return contract("SHARE");
  if (m.marketHubOnly === true && !(typeof hubOk === "function" ? hubOk() === true : hubOk === true)) {
    return contract("HUB");
  }
  const unit = unitPriceCents(priceIsk, quantity);
  const fee = unit === null ? null : brokerFeeIsk(unit, quantity, m.marketBrokerFeePermille);
  if (unit === null || fee === null) return contract("GOODS");
  if (!(lotIsk <= m.marketMaxLotIsk)) return contract("LOT");
  if (!(openForCorp < m.marketMaxOpenPerCorp)) return contract("CORP_CAP");
  if (!(openAtStation < m.marketMaxOpenPerStation)) return contract("STATION_CAP");
  if (!(corpIsk >= fee)) return contract("NO_ISK");
  return { channel: CHANNEL_MARKET, reason: "MARKET", unitCents: unit, feeIsk: fee };
}

module.exports = { CHANNEL_CONTRACT, CHANNEL_MARKET, chooseChannel, unitPriceCents, brokerFeeIsk, proceedsDelta,
  shareHit };
