"use strict";

const flows = require("../market/flowRepository");
const { dayOf } = require("../market/schema");

const PERMILLE = 1000;
const GROUP_PREFIX = "group:";
const ITEM_KIND_MINERAL = "mineral";

const isPermille = (v) => Number.isSafeInteger(v) && v > 0 && v <= PERMILLE;

function feeOf(isk, permille) {
  if (!Number.isSafeInteger(isk) || isk < 1 || !isPermille(permille)) return 0;
  const fee = Math.floor(isk / PERMILLE) * permille + Math.round(((isk % PERMILLE) * permille) / PERMILLE);
  return Math.min(isk, fee);
}

function feeSettingsOf(tradeCfg) {
  const t = tradeCfg || {};
  const on = t.marketFeesEnabled === true;
  return Object.freeze({ on, brokerFeePermille: on && isPermille(t.brokerFeePermille) ? t.brokerFeePermille : 0,
    salesTaxPermille: on && isPermille(t.salesTaxPermille) ? t.salesTaxPermille : 0 });
}

function commodityOfOffer(offer) {
  const key = offer && typeof offer.itemKey === "string" ? offer.itemKey : "";
  if (key.startsWith(GROUP_PREFIX) && key.length > GROUP_PREFIX.length) return `hull:${key.slice(GROUP_PREFIX.length)}`;
  const typeId = offer && Number.isSafeInteger(offer.typeId) ? offer.typeId : 0;
  return offer && offer.itemKind === ITEM_KIND_MINERAL ? `min:${typeId}` : `type:${typeId}`;
}

const brokerFeeKey = (offerId) => `mkt:fee:${offerId}:broker`;

function recordFeeFlowInTx(db, spec) {
  const regionId = Number.isSafeInteger(spec.regionId) && spec.regionId >= 0 ? spec.regionId : 0;
  return flows.addFlowsInTx(db, [{ day: dayOf(spec.at), regionId, factionId: spec.factionId,
    commodity: commodityOfOffer(spec.offer), feeIsk: spec.feeIsk }], spec.at);
}

module.exports = { feeOf, feeSettingsOf, commodityOfOffer, brokerFeeKey, recordFeeFlowInTx };
