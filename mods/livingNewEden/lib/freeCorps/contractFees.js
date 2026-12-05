"use strict";

const { publicContractFeeIsk, CONTRACT_TYPE_ITEM_EXCHANGE, CONTRACT_TYPE_COURIER } = require("../util/contractBrokerFee");

const FEE_FUND_PERMANENT = Object.freeze(["CHARACTER_NOT_FOUND", "BALANCE_LIMIT"]);
const feeKeyOf = (c) => `${c.outbox_key}:fee`;
const feeDefundKeyOf = (c) => `${c.outbox_key}:feeDefund`;

function publicFeeState(a) {
  if (!a || typeof a.tradePrivateContractFee !== "function") return false;
  let r;
  try {
    r = a.tradePrivateContractFee();
  } catch (_err) {
    return null;
  }
  if (!r || r.ok !== true) return null;
  return r.publicFee === true;
}

function sellFeeOf(a, c, minutesExpire) {
  const on = publicFeeState(a);
  if (on === null) return null;
  return on ? publicContractFeeIsk({ contractType: CONTRACT_TYPE_ITEM_EXCHANGE, price: c.price_isk, reward: 0,
    minutesExpire }) : 0;
}

function courierFeeOf(a, c, minutesExpire) {
  const on = publicFeeState(a);
  if (on === null) return null;
  return on ? publicContractFeeIsk({ contractType: CONTRACT_TYPE_COURIER, price: 0, reward: c.reward_isk,
    minutesExpire }) : 0;
}

function createFeeLegs({ safeAsync, bump }) {
  const leg = (a, c, deltaIsk, commandId, description) => safeAsync(() => a.tradeAdjustWallet({
    ownerKind: "character", ownerId: c.issuer_character_id, deltaIsk, commandId, description }), null);

  const fund = (a, c, feeIsk) => leg(a, c, feeIsk, feeKeyOf(c), `lne-fc broker fee ${c.contract_key}`);

  async function unwind(a, c, feeIsk) {
    if (feeIsk === null) return false;
    if (!(feeIsk > 0)) return true;
    const f = await fund(a, c, feeIsk);
    if (!f || f.ok !== true) return Boolean(f && f.permanent === true);
    const d = await leg(a, c, -feeIsk, feeDefundKeyOf(c), `lne-fc broker fee refund ${c.contract_key}`);
    if (d && d.ok === true) return true;
    if (d && (d.permanent === true || d.reason === "INSUFFICIENT_FUNDS")) {
      bump("ctBrokerFeeShort");
      return true;
    }
    return false;
  }

  function chargeInTx(tx, { corps, must }, c, feeIsk, now) {
    if (!(feeIsk > 0)) return 0;
    const row = must(corps.getInTx(tx, c.corp_id), "corp").row;
    const have = row && Number.isSafeInteger(row.isk) && row.isk > 0 ? row.isk : 0;
    const charged = Math.min(feeIsk, have);
    if (charged > 0) must(corps.debitIskInTx(tx, { corpId: c.corp_id, isk: charged, at: now }), "broker fee");
    return charged;
  }

  return Object.freeze({ fund, unwind, chargeInTx });
}

module.exports = { FEE_FUND_PERMANENT, sellFeeOf, courierFeeOf, createFeeLegs, feeKeyOf, feeDefundKeyOf };
